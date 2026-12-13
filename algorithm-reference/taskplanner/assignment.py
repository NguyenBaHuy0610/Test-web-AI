"""Gán việc bằng Greedy: task hiếm (ít ứng viên) xử lý trước, chọn Primary + Backup cho TỪNG VỊ TRÍ.
Hỗ trợ lập lịch đa sự kiện đồng thời (multi-event):
  1. Một người có thể có nhiều role, nhưng trong MỖI sự kiện chỉ giữ TỐI ĐA 1 role duy nhất
     (vd: sự kiện A làm editor, sự kiện B làm content).
  2. Kiểm tra lịch rảnh thực tế của từng người (weekly schedule) và khoảng cách tối thiểu
     giữa các task (min_gap_hours) để không trùng lịch và không dồn task quá sát nhau.
  3. Cân tải liên sự kiện & rải lịch: nếu một người đã bận ở sự kiện A thì sự kiện B sẽ giảm tải
     cho họ, đồng thời tránh dồn nhiều task vào cùng một ngày/thời điểm.
"""
from __future__ import annotations

import bisect
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Optional

from .availability import (
    _interval_gap_hours,
    _same_day_hits,
    _split_by_day,
    allocate_hours,
    allocate_hours_spread,
    free_hours_between,
    member_blocked_intervals,
    merge_intervals,
    usage_stats,
    weekly_free_hours,
)
from .dependency import topo_layers
from .models import EPS, VN_TZ, Member, Task, aware

UNLIMITED_QUOTA_DENOM = 10                 # không có lịch/quota: tải = số bài / 10
ASSIGN_FLAGS = {"NO_ROLE_MATCH", "OVER_QUOTA", "NO_FREE_TIME", "WRONG_ROLE", "BACKUP_BUSY", "ROLE_CONFLICT_IN_EVENT", "PREDECESSOR_UNASSIGNED"}
FAR_FUTURE = datetime(2100, 1, 1, tzinfo=VN_TZ)

# Trọng số điểm cân tải & rải lịch (chế độ đa sự kiện / rải lịch)
W_CROSS_EVENT = 0.45
W_SAME_DAY = 0.35
W_LOCAL_HOURS = 0.25
W_PROXIMITY = 0.40


@dataclass
class AssignResult:
    assignments: dict      # task_id -> (primary_id | None, backup_id | None) của vị trí đầu tiên
    teams: dict            # task_id -> [(primary, backup), ...] theo từng vị trí
    loads: dict            # member_id -> số lần được giao
    load_hours: dict       # member_id -> số giờ công đã giao (không tính việc giờ cố định)
    warnings: list
    event_roles: dict = field(default_factory=dict)   # (member_id, event_id) -> role đã chốt trong sự kiện
    event_loads: dict = field(default_factory=dict)   # (member_id, event_id) -> {"count": int, "hours": float}


def _role_ok(m: Member, roles: list) -> bool:
    return not roles or any(r in roles for r in m.roles)


def _free(m: Member, start: datetime, end: Optional[datetime]) -> Optional[float]:
    """Số giờ rảnh trong cửa sổ làm việc của task; None = không giới hạn."""
    if m.schedule is None:
        return None
    if end is None:
        return weekly_free_hours(m.schedule)
    return free_hours_between(m.schedule, start, end)


def _window(t: Task, anchor: Optional[datetime] = None):
    """Khung giờ task live. Thiếu on_air thì neo vào đầu sự kiện (anchor)
    cộng fixed_hour nếu có — khớp JS live, không dùng cửa sổ năm 2100
    (cửa sổ đó bị bỏ qua khi kiểm tra chồng giờ nên hai live cùng người
    đều được gán). Chỉ khi không biết anchor mới trả FAR_FUTURE."""
    if t.on_air is not None:
        a = aware(t.on_air)
    elif anchor is not None:
        a = aware(anchor) + timedelta(hours=t.fixed_hour or 0.0)
    else:
        a = FAR_FUTURE
    return a, a + timedelta(hours=t.duration)


def _normalize_pinned_roles(event_member_roles: Optional[dict]) -> dict:
    """Chấp nhận {(member_id, event_id): role} hoặc {event_id: {member_id: role}} -> {(member_id, event_id): role}."""
    pinned = {}
    if not event_member_roles:
        return pinned
    for k, v in event_member_roles.items():
        if isinstance(k, tuple) and len(k) == 2:
            pinned[(str(k[0]), str(k[1]))] = v
        elif isinstance(v, dict):
            ev = str(k)
            for mid, role in v.items():
                if role:
                    pinned[(str(mid), ev)] = role
    return pinned


def _allowed_roles_for_items(m: Member, items: list, fixed_role: Optional[str] = None) -> set:
    """Tập các role của m đồng thời đáp ứng mọi slot có yêu cầu role của m trong một sự kiện."""
    cand = set(m.roles)
    if fixed_role:
        cand &= {fixed_role}
    for t, j in items:
        slot_roles = t.slots[j] if j < len(t.slots) else []
        if slot_roles:
            cand &= set(slot_roles)
    return cand


def _can_take_event_role(m: Member, slot_roles: list, cur_allowed: Optional[set],
                         single_role_per_event: bool) -> bool:
    """Kiểm tra thành viên m có thể nhận vị trí yêu cầu slot_roles mà không vi phạm 1 role/sự kiện."""
    if not single_role_per_event:
        return _role_ok(m, slot_roles)
    if cur_allowed is None:
        cur_allowed = set(m.roles)
    if not slot_roles:
        return True
    return bool(cur_allowed & set(slot_roles))


def _horizon_free_hours(m: Member, horizon_start: datetime, horizon_end: datetime) -> float:
    """Tổng giờ rảnh tham chiếu của thành viên trên toàn khoảng kế hoạch."""
    if m.schedule is None:
        return 0.0
    span_h = max((horizon_end - horizon_start).total_seconds() / 3600, 168.0)
    if span_h <= 24 * 60:
        return max(free_hours_between(m.schedule, horizon_start, horizon_end), 1.0)
    return max(weekly_free_hours(m.schedule) * (span_h / 168.0), 1.0)


def _task_ready_dt(t: Task, base_start: datetime, est_finish: dict,
                   event_starts: Optional[dict] = None) -> datetime:
    """Mốc sớm nhất task có thể bắt đầu dựa trên ngày tạo sự kiện, fixed_hour và phụ thuộc."""
    ev_start = aware(event_starts[t.event_id]) if (event_starts and t.event_id in event_starts) else base_start
    ready = ev_start
    if t.fixed_hour is not None:
        ready = max(ready, ev_start + timedelta(hours=t.fixed_hour))
    for d in t.depends_on:
        if d in est_finish:
            ready = max(ready, est_finish[d])
    return ready


