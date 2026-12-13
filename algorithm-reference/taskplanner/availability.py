"""Tính giờ rảnh và phân bổ khung giờ làm việc từ lịch rảnh hằng tuần,
có hỗ trợ ngày nghỉ/khung bận đột xuất và giới hạn tải theo ngày/tuần.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Optional

from .models import EPS, VN_TZ, aware

WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
DEFAULT_HORIZON_DAYS = 400


def weekly_free_hours(schedule: dict) -> float:
    """Tổng giờ rảnh của một tuần."""
    return float(sum(e - s for slots in schedule.values() for s, e in slots))


def merge_intervals(intervals: list) -> list:
    """Gộp các khoảng thời gian (start, end) chồng nhau hoặc liền kề."""
    if not intervals:
        return []
    pts = sorted((aware(a).astimezone(VN_TZ), aware(b).astimezone(VN_TZ)) for a, b in intervals if b > a)
    if not pts:
        return []
    out = [pts[0]]
    for a, b in pts[1:]:
        if a <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def pad_intervals(used: list, gap_hours: float = 0.0) -> list:
    """Nới rộng mỗi đoạn đã bận thêm gap_hours về hai phía để đảm bảo khoảng nghỉ giữa các task."""
    if not used:
        return []
    if gap_hours <= EPS:
        return merge_intervals(used)
    gap = timedelta(hours=gap_hours)
    return merge_intervals([(aware(a) - gap, aware(b) + gap) for a, b in used if b > a])


def _parse_dt(val) -> datetime:
    if isinstance(val, datetime):
        return aware(val).astimezone(VN_TZ)
    return aware(datetime.fromisoformat(str(val).strip().replace(" ", "T"))).astimezone(VN_TZ)


def member_blocked_intervals(member) -> list:
    """Gộp blackout_dates (cả ngày) và unavailable_windows (khung bận đột xuất) của thành viên."""
    if member is None:
        return []
    raw = []
    for d in getattr(member, "blackout_dates", None) or []:
        if isinstance(d, datetime):
            dd = aware(d).astimezone(VN_TZ).date()
        elif isinstance(d, date):
            dd = d
        else:
            dd = date.fromisoformat(str(d).strip()[:10])
        a = datetime(dd.year, dd.month, dd.day, tzinfo=VN_TZ)
        raw.append((a, a + timedelta(days=1)))
    for item in getattr(member, "unavailable_windows", None) or []:
        if isinstance(item, (tuple, list)) and len(item) >= 2:
            a, b = _parse_dt(item[0]), _parse_dt(item[1])
            if b > a:
                raw.append((a, b))
    return merge_intervals(raw)


def free_hours_between(schedule: Optional[dict], start: datetime, end: datetime,
                       blocked: Optional[list] = None) -> float:
    """Giờ rảnh thật sự nằm trong khoảng [start, end] (trừ các khung bận đột xuất nếu có)."""
    start, end = aware(start).astimezone(VN_TZ), aware(end).astimezone(VN_TZ)
    if end <= start:
        return 0.0
    if schedule is None:
        if not blocked:
            return (end - start).total_seconds() / 3600
        return sum((fb - fa).total_seconds() / 3600 for fa, fb in subtract_intervals(start, end, merge_intervals(blocked)))

    total = 0.0
    blk = merge_intervals(blocked) if blocked else []
    day = start.replace(hour=0, minute=0, second=0, microsecond=0)
    while day < end:
        for s, e in schedule.get(WEEKDAYS[day.weekday()], []):
            a = max(day + timedelta(hours=s), start)
            b = min(day + timedelta(hours=e), end)
            if b > a:
                if blk:
                    total += sum((fb - fa).total_seconds() / 3600 for fa, fb in subtract_intervals(a, b, blk))
                else:
                    total += (b - a).total_seconds() / 3600
        day += timedelta(days=1)
    return total


def free_windows(schedule: Optional[dict], t0: datetime, horizon_days: int = DEFAULT_HORIZON_DAYS,
                 end_limit: Optional[datetime] = None):
    """Sinh các khoảng rảnh (a, b) theo thứ tự thời gian kể từ t0 (tùy chọn dừng ở end_limit)."""
    t0 = aware(t0).astimezone(VN_TZ)
    end_cap = aware(end_limit).astimezone(VN_TZ) if end_limit is not None else t0 + timedelta(days=horizon_days)
    if end_cap <= t0:
        return
    if schedule is None:
        yield t0, end_cap
        return
    day0 = t0.replace(hour=0, minute=0, second=0, microsecond=0)
    cur_day = day0
    limit_day = day0 + timedelta(days=horizon_days)
    hard_stop = min(end_cap, limit_day)
    while cur_day < hard_stop:
        for s, e in sorted(schedule.get(WEEKDAYS[cur_day.weekday()], [])):
            a = max(cur_day + timedelta(hours=s), t0)
            b = min(cur_day + timedelta(hours=e), hard_stop)
            if b > a:
                yield a, b
        cur_day += timedelta(days=1)


def subtract_intervals(a: datetime, b: datetime, blocked: list):
    """Phần của [a, b) chưa bị chiếm bởi các đoạn trong blocked (đã sắp và gộp)."""
    cur = a
    for x, y in blocked:
        if y <= cur:
            continue
        if x >= b:
            break
        if x > cur:
            yield cur, x
        cur = max(cur, y)
    if cur < b:
        yield cur, b


def _split_by_day(a: datetime, b: datetime):
    """Tách khoảng [a, b) qua ranh giới 00:00 (giờ VN) để áp giới hạn ngày/tuần chính xác."""
    cur = aware(a).astimezone(VN_TZ)
    end = aware(b).astimezone(VN_TZ)
    while cur < end:
        nxt = cur.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
        piece_end = min(end, nxt)
        if piece_end > cur:
            yield cur, piece_end
        cur = piece_end


def usage_stats(used: list, task_segments: Optional[list] = None) -> tuple:
    """Tính (day_hours, week_hours, day_task_counts) từ danh sách đoạn bận hiện có."""
    day_hours = defaultdict(float)
    week_hours = defaultdict(float)
    day_task_counts = defaultdict(int)

    for seg in used:
        for pa, pb in _split_by_day(seg[0], seg[1]):
            h = (pb - pa).total_seconds() / 3600
            d = pa.date()
            day_hours[d] += h
            iso = d.isocalendar()
            week_hours[(iso[0], iso[1])] += h

    if task_segments is not None:
        for t_segs in task_segments:
            days_touched = set()
            for a, b in t_segs:
                for pa, _ in _split_by_day(a, b):
                    days_touched.add(pa.date())
            for d in days_touched:
                day_task_counts[d] += 1
    else:
        for seg in used:
            for pa, _ in _split_by_day(seg[0], seg[1]):
                day_task_counts[pa.date()] += 1
                break
    return day_hours, week_hours, day_task_counts


def allocate_hours(schedule: Optional[dict], used: list, t0: datetime, hours: float,
                   min_gap_hours: float = 0.0, end_limit: Optional[datetime] = None,
                   horizon_days: int = DEFAULT_HORIZON_DAYS, *,
                   blocked_windows: Optional[list] = None,
                   max_hours_per_day: Optional[float] = None,
                   max_tasks_per_day: Optional[int] = None,
                   max_hours_per_week: Optional[float] = None,
                   task_segments: Optional[list] = None):
    """Rót `hours` giờ công vào giờ rảnh còn trống kể từ t0:
    - cách các đoạn trong used ít nhất min_gap_hours
    - né blocked_windows (nghỉ phép/lịch bận đột xuất)
    - tôn trọng giới hạn max_hours_per_day, max_tasks_per_day, max_hours_per_week
    Trả về danh sách [(start, end), ...] hoặc None nếu không đủ giờ trước end_limit / horizon."""
    t0 = aware(t0).astimezone(VN_TZ)
    if hours <= EPS:
        return []
    blocked = pad_intervals(used, min_gap_hours)
    if blocked_windows:
        blocked = merge_intervals(blocked + list(blocked_windows))

    has_caps = (max_hours_per_day is not None or max_tasks_per_day is not None or max_hours_per_week is not None)
    if has_caps:
        day_hours, week_hours, day_task_counts = usage_stats(used, task_segments=task_segments)
        cur_day_h = defaultdict(float)
        cur_week_h = defaultdict(float)
        cur_days = set()

    remaining, segs = hours, []
    for a, b in free_windows(schedule, t0, horizon_days=horizon_days, end_limit=end_limit):
        for fa, fb in subtract_intervals(a, b, blocked):
            if not has_caps:
                take = min(remaining, (fb - fa).total_seconds() / 3600)
                if take > EPS:
                    segs.append((fa, fa + timedelta(hours=take)))
                    remaining -= take
                    if remaining <= EPS:
                        return segs
                continue

            for pa, pb in _split_by_day(fa, fb):
                d = pa.date()
                iso = d.isocalendar()
                wk = (iso[0], iso[1])
                if max_tasks_per_day is not None and d not in cur_days and day_task_counts[d] >= max_tasks_per_day:
                    continue
                cap = remaining
                if max_hours_per_day is not None:
                    cap = min(cap, max_hours_per_day - (day_hours[d] + cur_day_h[d]))
                if max_hours_per_week is not None:
                    cap = min(cap, max_hours_per_week - (week_hours[wk] + cur_week_h[wk]))
                if cap <= EPS:
                    continue
                take = min(cap, (pb - pa).total_seconds() / 3600)
                if take > EPS:
                    segs.append((pa, pa + timedelta(hours=take)))
                    remaining -= take
                    cur_days.add(d)
                    cur_day_h[d] += take
                    cur_week_h[wk] += take
                    if remaining <= EPS:
                        return segs
    return None


def _interval_gap_hours(segs: list, used: list) -> float:
    """Khoảng cách nhỏ nhất (giờ) từ tập đoạn segs tới bất kỳ đoạn nào trong used."""
    if not segs or not used:
        return float("inf")
    s0, e0 = segs[0][0], segs[-1][1]
    best = float("inf")
    for x, y in used:
        if e0 <= x:
            best = min(best, (x - e0).total_seconds() / 3600)
        elif y <= s0:
            best = min(best, (s0 - y).total_seconds() / 3600)
        else:
            return 0.0
    return best


def _same_day_hits(segs: list, used: list) -> int:
    """Số đoạn trong used rơi cùng ngày (giờ VN) với bất kỳ đoạn nào trong segs."""
    if not segs or not used:
        return 0
    seg_days = set()
    for a, b in segs:
        d = aware(a).astimezone(VN_TZ).date()
        end_d = aware(b - timedelta(seconds=1)).astimezone(VN_TZ).date() if b > a else d
        while d <= end_d:
            seg_days.add(d)
            d += timedelta(days=1)
    hits = 0
    for x, y in used:
        d = aware(x).astimezone(VN_TZ).date()
        end_d = aware(y - timedelta(seconds=1)).astimezone(VN_TZ).date() if y > x else d
        while d <= end_d:
            if d in seg_days:
                hits += 1
                break
            d += timedelta(days=1)
    return hits


def allocate_hours_spread(schedule: Optional[dict], used: list, t0: datetime, hours: float,
                          min_gap_hours: float = 0.0, preferred_gap_hours: float = 24.0,
                          end_limit: Optional[datetime] = None,
                          horizon_days: int = DEFAULT_HORIZON_DAYS, *,
                          blocked_windows: Optional[list] = None,
                          max_hours_per_day: Optional[float] = None,
                          max_tasks_per_day: Optional[int] = None,
                          max_hours_per_week: Optional[float] = None,
                          task_segments: Optional[list] = None):
    """Đặt giờ làm vào các ngày/khung ít dồn task nhất (ưu tiên tránh trùng ngày và tăng giãn cách tới preferred_gap_hours),
    nhưng vẫn đảm bảo không trễ quá end_limit (nếu có) và không vượt trần ngày/tuần hoặc lịch bận đột xuất."""
    t0 = aware(t0).astimezone(VN_TZ)
    kw = dict(
        blocked_windows=blocked_windows,
        max_hours_per_day=max_hours_per_day,
        max_tasks_per_day=max_tasks_per_day,
        max_hours_per_week=max_hours_per_week,
        task_segments=task_segments,
    )
    earliest = allocate_hours(schedule, used, t0, hours, min_gap_hours=min_gap_hours,
                              end_limit=end_limit, horizon_days=horizon_days, **kw)
    if earliest is None or not used or preferred_gap_hours <= min_gap_hours + EPS or hours <= EPS:
        return earliest

    scan_end = aware(end_limit).astimezone(VN_TZ) if end_limit is not None else t0 + timedelta(days=30)
    candidates = {t0}
    pref_td = timedelta(hours=preferred_gap_hours)
    gap_td = timedelta(hours=min_gap_hours)
    for _, y in used:
        ya = aware(y).astimezone(VN_TZ)
        if ya + gap_td >= t0 and ya + gap_td < scan_end:
            candidates.add(ya + gap_td)
        if ya + pref_td >= t0 and ya + pref_td < scan_end:
            candidates.add(ya + pref_td)
    for a, _ in free_windows(schedule, t0, horizon_days=min(horizon_days, 60), end_limit=scan_end):
        candidates.add(a)
    # Khi schedule=None nhưng có giới hạn giờ/ngày hoặc blackout, thêm mốc 08:00 mỗi ngày trong scan_end
    if schedule is None and (max_hours_per_day is not None or max_tasks_per_day is not None or blocked_windows):
        d = t0.replace(hour=8, minute=0, second=0, microsecond=0)
        while d < scan_end and d < t0 + timedelta(days=60):
            if d >= t0:
                candidates.add(d)
            d += timedelta(days=1)

    best_segs = earliest
    best_score = None
    for cand_t0 in sorted(candidates):
        segs = allocate_hours(schedule, used, cand_t0, hours, min_gap_hours=min_gap_hours,
                              end_limit=end_limit, horizon_days=horizon_days, **kw)
        if segs is None:
            continue
        day_hits = _same_day_hits(segs, used)
        gap_h = min(_interval_gap_hours(segs, used), preferred_gap_hours)
        score = (day_hits, -round(gap_h, 4), segs[-1][1])
        if best_score is None or score < best_score:
            best_score = score
            best_segs = segs
            if day_hits == 0 and gap_h >= preferred_gap_hours - EPS:
                break
    return best_segs
