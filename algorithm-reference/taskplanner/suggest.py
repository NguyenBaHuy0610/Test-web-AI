"""Gợi ý cách sửa khi kế hoạch trễ hạn (thuật toán 2, pha 4).

Các pha trước chỉ BÁO lỗi ("T3 trễ 20 giờ"). Ở đây thuật toán thử từng cách sửa trên BẢN SAO của kế hoạch, chạy lại
timeline theo giờ rảnh (resource_timeline) và chỉ đề xuất cách thực sự cải thiện, kèm hệ quả:
  SWAP_PERSON  đổi người làm sang người khác phù hợp rảnh hơn          (rẻ nhất: không đổi lịch hay phạm vi)
  ADD_HELPER   chia đôi giờ công cho thêm một người                     (tốn thêm một người)
  SHIFT_ON_AIR dời on-air muộn hơn để hạn nộp dãn ra, trong giới hạn không làm task con/sự kiện bị trễ theo
  RELAX_DEP    bỏ chờ một task cha đang chặn (cần người xác nhận, có thể ảnh hưởng chất lượng)
Mỗi gợi ý ghi rõ: có giải quyết hết trễ của task không, có làm task khác trễ thêm không, và sớm hơn bao nhiêu giờ.
Xếp hạng: giải quyết hết > ít làm hỏng task khác > rẻ (thứ tự trên) > tiết kiệm nhiều giờ.
"""
from __future__ import annotations

import copy
import math
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Optional

from collections import defaultdict
from .assignment import _allowed_roles_for_items, _member_ok, _normalize_pinned_roles, _role_ok
from .deadlines import apply_deadlines, buffer_days
from .models import EPS, aware, hours_between
from .resource_timeline import compute_resource_timeline
from .timeline import compute_timeline

COST = {"SWAP_PERSON": 0, "ADD_HELPER": 1, "FREE_UP_PERSON": 1, "SHIFT_ON_AIR": 2, "RELAX_DEP": 3}


@dataclass
class Suggestion:
    task_id: str
    kind: str
    message: str
    resolves: bool              # task hết trễ sau khi áp dụng
    new_late: list              # task khác bị trễ THÊM nếu áp dụng
    gain_hours: float           # task sớm hơn bao nhiêu giờ so với hiện tại
    detail: dict = field(default_factory=dict)


def _evaluate(tasks: list, members: list, plan_start: datetime, *,
              min_gap_hours: float = 0.0, preferred_gap_hours: float = 24.0,
              spread_tasks: bool = False, event_starts: Optional[dict] = None,
              event_ends: Optional[dict] = None,
              pace_factors: Optional[dict] = None):
    """Chạy timeline theo giờ rảnh; trả về (rt, {task_id: số giờ trễ}). Trễ = quá hạn nộp, hoặc xong sau lúc việc live cần."""
    rt = compute_resource_timeline(
        tasks, members, plan_start,
        compute_timeline(tasks, plan_start, event_starts=event_starts, event_ends=event_ends),
        min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
        spread_tasks=spread_tasks, event_starts=event_starts, event_ends=event_ends, pace_factors=pace_factors,
    )
    over = {}
    for t in tasks:
        s = rt.schedule.get(t.id)
        if s is None:
            continue
        if t.deadline is not None and t.type == "task" and not t.is_live:
            o = s["finish"] - hours_between(plan_start, t.deadline)
            if o > EPS:
                over[t.id] = max(over.get(t.id, 0.0), o)
        if t.is_live:
            for d in t.depends_on:
                if d in rt.schedule:
                    o = rt.schedule[d]["finish"] - s["start"]
                    if o > EPS:
                        over[d] = max(over.get(d, 0.0), o)
    return rt, over


def _variant(tasks: list, tid: str, modify):
    new = [copy.deepcopy(t) if t.id == tid else t for t in tasks]
    t = next(x for x in new if x.id == tid)
    modify(t)
    return new, t


def _set_person(t, idx: int, member_id: str) -> None:
    if t.assigned and idx < len(t.assigned):
        t.reassign(idx, member_id, None)
    else:
        t.assignee, t.backup = member_id, None