def _effective_work_hours(t: Task, member_id: str, pace_factors: Optional[dict] = None) -> float:
    """Giờ công thực tế sau khi nhân hệ số tốc độ cá nhân (nếu hiệu chỉnh từ lịch sử)."""
    if t.is_live:
        return t.duration
    if pace_factors and member_id in pace_factors:
        return t.work_hours * pace_factors[member_id]
    return t.work_hours


def _member_has_constraints(m: Optional[Member]) -> bool:
    if m is None:
        return False
    return bool(
        m.max_hours_per_day is not None
        or m.max_tasks_per_day is not None
        or m.max_hours_per_week is not None
        or getattr(m, "blackout_dates", None)
        or getattr(m, "unavailable_windows", None)
    )


def _live_constraints_ok(m: Member, a: datetime, b: datetime, used_segs: list,
                         task_segments: Optional[list] = None,
                         blocked_windows: Optional[list] = None) -> bool:
    """Kiểm tra task live [a, b) có rơi vào ngày nghỉ/bận đột xuất hoặc vượt trần ngày/tuần không."""
    blk = blocked_windows if blocked_windows is not None else member_blocked_intervals(m)
    a_vn, b_vn = aware(a).astimezone(VN_TZ), aware(b).astimezone(VN_TZ)
    for x, y in blk:
        if x < b_vn and a_vn < y:
            return False
    if m.max_hours_per_day is None and m.max_tasks_per_day is None and m.max_hours_per_week is None:
        return True
    day_hours, week_hours, day_task_counts = usage_stats(used_segs, task_segments=task_segments)
    for pa, pb in _split_by_day(a_vn, b_vn):
        d = pa.date()
        iso = d.isocalendar()
        wk = (iso[0], iso[1])
        h = (pb - pa).total_seconds() / 3600
        if m.max_tasks_per_day is not None and day_task_counts[d] + 1 > m.max_tasks_per_day:
            return False
        if m.max_hours_per_day is not None and day_hours[d] + h > m.max_hours_per_day + EPS:
            return False
        if m.max_hours_per_week is not None and week_hours[wk] + h > m.max_hours_per_week + EPS:
            return False
    return True


def _place_task_segments(m: Member, t: Task, used_segs: list, ready_dt: datetime,
                         event_start: datetime, min_gap_hours: float = 0.0,
                         preferred_gap_hours: float = 24.0, spread_tasks: bool = False,
                         task_segments: Optional[list] = None,
                         blocked_windows: Optional[list] = None,
                         pace_factors: Optional[dict] = None):
    """Tìm các đoạn thời gian thực tế cho task t trên lịch của thành viên m.
    Trả về list[(start, end)] nếu hợp lệ, hoặc None nếu trùng lịch / quá sát / vượt trần ngày-tuần / không đủ giờ."""
    blk = blocked_windows if blocked_windows is not None else member_blocked_intervals(m)
    if t.is_live:
        a, b = _window(t, event_start)
        if m.schedule is not None and free_hours_between(m.schedule, a, b, blocked=blk) < t.duration - EPS:
            return None
        if not _live_constraints_ok(m, a, b, used_segs, task_segments=task_segments, blocked_windows=blk):
            return None
        gap_td = timedelta(hours=min_gap_hours) if min_gap_hours > EPS else timedelta(0)
        tol = timedelta(seconds=1)
        for x, y in used_segs:
            if x < b + gap_td - tol and a - gap_td + tol < y:
                return None
        return [(a, b)]

    if t.start == "creation" and (m.schedule is not None or blk):
        if free_hours_between(m.schedule, event_start, event_start + timedelta(hours=min(t.duration, 24)), blocked=blk) <= 0:
            return None

    work_h = _effective_work_hours(t, m.id, pace_factors)
    dl = aware(t.deadline) if t.deadline is not None else None
    if dl is not None and dl <= ready_dt:
        if m.schedule is not None or _member_has_constraints(m):
            return None
        end_limit = None
    else:
        end_limit = dl

    cap_kw = dict(
        blocked_windows=blk,
        max_hours_per_day=m.max_hours_per_day,
        max_tasks_per_day=m.max_tasks_per_day,
        max_hours_per_week=m.max_hours_per_week,
        task_segments=task_segments,
    )
    if t.fixed_hour is not None:
        # Ghim đúng mốc cố định như JS: tiền lệ xong muộn hơn mốc, hoặc lịch
        # rảnh không phủ đúng mốc, đều không hợp lệ (không xếp trễ rồi báo ok).
        pinned = aware(event_start) + timedelta(hours=t.fixed_hour)
        if ready_dt > pinned + timedelta(seconds=1):
            return None
        segs = allocate_hours(
            m.schedule, used_segs, pinned, work_h,
            min_gap_hours=min_gap_hours, end_limit=end_limit, **cap_kw,
        )
        if not segs or segs[0][0] > pinned + timedelta(seconds=1):
            return None
        return segs
    if spread_tasks:
        return allocate_hours_spread(
            m.schedule, used_segs, ready_dt, work_h,
            min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
            end_limit=end_limit, **cap_kw,
        )
    return allocate_hours(
        m.schedule, used_segs, ready_dt, work_h,
        min_gap_hours=min_gap_hours, end_limit=end_limit, **cap_kw,
    )


def _calendar_check_needed(m: Optional[Member], t: Task, min_gap_hours: float,
                           spread_tasks: bool, multi_event: bool,
                           pace_factors: Optional[dict] = None) -> bool:
    return (
        t.is_live
        or min_gap_hours > EPS
        or spread_tasks
        or multi_event
        or bool(pace_factors)
        or _member_has_constraints(m)
    )


def _eligible(t: Task, roles: list, members: list, st: dict, start: datetime,
              excluded=(), *, single_role_per_event: bool = False,
              min_gap_hours: float = 0.0, preferred_gap_hours: float = 24.0,
              spread_tasks: bool = False, multi_event: bool = False,
              est_finish: Optional[dict] = None, event_starts: Optional[dict] = None,
              pace_factors: Optional[dict] = None) -> list:
    out = []
    ev = t.event_id
    ev_start = aware(event_starts[ev]) if (event_starts and ev in event_starts) else start
    ready_dt = _task_ready_dt(t, start, est_finish or {}, event_starts)

    for m in members:
        if m.id in excluded:
            continue
        cur_allowed = st["event_allowed"].get((m.id, ev), set(m.roles))
        if not _can_take_event_role(m, roles, cur_allowed, single_role_per_event):
            continue
        if m.quota is not None and st["count"][m.id] >= m.quota:
            continue
        use_cal = _calendar_check_needed(m, t, min_gap_hours, spread_tasks, multi_event, pace_factors)
        if use_cal:
            segs = _place_task_segments(
                m, t, st["busy"][m.id], ready_dt, ev_start,
                min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
                spread_tasks=spread_tasks,
                task_segments=st["task_segs"][m.id],
                blocked_windows=st["blocked"][m.id],
                pace_factors=pace_factors,
            )
            if segs is None:
                continue
        else:
            if t.start == "creation" and m.schedule is not None:
                if free_hours_between(m.schedule, ev_start, ev_start + timedelta(hours=min(t.duration, 24))) <= 0:
                    continue
            free = _free(m, ev_start, t.deadline)
            if free is not None and st["hours"][m.id] + t.work_hours > free + EPS:
                continue
        out.append(m)
    return out


