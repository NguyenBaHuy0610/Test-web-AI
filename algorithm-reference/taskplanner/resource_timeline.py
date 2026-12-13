"""Timeline theo giờ rảnh của người làm (thuật toán 2, pha 2).

CPM chuẩn giả định ai cũng rảnh bất cứ lúc nào, nên chỉ cho mốc sớm nhất về mặt phụ thuộc. Ở đây ta xếp lịch
lại sau khi đã giao việc: mỗi người chỉ làm trong khung giờ rảnh hằng tuần của họ (trừ ngày nghỉ/bận đột xuất),
tôn trọng giới hạn giờ/task theo ngày/tuần, không làm hai việc cùng lúc hoặc quá sát (< min_gap_hours), và tùy
chọn rải lịch để tránh dồn vào một thời điểm.
Đơn vị: giờ tính từ plan_start (giống compute_timeline). Không đổi kế hoạch thật, chỉ tính lịch.
"""
from __future__ import annotations

import bisect
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Optional

from .availability import (
    DEFAULT_HORIZON_DAYS,
    allocate_hours,
    allocate_hours_spread,
    member_blocked_intervals,
)
from .models import EPS, aware, hours_between
from .timeline import Timeline, compute_timeline

HORIZON_DAYS = DEFAULT_HORIZON_DAYS


@dataclass
class ResourceTimeline:
    schedule: dict          # id -> {ready, start, finish, cpm_finish, delay, resource_bound, segments}
    total_hours: float      # tổng thời gian thực tế (tính cả giờ rảnh)
    cpm_total_hours: float  # tổng thời gian theo CPM (ai cũng rảnh)
    delay_hours: float      # total_hours - cpm_total_hours
    late: list              # id task trễ hạn nộp khi tính giờ rảnh
    hidden_late: list       # trong số đó: CPM báo KỊP nhưng thực tế trễ vì người làm không đủ giờ rảnh
    warnings: list = field(default_factory=list)


def _allocate(schedule: Optional[dict], used: list, t0: datetime, hours: float,
              min_gap_hours: float = 0.0, preferred_gap_hours: float = 24.0,
              spread_tasks: bool = False, end_limit: Optional[datetime] = None, *,
              blocked_windows: Optional[list] = None,
              max_hours_per_day: Optional[float] = None,
              max_tasks_per_day: Optional[int] = None,
              max_hours_per_week: Optional[float] = None,
              task_segments: Optional[list] = None):
    """Rót `hours` giờ công vào các giờ rảnh còn trống kể từ t0 (tùy chọn giãn cách / rải lịch & trần ngày-tuần)."""
    cap_kw = dict(
        blocked_windows=blocked_windows,
        max_hours_per_day=max_hours_per_day,
        max_tasks_per_day=max_tasks_per_day,
        max_hours_per_week=max_hours_per_week,
        task_segments=task_segments,
    )
    if spread_tasks:
        return allocate_hours_spread(
            schedule, used, t0, hours,
            min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
            end_limit=end_limit, horizon_days=HORIZON_DAYS, **cap_kw,
        )
    return allocate_hours(
        schedule, used, t0, hours,
        min_gap_hours=min_gap_hours, end_limit=end_limit, horizon_days=HORIZON_DAYS, **cap_kw,
    )


