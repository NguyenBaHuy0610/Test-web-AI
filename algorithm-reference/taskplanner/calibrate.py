"""Hiệu chỉnh hệ số từ lịch sử task.

Các hệ số dao động thời lượng của Monte Carlo (simulate.SPREAD) và khoảng đệm nộp nháp (deadlines.py) đang là GIẢ ĐỊNH
TẠM. Khi có lịch sử, ta ước lượng lại:
  calibrate_spread: từ tỉ lệ thực tế / dự kiến theo độ phức tạp, ước lượng (thấp, phổ biến nhất, cao) cho phân phối tam giác.
      khớp phân phối tam giác với phân vị 5 / 50 / 95 của dữ liệu (fit_triangular). Ít mẫu thì kéo về
      giá trị mặc định (shrinkage: w = n / (n + k)) để vài task bất thường không làm lệch cả mô hình; dưới min_samples
      thì giữ nguyên mặc định.
  lateness_report: tỉ lệ nộp trễ và số giờ trễ p90 theo độ phức tạp, gợi ý cộng thêm bao nhiêu ngày đệm.
  coverage: kiểm định trên tập giữ lại: tỉ lệ thực tế rơi trong khoảng [p10, p90] mà mô hình dự báo (kỳ vọng ~80%).
Định dạng bản ghi lịch sử (dict hoặc object có các thuộc tính này):
  complexity (1-3), planned_hours (thời lượng dự kiến), actual_hours (từ lúc bắt đầu đến lúc nộp nháp),
  và tùy chọn lateness_hours (= giờ nộp - hạn nộp, dương là trễ).
history_from_rows chuyển dòng thô (có started_at / submitted_at / deadline_at) sang định dạng trên.
"""
from __future__ import annotations

import math
import random
from dataclasses import dataclass, field
from datetime import datetime
from typing import Optional

from .models import aware
from .simulate import SPREAD

MIN_RATIO = 0.3


def _get(rec, key, default=None):
    return rec.get(key, default) if isinstance(rec, dict) else getattr(rec, key, default)


def _quantile(sorted_vals: list, q: float) -> float:
    if len(sorted_vals) == 1:
        return sorted_vals[0]
    pos = q * (len(sorted_vals) - 1)
    lo = int(math.floor(pos))
    hi = min(lo + 1, len(sorted_vals) - 1)
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo)


def _tri_quantile(a: float, c: float, b: float, q: float) -> float:
    """Phân vị q của phân phối tam giác (a = thấp, c = phổ biến nhất, b = cao)."""
    if b - a <= 0:
        return a                      # phân phối suy biến: mọi phân vị bằng nhau
    fc = (c - a) / (b - a)
    return a + math.sqrt(q * (b - a) * (c - a)) if q < fc else b - math.sqrt((1 - q) * (b - a) * (b - c))


def fit_triangular(q05: float, q50: float, q95: float, iters: int = 400) -> tuple:
    """Tìm (a, c, b) sao cho phân vị 5/50/95 của phân phối tam giác khớp dữ liệu. Đặt a = q05, b = q95 sẽ làm phân phối
    HẸP hơn dữ liệu (đuôi tam giác mỏng), nên phải mở rộng hai đầu: lặp điều chỉnh a, c, b theo sai lệch phân vị."""
    if q95 - q05 <= 0:
        return q50, q50, q50          # lịch sử đồng đều: phân phối suy biến, không chia 0
    a, c, b = q05, q50, q95
    for _ in range(iters):
        a += 0.7 * (q05 - _tri_quantile(a, c, b, 0.05))
        b += 0.7 * (q95 - _tri_quantile(a, c, b, 0.95))
        c += 0.7 * (q50 - _tri_quantile(a, c, b, 0.50))
        a, b = min(a, q05 - 1e-6), max(b, q95 + 1e-6)
        c = min(max(c, a + 1e-6), b - 1e-6)
    return a, c, b


@dataclass
class Calibration:
    spread: dict                                     # {1: (thấp, phổ biến nhất, cao), 2: ..., 3: ...}
    samples: dict                                    # số mẫu dùng cho từng độ phức tạp
    notes: list = field(default_factory=list)


@dataclass
class FullCalibration:
    """Kết quả hiệu chỉnh đầy đủ từ lịch sử thật: phân phối độ phức tạp + tốc độ riêng từng thành viên + báo cáo trễ."""
    spread: dict
    samples: dict
    member_pace: dict = field(default_factory=dict)     # member_id -> hệ số tốc độ (>1: hay làm lâu hơn dự kiến)
    member_samples: dict = field(default_factory=dict)  # member_id -> số mẫu lịch sử
    lateness: dict = field(default_factory=dict)        # từ lateness_report
    notes: list = field(default_factory=list)


def calibrate_member_pace(history: list, min_samples: int = 3, shrink_k: float = 5.0,
                          min_factor: float = 0.6, max_factor: float = 2.0) -> tuple:
    """Ước lượng hệ số tốc độ riêng từng thành viên (actual / planned), co về 1.0 khi ít mẫu."""
    from collections import defaultdict
    by_member = defaultdict(list)
    for rec in history:
        mid = _get(rec, "member_id")
        planned, actual = _get(rec, "planned_hours"), _get(rec, "actual_hours")
        if mid and planned and planned > 0 and actual is not None and actual > 0:
            by_member[str(mid)].append(actual / planned)
    pace, samples, notes = {}, {}, []
    for mid, vals in sorted(by_member.items()):
        n = len(vals)
        samples[mid] = n
        if n < min_samples:
            pace[mid] = 1.0
            continue
        vals_sorted = sorted(vals)
        med = _quantile(vals_sorted, 0.5)
        w = n / (n + shrink_k)
        factor = min(max(w * med + (1.0 - w) * 1.0, min_factor), max_factor)
        pace[mid] = round(factor, 3)
        notes.append(f"Thành viên {mid}: {n} mẫu, hệ số giờ công {pace[mid]:.2f}x (trung vị {med:.2f}x)")
    return pace, samples, notes