def _rank(m: Member, t: Task, st: dict, start: datetime, *,
          cand_segs: Optional[list] = None, multi_event: bool = False,
          min_gap_hours: float = 0.0, preferred_gap_hours: float = 24.0,
          spread_tasks: bool = False, horizon_free: Optional[dict] = None,
          event_starts: Optional[dict] = None, pace_factors: Optional[dict] = None) -> tuple:
    ev_start = aware(event_starts[t.event_id]) if (event_starts and t.event_id in event_starts) else start
    if not (multi_event or spread_tasks or min_gap_hours > EPS or pace_factors):
        free = _free(m, ev_start, t.deadline)
        if free is not None:
            ratio = st["hours"][m.id] / max(free, 1)
        elif m.quota:
            ratio = st["count"][m.id] / m.quota
        else:
            ratio = st["count"][m.id] / UNLIMITED_QUOTA_DENOM
        return (ratio, m.id)

    work_h = _effective_work_hours(t, m.id, pace_factors)
    h_free = (horizon_free or {}).get(m.id, 0.0)
    used_hours = st["hours"][m.id] + st["live_hours"][m.id]
    if h_free > EPS:
        global_util = (used_hours + work_h) / h_free
    elif m.quota:
        global_util = (st["count"][m.id] + 1) / m.quota
    else:
        global_util = (used_hours + work_h) / 20.0

    other_hours = sum(h for ev, h in st["event_hours"][m.id].items() if ev != t.event_id)
    other_cnt = sum(c for ev, c in st["event_count"][m.id].items() if ev != t.event_id)
    cross_denom = max(h_free, 20.0)
    other_event_load = other_hours / cross_denom + 0.05 * other_cnt

    same_day = 0
    local_hours = 0.0
    proximity_penalty = 0.0
    busy = st["busy"][m.id]
    if cand_segs and busy:
        same_day = _same_day_hits(cand_segs, busy)
        win_a = cand_segs[0][0] - timedelta(hours=24)
        win_b = cand_segs[-1][1] + timedelta(hours=24)
        for x, y in busy:
            oa, ob = max(x, win_a), min(y, win_b)
            if ob > oa:
                local_hours += (ob - oa).total_seconds() / 3600
        if preferred_gap_hours > EPS:
            gap_h = _interval_gap_hours(cand_segs, busy)
            if gap_h < preferred_gap_hours:
                proximity_penalty = (preferred_gap_hours - gap_h) / preferred_gap_hours

    score = (
        global_util
        + W_CROSS_EVENT * other_event_load
        + W_SAME_DAY * same_day
        + W_LOCAL_HOURS * (local_hours / 8.0)
        + W_PROXIMITY * proximity_penalty
    )
    return (round(score, 6), st["count"][m.id], m.id)


def _flag(t: Task, flag: str, warnings: list) -> None:
    if flag not in t.flags:
        t.flags.append(flag)
    warnings.append(f"{t.id}: {flag}")


def _commit(t: Task, slot_roles: list, member_id: str, m: Member, st: dict,
            segs: Optional[list] = None, single_role_per_event: bool = False,
            pace_factors: Optional[dict] = None,
            event_start: Optional[datetime] = None) -> None:
    st["count"][member_id] += 1
    st["event_count"][member_id][t.event_id] += 1
    if t.is_live:
        w = _window(t, event_start)
        st["live_hours"][member_id] += t.duration
        st["event_hours"][member_id][t.event_id] += t.duration
        if w[0] < FAR_FUTURE:
            bisect.insort(st["busy"][member_id], w)
            st["task_segs"][member_id].append([w])
    else:
        work_h = _effective_work_hours(t, member_id, pace_factors)
        st["hours"][member_id] += work_h
        st["event_hours"][member_id][t.event_id] += work_h
        if segs:
            for seg in segs:
                bisect.insort(st["busy"][member_id], seg)
            st["task_segs"][member_id].append(list(segs))
    if single_role_per_event and slot_roles:
        key = (member_id, t.event_id)
        cur = st["event_allowed"].get(key, set(m.roles))
        st["event_allowed"][key] = cur & set(slot_roles)


def _finalize_assigned_roles(tasks: list, mem: dict, pinned_roles: dict,
                             existing_tasks: Optional[list] = None) -> dict:
    """Chốt một role cụ thể duy nhất cho mỗi (member_id, event_id) và ghi vào t.assigned_roles."""
    items_by_me = defaultdict(list)
    for t in (existing_tasks or []):
        for j, p in enumerate(t.assigned or ([t.assignee] if t.assignee else [])):
            if p in mem:
                items_by_me[(p, t.event_id)].append((t, j))
    for t in tasks:
        if t.type == "milestone":
            continue
        for j, p in enumerate(t.assigned):
            if p in mem:
                items_by_me[(p, t.event_id)].append((t, j))

    event_roles = {}
    for (mid, ev), items in items_by_me.items():
        m = mem[mid]
        # Kiểm tra xem có role nào đã được ghi sẵn từ existing_tasks không
        fixed = pinned_roles.get((mid, ev))
        if not fixed:
            for t, j in items:
                if t in (existing_tasks or []) and t.assigned_roles and j < len(t.assigned_roles) and t.assigned_roles[j]:
                    fixed = t.assigned_roles[j]
                    break
        allowed = _allowed_roles_for_items(m, items, fixed)
        if allowed:
            chosen = next((r for r in m.roles if r in allowed), sorted(allowed)[0])
        elif fixed:
            chosen = fixed
        else:
            chosen = m.roles[0] if m.roles else ""
        if chosen:
            event_roles[(mid, ev)] = chosen

    for t in tasks:
        if t.type == "milestone":
            continue
        roles_out = []
        for j, p in enumerate(t.assigned):
            if p is None:
                roles_out.append("")
                continue
            slot_roles = t.slots[j] if j < len(t.slots) else []
            chosen = event_roles.get((p, t.event_id), "")
            if chosen and (not slot_roles or chosen in slot_roles):
                roles_out.append(chosen)
            elif slot_roles and p in mem:
                match = next((r for r in mem[p].roles if r in slot_roles), "")
                roles_out.append(match)
            else:
                roles_out.append(chosen)
        t.assigned_roles = roles_out
    return event_roles


