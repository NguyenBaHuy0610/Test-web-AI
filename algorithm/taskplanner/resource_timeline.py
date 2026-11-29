"""Timeline theo giờ rảnh của người làm (thuật toán 2, pha 2).

CPM chuẩn giả định ai cũng rảnh bất cứ lúc nào, nên chỉ cho mốc sớm nhất về mặt phụ thuộc. Ở đây ta xếp lịch
lại sau khi đã giao việc: mỗi người chỉ làm trong khung giờ rảnh hằng tuần của họ, và một người không làm hai việc
cùng một lúc. Task kết thúc khi (a) đủ thời lượng trôi qua VÀ (b) mọi người được giao đã làm xong phần giờ công
của mình trong những giờ rảnh còn trống.

Thuật toán: list scheduling theo độ ưu tiên (task có LS nhỏ nhất theo CPM, tức gấp nhất, được xếp trước):
  1. đặt trước các việc giờ cố định (live/on-site) vào lịch của người làm;
  2. lặp: chọn task đã sẵn sàng (mọi phụ thuộc đã xếp) có LS nhỏ nhất; với mỗi người được giao, rót giờ công
     vào các giờ rảnh còn trống kể từ lúc sẵn sàng; finish = max(sẵn sàng + thời lượng, lúc người làm xong).
Đơn vị: giờ tính từ plan_start (giống compute_timeline). Không đổi kế hoạch thật, chỉ tính lịch.
"""
from __future__ import annotations

import bisect
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Optional

from .availability import WEEKDAYS
from .models import EPS, aware, hours_between
from .timeline import Timeline, compute_timeline

HORIZON_DAYS = 400          # tìm giờ rảnh tối đa chừng này ngày; quá thì coi như người đó không đủ giờ


@dataclass
class ResourceTimeline:
    schedule: dict          # id -> {ready, start, finish, cpm_finish, delay, resource_bound, segments}
    total_hours: float      # tổng thời gian thực tế (tính cả giờ rảnh)
    cpm_total_hours: float  # tổng thời gian theo CPM (ai cũng rảnh)
    delay_hours: float      # total_hours - cpm_total_hours
    late: list              # id task trễ hạn nộp khi tính giờ rảnh
    hidden_late: list       # trong số đó: CPM báo KỊP nhưng thực tế trễ vì người làm không đủ giờ rảnh
    warnings: list = field(default_factory=list)


def _windows(schedule: Optional[dict], t0: datetime):
    """Các khoảng rảnh (a, b) theo thứ tự thời gian, bắt đầu từ t0."""
    if schedule is None:                                     # chưa khai báo lịch: rảnh liên tục
        yield t0, t0 + timedelta(days=HORIZON_DAYS)
        return
    day0 = t0.replace(hour=0, minute=0, second=0, microsecond=0)
    for i in range(HORIZON_DAYS):
        d = day0 + timedelta(days=i)
        for s, e in sorted(schedule.get(WEEKDAYS[d.weekday()], [])):
            a, b = max(d + timedelta(hours=s), t0), d + timedelta(hours=e)
            if b > a:
                yield a, b


def _subtract(a: datetime, b: datetime, used: list):
    """Phần của [a, b) chưa bị chiếm bởi các đoạn trong used (đã sắp theo thời gian, không chồng nhau)."""
    cur = a
    for x, y in used:
        if y <= cur:
            continue
        if x >= b:
            break
        if x > cur:
            yield cur, x
        cur = max(cur, y)
    if cur < b:
        yield cur, b


def _allocate(schedule: Optional[dict], used: list, t0: datetime, hours: float):
    """Rót `hours` giờ công vào các giờ rảnh còn trống kể từ t0. Trả về (đoạn đã dùng) hoặc None nếu không đủ."""
    if hours <= EPS:
        return []
    remaining, segs = hours, []
    for a, b in _windows(schedule, t0):
        for fa, fb in _subtract(a, b, used):
            take = min(remaining, (fb - fa).total_seconds() / 3600)
            segs.append((fa, fa + timedelta(hours=take)))
            remaining -= take
            if remaining <= EPS:
                return segs
    return None