def compute_resource_timeline(tasks: list, members: list, plan_start: datetime,
                              cpm: Optional[Timeline] = None, *,
                              min_gap_hours: float = 0.0,
                              preferred_gap_hours: float = 24.0,
                              spread_tasks: bool = False,
                              event_starts: Optional[dict] = None,
                              event_ends: Optional[dict] = None,
                              existing_tasks: Optional[list] = None,
                              pace_factors: Optional[dict] = None) -> ResourceTimeline:
    plan_start = aware(plan_start)
    cpm = cpm or compute_timeline(tasks, plan_start, event_starts=event_starts, event_ends=event_ends)
    by = {t.id: t for t in tasks}
    mem = {m.id: m for m in members}
    used = defaultdict(list)                                 # người -> các đoạn giờ đã chiếm (sắp theo thời gian)
    task_segs = defaultdict(list)                            # người -> các nhóm đoạn theo từng task
    blocked = {m.id: member_blocked_intervals(m) for m in members}
    sched, warnings = {}, []

    ev_offsets = {}
    if event_starts:
        for ev_id, ev_dt in event_starts.items():
            if ev_dt is not None:
                ev_offsets[ev_id] = max(0.0, hours_between(plan_start, ev_dt))

    def at(h: float) -> datetime:
        return plan_start + timedelta(hours=h)

    def _work_for(t, pid: str) -> float:
        if t.is_live:
            return t.duration
        if pace_factors and pid in pace_factors:
            return t.work_hours * pace_factors[pid]
        return t.work_hours

    # Khóa sẵn các đoạn giờ của sự kiện đang chạy trước đó (nếu lập lịch nối tiếp)
    for et in (existing_tasks or []):
        if et.type == "milestone":
            continue
        ev_start = aware(event_starts[et.event_id]) if (event_starts and et.event_id in event_starts) else plan_start
        for p in et.people:
            m = mem.get(p)
            if et.is_live:
                a = aware(et.on_air) if et.on_air is not None else \
                    ev_start + timedelta(hours=et.fixed_hour or 0.0)
                seg = (a, a + timedelta(hours=et.duration))
                bisect.insort(used[p], seg)
                task_segs[p].append([seg])
            else:
                segs = allocate_hours(
                    m.schedule if m else None, used[p], ev_start, _work_for(et, p),
                    min_gap_hours=0.0, horizon_days=HORIZON_DAYS,
                    blocked_windows=blocked.get(p),
                    max_hours_per_day=m.max_hours_per_day if m else None,
                    max_tasks_per_day=m.max_tasks_per_day if m else None,
                    max_hours_per_week=m.max_hours_per_week if m else None,
                    task_segments=task_segs[p],
                )
                if segs:
                    for seg in segs:
                        bisect.insort(used[p], seg)
                    task_segs[p].append(list(segs))

    def record(i: str, ready: float, start: float, finish: float, segments: Optional[dict] = None) -> None:
        cf = cpm.schedule[i]["EF"]
        dur = 0.0 if by[i].type == "milestone" else by[i].duration
        sched[i] = {"ready": ready, "start": start, "finish": finish, "cpm_finish": cf,
                    "delay": finish - cf, "resource_bound": finish > ready + dur + EPS,
                    "segments": segments or {}, "event_id": by[i].event_id}

    # 1) Việc giờ cố định: ghim vào lịch trước, người làm bị chiếm đúng khung giờ đó
    for t in tasks:
        if t.is_live and t.type != "milestone":
            # Thiếu on_air: neo đầu sự kiện + fixed_hour, ghim như live có on_air
            # để chồng giờ cùng người bị phát hiện thay vì xếp nối tiếp lặng lẽ.
            ev_start = aware(event_starts[t.event_id]) if (event_starts and t.event_id in event_starts) else plan_start
            a = aware(t.on_air) if t.on_air is not None else \
                ev_start + timedelta(hours=t.fixed_hour or 0.0)
            b = a + timedelta(hours=t.duration)
            s = hours_between(plan_start, a)
            record(t.id, s, s, s + t.duration, {p: [(a, b)] for p in t.people})
            for p in t.people:
                if any(x < b and a < y for x, y in blocked.get(p, [])):
                    warnings.append(f"{t.id}: {p} có lịch nghỉ/bận đột xuất trùng khung giờ sự kiện")
                bisect.insort(used[p], (a, b))
                task_segs[p].append([(a, b)])

    # 2) List scheduling cho phần còn lại
    pending = [t for t in tasks if t.id not in sched]
    while pending:
        ready_list = [t for t in pending
                      if all(d in sched for d in t.depends_on if d in by and d != t.id)]
        if not ready_list:
            break
        t = min(ready_list, key=lambda x: (cpm.schedule[x.id]["LS"], x.id))
        pending.remove(t)
        ready = max((sched[d]["finish"] for d in t.depends_on if d in sched and d != t.id), default=0.0)
        if t.event_id in ev_offsets:
            ready = max(ready, ev_offsets[t.event_id])
        if t.fixed_hour is not None:
            fixed_h = t.fixed_hour + ev_offsets.get(t.event_id, 0.0)
            if fixed_h >= ready:
                ready = fixed_h
        dur = 0.0 if t.type == "milestone" else t.duration
        finish, picks = ready + dur, []

        safe_end_dt = None
        if spread_tasks:
            lf_h = cpm.schedule[t.id]["LF"]
            if t.deadline is not None:
                lf_h = min(lf_h, hours_between(plan_start, t.deadline))
            if lf_h > ready + dur - EPS:
                safe_end_dt = at(lf_h)

        for p in ([] if t.type == "milestone" else t.people):
            m = mem.get(p)
            sched_dict = m.schedule if m else None
            work_h = _work_for(t, p)
            cap_kw = dict(
                blocked_windows=blocked.get(p),
                max_hours_per_day=m.max_hours_per_day if m else None,
                max_tasks_per_day=m.max_tasks_per_day if m else None,
                max_hours_per_week=m.max_hours_per_week if m else None,
                task_segments=task_segs[p],
            )
            segs = _allocate(
                sched_dict, used[p], at(ready), work_h,
                min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
                spread_tasks=spread_tasks, end_limit=safe_end_dt, **cap_kw,
            )
            if segs is None and safe_end_dt is not None:
                segs = _allocate(
                    sched_dict, used[p], at(ready), work_h,
                    min_gap_hours=min_gap_hours, spread_tasks=False, end_limit=None, **cap_kw,
                )
            if segs is None and min_gap_hours > EPS:
                segs = _allocate(
                    sched_dict, used[p], at(ready), work_h,
                    min_gap_hours=0.0, spread_tasks=False, end_limit=None, **cap_kw,
                )
            if segs is None and (cap_kw["max_hours_per_day"] is not None or cap_kw["max_tasks_per_day"] is not None or cap_kw["max_hours_per_week"] is not None):
                # Fallback đo thời điểm xong nếu bị vượt giới hạn ngày/tuần (cảnh báo sẽ bắt ở conflicts)
                segs = _allocate(
                    sched_dict, used[p], at(ready), work_h,
                    min_gap_hours=0.0, spread_tasks=False, end_limit=None,
                    blocked_windows=blocked.get(p),
                )
            if segs is None:
                warnings.append(f"{t.id}: {p} không đủ giờ rảnh trong {HORIZON_DAYS} ngày để làm {work_h:g}h")
                continue
            picks.append((p, segs))
            if segs:
                finish = max(finish, hours_between(plan_start, segs[-1][1]))
        for p, segs in picks:
            for seg in segs:
                bisect.insort(used[p], seg)
            if segs:
                task_segs[p].append(list(segs))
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