def assign_task(tasks: list, members: list, start: Optional[datetime] = None,
                improve: bool = True, slack: Optional[dict] = None, *,
                single_role_per_event: Optional[bool] = None,
                min_gap_hours: Optional[float] = None,
                preferred_gap_hours: float = 24.0,
                spread_tasks: Optional[bool] = None,
                event_starts: Optional[dict] = None,
                event_member_roles: Optional[dict] = None,
                existing_tasks: Optional[list] = None,
                pace_factors: Optional[dict] = None) -> AssignResult:
    """Gán việc cho 1 hoặc nhiều sự kiện đồng thời.
    - single_role_per_event: True => mỗi người giữ tối đa 1 role trong 1 sự kiện (mặc định tự bật khi có event_id / existing_tasks).
    - min_gap_hours: khoảng cách tối thiểu (giờ) giữa các task khác nhau của cùng 1 người (mặc định 2.0h khi đa sự kiện, 0.0h khi đơn sự kiện cũ).
    - preferred_gap_hours / spread_tasks: ưu tiên rải các task ra xa nhau và tránh dồn nhiều task cùng ngày.
    - event_starts: {event_id: datetime} mốc bắt đầu kế hoạch riêng của từng sự kiện (nếu có).
    - event_member_roles: {(member_id, event_id): role} hoặc {event_id: {member_id: role}} cố định trước.
    - existing_tasks: danh sách task đã được giao từ sự kiện đang chạy khác (tính sẵn tải, lịch bận và role).
    - pace_factors: {member_id: float} hệ số tốc độ cá nhân hiệu chỉnh từ lịch sử (nếu có).
    """
    start = aware(start) if start else datetime.now(VN_TZ)
    event_ids = {t.event_id for t in tasks} | {t.event_id for t in (existing_tasks or [])}
    multi_event = len(event_ids) > 1 or bool(existing_tasks)
    if single_role_per_event is None:
        single_role_per_event = bool(any(t.event_id for t in tasks) or event_member_roles or existing_tasks)
    if min_gap_hours is None:
        min_gap_hours = 2.0 if multi_event else 0.0
    if spread_tasks is None:
        spread_tasks = multi_event

    by = {t.id: t for t in tasks}
    mem = {m.id: m for m in members}
    pinned_roles = _normalize_pinned_roles(event_member_roles)

    st = {
        "count": {m.id: 0 for m in members},
        "hours": {m.id: 0.0 for m in members},
        "live_hours": {m.id: 0.0 for m in members},
        "busy": {m.id: [] for m in members},
        "task_segs": {m.id: [] for m in members},
        "blocked": {m.id: member_blocked_intervals(m) for m in members},
        "event_hours": {m.id: defaultdict(float) for m in members},
        "event_count": {m.id: defaultdict(int) for m in members},
        "event_allowed": {},
    }
    for (mid, ev), role in pinned_roles.items():
        if mid in mem:
            st["event_allowed"][(mid, ev)] = set(mem[mid].roles) & {role}

    # Tính horizon tham chiếu để chuẩn hóa tải toàn cục trong chế độ đa sự kiện
    horizon_end = start + timedelta(days=14)
    for t in list(tasks) + list(existing_tasks or []):
        for dt in (t.deadline, t.on_air):
            if dt is not None:
                dt_a = aware(dt)
                if dt_a > horizon_end:
                    horizon_end = dt_a
    horizon_free = {m.id: _horizon_free_hours(m, start, horizon_end) for m in members}

    # Nạp sẵn các task của sự kiện đang chạy trước đó (existing_tasks)
    est_finish = {}
    for et in (existing_tasks or []):
        if et.type == "milestone":
            continue
        ev_start = aware(event_starts[et.event_id]) if (event_starts and et.event_id in event_starts) else start
        ready_dt = _task_ready_dt(et, start, est_finish, event_starts)
        people = et.assigned or ([et.assignee] if et.assignee else [])
        max_fin = ready_dt + timedelta(hours=et.duration)
        for j, pid in enumerate(people):
            if pid not in mem:
                continue
            slot_roles = et.slots[j] if j < len(et.slots) else []
            if et.assigned_roles and j < len(et.assigned_roles) and et.assigned_roles[j]:
                slot_roles = [et.assigned_roles[j]]
            segs = _place_task_segments(
                mem[pid], et, st["busy"][pid], ready_dt, ev_start,
                min_gap_hours=0.0, preferred_gap_hours=0.0, spread_tasks=False,
                task_segments=st["task_segs"][pid],
                blocked_windows=st["blocked"][pid],
                pace_factors=pace_factors,
            )
            if segs is None and et.is_live:
                segs = [_window(et, ev_start)]
            _commit(et, slot_roles, pid, mem[pid], st, segs=segs,
                    single_role_per_event=single_role_per_event, pace_factors=pace_factors,
                    event_start=ev_start)
            if segs:
                max_fin = max(max_fin, segs[-1][1])
        est_finish[et.id] = max_fin

    result, teams, warnings = {}, {}, []
    for t in tasks:
        t.flags = [f for f in t.flags if f not in ASSIGN_FLAGS]

    def finish(t: Task, picks: list) -> None:
        t.assigned = [p for p, _ in picks]
        t.backups = [b for _, b in picks]
        t.assignee = t.assigned[0] if t.assigned else None
        t.backup = t.backups[0] if t.backups else None
        teams[t.id] = list(picks)
        result[t.id] = (t.assignee, t.backup)

    def assign_one(t: Task) -> None:
        slots = t.slots
        picks = [(None, None)] * len(slots)
        # Tiền lệ chưa có người thì không gán mù task con (khớp JS):
        # gắn cờ PREDECESSOR_UNASSIGNED và để trống mọi vị trí.
        if any(d in by and by[d].type != "milestone" and not by[d].people
               for d in t.depends_on):
            _flag(t, "PREDECESSOR_UNASSIGNED", warnings)
            ready0 = _task_ready_dt(t, start, est_finish, event_starts)
            est_finish[t.id] = ready0 + timedelta(hours=t.duration)
            finish(t, picks)
            return
        chosen = []
        fixed = {}
        ev = t.event_id
        ev_start = aware(event_starts[ev]) if (event_starts and ev in event_starts) else start
        ready_dt = _task_ready_dt(t, start, est_finish, event_starts)
        task_fin = ready_dt + timedelta(hours=t.duration)

        if t.locked and t.assignee in mem:                      # người làm bị khóa (what-if) ở vị trí đầu
            m = mem[t.assignee]
            fixed[0] = (t.assignee, t.backup)
            cur_allowed = st["event_allowed"].get((m.id, ev), set(m.roles))
            if not _role_ok(m, slots[0]):
                _flag(t, "WRONG_ROLE", warnings)
            elif single_role_per_event and not _can_take_event_role(m, slots[0], cur_allowed, True):
                _flag(t, "ROLE_CONFLICT_IN_EVENT", warnings)
            use_cal = _calendar_check_needed(m, t, min_gap_hours, spread_tasks, multi_event, pace_factors)
            segs = _place_task_segments(
                m, t, st["busy"][m.id], ready_dt, ev_start,
                min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
                spread_tasks=spread_tasks,
                task_segments=st["task_segs"][m.id],
                blocked_windows=st["blocked"][m.id],
                pace_factors=pace_factors,
            ) if use_cal else None
            _commit(t, slots[0], m.id, m, st, segs=segs,
                    single_role_per_event=single_role_per_event, pace_factors=pace_factors,
                    event_start=ev_start)
            if segs:
                task_fin = max(task_fin, segs[-1][1])
            if m.quota is not None and st["count"][m.id] > m.quota:
                _flag(t, "OVER_QUOTA", warnings)
            free = _free(m, ev_start, t.deadline)
            if not t.is_live and ((use_cal and segs is None) or (not use_cal and free is not None and st["hours"][m.id] > free + EPS)):
                _flag(t, "NO_FREE_TIME", warnings)
            picks[0] = fixed[0]
            chosen.append(m.id)

        order = [i for i in range(len(slots)) if i not in fixed]
        while order:                                            # vị trí hiếm (ít ứng viên) xử lý trước
            order.sort(key=lambda i: (len(_eligible(
                t, slots[i], members, st, start, chosen,
                single_role_per_event=single_role_per_event,
                min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
                spread_tasks=spread_tasks, multi_event=multi_event,
                est_finish=est_finish, event_starts=event_starts, pace_factors=pace_factors,
            )), i))
            i = order.pop(0)
            elig = _eligible(
                t, slots[i], members, st, start, chosen,
                single_role_per_event=single_role_per_event,
                min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
                spread_tasks=spread_tasks, multi_event=multi_event,
                est_finish=est_finish, event_starts=event_starts, pace_factors=pace_factors,
            )
            # Tính sẵn đoạn thời gian ứng viên để chấm điểm cân tải & tránh dồn lịch
            cand_segs_map = {}
            for m in elig:
                if _calendar_check_needed(m, t, min_gap_hours, spread_tasks, multi_event, pace_factors):
                    cand_segs_map[m.id] = _place_task_segments(
                        m, t, st["busy"][m.id], ready_dt, ev_start,
                        min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
                        spread_tasks=spread_tasks,
                        task_segments=st["task_segs"][m.id],
                        blocked_windows=st["blocked"][m.id],
                        pace_factors=pace_factors,
                    )
            cands = sorted(
                elig,
                key=lambda m: _rank(
                    m, t, st, start,
                    cand_segs=cand_segs_map.get(m.id),
                    multi_event=multi_event,
                    min_gap_hours=min_gap_hours,
                    preferred_gap_hours=preferred_gap_hours,
                    spread_tasks=spread_tasks,
                    horizon_free=horizon_free,
                    event_starts=event_starts,
                    pace_factors=pace_factors,
                ),
            )
            if not cands:
                role_ok = [m for m in members if _role_ok(m, slots[i])]
                if not role_ok:
                    _flag(t, "NO_ROLE_MATCH", warnings)
                elif single_role_per_event and not any(
                    _can_take_event_role(m, slots[i], st["event_allowed"].get((m.id, ev), set(m.roles)), True)
                    for m in role_ok
                ):
                    _flag(t, "ROLE_CONFLICT_IN_EVENT", warnings)
                elif all(m.quota is not None and st["count"][m.id] >= m.quota for m in role_ok):
                    _flag(t, "OVER_QUOTA", warnings)
                else:
                    _flag(t, "NO_FREE_TIME", warnings)
                continue
            best_m = cands[0]
            best_segs = cand_segs_map.get(best_m.id)
            picks[i] = (best_m.id, cands[1].id if len(cands) > 1 else None)
            _commit(t, slots[i], best_m.id, best_m, st, segs=best_segs,
                    single_role_per_event=single_role_per_event, pace_factors=pace_factors,
                    event_start=ev_start)
            if best_segs:
                task_fin = max(task_fin, best_segs[-1][1])
            chosen.append(best_m.id)

        est_finish[t.id] = task_fin
        finish(t, picks)

    for layer in topo_layers(tasks):
        pending = [by[i] for i in layer if by[i].type != "milestone"]
        while pending:
            def key(t: Task):
                counts = [len(_eligible(
                    t, r, members, st, start,
                    single_role_per_event=single_role_per_event,
                    min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
                    spread_tasks=spread_tasks, multi_event=multi_event,
                    est_finish=est_finish, event_starts=event_starts, pace_factors=pace_factors,
                )) for r in t.slots]
                dl = aware(t.deadline).timestamp() if t.deadline else float("inf")
                sl = slack.get(t.id) if slack else None
                s_val = sl.slack if sl is not None and sl.slack is not None else float("inf")
                return (min(counts), s_val, dl, t.id) if slack else (min(counts), dl, t.id)
            pending.sort(key=key)
            assign_one(pending.pop(0))

    touched, fixed = set(), set()
    if improve:                                                # bước 2 và 3: sửa bằng hoán đổi, rồi cân tải
        notes, touched, fixed = improve_assignment(
            tasks, members, start,
            single_role_per_event=single_role_per_event,
            min_gap_hours=min_gap_hours,
            preferred_gap_hours=preferred_gap_hours,
            spread_tasks=spread_tasks,
            multi_event=multi_event,
            event_starts=event_starts,
            pinned_roles=pinned_roles,
            existing_tasks=existing_tasks,
            horizon_free=horizon_free,
            pace_factors=pace_factors,
        )
        warnings = [w for w in warnings if w.split(":")[0] not in fixed] + notes

    event_roles = _finalize_assigned_roles(tasks, mem, pinned_roles, existing_tasks=existing_tasks)
    warnings += check_backups(
        tasks, members, start, fill_for=touched,
        single_role_per_event=single_role_per_event,
        min_gap_hours=min_gap_hours,
        event_starts=event_starts,
        pinned_roles=pinned_roles,
        existing_tasks=existing_tasks,
        pace_factors=pace_factors,
    )

    count = {m.id: 0 for m in members}
    hours = {m.id: 0.0 for m in members}
    event_loads = {}
    for t in tasks:
        if t.id in teams and t.assigned:
            teams[t.id] = list(zip(t.assigned, t.backups))
            result[t.id] = (t.assignee, t.backup)
        for p in t.people:
            if p in count:
                count[p] += 1
                if not t.is_live:
                    hours[p] += t.work_hours
                rec = event_loads.setdefault((p, t.event_id), {"count": 0, "hours": 0.0})
                rec["count"] += 1
                rec["hours"] += t.duration if t.is_live else t.work_hours
    return AssignResult(
        assignments=result, teams=teams, loads=count, load_hours=hours,
        warnings=warnings, event_roles=event_roles, event_loads=event_loads,
    )


