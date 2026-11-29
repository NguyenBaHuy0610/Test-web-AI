"""Mô phỏng Monte Carlo: xác suất kế hoạch kịp hạn khi thời lượng task không chắc chắn (thuật toán 2, pha 3).

CPM cho MỘT con số ("xong lúc 171h") như thể mọi ước lượng đều đúng. Thực tế thời lượng dao động, và việc trễ
hiếm khi đối xứng: làm nhanh hơn dự kiến ít, làm chậm hơn nhiều. Ở đây mỗi task có thời lượng ngẫu nhiên theo phân
phối tam giác (thấp, phổ biến nhất, cao) = duration * hệ số theo độ phức tạp; chạy lại CPM nhiều lần để ước lượng:
  - xác suất cả kế hoạch kịp mọi hạn nộp và việc chuẩn bị xong trước sự kiện;
  - phân vị p50/p80/p95 của thời điểm hoàn thành;
  - với từng task: xác suất kịp hạn, và chỉ số găng (tỉ lệ số lần chạy task nằm trên chuỗi gây trễ, hoặc chuỗi quyết
    định ngày xong nếu lần đó không có task trễ).
Lưu ý: khi đích của kế hoạch là việc live cố định, tổng thời gian hoàn thành không dao động (p50 = p80 = p95);
chỉ số có ý nghĩa lúc đó là xác suất kịp hạn.
Việc live (giờ cố định) không đổi thời lượng; nếu việc chuẩn bị xong muộn hơn lúc live bắt đầu thì tính là hỏng.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field
from datetime import datetime
from typing import Optional

from .dependency import topo_layers
from .models import EPS, hours_between
from .timeline import compute_timeline

# GIẢ ĐỊNH TẠM (cần hiệu chỉnh từ lịch sử task): (thấp, phổ biến nhất, cao) nhân với duration, theo độ phức tạp.
SPREAD = {1: (0.9, 1.0, 1.3), 2: (0.85, 1.0, 1.6), 3: (0.8, 1.0, 2.0)}


@dataclass
class SimulationResult:
    runs: int
    p_on_time: float            # xác suất mọi ràng buộc đều đạt
    p50: float                  # phân vị tổng thời gian hoàn thành (giờ từ plan_start)
    p80: float
    p95: float
    cpm_hours: float            # tổng thời gian khi mọi ước lượng đúng (so sánh)
    histogram: list             # [(từ, đến, số lần)]
    tasks: dict                 # id -> {p_on_time, p50, p90, criticality}
    risky: list = field(default_factory=list)   # [(id, p_on_time, criticality)] task dễ trễ nhất trước


def _pct(sorted_vals: list, q: float) -> float:
    return sorted_vals[int(q * (len(sorted_vals) - 1))]


def simulate_completion(tasks: list, plan_start: Optional[datetime] = None, runs: int = 1000,
                        seed: Optional[int] = None, spread: Optional[dict] = None, bins: int = 10) -> SimulationResult:
    spread = spread or SPREAD
    rng = random.Random(seed)
    by = {t.id: t for t in tasks}
    order = [i for layer in topo_layers(tasks) for i in layer]
    deps = {i: [d for d in by[i].depends_on if d in by and d != i] for i in order}
    live_at, dl = {}, {}
    if plan_start is not None:
        for t in tasks:
            if t.is_live and t.on_air is not None:
                live_at[t.id] = hours_between(plan_start, t.on_air)
            elif t.deadline is not None and t.type == "task":
                dl[t.id] = hours_between(plan_start, t.deadline)

    finish_all = {i: [] for i in order}
    ok_count = {i: 0 for i in order}
    crit_count = {i: 0 for i in order}
    totals, project_ok = [], 0

    for _ in range(runs):
        EF, pred, over, ok_run = {}, {}, {}, True
        for i in order:
            t = by[i]
            best = max(deps[i], key=lambda d: EF[d], default=None)
            es = EF[best] if best is not None else 0.0
            ok = True
            if t.type == "milestone":
                dur = 0.0
            elif i in live_at:
                dur = t.duration                              # giờ cố định: không dao động
                if es > live_at[i] + EPS:                     # chuẩn bị chưa xong mà sự kiện đã bắt đầu
                    ok = False
                    over[i] = es - live_at[i]
                    pred[i] = best
                else:
                    pred[i] = None
                es = live_at[i]
            else:
                lo, mode, hi = spread[min(max(t.complexity, 1), 3)]
                d0 = t.duration
                dur = rng.triangular(lo * d0, hi * d0, mode * d0)
                pred[i] = best
            if i in dl and es + dur > dl[i] + EPS:
                ok = False
                over[i] = es + dur - dl[i]
            EF[i] = es + dur
            finish_all[i].append(EF[i])
            if ok:
                ok_count[i] += 1
            else:
                ok_run = False
        totals.append(max(EF.values(), default=0.0))
        # Chuỗi "găng" của lần chạy: nếu có task trễ thì chuỗi dẫn tới task trễ nhiều nhất (nguyên nhân gây trễ);
        # nếu không thì chuỗi quyết định ngày xong. (Đích là việc live cố định thì ngày xong không đổi nên không dùng.)
        if over:
            end = max(over, key=lambda k: (over[k], k))
        else:
            end = max(EF, key=lambda k: (EF[k], k)) if EF else None
        while end is not None:
            crit_count[end] += 1
            end = pred.get(end)
        if ok_run:
            project_ok += 1

    totals_sorted = sorted(totals)
    lo_v, hi_v = totals_sorted[0], totals_sorted[-1]
    width = (hi_v - lo_v) / bins or 1.0
    hist = [[lo_v + k * width, lo_v + (k + 1) * width, 0] for k in range(bins)]
    for v in totals:
        hist[min(int((v - lo_v) / width), bins - 1)][2] += 1

    per_task = {}
    for i in order:
        fs = sorted(finish_all[i])
        per_task[i] = {"p_on_time": ok_count[i] / runs, "p50": _pct(fs, 0.5), "p90": _pct(fs, 0.9),
                       "criticality": crit_count[i] / runs}
    risky = sorted(((i, v["p_on_time"], v["criticality"]) for i, v in per_task.items() if v["p_on_time"] < 0.9),
                   key=lambda x: (x[1], -x[2], x[0]))
    cpm_hours = compute_timeline(tasks, plan_start).total_hours
    return SimulationResult(runs=runs, p_on_time=project_ok / runs, p50=_pct(totals_sorted, 0.5),
                            p80=_pct(totals_sorted, 0.8), p95=_pct(totals_sorted, 0.95), cpm_hours=cpm_hours,
                            histogram=[tuple(h) for h in hist], tasks=per_task, risky=risky)
