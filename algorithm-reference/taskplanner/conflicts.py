"""Trùng giờ & xung đột lịch đa sự kiện:
1. find_time_conflicts / resolve_with_backup: kiểm tra trùng khung ES/EF trên CPM và chuyển sang Backup.
2. find_schedule_conflicts: kiểm tra xung đột thực tế trên ResourceTimeline (chồng giờ, quá sát < min_gap_hours)
   và kiểm tra vi phạm quy tắc 1 role/sự kiện.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta
from typing import Optional

from .assignment import _allowed_roles_for_items, _backup_ok, _normalize_pinned_roles
from .availability import member_blocked_intervals, usage_stats
from .models import EPS, VN_TZ, aware


def _conflicts(tasks: list, timeline) -> list:
    g = defaultdict(list)
    for t in tasks:
        if t.is_live or t.type != "task" or t.id not in timeline.schedule:
            continue
        s = timeline.schedule[t.id]
        for person in t.people:
            g[(person, round(s["ES"], 6), round(s["EF"], 6))].append(t)
    out = []
    for (person, es, ef), ts in g.items():
        if len(ts) > 1 and sum(t.work_hours for t in ts) > (ef - es) + EPS:
            out.append((person, sorted(ts, key=lambda t: t.id)))
    return sorted(out, key=lambda x: (x[1][0].id, x[0]))


def find_time_conflicts(tasks: list, timeline) -> list:
    return [grp for _, grp in _conflicts(tasks, timeline)]


def _loads(tasks: list, start: Optional[datetime] = None,
           event_starts: Optional[dict] = None) -> tuple:
    """Số lần được giao, giờ công, khung giờ cố định và danh sách task theo (người, sự kiện)."""
    count, hours, busy = defaultdict(int), defaultdict(float), defaultdict(list)
    member_event_items = defaultdict(list)
    for t in tasks:
        people = t.assigned if t.assigned else ([t.assignee] if t.assignee else [])
        for j, p in enumerate(people):
            if not p:
                continue
            count[p] += 1
            member_event_items[(p, t.event_id)].append((t, j))
            if t.is_live:
                if t.on_air is not None:
                    a = aware(t.on_air)
                else:
                    anchor = (aware(event_starts[t.event_id])
                              if (event_starts and t.event_id in event_starts)
                              else (aware(start) if start is not None else None))
                    a = anchor + timedelta(hours=t.fixed_hour or 0.0) if anchor else None
                if a is not None:
                    busy[p].append((a, a + timedelta(hours=t.duration)))
            else:
                hours[p] += t.work_hours
    return count, hours, busy, member_event_items


def resolve_with_backup(tasks: list, timeline, members: Optional[list] = None,
                        start: Optional[datetime] = None, *,
                        min_gap_hours: float = 0.0,
                        single_role_per_event: Optional[bool] = None,
                        event_member_roles: Optional[dict] = None,
                        event_starts: Optional[dict] = None) -> list:
    """Chuyển task thứ hai (theo id) của mỗi nhóm trùng sang Backup nếu Backup không bị trùng
    và vẫn giữ đúng ràng buộc quota, giờ rảnh, min_gap và 1 role/sự kiện."""
    mem = {m.id: m for m in members} if members else {}
    start = aware(start) if start else datetime.now(VN_TZ)
    if single_role_per_event is None:
        single_role_per_event = bool(any(t.event_id for t in tasks) or event_member_roles)
    pinned = _normalize_pinned_roles(event_member_roles)
    notes = []
    for person, grp in _conflicts(tasks, timeline):
        if not any(p == person and grp[0] in g for p, g in _conflicts(tasks, timeline)):
            continue                                              # đã được giải quyết bởi lần chuyển trước
        t = grp[-1]
        idx = t.assigned.index(person) if person in t.assigned else 0
        backup = t.backups[idx] if idx < len(t.backups) else t.backup
        if not backup or backup in t.people:
            continue
        if backup in mem:
            count, hours, busy, member_event_items = _loads(tasks, start, event_starts)
            if not _backup_ok(
                t, mem[backup], count, hours, busy, start,
                min_gap_hours=min_gap_hours, single_role_per_event=single_role_per_event,
                member_event_items=member_event_items, slot_idx=idx,
                pinned_roles=pinned, event_starts=event_starts,
            ):
                notes.append(f"{t.id}: giữ nguyên {person} (trùng giờ với {grp[0].id}) vì người dự phòng "
                             f"{backup} đã hết quota, hết giờ rảnh hoặc lệch role sự kiện")
                continue
        old_role = t.assigned_roles[idx] if t.assigned_roles and idx < len(t.assigned_roles) else None
        t.reassign(idx, backup, person)
        if any(p == backup and t in g for p, g in _conflicts(tasks, timeline)):
            t.reassign(idx, person, backup, role=old_role)
        else:
            notes.append(f"{t.id}: chuyển sang người dự phòng để tránh trùng giờ với {grp[0].id}")
    return notes


def find_schedule_conflicts(tasks: list, resource_timeline=None, members: Optional[list] = None,
                            min_gap_hours: float = 0.0, single_role_per_event: bool = True,
                            event_member_roles: Optional[dict] = None) -> list:
    """Phát hiện xung đột thực tế trên lịch làm việc:
      - Hai task của cùng một người chồng giờ hoặc cách nhau nhỏ hơn min_gap_hours.
      - Một người giữ nhiều hơn 1 role khác nhau trong cùng một sự kiện.
      - Xếp lịch trùng ngày nghỉ/bận đột xuất hoặc vượt giới hạn giờ/task theo ngày/tuần.
    Trả về danh sách thông báo lỗi/cảnh báo."""
    warnings = []
    mem = {m.id: m for m in members} if members else {}
    if resource_timeline is not None:
        by_person = defaultdict(list)
        task_segs_by_person = defaultdict(list)
        task_by_id = {t.id: t for t in tasks}
        for t in tasks:
            rec = resource_timeline.schedule.get(t.id)
            if not rec:
                continue
            for p, segs in rec.get("segments", {}).items():
                if segs:
                    task_segs_by_person[p].append((t, [(aware(a), aware(b)) for a, b in segs]))
                for a, b in segs:
                    by_person[p].append((aware(a), aware(b), t))

        for p, items in sorted(by_person.items()):
            items.sort(key=lambda x: (x[0], x[1], x[2].id))
            for i in range(len(items) - 1):
                a1, b1, t1 = items[i]
                a2, b2, t2 = items[i + 1]
                if t1.id == t2.id:
                    continue
                gap_h = (a2 - b1).total_seconds() / 3600
                if gap_h < -1 / 3600:
                    warnings.append(f"Trùng lịch thực tế: {p} có {t1.id} và {t2.id} chồng giờ")
                    for t in (t1, t2):
                        if "TIME_CONFLICT" not in t.flags:
                            t.flags.append("TIME_CONFLICT")
                elif min_gap_hours > EPS and gap_h < min_gap_hours - 1e-3:
                    warnings.append(
                        f"Quá sát giờ: {p} làm {t1.id} rồi {t2.id} chỉ cách {gap_h:.1f}h (< {min_gap_hours:g}h)"
                    )
                    for t in (t1, t2):
                        if "NEAR_TASK_CONFLICT" not in t.flags:
                            t.flags.append("NEAR_TASK_CONFLICT")

            m = mem.get(p)
            if m is not None:
                blk = member_blocked_intervals(m)
                if blk:
                    for a, b, t in items:
                        a_vn, b_vn = a.astimezone(VN_TZ), b.astimezone(VN_TZ)
                        if any(x < b_vn and a_vn < y for x, y in blk):
                            warnings.append(f"Trùng lịch bận đột xuất: {p} có {t.id} rơi vào ngày nghỉ/bận")
                            if "UNAVAILABLE_CONFLICT" not in t.flags:
                                t.flags.append("UNAVAILABLE_CONFLICT")
                all_segs = [(a, b) for a, b, _ in items]
                t_segs = [segs for _, segs in task_segs_by_person[p]]
                day_h, week_h, day_cnt = usage_stats(all_segs, task_segments=t_segs)
                if m.max_hours_per_day is not None:
                    for d, h in sorted(day_h.items()):
                        if h > m.max_hours_per_day + EPS:
                            warnings.append(f"Vượt trần giờ/ngày: {p} làm {h:.1f}h ngày {d} (> {m.max_hours_per_day:g}h)")
                if m.max_tasks_per_day is not None:
                    for d, cnt in sorted(day_cnt.items()):
                        if cnt > m.max_tasks_per_day:
                            warnings.append(f"Vượt trần task/ngày: {p} làm {cnt} task ngày {d} (> {m.max_tasks_per_day})")
                if m.max_hours_per_week is not None:
                    for wk, h in sorted(week_h.items()):
                        if h > m.max_hours_per_week + EPS:
                            warnings.append(f"Vượt trần giờ/tuần: {p} làm {h:.1f}h tuần {wk[0]}-W{wk[1]:02d} (> {m.max_hours_per_week:g}h)")

    if single_role_per_event and members:
        pinned = _normalize_pinned_roles(event_member_roles)
        by_me = defaultdict(list)
        for t in tasks:
            people = t.assigned if t.assigned else ([t.assignee] if t.assignee else [])
            for j, p in enumerate(people):
                if p in mem:
                    by_me[(p, t.event_id)].append((t, j))
        for (p, ev), items in sorted(by_me.items()):
            if not _allowed_roles_for_items(mem[p], items, pinned.get((p, ev))):
                warnings.append(f"Lệch role trong sự kiện {ev or '(mặc định)'}: {p} bị gán nhiều hơn 1 role")
                for t, _ in items:
                    if "ROLE_CONFLICT_IN_EVENT" not in t.flags:
                        t.flags.append("ROLE_CONFLICT_IN_EVENT")
    return warnings