def _backup_ok(t: Task, m: Member, count: dict, hours: dict, busy: dict, start: datetime, *,
               min_gap_hours: float = 0.0, single_role_per_event: bool = False,
               member_event_items: Optional[dict] = None, slot_idx: int = 0,
               pinned_roles: Optional[dict] = None, event_starts: Optional[dict] = None,
               task_segments: Optional[list] = None, pace_factors: Optional[dict] = None) -> bool:
    """Backup có nhận thay được không: đúng role (và không lệch role sự kiện), còn quota, đủ giờ rảnh, giữ min_gap và trần ngày/tuần."""
    if m.quota is not None and count[m.id] + 1 > m.quota:
        return False
    if single_role_per_event:
        items = list((member_event_items or {}).get((m.id, t.event_id), [])) + [(t, slot_idx)]
        fixed = (pinned_roles or {}).get((m.id, t.event_id))
        if not _allowed_roles_for_items(m, items, fixed):
            return False
    ev_start = aware(event_starts[t.event_id]) if (event_starts and t.event_id in event_starts) else start
    blk = member_blocked_intervals(m)
    if t.is_live:
        a, b = _window(t, ev_start)
        gap_td = timedelta(hours=min_gap_hours) if min_gap_hours > EPS else timedelta(0)
        tol = timedelta(seconds=1)
        if any(x < b + gap_td - tol and a - gap_td + tol < y for x, y in busy[m.id]):
            return False
        if m.schedule is not None and free_hours_between(m.schedule, a, b, blocked=blk) < t.duration - EPS:
            return False
        if not _live_constraints_ok(m, a, b, busy[m.id], task_segments=task_segments, blocked_windows=blk):
            return False
        return True
    if t.start == "creation" and (m.schedule is not None or blk):
        if free_hours_between(m.schedule, ev_start, ev_start + timedelta(hours=min(t.duration, 24)), blocked=blk) <= 0:
            return False
    work_h = _effective_work_hours(t, m.id, pace_factors)
    if min_gap_hours > EPS or _member_has_constraints(m) or pace_factors:
        dl = aware(t.deadline) if t.deadline is not None else None
        end_limit = dl if (dl is not None and dl > ev_start) else (None if (m.schedule is None and not _member_has_constraints(m)) else dl)
        if allocate_hours(m.schedule, busy[m.id], ev_start, work_h,
                          min_gap_hours=min_gap_hours, end_limit=end_limit,
                          blocked_windows=blk,
                          max_hours_per_day=m.max_hours_per_day,
                          max_tasks_per_day=m.max_tasks_per_day,
                          max_hours_per_week=m.max_hours_per_week,
                          task_segments=task_segments) is None:
            return False
    free = _free(m, ev_start, t.deadline)
    return free is None or hours[m.id] + work_h <= free + EPS