def compute_resource_timeline(tasks: list, members: list, plan_start: datetime,
                              cpm: Optional[Timeline] = None) -> ResourceTimeline:
    plan_start = aware(plan_start)
    cpm = cpm or compute_timeline(tasks, plan_start)
    by = {t.id: t for t in tasks}
    mem = {m.id: m for m in members}
    used = defaultdict(list)                                 # người -> các đoạn giờ đã chiếm (sắp theo thời gian)
    sched, warnings = {}, []

    def at(h: float) -> datetime:
        return plan_start + timedelta(hours=h)

    def record(i: str, ready: float, start: float, finish: float, segments: Optional[dict] = None) -> None:
        cf = cpm.schedule[i]["EF"]
        dur = 0.0 if by[i].type == "milestone" else by[i].duration
        sched[i] = {"ready": ready, "start": start, "finish": finish, "cpm_finish": cf,
                    "delay": finish - cf, "resource_bound": finish > ready + dur + EPS,
                    "segments": segments or {}}              # người -> các đoạn giờ làm thật sự (vẽ Gantt theo người)

    # 1) Việc giờ cố định: ghim vào lịch trước, người làm bị chiếm đúng khung giờ đó
    for t in tasks:
        if t.is_live and t.on_air is not None and t.type != "milestone":
            a = aware(t.on_air)
            s = hours_between(plan_start, a)
            record(t.id, s, s, s + t.duration, {p: [(a, a + timedelta(hours=t.duration))] for p in t.people})
            for p in t.people:
                bisect.insort(used[p], (a, a + timedelta(hours=t.duration)))

    # 2) List scheduling cho phần còn lại
    pending = [t for t in tasks if t.id not in sched]
    while pending:
        ready_list = [t for t in pending
                      if all(d in sched for d in t.depends_on if d in by and d != t.id)]
        if not ready_list:                                   # có vòng phụ thuộc: replan đã chặn trước đó
            break
        t = min(ready_list, key=lambda x: (cpm.schedule[x.id]["LS"], x.id))
        pending.remove(t)
        ready = max((sched[d]["finish"] for d in t.depends_on if d in sched and d != t.id), default=0.0)
        if t.fixed_hour is not None and t.fixed_hour >= ready:
            ready = t.fixed_hour
        dur = 0.0 if t.type == "milestone" else t.duration
        finish, picks = ready + dur, []
        for p in ([] if t.type == "milestone" else t.people):
            m = mem.get(p)
            segs = _allocate(m.schedule if m else None, used[p], at(ready), t.work_hours)
            if segs is None:
                warnings.append(f"{t.id}: {p} không đủ giờ rảnh trong {HORIZON_DAYS} ngày để làm {t.work_hours:g}h")
                continue
            picks.append((p, segs))
            if segs:
                finish = max(finish, hours_between(plan_start, segs[-1][1]))
        for p, segs in picks:
            for seg in segs:
                bisect.insort(used[p], seg)
        starts = [hours_between(plan_start, segs[0][0]) for _, segs in picks if segs]
        record(t.id, ready, min(starts) if starts else ready, finish, {p: segs for p, segs in picks})

    # 3) Kiểm tra trễ hạn / chuẩn bị chưa xong khi sự kiện bắt đầu
    late, hidden = [], []
    for t in tasks:
        if t.id not in sched:
            continue
        s = sched[t.id]
        if t.deadline is not None and t.type == "task" and not t.is_live:
            dl = hours_between(plan_start, t.deadline)
            if s["finish"] > dl + EPS:
                late.append(t.id)
                if s["cpm_finish"] <= dl + EPS:
                    hidden.append(t.id)
                    warnings.append(f"Trễ hạn {t.id} dù CPM báo kịp: người làm không đủ giờ rảnh, "
                                    f"xong lúc {s['finish']:g}h, hạn nộp lúc {dl:g}h")
                else:
                    warnings.append(f"Trễ hạn {t.id}: xong lúc {s['finish']:g}h, hạn nộp lúc {dl:g}h")
        if t.is_live:
            for d in t.depends_on:
                if d in sched and sched[d]["finish"] > s["start"] + EPS:
                    warnings.append(f"Không kịp {t.id}: việc chuẩn bị {d} xong lúc {sched[d]['finish']:g}h, "
                                    f"sự kiện bắt đầu lúc {s['start']:g}h")
    total = max((s["finish"] for s in sched.values()), default=0.0)
    return ResourceTimeline(schedule=sched, total_hours=total, cpm_total_hours=cpm.total_hours,
                            delay_hours=total - cpm.total_hours, late=sorted(late), hidden_late=sorted(hidden),
                            warnings=warnings)
