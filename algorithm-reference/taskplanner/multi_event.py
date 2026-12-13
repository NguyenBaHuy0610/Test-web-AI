"""Lập kế hoạch cho NHIỀU sự kiện diễn ra đồng thời trong cùng một khoảng thời gian (3-4+ sự kiện).

Giải quyết đồng bộ các bài toán đa sự kiện:
  1. Mỗi người có thể có nhiều chuyên môn (role), nhưng trong MỘT sự kiện chỉ được chọn TỐI ĐA 1 role duy nhất
     (vd: sự kiện A làm editor, sự kiện B làm content).
  2. Sắp lịch dựa trên lịch rảnh hằng tuần thực tế của từng người (member.schedule), trừ ngày nghỉ/bận đột xuất
     (blackout_dates, unavailable_windows) và tôn trọng giới hạn giờ/task theo ngày/tuần.
  3. Cân tải liên sự kiện & rải lịch: người đã bận ở sự kiện A sẽ được giảm tải ở sự kiện B/C;
     các task được rải đều qua các ngày/khung rảnh, không dồn nhiều task vào cùng một thời điểm.
     Hỗ trợ `rebalance_existing=True` (hoặc `rebalance_events`) để tự điều phối lại các task `todo` chưa khóa
     của sự kiện đang chạy khi thêm sự kiện mới.
  4. Không giao hai task trùng giờ hoặc quá sát nhau (< min_gap_hours) cho cùng một người.
  5. Hỗ trợ hiệu chỉnh từ lịch sử nộp thật (`history` -> `calibrate_from_history`: hệ số Monte Carlo + tốc độ từng người)
     và gợi ý sửa liên sự kiện (`suggest_fixes` có `FREE_UP_PERSON`).
"""
from __future__ import annotations

import copy
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime
from typing import Optional

from .alerts import check_alerts, check_deadline_alert
from .assignment import (
    AssignResult,
    _finalize_assigned_roles,
    _normalize_pinned_roles,
    assign_task,
    check_backups,
)
from .availability import usage_stats
from .calibrate import FullCalibration, calibrate_from_history
from .conflicts import find_schedule_conflicts, find_time_conflicts, resolve_with_backup
from .deadlines import apply_deadlines, check_on_air_consistency, fill_missing_on_air
from .dependency import check_dependency
from .models import MAX_MEMBERS, MAX_TASKS, MIN_TASKS, VN_TZ, Event, Member, Task, aware, round_hours
from .resource_timeline import ResourceTimeline, compute_resource_timeline
from .simulate import SPREAD, SimulationResult, simulate_completion
from .slack import deadline_slack
from .suggest import suggest_fixes
from .timeline import Timeline, compute_timeline


@dataclass
class MultiEventPlan:
    ok: bool
    errors: list
    events: dict = field(default_factory=dict)          # event_id -> {"event": Event, "tasks": [...], "alerts": [...], "late": [...]}
    tasks: list = field(default_factory=list)
    existing_tasks: list = field(default_factory=list) # các task của sự kiện đang chạy trước đó (đã cập nhật nếu rebalance)
    reassigned_existing: list = field(default_factory=list)  # [{task_id, event_id, from_people, to_people, roles}]
    assignment: Optional[AssignResult] = None
    timeline: Optional[Timeline] = None
    resource_timeline: Optional[ResourceTimeline] = None
    member_summary: dict = field(default_factory=dict)  # member_id -> thống kê tải, role theo sự kiện, min_gap, max/ngày, max/tuần
    calibration: Optional[FullCalibration] = None
    simulation: Optional[SimulationResult] = None
    alerts: list = field(default_factory=list)
    warnings: list = field(default_factory=list)
    suggestions: list = field(default_factory=list)
    id_mapping: dict = field(default_factory=dict)      # (event_id, original_task_id) -> task_id dùng trong kế hoạch