def check_backups(tasks: list, members: list, start: Optional[datetime] = None, fill_for=(), *,
                  single_role_per_event: Optional[bool] = None,
                  min_gap_hours: float = 0.0,
                  event_starts: Optional[dict] = None,
                  pinned_roles: Optional[dict] = None,
                  existing_tasks: Optional[list] = None,
                  pace_factors: Optional[dict] = None) -> list:
    """
    Kiểm tra từng người dự phòng sau khi giao việc xong (tải của họ lúc này mới đầy đủ).
    Không còn rảnh hoặc vi phạm 1 role/sự kiện / trần ngày-tuần thì đổi sang người khác phù hợp.
    """
    start = aware(start) if start else datetime.now(VN_TZ)
    if single_role_per_event is None:
        single_role_per_event = bool(any(t.event_id for t in tasks) or pinned_roles or existing_tasks)
    mem = {m.id: m for m in members}
    count, hours, busy = defaultdict(int), defaultdict(float), defaultdict(list)
    task_segs = defaultdict(list)
    member_event_items = defaultdict(list)

    for t in list(existing_tasks or []) + list(tasks):
        ev_start = aware(event_starts[t.event_id]) if (event_starts and t.event_id in event_starts) else start
        people = t.assigned if t.assigned else ([t.assignee] if t.assignee else [])
        for j, p in enumerate(people):
            if not p:
                continue
            count[p] += 1
            member_event_items[(p, t.event_id)].append((t, j))
            if t.is_live:
                w = _window(t, ev_start)
                if w[0] < FAR_FUTURE:
                    bisect.insort(busy[p], w)
                    task_segs[p].append([w])
            else:
                work_h = _effective_work_hours(t, p, pace_factors)
                hours[p] += work_h
                if (min_gap_hours > EPS or _member_has_constraints(mem.get(p)) or pace_factors) and p in mem:
                    dl = aware(t.deadline) if t.deadline is not None else None
                    end_limit = dl if (dl is not None and dl > ev_start) else None
                    segs = allocate_hours(
                        mem[p].schedule, busy[p], ev_start, work_h,
                        min_gap_hours=min_gap_hours, end_limit=end_limit,
                        blocked_windows=member_blocked_intervals(mem[p]),
                        max_hours_per_day=mem[p].max_hours_per_day,
                        max_tasks_per_day=mem[p].max_tasks_per_day,
                        max_hours_per_week=mem[p].max_hours_per_week,
                        task_segments=task_segs[p],
                    )
                    if segs:
                        for seg in segs:
                            bisect.insort(busy[p], seg)
                        task_segs[p].append(list(segs))

    notes = []
    for t in tasks:
        t.flags = [f for f in t.flags if f != "BACKUP_BUSY"]
        slots = t.slots
        for idx, b in enumerate(list(t.backups)):
            if b is None and t.id in fill_for and idx < len(t.assigned) and t.assigned[idx] is not None:
                alt = sorted(
                    (m for m in members if m.id not in t.people and idx < len(slots)
                     and _role_ok(m, slots[idx]) and _backup_ok(
                         t, m, count, hours, busy, start,
                         min_gap_hours=min_gap_hours, single_role_per_event=single_role_per_event,
                         member_event_items=member_event_items, slot_idx=idx,
                         pinned_roles=pinned_roles, event_starts=event_starts,
                         task_segments=task_segs[m.id], pace_factors=pace_factors)),
                    key=lambda m: (count[m.id], m.id),
                )
                if alt:
                    t.backups[idx] = alt[0].id
                    if idx == 0:
                        t.backup = alt[0].id
                continue
            if b is None or b not in mem:
                continue
            if b not in t.people and _backup_ok(
                t, mem[b], count, hours, busy, start,
                min_gap_hours=min_gap_hours, single_role_per_event=single_role_per_event,
                member_event_items=member_event_items, slot_idx=idx,
                pinned_roles=pinned_roles, event_starts=event_starts,
                task_segments=task_segs[b], pace_factors=pace_factors,
            ):
                continue
            alt = sorted(
                (m for m in members if m.id not in t.people and m.id != b and idx < len(slots)
                 and _role_ok(m, slots[idx]) and _backup_ok(
                     t, m, count, hours, busy, start,
                     min_gap_hours=min_gap_hours, single_role_per_event=single_role_per_event,
                     member_event_items=member_event_items, slot_idx=idx,
                     pinned_roles=pinned_roles, event_starts=event_starts,
                     task_segments=task_segs[m.id], pace_factors=pace_factors)),
                key=lambda m: (count[m.id], m.id),
            )
            new = alt[0].id if alt else None
            t.backups[idx] = new
            if idx == 0:
                t.backup = new
            if new:
                notes.append(f"{t.id}: người dự phòng {b} không còn rảnh/phù hợp, đổi sang {new}")
            else:
                if "BACKUP_BUSY" not in t.flags:
                    t.flags.append("BACKUP_BUSY")
                notes.append(f"{t.id}: người dự phòng {b} không còn rảnh và không có ai thay")
    return notes