def suggest_fixes(tasks: list, members: list, plan_start: datetime, event_end: Optional[datetime] = None,
                  deadline_mode: str = "fixed_days", max_per_task: int = 3, max_shift_days: int = 14, *,
                  single_role_per_event: Optional[bool] = None,
                  min_gap_hours: float = 0.0,
                  preferred_gap_hours: float = 24.0,
                  spread_tasks: bool = False,
                  event_starts: Optional[dict] = None,
                  event_ends: Optional[dict] = None,
                  event_member_roles: Optional[dict] = None,
                  pace_factors: Optional[dict] = None) -> list:
    plan_start = aware(plan_start)
    multi_event = len({t.event_id for t in tasks}) > 1
    if single_role_per_event is None:
        single_role_per_event = bool(any(t.event_id for t in tasks) or event_member_roles)
    pinned = _normalize_pinned_roles(event_member_roles)
    by = {t.id: t for t in tasks}
    mem = {m.id: m for m in members}
    base_rt, base_over = _evaluate(
        tasks, members, plan_start,
        min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
        spread_tasks=spread_tasks, event_starts=event_starts, event_ends=event_ends, pace_factors=pace_factors,
    )
    count = {m.id: sum(1 for x in tasks if m.id in x.people) for m in members}
    member_items = defaultdict(list)
    member_event_items = defaultdict(list)
    for x in tasks:
        people = x.assigned if x.assigned else ([x.assignee] if x.assignee else [])
        for k, p in enumerate(people):
            if p:
                member_items[p].append((x, k))
                member_event_items[(p, x.event_id)].append((x, k))
    out = []

    def _role_event_ok(m, task_obj, slot_idx: int) -> bool:
        if not single_role_per_event:
            return _role_ok(m, task_obj.slots[slot_idx] if slot_idx < len(task_obj.slots) else [])
        items = member_event_items.get((m.id, task_obj.event_id), []) + [(task_obj, slot_idx)]
        return bool(_allowed_roles_for_items(m, items, pinned.get((m.id, task_obj.event_id))))

    def _member_feasible(m, extra_task, slot_idx: int) -> bool:
        return _member_ok(
            m, member_items[m.id] + [(extra_task, slot_idx)], plan_start,
            single_role_per_event=single_role_per_event,
            min_gap_hours=min_gap_hours,
            preferred_gap_hours=preferred_gap_hours,
            spread_tasks=spread_tasks,
            multi_event=multi_event,
            pinned_roles=pinned,
            event_starts=event_starts,
            pace_factors=pace_factors,
        )

    for tid in sorted(base_over):
        t = by[tid]
        if t.is_live or t.type == "milestone":
            continue
        cands = []

        def consider(kind: str, message: str, modify, detail: dict, target_tid: Optional[str] = None) -> None:
            new_tasks, _ = _variant(tasks, target_tid or tid, modify)
            _, over = _evaluate(
                new_tasks, members, plan_start,
                min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
                spread_tasks=spread_tasks, event_starts=event_starts, event_ends=event_ends, pace_factors=pace_factors,
            )
            gain = base_over[tid] - over.get(tid, 0.0)
            if gain <= EPS:
                return
            resolves = over.get(tid, 0.0) <= EPS
            new_late = sorted(i for i in over if i != tid and over[i] > EPS and base_over.get(i, 0.0) <= EPS)
            cands.append(Suggestion(tid, kind, message.format(gain=gain), resolves, new_late, gain, detail))

        slots = t.slots
        # 1) Đổi người làm
        for j, p in enumerate(list(t.assigned) if t.assigned else [t.assignee]):
            if p is None or t.locked:
                continue
            for m in members:
                if m.id in t.people or j >= len(slots) and t.assigned or not _role_ok(m, slots[j] if j < len(slots) else []):
                    continue
                if not _role_event_ok(m, t, j):
                    continue
                if m.quota is not None and count[m.id] + 1 > m.quota:
                    continue
                if m.max_hours_per_day is not None or m.max_tasks_per_day is not None or m.max_hours_per_week is not None or getattr(m, "blackout_dates", None) or getattr(m, "unavailable_windows", None):
                    if not _member_feasible(m, t, j):
                        continue
                consider("SWAP_PERSON", f"Đổi người làm {tid} từ {p} sang {m.id}: xong sớm hơn {{gain:.1f}} giờ",
                         lambda x, j=j, mid=m.id: _set_person(x, j, mid), {"from": p, "to": m.id})

        # 2) Chia đôi giờ công cho thêm một người (chỉ khi task đang một người làm)
        if len(t.people) == 1 and not t.locked:
            half = max(1, math.ceil(t.work_hours / 2))
            for m in members:
                if m.id in t.people or not _role_ok(m, slots[0] if slots else []):
                    continue
                if not _role_event_ok(m, t, 0):
                    continue
                if m.quota is not None and count[m.id] + 1 > m.quota:
                    continue

                def add(x, mid=m.id, half=half):
                    if not x.assigned:
                        x.assigned, x.backups = [x.assignee], [x.backup]
                    x.assigned = list(x.assigned) + [mid]
                    x.backups = list(x.backups) + [None]
                    x.effort = half
                consider("ADD_HELPER", f"Chia đôi giờ công {tid} (mỗi người {half}h) cho {t.people[0]} và {m.id}: "
                         f"xong sớm hơn {{gain:.1f}} giờ", add, {"helper": m.id, "effort_each": half})

        # 2b) Gỡ bớt task khác (cùng hoặc khác sự kiện) đang chiếm lịch của người làm task trễ để giải phóng giờ cho họ
        for p in t.people:
            if p not in mem:
                continue
            for other_t, other_k in sorted(member_items[p], key=lambda y: (y[0].id, y[1])):
                if other_t.id == tid or other_t.locked or other_t.is_live or other_t.type == "milestone":
                    continue
                other_slots = other_t.slots
                req = other_slots[other_k] if other_k < len(other_slots) else []
                for m in members:
                    if m.id == p or m.id in other_t.people or not _role_ok(m, req):
                        continue
                    if not _role_event_ok(m, other_t, other_k):
                        continue
                    if m.quota is not None and count[m.id] + 1 > m.quota:
                        continue
                    if not _member_feasible(m, other_t, other_k):
                        continue
                    ev_note = f" (ở sự kiện {other_t.event_id})" if other_t.event_id and other_t.event_id != t.event_id else ""
                    consider(
                        "FREE_UP_PERSON",
                        f"Chuyển {other_t.id}{ev_note} từ {p} sang {m.id} để {p} rảnh làm {tid}: xong sớm hơn {{gain:.1f}} giờ",
                        lambda x, k=other_k, mid=m.id: _set_person(x, k, mid),
                        {"moved_task": other_t.id, "from": p, "to": m.id, "from_event": other_t.event_id},
                        target_tid=other_t.id,
                    )

        # 3) Dời on-air muộn hơn, trong giới hạn không làm task con hoặc sự kiện bị trễ theo
        if t.on_air is not None and t.type == "task":
            ev_end = (event_ends or {}).get(t.event_id, event_end)
            limit = aware(ev_end) if ev_end is not None else None
            for c in tasks:
                if tid in c.depends_on and c.on_air is not None and not c.is_live:
                    need = aware(c.on_air) - timedelta(days=buffer_days(c)) - timedelta(hours=c.duration)
                    limit = need if limit is None else min(limit, need)
            for k in range(1, max_shift_days + 1):
                new_on_air = aware(t.on_air) + timedelta(days=k)
                if limit is not None and new_on_air > limit + timedelta(seconds=1):
                    break

                def shift(x, k=k):
                    x.on_air = aware(x.on_air) + timedelta(days=k)
                    x.deadline = x.feedback_due = None
                    apply_deadlines([x], plan_start, deadline_mode)
                before = len(cands)
                consider("SHIFT_ON_AIR", f"Dời on-air của {tid} muộn thêm {k} ngày (sang {new_on_air:%H:%M %d/%m}): "
                         f"hạn nộp dãn ra, giảm trễ {{gain:.1f}} giờ", shift,
                         {"days": k, "new_on_air": new_on_air})
                if len(cands) > before and cands[-1].resolves:
                    break                                           # ngày dời nhỏ nhất đã đủ thì dừng
            shifts = [c for c in cands if c.kind == "SHIFT_ON_AIR"]
            keep = [c for c in shifts if c.resolves][:1] or shifts[-1:]   # chỉ giữ: số ngày dời nhỏ nhất đủ, hoặc dời được nhiều nhất
            cands = [c for c in cands if c.kind != "SHIFT_ON_AIR"] + keep

        # 4) Bỏ chờ task cha đang chặn (cần xác nhận)
        rec = base_rt.schedule[tid]
        for d in t.depends_on:
            if d in base_rt.schedule and abs(base_rt.schedule[d]["finish"] - rec["ready"]) < 1e-6 and rec["ready"] > 0:
                consider("RELAX_DEP", f"Cho {tid} bắt đầu song song với {d} (không đợi {d} xong), cần bạn xác nhận "
                         f"vì có thể ảnh hưởng chất lượng: xong sớm hơn {{gain:.1f}} giờ",
                         lambda x, d=d: x.depends_on.remove(d), {"drop_dependency": d})

        cands.sort(key=lambda s: (not s.resolves, len(s.new_late), COST[s.kind], -s.gain_hours, s.message))
        out += cands[:max_per_task]
    return out