def _prepare_events(events: list, now: Optional[datetime], deadline_mode: str,
                    existing_tasks: Optional[list]) -> tuple:
    """Chuẩn hóa task của nhiều sự kiện, tự tránh trùng ID giữa các sự kiện và tính deadline theo từng sự kiện."""
    raw_ids = [t.id for ev in events for t in ev.tasks] + [t.id for t in (existing_tasks or [])]
    has_collision = len(raw_ids) != len(set(raw_ids))

    copied_events = []
    all_tasks = []
    id_mapping = {}
    event_starts = {}
    event_ends = {}
    event_member_roles = {}
    warnings = []

    for ev in events:
        ev_copy = copy.deepcopy(ev)
        ev_tasks = ev_copy.tasks
        local_map = {}
        for t in ev_tasks:
            t.event_id = ev_copy.id
            new_id = f"{ev_copy.id}::{t.id}" if has_collision else t.id
            local_map[t.id] = new_id
            id_mapping[(ev_copy.id, t.id)] = new_id
        for t in ev_tasks:
            t.id = local_map[t.id]
            t.depends_on = [local_map.get(d, d) for d in t.depends_on]
            if t.type != "milestone":
                t.duration = round_hours(t.duration)
                if t.effort is not None:
                    t.effort = min(round_hours(t.effort), t.duration)

        dep = check_dependency(ev_tasks)
        if not dep.ok:
            return None, None, None, None, None, None, [f"[{ev_copy.id}] {p}" for p in dep.problems]

        ev_base = ev_copy.plan_start or now
        if ev_base is not None:
            if ev_copy.event_start is not None or ev_copy.event_end is not None:
                fill_missing_on_air(ev_tasks, ev_copy.event_start, ev_copy.event_end)
            apply_deadlines(ev_tasks, ev_base, deadline_mode)
            warnings += [f"[{ev_copy.id}] {w}" for w in check_on_air_consistency(ev_tasks)]

        if ev_copy.event_end is not None:
            event_ends[ev_copy.id] = aware(ev_copy.event_end)
            last = max((t.on_air for t in ev_tasks if t.on_air is not None), default=None)
            if last is not None and aware(last).astimezone(VN_TZ).date() != aware(ev_copy.event_end).astimezone(VN_TZ).date():
                warnings.append(
                    f"[{ev_copy.id}] Task cuối cùng có on-air {aware(last):%H:%M %d/%m}, "
                    f"khác ngày kết thúc sự kiện ({aware(ev_copy.event_end):%d/%m})"
                )

        if ev_copy.plan_start is not None:
            event_starts[ev_copy.id] = aware(ev_copy.plan_start)
        elif now is not None:
            event_starts[ev_copy.id] = aware(now)
        if ev_copy.member_roles:
            event_member_roles[ev_copy.id] = dict(ev_copy.member_roles)

        copied_events.append(ev_copy)
        all_tasks.extend(ev_tasks)

    return copied_events, all_tasks, id_mapping, event_starts, event_ends, event_member_roles, warnings


def build_member_summary(tasks: list, members: list, resource_timeline: Optional[ResourceTimeline],
                         event_roles: dict) -> dict:
    """Tổng hợp số liệu kiểm tra phân công cho từng thành viên (số task/giờ, role/sự kiện, min_gap, tải max ngày/tuần)."""
    summary = {}
    segs_by_person = defaultdict(list)
    if resource_timeline is not None:
        for t in tasks:
            rec = resource_timeline.schedule.get(t.id)
            if not rec:
                continue
            for p, segs in rec.get("segments", {}).items():
                if segs:
                    segs_by_person[p].append((aware(segs[0][0]), aware(segs[-1][1]), t.id, segs))

    for m in members:
        tasks_by_ev = defaultdict(int)
        hours_by_ev = defaultdict(float)
        roles_by_ev = {}
        total_tasks = 0
        total_hours = 0.0
        for t in tasks:
            if m.id in t.people:
                total_tasks += 1
                h = t.duration if t.is_live else t.work_hours
                total_hours += h
                tasks_by_ev[t.event_id] += 1
                hours_by_ev[t.event_id] += h
        for (pid, ev), role in event_roles.items():
            if pid == m.id and role:
                roles_by_ev[ev] = role

        spans = sorted(segs_by_person.get(m.id, []), key=lambda x: (x[0], x[1]))
        min_gap_h = None
        if len(spans) > 1:
            gaps = [
                (spans[i + 1][0] - spans[i][1]).total_seconds() / 3600
                for i in range(len(spans) - 1)
            ]
            min_gap_h = round(min(gaps), 2)

        all_segs = [seg for _, _, _, segs in spans for seg in segs]
        t_segs = [segs for _, _, _, segs in spans]
        day_h, week_h, day_cnt = usage_stats(all_segs, task_segments=t_segs)

        summary[m.id] = {
            "name": m.name or m.id,
            "total_tasks": total_tasks,
            "total_hours": total_hours,
            "roles_by_event": roles_by_ev,
            "tasks_by_event": dict(tasks_by_ev),
            "hours_by_event": dict(hours_by_ev),
            "min_gap_hours": min_gap_h,
            "max_tasks_in_day": max(day_cnt.values(), default=0),
            "max_hours_in_day": round(max(day_h.values(), default=0.0), 2),
            "max_hours_in_week": round(max(week_h.values(), default=0.0), 2),
        }
    return summary