def calibrate_from_history(history: list, prior: Optional[dict] = None,
                           min_samples: int = 5, shrink_k: float = 10.0,
                           min_member_samples: int = 3) -> FullCalibration:
    """Hiệu chỉnh đồng thời hệ số Monte Carlo (theo độ phức tạp), tốc độ từng người và khuyến nghị đệm deadline."""
    cal = calibrate_spread(history, prior=prior, min_samples=min_samples, shrink_k=shrink_k)
    pace, m_samples, m_notes = calibrate_member_pace(history, min_samples=min_member_samples)
    late = lateness_report(history)
    return FullCalibration(
        spread=cal.spread,
        samples=cal.samples,
        member_pace=pace,
        member_samples=m_samples,
        lateness=late,
        notes=list(cal.notes) + m_notes,
    )


def calibrate_spread(history: list, prior: Optional[dict] = None, min_samples: int = 5, shrink_k: float = 10.0) -> Calibration:
    prior = prior or SPREAD
    ratios = {1: [], 2: [], 3: []}
    for rec in history:
        planned, actual = _get(rec, "planned_hours"), _get(rec, "actual_hours")
        c = min(max(int(_get(rec, "complexity", 2) or 2), 1), 3)
        if planned and planned > 0 and actual is not None and actual > 0:
            ratios[c].append(actual / planned)
    spread, samples, notes = {}, {}, []
    for c in (1, 2, 3):
        vals = sorted(ratios[c])
        n = len(vals)
        samples[c] = n
        if n < min_samples:
            spread[c] = tuple(prior[c])
            notes.append(f"Độ phức tạp {c}: chỉ {n} mẫu (< {min_samples}), giữ hệ số mặc định")
            continue
        est = fit_triangular(_quantile(vals, 0.05), _quantile(vals, 0.5), _quantile(vals, 0.95))
        w = n / (n + shrink_k)
        lo, mode, hi = (w * e + (1 - w) * p for e, p in zip(est, prior[c]))
        lo = max(lo, MIN_RATIO)
        hi = max(hi, lo + 0.05)
        mode = min(max(mode, lo), hi)
        spread[c] = (round(lo, 3), round(mode, 3), round(hi, 3))
        notes.append(f"Độ phức tạp {c}: {n} mẫu, trọng số lịch sử {w:.0%}: {tuple(prior[c])} -> {spread[c]}")
    return Calibration(spread=spread, samples=samples, notes=notes)


def lateness_report(history: list) -> dict:
    """{complexity: {n, late_rate, p90_late_hours, suggested_extra_buffer_days}} từ các bản ghi có lateness_hours."""
    by = {1: [], 2: [], 3: []}
    for rec in history:
        late = _get(rec, "lateness_hours")
        if late is not None:
            by[min(max(int(_get(rec, "complexity", 2) or 2), 1), 3)].append(late)
    out = {}
    for c, vals in by.items():
        if not vals:
            continue
        vals.sort()
        p90 = _quantile(vals, 0.9)
        out[c] = {"n": len(vals), "late_rate": sum(1 for v in vals if v > 0) / len(vals),
                  "p90_late_hours": max(p90, 0.0), "suggested_extra_buffer_days": math.ceil(max(p90, 0.0) / 24)}
    return out


def coverage(history: list, spread: dict, lo_q: float = 0.1, hi_q: float = 0.9, draws: int = 4000, seed: int = 0) -> float:
    """Tỉ lệ bản ghi có actual/planned nằm trong khoảng [p10, p90] của phân phối tam giác `spread` (kỳ vọng ~ 80%)."""
    rng = random.Random(seed)
    bounds = {}
    for c, (lo, mode, hi) in spread.items():
        xs = sorted(rng.triangular(lo, hi, mode) for _ in range(draws))
        bounds[c] = (xs[int(lo_q * (draws - 1))], xs[int(hi_q * (draws - 1))])
    inside = total = 0
    for rec in history:
        planned, actual = _get(rec, "planned_hours"), _get(rec, "actual_hours")
        if not planned or planned <= 0 or actual is None:
            continue
        c = min(max(int(_get(rec, "complexity", 2) or 2), 1), 3)
        total += 1
        inside += bounds[c][0] <= actual / planned <= bounds[c][1]
    return inside / total if total else 0.0


def history_from_rows(rows: list) -> list:
    """Dòng thô: {complexity, planned_hours, started_at, submitted_at, deadline_at, (member_id, role, event_id)}; bỏ dòng thiếu mốc."""
    out = []
    for r in rows:
        started, submitted = _get(r, "started_at"), _get(r, "submitted_at")
        if started is None or submitted is None:
            continue
        rec = {"complexity": _get(r, "complexity", 2), "planned_hours": _get(r, "planned_hours"),
               "actual_hours": (aware(submitted) - aware(started)).total_seconds() / 3600}
        deadline = _get(r, "deadline_at")
        if deadline is not None:
            rec["lateness_hours"] = (aware(submitted) - aware(deadline)).total_seconds() / 3600
        for opt_key in ("member_id", "role", "event_id"):
            val = _get(r, opt_key)
            if val is not None:
                rec[opt_key] = val
        out.append(rec)
    return out