# ---------------------------------------------------------------------------
# Bước 2 và 3 của thuật toán giao việc: sửa lỗi của Greedy và cân tải / rải lịch
# ---------------------------------------------------------------------------
def _util(m: Member, items: list, *, multi_event: bool = False, horizon_free: float = 0.0,
          segs: Optional[list] = None, preferred_gap_hours: float = 24.0) -> float:
    """Mức độ bận và độ dồn lịch của một người, dùng để cân tải."""
    if not multi_event:
        if m.schedule is not None:
            return sum(t.work_hours for t, _ in items if not t.is_live) / max(weekly_free_hours(m.schedule), 1)
        if m.quota:
            return len(items) / m.quota
        return len(items) / UNLIMITED_QUOTA_DENOM

    total_h = sum((t.duration if t.is_live else t.work_hours) for t, _ in items)
    if horizon_free > EPS:
        base = total_h / horizon_free
    elif m.quota:
        base = len(items) / m.quota
    else:
        base = total_h / 20.0

    # Cộng thêm phạt nếu dồn nhiều task vào cùng ngày hoặc quá sát nhau
    cluster_pen = 0.0
    if segs and len(segs) > 1:
        days = defaultdict(int)
        for a, _ in segs:
            days[aware(a).astimezone(VN_TZ).date()] += 1
        extra_same_day = sum(max(0, c - 1) for c in days.values())
        min_gap = min(
            max(0.0, (segs[i + 1][0] - segs[i][1]).total_seconds() / 3600)
            for i in range(len(segs) - 1)
        )
        prox = max(0.0, (preferred_gap_hours - min_gap) / preferred_gap_hours) if preferred_gap_hours > EPS else 0.0
        cluster_pen = 0.25 * extra_same_day + 0.20 * prox
    return base + cluster_pen


def _member_ok(m: Member, items: list, start: datetime, *,
               single_role_per_event: bool = False,
               min_gap_hours: float = 0.0,
               preferred_gap_hours: float = 24.0,
               spread_tasks: bool = False,
               multi_event: bool = False,
               pinned_roles: Optional[dict] = None,
               event_starts: Optional[dict] = None,
               pace_factors: Optional[dict] = None,
               return_segs: bool = False):
    """Tập việc này có hợp lệ với một người không (role/sự kiện, quota, lịch rảnh, blackout, trần ngày/tuần, min_gap)."""
    def _ret(ok: bool, segs: Optional[list] = None):
        return (ok, segs) if return_segs else ok

    if m.quota is not None and len(items) > m.quota:
        return _ret(False)

    if single_role_per_event:
        by_ev = defaultdict(list)
        for t, j in items:
            by_ev[t.event_id].append((t, j))
        for ev, ev_items in by_ev.items():
            fixed = (pinned_roles or {}).get((m.id, ev))
            if not _allowed_roles_for_items(m, ev_items, fixed):
                return _ret(False)
    else:
        if any(not _role_ok(m, t.slots[j]) for t, j in items):
            return _ret(False)

    lives = [t for t, _ in items if t.is_live]
    gap_td = timedelta(hours=min_gap_hours) if min_gap_hours > EPS else timedelta(0)
    tol = timedelta(seconds=1)
    blk = member_blocked_intervals(m)
    used = []
    task_segs = []
    est_finish = {}

    def _ev_start(t):
        return aware(event_starts[t.event_id]) if (event_starts and t.event_id in event_starts) else start

    for i, a in enumerate(lives):
        wa = _window(a, _ev_start(a))
        if m.schedule is not None and free_hours_between(m.schedule, *wa, blocked=blk) < a.duration - EPS:
            return _ret(False)
        if not _live_constraints_ok(m, wa[0], wa[1], used, task_segments=task_segs, blocked_windows=blk):
            return _ret(False)
        for j, b in enumerate(lives[i + 1:], start=i + 1):
            wb = _window(b, _ev_start(b))
            if wa[0] < wb[1] + gap_td - tol and wb[0] - gap_td + tol < wa[1]:
                return _ret(False)
        if wa[0] < FAR_FUTURE:
            bisect.insort(used, wa)
            task_segs.append([wa])
            est_finish[a.id] = wa[1]

    use_cal = (min_gap_hours > EPS or spread_tasks or multi_event or _member_has_constraints(m)
               or bool(pace_factors) or any(t.fixed_hour is not None for t, _ in items))
    if not use_cal:
        cum = 0.0
        for t, _ in sorted((x for x in items if not x[0].is_live),
                           key=lambda x: (x[0].deadline is None,
                                          aware(x[0].deadline).timestamp() if x[0].deadline else 0, x[0].id)):
            ev_start = aware(event_starts[t.event_id]) if (event_starts and t.event_id in event_starts) else start
            if t.start == "creation" and m.schedule is not None:
                if free_hours_between(m.schedule, ev_start, ev_start + timedelta(hours=min(t.duration, 24))) <= 0:
                    return _ret(False)
            cum += t.work_hours
            free = _free(m, ev_start, t.deadline)
            if free is not None and cum > free + EPS:
                return _ret(False)
        return _ret(True, used)

    task_spans = list(used)
    # Xếp theo thứ tự phụ thuộc trước (tiền lệ trong tập việc phải xong trước),
    # trong cùng lớp mới xét hạn nộp; ready tính từ lúc tiền lệ xong + fixed_hour.
    non_live = [x for x in items if not x[0].is_live]
    item_ids = {t.id for t, _ in items}
    ordered, done_ids, rest = [], set(est_finish), list(non_live)
    while rest:
        ready_items = [x for x in rest
                       if all(d not in item_ids or d in done_ids for d in x[0].depends_on)]
        if not ready_items:            # vòng phụ thuộc: giữ thứ tự hạn nộp, không treo
            ready_items = rest
        ready_items.sort(key=lambda x: (x[0].deadline is None,
                                        aware(x[0].deadline).timestamp() if x[0].deadline else 0, x[0].id))
        nxt = ready_items[0]
        ordered.append(nxt)
        rest.remove(nxt)
        done_ids.add(nxt[0].id)
    for t, _ in ordered:
        ev_start = _ev_start(t)
        ready_dt = _task_ready_dt(t, start, est_finish, event_starts)
        segs = _place_task_segments(
            m, t, used, ready_dt, ev_start,
            min_gap_hours=min_gap_hours, preferred_gap_hours=preferred_gap_hours,
            spread_tasks=spread_tasks, task_segments=task_segs, blocked_windows=blk,
            pace_factors=pace_factors,
        )
        if segs is None:
            return _ret(False)
        for seg in segs:
            bisect.insort(used, seg)
        if segs:
            task_segs.append(list(segs))
            bisect.insort(task_spans, (segs[0][0], segs[-1][1]))
            est_finish[t.id] = segs[-1][1]
    return _ret(True, task_spans)