def plan_multi_events(events: list, members: list, *,
                      now: Optional[datetime] = None,
                      deadline_mode: str = "fixed_days",
                      min_gap_hours: float = 2.0,
                      preferred_gap_hours: float = 24.0,
                      spread_tasks: bool = True,
                      single_role_per_event: bool = True,
                      slack_priority: bool = True,
                      slack_alerts: bool = False,
                      suggest: bool = False,
                      existing_tasks: Optional[list] = None,
                      rebalance_existing: bool = False,
                      history: Optional[list] = None,
                      calibrate_pace: bool = False,
                      simulate: bool = False,
                      sim_runs: int = 500,
                      sim_seed: Optional[int] = 42,
                      max_tasks: Optional[int] = None,
                      max_members: Optional[int] = None) -> MultiEventPlan:
    """Lập kế hoạch đồng thời cho 1 đến nhiều sự kiện (vd: 3-4 sự kiện chạy cùng thời điểm)."""
    if not events:
        raise ValueError("Chưa có sự kiện nào")
    total_count = sum(len(ev.tasks) for ev in events)
    if total_count < MIN_TASKS:
        raise ValueError("Chưa có task nào")
    task_limit = max_tasks if max_tasks is not None else max(MAX_TASKS * len(events), 200)
    if total_count > task_limit:
        raise ValueError(f"Tối đa {task_limit} task, bạn đang nhập {total_count}")
    member_limit = max_members if max_members is not None else max(MAX_MEMBERS, 100)
    if len(members) > member_limit:
        raise ValueError(f"Tối đa {member_limit} thành viên")

    existing_copy = copy.deepcopy(existing_tasks) if existing_tasks else []
    frozen_existing = []
    movable_existing = []
    old_existing_people = {}
    if rebalance_existing and existing_copy:
        for et in existing_copy:
            if not et.locked and et.status == "todo" and et.type != "milestone":
                old_existing_people[et.id] = list(et.assigned or ([et.assignee] if et.assignee else []))
                movable_existing.append(et)
            else:
                frozen_existing.append(et)
    else:
        frozen_existing = existing_copy

    copied_events, new_tasks, id_mapping, event_starts, event_ends, event_member_roles, prep_notes = _prepare_events(
        events, now, deadline_mode, existing_copy,
    )
    if copied_events is None:
        return MultiEventPlan(ok=False, errors=prep_notes)

    # Hợp nhất task sự kiện mới + các task `todo` mở khóa từ sự kiện đang chạy (nếu bật rebalance_existing)
    combined_tasks = list(movable_existing) + list(new_tasks)

    dep = check_dependency(combined_tasks)
    if not dep.ok:
        return MultiEventPlan(ok=False, errors=dep.problems, tasks=new_tasks, id_mapping=id_mapping)

    cal = calibrate_from_history(history) if history else None
    pace_factors = cal.member_pace if (cal and calibrate_pace) else None

    starts_list = list(event_starts.values())
    if now is not None:
        starts_list.append(aware(now))
    global_start = min(starts_list) if starts_list else datetime.now(VN_TZ)
    base_now = aware(now) if now is not None else global_start

    slack = deadline_slack(combined_tasks, base_now) if slack_priority else None
    assignment = assign_task(
        combined_tasks, members, start=global_start, slack=slack,
        single_role_per_event=single_role_per_event,
        min_gap_hours=min_gap_hours,
        preferred_gap_hours=preferred_gap_hours,
        spread_tasks=spread_tasks,
        event_starts=event_starts,
        event_member_roles=event_member_roles,
        existing_tasks=frozen_existing,
        pace_factors=pace_factors,
    )

    timeline = compute_timeline(combined_tasks, global_start, event_starts=event_starts, event_ends=event_ends)
    warnings = list(prep_notes)
    warnings += resolve_with_backup(
        combined_tasks, timeline, members, global_start,
        min_gap_hours=min_gap_hours,
        single_role_per_event=single_role_per_event,
        event_member_roles=event_member_roles,
        event_starts=event_starts,
    )
    pinned = _normalize_pinned_roles(event_member_roles)
    mem = {m.id: m for m in members}
    event_roles = _finalize_assigned_roles(combined_tasks, mem, pinned, existing_tasks=frozen_existing)
    warnings += check_backups(
        combined_tasks, members, global_start,
        single_role_per_event=single_role_per_event,
        min_gap_hours=min_gap_hours,
        event_starts=event_starts,
        pinned_roles=pinned,
        existing_tasks=frozen_existing,
        pace_factors=pace_factors,
    )

    assignment.assignments = {t.id: (t.assignee, t.backup) for t in combined_tasks if t.id in assignment.assignments}
    loads = {m.id: 0 for m in members}
    load_hours = {m.id: 0.0 for m in members}
    event_loads = {}
    for t in combined_tasks:
        for p in t.people:
            if p in loads:
                loads[p] += 1
                if not t.is_live:
                    load_hours[p] += t.work_hours
                rec = event_loads.setdefault((p, t.event_id), {"count": 0, "hours": 0.0})
                rec["count"] += 1
                rec["hours"] += t.duration if t.is_live else t.work_hours
    assignment.loads, assignment.load_hours = loads, load_hours
    assignment.event_roles, assignment.event_loads = event_roles, event_loads
    assignment.teams = {
        t.id: (list(zip(t.assigned, t.backups)) if t.assigned else [(t.assignee, t.backup)])
        for t in combined_tasks if t.id in assignment.teams
    }

    for grp in find_time_conflicts(combined_tasks, timeline):
        for t in grp:
            if "TIME_CONFLICT" not in t.flags:
                t.flags.append("TIME_CONFLICT")
        warnings.append(f"Trùng giờ CPM: {', '.join(t.id for t in grp)} cùng người làm, cùng khung giờ")

    rt = compute_resource_timeline(
        combined_tasks, members, global_start, timeline,
        min_gap_hours=min_gap_hours,
        preferred_gap_hours=preferred_gap_hours,
        spread_tasks=spread_tasks,
        event_starts=event_starts,
        existing_tasks=frozen_existing,
        pace_factors=pace_factors,
    )
    warnings += rt.warnings
    warnings += find_schedule_conflicts(
        combined_tasks, rt, members,
        min_gap_hours=min_gap_hours,
        single_role_per_event=single_role_per_event,
        event_member_roles=event_member_roles,
    )

    reassigned_existing = []
    for et in movable_existing:
        old_p = old_existing_people.get(et.id, [])
        new_p = list(et.assigned or ([et.assignee] if et.assignee else []))
        if new_p != old_p:
            reassigned_existing.append({
                "task_id": et.id,
                "event_id": et.event_id,
                "from": old_p,
                "to": new_p,
                "roles": list(et.assigned_roles),
            })

    suggestions = []
    if suggest:
        max_end = max(event_ends.values(), default=None)
        suggestions = suggest_fixes(
            combined_tasks, members, global_start, event_end=max_end, deadline_mode=deadline_mode,
            single_role_per_event=single_role_per_event,
            min_gap_hours=min_gap_hours,
            preferred_gap_hours=preferred_gap_hours,
            spread_tasks=spread_tasks,
            event_starts=event_starts,
            event_ends=event_ends,
            event_member_roles=event_member_roles,
            pace_factors=pace_factors,
        )

    sim = None
    if simulate:
        sim = simulate_completion(
            combined_tasks, global_start, runs=sim_runs, seed=sim_seed,
            spread=cal.spread if cal else SPREAD,
        )

    alerts = []
    if now is not None:
        alerts = check_alerts(combined_tasks, now) if slack_alerts else check_deadline_alert(combined_tasks, now)

    late_set = set(rt.late)
    alerts_by_tid = defaultdict(list)
    for a in alerts:
        alerts_by_tid[a.task_id].append(a)

    per_event = {}
    for ev in copied_events:
        ev_tids = {t.id for t in ev.tasks}
        ev_alerts = [a for tid in ev_tids for a in alerts_by_tid.get(tid, [])]
        per_event[ev.id] = {
            "event": ev,
            "tasks": ev.tasks,
            "alerts": ev_alerts,
            "late": sorted(ev_tids & late_set),
        }

    member_summary = build_member_summary(combined_tasks, members, rt, event_roles)
    return MultiEventPlan(
        ok=True, errors=[], events=per_event, tasks=new_tasks,
        existing_tasks=frozen_existing + movable_existing,
        reassigned_existing=reassigned_existing,
        assignment=assignment, timeline=timeline, resource_timeline=rt,
        member_summary=member_summary, calibration=cal, simulation=sim,
        alerts=alerts, warnings=warnings, suggestions=suggestions, id_mapping=id_mapping,
    )


def rebalance_events(events: list, members: list, existing_tasks: Optional[list] = None, **kwargs) -> MultiEventPlan:
    """Tiện ích chạy lập lịch đa sự kiện kèm tái phân công toàn cục các task `todo` chưa khóa của sự kiện đang chạy."""
    kwargs["rebalance_existing"] = True
    return plan_multi_events(events, members, existing_tasks=existing_tasks, **kwargs)
