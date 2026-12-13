"""Điều phối chuỗi: deadline -> kiểm tra phụ thuộc -> gán việc -> timeline -> cảnh báo. Và what-if."""
from __future__ import annotations

import copy
from datetime import timedelta
from dataclasses import dataclass, field
from datetime import datetime
from typing import Optional

from .alerts import check_alerts, check_deadline_alert
from .assignment import AssignResult, _finalize_assigned_roles, _normalize_pinned_roles, assign_task, check_backups
from .conflicts import find_schedule_conflicts, find_time_conflicts, resolve_with_backup
from .deadlines import apply_deadlines, check_on_air_consistency, fill_missing_on_air
from .dependency import check_dependency
from .models import MAX_MEMBERS, MAX_TASKS, MIN_TASKS, VN_TZ, aware, round_hours
from .resource_timeline import ResourceTimeline, compute_resource_timeline
from .slack import deadline_slack
from .suggest import Suggestion, suggest_fixes
from .timeline import Timeline, compute_timeline


@dataclass
class Plan:
    ok: bool
    errors: list
    tasks: list = field(default_factory=list)
    assignment: Optional[AssignResult] = None
    timeline: Optional[Timeline] = None
    alerts: list = field(default_factory=list)
    warnings: list = field(default_factory=list)
    resource_timeline: Optional[ResourceTimeline] = None
    suggestions: list = field(default_factory=list)


def replan(tasks: list, members: list, plan_start: Optional[datetime] = None,
           now: Optional[datetime] = None, max_tasks: int = MAX_TASKS,
           deadline_mode: str = "fixed_days", event_start: Optional[datetime] = None,
           event_end: Optional[datetime] = None, resource_timeline: bool = False,
           slack_priority: bool = False, slack_alerts: bool = False, suggest: bool = False, *,
           single_role_per_event: Optional[bool] = None,
           min_gap_hours: Optional[float] = None,
           preferred_gap_hours: float = 24.0,
           spread_tasks: Optional[bool] = None,
           event_member_roles: Optional[dict] = None,
           existing_tasks: Optional[list] = None,
           pace_factors: Optional[dict] = None) -> Plan:
    """Chuỗi: kiểm tra phụ thuộc -> (on_air thiếu thì suy ra) -> deadline/feedback -> gán việc -> timeline -> cảnh báo."""
    if len(tasks) < MIN_TASKS:
        raise ValueError("Chưa có task nào")
    if len(tasks) > max_tasks:
        raise ValueError(f"Tối đa {max_tasks} task, bạn đang nhập {len(tasks)}")
    if len(members) > MAX_MEMBERS:
        raise ValueError(f"Tối đa {MAX_MEMBERS} thành viên")

    tasks = copy.deepcopy(tasks)
    existing_copy = copy.deepcopy(existing_tasks) if existing_tasks else []
    event_ids = {t.event_id for t in tasks} | {t.event_id for t in existing_copy}
    multi_event = len(event_ids) > 1 or bool(existing_copy)
    if single_role_per_event is None:
        single_role_per_event = bool(any(t.event_id for t in tasks) or event_member_roles or existing_copy)
    if min_gap_hours is None:
        min_gap_hours = 2.0 if multi_event else 0.0
    if spread_tasks is None:
        spread_tasks = multi_event

    for t in tasks:                                          # giờ làm việc luôn là số nguyên
        if t.type != "milestone":
            t.duration = round_hours(t.duration)
            if t.effort is not None:
                t.effort = min(round_hours(t.effort), t.duration)
    dep = check_dependency(tasks)
    if not dep.ok:
        return Plan(ok=False, errors=dep.problems, tasks=tasks)

    warnings = []
    base_time = now or plan_start
    if base_time is not None:
        if event_start is not None or event_end is not None:
            fill_missing_on_air(tasks, event_start, event_end)
        apply_deadlines(tasks, base_time, deadline_mode)
        warnings += check_on_air_consistency(tasks)

    if event_end is not None:                  # ngày kết thúc sự kiện chính là on-air của task cuối cùng
        last = max((t.on_air for t in tasks if t.on_air is not None), default=None)
        if last is not None and aware(last).astimezone(VN_TZ).date() != aware(event_end).astimezone(VN_TZ).date():
            warnings.append(f"Task cuối cùng có on-air {aware(last):%H:%M %d/%m}, khác ngày kết thúc sự kiện "
                            f"({aware(event_end):%d/%m}): ngày kết thúc sự kiện phải là on-air của task cuối")
        if event_start is not None:            # việc live bắt đầu lúc sự kiện bắt đầu
            for t in tasks:
                if t.is_live:
                    live_end = aware(event_start) + timedelta(hours=float(t.duration or 0))
                    if live_end > aware(event_end):
                        warnings.append(f"Việc live {t.id} kéo dài quá giờ kết thúc sự kiện "
                                        f"({aware(live_end):%H:%M %d/%m} > {aware(event_end):%H:%M %d/%m})")
    slack = deadline_slack(tasks, base_time) if (slack_priority and base_time is not None) else None
    assignment = assign_task(
        tasks, members, start=plan_start or now, slack=slack,
        single_role_per_event=single_role_per_event,
        min_gap_hours=min_gap_hours,
        preferred_gap_hours=preferred_gap_hours,
        spread_tasks=spread_tasks,
        event_member_roles=event_member_roles,
        existing_tasks=existing_copy,
        pace_factors=pace_factors,
    )
    timeline = compute_timeline(tasks, plan_start)
    warnings += resolve_with_backup(
        tasks, timeline, members, plan_start or now,
        min_gap_hours=min_gap_hours,
        single_role_per_event=single_role_per_event,
        event_member_roles=event_member_roles,
    )
    pinned = _normalize_pinned_roles(event_member_roles)
    mem = {m.id: m for m in members}
    event_roles = _finalize_assigned_roles(tasks, mem, pinned, existing_tasks=existing_copy)
    warnings += check_backups(
        tasks, members, plan_start or now,
        single_role_per_event=single_role_per_event,
        min_gap_hours=min_gap_hours,
        pinned_roles=pinned,
        existing_tasks=existing_copy,
    )
    assignment.assignments = {t.id: (t.assignee, t.backup) for t in tasks if t.id in assignment.assignments}
    loads = {m.id: 0 for m in members}               # số lần giao / giờ công tính lại sau khi chuyển sang Backup
    load_hours = {m.id: 0.0 for m in members}
    event_loads = {}
    for t in tasks:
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
    assignment.teams = {t.id: (list(zip(t.assigned, t.backups)) if t.assigned else [(t.assignee, t.backup)])
                        for t in tasks if t.id in assignment.teams}
    for grp in find_time_conflicts(tasks, timeline):
        for t in grp:
            if "TIME_CONFLICT" not in t.flags:
                t.flags.append("TIME_CONFLICT")
        warnings.append(f"Trùng giờ: {', '.join(t.id for t in grp)} cùng người làm, cùng khung giờ")
    rt = None
    if resource_timeline and (plan_start or now) is not None:          # tùy chọn: xếp lịch theo giờ rảnh người làm
        rt = compute_resource_timeline(
            tasks, members, plan_start or now, timeline,
            min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
            spread_tasks=spread_tasks, existing_tasks=existing_copy, pace_factors=pace_factors,
        )
        warnings += rt.warnings
        if min_gap_hours > 0 or single_role_per_event:
            warnings += find_schedule_conflicts(
                tasks, rt, members, min_gap_hours=min_gap_hours,
                single_role_per_event=single_role_per_event, event_member_roles=event_member_roles,
            )
    suggestions = []
    if suggest and (plan_start or now) is not None:                       # tùy chọn: gợi ý cách sửa khi trễ hạn
        suggestions = suggest_fixes(
            tasks, members, plan_start or now, event_end=event_end, deadline_mode=deadline_mode,
            single_role_per_event=single_role_per_event, min_gap_hours=min_gap_hours,
            preferred_gap_hours=preferred_gap_hours, spread_tasks=spread_tasks,
            event_member_roles=event_member_roles, pace_factors=pace_factors,
        )
    if now is None:
        alerts = []
    else:
        alerts = check_alerts(tasks, now) if slack_alerts else check_deadline_alert(tasks, now)
    return Plan(ok=True, errors=[], tasks=tasks, assignment=assignment,
                timeline=timeline, alerts=alerts, warnings=warnings, resource_timeline=rt,
                suggestions=suggestions)