def improve_assignment(tasks: list, members: list, start: datetime, *,
                       single_role_per_event: bool = False,
                       min_gap_hours: float = 0.0,
                       preferred_gap_hours: float = 24.0,
                       spread_tasks: bool = False,
                       multi_event: bool = False,
                       event_starts: Optional[dict] = None,
                       pinned_roles: Optional[dict] = None,
                       existing_tasks: Optional[list] = None,
                       horizon_free: Optional[dict] = None,
                       pace_factors: Optional[dict] = None) -> tuple:
    """
    Sửa kết quả của Greedy:
      Bước 2 - SỬA: với mỗi vị trí chưa có người, thử chuyển MỘT việc đang giao của người phù hợp sang người
               khác để dành chỗ. Chỉ nhận khi mọi ràng buộc (bao gồm 1 role/sự kiện & min_gap) vẫn đúng.
      Bước 3 - CÂN TẢI & RẢI LỊCH: chuyển việc từ người bận/dồn lịch nhất sang người nhẹ hơn nếu làm mức
               bận tối đa của cặp giảm.
    """
    mem = {m.id: m for m in members}
    holds = defaultdict(list)
    existing_holds = defaultdict(list)
    for et in (existing_tasks or []):
        if et.type == "milestone":
            continue
        for i, p in enumerate(et.assigned or ([et.assignee] if et.assignee else [])):
            if p in mem:
                existing_holds[p].append((et, i))

    for t in tasks:
        for i, p in enumerate(t.assigned):
            if p in mem:
                holds[p].append((t, i))

    def all_items(pid, cur_items):
        return existing_holds[pid] + cur_items

    def without(items, t, j):
        return [x for x in items if not (x[0] is t and x[1] == j)]

    def put(t, j, pid):
        t.assigned[j] = pid
        t.backups[j] = None
        if j == 0:
            t.assignee, t.backup = pid, None
        holds[pid].append((t, j))
        touched.add(t.id)

    def take(t, j, pid):
        holds[pid] = without(holds[pid], t, j)

    def ok_with_segs(pid, items):
        return _member_ok(
            mem[pid], all_items(pid, items), start,
            single_role_per_event=single_role_per_event,
            min_gap_hours=min_gap_hours,
            preferred_gap_hours=preferred_gap_hours,
            spread_tasks=spread_tasks,
            multi_event=multi_event,
            pinned_roles=pinned_roles,
            event_starts=event_starts,
            pace_factors=pace_factors,
            return_segs=True,
        )

    notes, touched, fixed = [], set(), set()
    order = sorted(mem)

    # ---- Bước 2: lấp các vị trí còn trống ----
    by_id = {t.id: t for t in tasks}
    for t in tasks:
        if t.type == "milestone":
            continue
        if any(d in by_id and by_id[d].type != "milestone" and not by_id[d].people
               for d in t.depends_on):
            continue                    # tiền lệ chưa có người: giữ cờ, không gán mù
        for j in range(len(t.assigned)):
            if t.assigned[j] is not None:
                continue
            placed = False
            for a in order:
                if a in t.assigned or not _role_ok(mem[a], t.slots[j]):
                    continue
                ok_a, _ = ok_with_segs(a, holds[a] + [(t, j)])
                if ok_a:
                    put(t, j, a)
                    placed = True
                    break
                for x, k in sorted(holds[a], key=lambda y: (y[0].id, y[1])):
                    if x.locked:
                        continue
                    for b in order:
                        if b == a or b in x.assigned or not _role_ok(mem[b], x.slots[k]):
                            continue
                        ok_b_new, _ = ok_with_segs(b, holds[b] + [(x, k)])
                        if not ok_b_new:
                            continue
                        ok_a_new, _ = ok_with_segs(a, without(holds[a], x, k) + [(t, j)])
                        if ok_a_new:
                            take(x, k, a)
                            x.assigned[k] = b
                            x.backups[k] = None
                            if k == 0:
                                x.assignee, x.backup = b, None
                            holds[b].append((x, k))
                            touched.add(x.id)
                            put(t, j, a)
                            notes.append(f"{x.id}: chuyển từ {a} sang {b} để {a} nhận được {t.id}")
                            placed = True
                            break
                    if placed:
                        break
                if placed:
                    break
            if placed and all(p is not None for p in t.assigned):
                t.flags = [f for f in t.flags if f not in ("NO_ROLE_MATCH", "OVER_QUOTA", "NO_FREE_TIME", "ROLE_CONFLICT_IN_EVENT")]
                fixed.add(t.id)

    # ---- Bước 3: cân tải & giảm dồn lịch ----
    h_free = horizon_free or {}
    for _ in range(200):
        segs_cache = {}
        util = {}
        for pid in mem:
            _, segs = ok_with_segs(pid, holds[pid])
            segs_cache[pid] = segs
            util[pid] = _util(
                mem[pid], all_items(pid, holds[pid]),
                multi_event=multi_event, horizon_free=h_free.get(pid, 0.0),
                segs=segs, preferred_gap_hours=preferred_gap_hours,
            )
        a = max(sorted(util), key=lambda p: util[p])
        moved = False
        for x, k in sorted(holds[a], key=lambda y: (y[0].id, y[1])):
            if x.locked:
                continue
            for b in sorted(mem, key=lambda p: (util[p], p)):
                if b == a or b in x.assigned or not _role_ok(mem[b], x.slots[k]):
                    continue
                a_after = without(holds[a], x, k)
                b_after = holds[b] + [(x, k)]
                ok_b, segs_b = ok_with_segs(b, b_after)
                if not ok_b:
                    continue
                ok_a, segs_a = ok_with_segs(a, a_after)
                if not ok_a:
                    continue
                u_a = _util(mem[a], all_items(a, a_after), multi_event=multi_event,
                            horizon_free=h_free.get(a, 0.0), segs=segs_a, preferred_gap_hours=preferred_gap_hours)
                u_b = _util(mem[b], all_items(b, b_after), multi_event=multi_event,
                            horizon_free=h_free.get(b, 0.0), segs=segs_b, preferred_gap_hours=preferred_gap_hours)
                if max(u_a, u_b) >= util[a] - 1e-9:
                    continue
                take(x, k, a)
                x.assigned[k] = b
                x.backups[k] = None
                if k == 0:
                    x.assignee, x.backup = b, None
                holds[b].append((x, k))
                touched.add(x.id)
                notes.append(f"{x.id}: chuyển từ {a} sang {b} để cân tải")
                moved = True
                break
            if moved:
                break
        if not moved:
            break
    return notes, touched, fixed