def what_if(tasks: list, members: list, changes: list,
            plan_start: Optional[datetime] = None, now: Optional[datetime] = None) -> dict:
    """
    changes: [{"task": "T1", "assignee": "binh", "duration": 5, "deadline": datetime}, ...]
    Chạy trên BẢN SAO, không sửa kế hoạch thật. Trả về so sánh trước/sau.
    Đổi người kiểm tra role, quota và giờ rảnh; đổi duration/deadline ảnh hưởng timeline.
    """
    base = replan(tasks, members, plan_start, now)
    modified = copy.deepcopy(tasks)
    by = {t.id: t for t in modified}
    for ch in changes:
        t = by.get(ch["task"])
        if t is None:
            raise ValueError(f"Không có task {ch['task']}")
        if "assignee" in ch:
            t.assignee, t.locked = ch["assignee"], True
        if "duration" in ch:
            t.duration = ch["duration"]
        if "deadline" in ch:
            t.deadline = ch["deadline"]
    after = replan(modified, members, plan_start, now)

    out = {"base": base, "after": after, "ok": base.ok and after.ok}
    if out["ok"]:
        out["total_before"] = base.timeline.total_hours
        out["total_after"] = after.timeline.total_hours
        out["delta_hours"] = after.timeline.total_hours - base.timeline.total_hours
        new_warn = [w for w in after.timeline.warnings if w not in base.timeline.warnings]
        new_flags = [w for w in after.assignment.warnings if w not in base.assignment.warnings]
        out["new_warnings"] = new_warn + new_flags
        out["becomes_late"] = bool(new_warn)
    return out
