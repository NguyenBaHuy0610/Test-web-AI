"""Gán việc bằng Greedy: task hiếm (ít ứng viên) xử lý trước, chọn Primary + Backup cho TỪNG VỊ TRÍ.
Mỗi loại task có các vị trí cần người (models.CATEGORY_ROLES): on-page cần 2 người (content + design/editor),
product cần design, on-site cần photo. Một người không giữ hai vị trí của cùng một task.
Ràng buộc: đúng role, chưa vượt quota, đủ giờ rảnh cho GIỜ CÔNG (effort) trong khoảng từ lúc bắt đầu đến
hạn nộp nháp. Việc giờ cố định (on-site / start=event) cần người rảnh đúng khung giờ và không trùng việc
giờ cố định khác của người đó. Việc creation cần người rảnh ngay lúc tạo kế hoạch.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Optional

from .availability import free_hours_between, weekly_free_hours
from .dependency import topo_layers
from .models import EPS, VN_TZ, Member, Task, aware

UNLIMITED_QUOTA_DENOM = 10                 # không có lịch/quota: tải = số bài / 10
ASSIGN_FLAGS = {"NO_ROLE_MATCH", "OVER_QUOTA", "NO_FREE_TIME", "WRONG_ROLE", "BACKUP_BUSY"}
FAR_FUTURE = datetime(2100, 1, 1, tzinfo=VN_TZ)


@dataclass
class AssignResult:
    assignments: dict      # task_id -> (primary_id | None, backup_id | None) của vị trí đầu tiên
    teams: dict            # task_id -> [(primary, backup), ...] theo từng vị trí
    loads: dict            # member_id -> số lần được giao
    load_hours: dict       # member_id -> số giờ công đã giao (không tính việc giờ cố định)
    warnings: list


def _role_ok(m: Member, roles: list) -> bool:
    return not roles or any(r in roles for r in m.roles)


def _free(m: Member, start: datetime, end: Optional[datetime]) -> Optional[float]:
    """Số giờ rảnh trong cửa sổ làm việc của task; None = không giới hạn."""
    if m.schedule is None:
        return None
    if end is None:
        return weekly_free_hours(m.schedule)
    return free_hours_between(m.schedule, start, end)


def _window(t: Task):
    a = aware(t.on_air) if t.on_air is not None else FAR_FUTURE
    return a, a + timedelta(hours=t.duration)


def _eligible(t: Task, roles: list, members: list, st: dict, start: datetime, excluded=()) -> list:
    out = []
    for m in members:
        if m.id in excluded or not _role_ok(m, roles):
            continue
        if m.quota is not None and st["count"][m.id] >= m.quota:
            continue
        if t.is_live:
            a, b = _window(t)
            if any(x < b and a < y for x, y in st["busy"][m.id]):
                continue
            if m.schedule is not None and t.on_air is not None:
                if free_hours_between(m.schedule, a, b) < t.duration - EPS:
                    continue
        else:
            if t.start == "creation" and m.schedule is not None:
                if free_hours_between(m.schedule, start, start + timedelta(hours=min(t.duration, 24))) <= 0:
                    continue
            free = _free(m, start, t.deadline)
            if free is not None and st["hours"][m.id] + t.work_hours > free + EPS:
                continue
        out.append(m)
    return out


def _rank(m: Member, t: Task, st: dict, start: datetime) -> tuple:
    free = _free(m, start, t.deadline)
    if free is not None:
        ratio = st["hours"][m.id] / max(free, 1)
    elif m.quota:
        ratio = st["count"][m.id] / m.quota
    else:
        ratio = st["count"][m.id] / UNLIMITED_QUOTA_DENOM
    return (ratio, m.id)                    # tải thấp trước; hòa thì id nhỏ trước


def _flag(t: Task, flag: str, warnings: list) -> None:
    if flag not in t.flags:
        t.flags.append(flag)
    warnings.append(f"{t.id}: {flag}")


def _commit(t: Task, member_id: str, st: dict) -> None:
    st["count"][member_id] += 1
    if t.is_live:
        st["busy"][member_id].append(_window(t))
    else:
        st["hours"][member_id] += t.work_hours


def assign_task(tasks: list, members: list, start: Optional[datetime] = None,
                improve: bool = True) -> AssignResult:
    start = aware(start) if start else datetime.now(VN_TZ)
    by = {t.id: t for t in tasks}
    mem = {m.id: m for m in members}
    st = {"count": {m.id: 0 for m in members}, "hours": {m.id: 0.0 for m in members},
          "busy": {m.id: [] for m in members}}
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
        chosen = []
        fixed = {}
        if t.locked and t.assignee in mem:                      # người làm bị khóa (what-if) ở vị trí đầu
            m = mem[t.assignee]
            fixed[0] = (t.assignee, t.backup)
            if not _role_ok(m, slots[0]):
                _flag(t, "WRONG_ROLE", warnings)
            _commit(t, m.id, st)
            if m.quota is not None and st["count"][m.id] > m.quota:
                _flag(t, "OVER_QUOTA", warnings)
            free = _free(m, start, t.deadline)
            if not t.is_live and free is not None and st["hours"][m.id] > free + EPS:
                _flag(t, "NO_FREE_TIME", warnings)
            picks[0] = fixed[0]
            chosen.append(m.id)
        order = [i for i in range(len(slots)) if i not in fixed]
        while order:                                            # vị trí hiếm (ít ứng viên) xử lý trước
            order.sort(key=lambda i: (len(_eligible(t, slots[i], members, st, start, chosen)), i))
            i = order.pop(0)
            cands = sorted(_eligible(t, slots[i], members, st, start, chosen),
                           key=lambda m: _rank(m, t, st, start))
            if not cands:
                role_ok = [m for m in members if _role_ok(m, slots[i])]
                if not role_ok:
                    _flag(t, "NO_ROLE_MATCH", warnings)
                elif all(m.quota is not None and st["count"][m.id] >= m.quota for m in role_ok):
                    _flag(t, "OVER_QUOTA", warnings)
                else:
                    _flag(t, "NO_FREE_TIME", warnings)
                continue
            picks[i] = (cands[0].id, cands[1].id if len(cands) > 1 else None)
            _commit(t, cands[0].id, st)
            chosen.append(cands[0].id)
        finish(t, picks)

    for layer in topo_layers(tasks):
        pending = [by[i] for i in layer if by[i].type != "milestone"]
        while pending:
            def key(t: Task):
                counts = [len(_eligible(t, r, members, st, start)) for r in t.slots]
                dl = aware(t.deadline).timestamp() if t.deadline else float("inf")
                return (min(counts), dl, t.id)
            pending.sort(key=key)
            assign_one(pending.pop(0))

    touched, fixed = set(), set()
    if improve:                                                # bước 2 và 3: sửa bằng hoán đổi, rồi cân tải
        notes, touched, fixed = improve_assignment(tasks, members, start)
        warnings = [w for w in warnings if w.split(":")[0] not in fixed] + notes
    warnings += check_backups(tasks, members, start, fill_for=touched)   # Backup phải còn rảnh sau khi giao xong
    count = {m.id: 0 for m in members}
    hours = {m.id: 0.0 for m in members}
    for t in tasks:
        if t.id in teams and t.assigned:
            teams[t.id] = list(zip(t.assigned, t.backups))
            result[t.id] = (t.assignee, t.backup)
        for p in t.people:
            if p in count:
                count[p] += 1
                if not t.is_live:
                    hours[p] += t.work_hours
    return AssignResult(assignments=result, teams=teams, loads=count, load_hours=hours, warnings=warnings)


def _backup_ok(t: Task, m: Member, count: dict, hours: dict, busy: dict, start: datetime) -> bool:
    """Backup có nhận thay được không: còn quota, đủ giờ rảnh cho giờ công, không trùng việc giờ cố định."""
    if m.quota is not None and count[m.id] + 1 > m.quota:
        return False
    if t.is_live:
        a, b = _window(t)
        if any(x < b and a < y for x, y in busy[m.id]):
            return False
        return not (m.schedule is not None and t.on_air is not None
                    and free_hours_between(m.schedule, a, b) < t.duration - EPS)
    if t.start == "creation" and m.schedule is not None:
        if free_hours_between(m.schedule, start, start + timedelta(hours=min(t.duration, 24))) <= 0:
            return False
    free = _free(m, start, t.deadline)
    return free is None or hours[m.id] + t.work_hours <= free + EPS


def check_backups(tasks: list, members: list, start: Optional[datetime] = None, fill_for=()) -> list:
    """
    Kiểm tra từng người dự phòng sau khi giao việc xong (tải của họ lúc này mới đầy đủ).
    Không còn rảnh thì đổi sang người khác phù hợp, không có ai thì để trống và gắn cờ BACKUP_BUSY.
    """
    start = aware(start) if start else datetime.now(VN_TZ)
    mem = {m.id: m for m in members}
    count, hours, busy = defaultdict(int), defaultdict(float), defaultdict(list)
    for t in tasks:
        for p in t.people:
            count[p] += 1
            if t.is_live:
                busy[p].append(_window(t))
            else:
                hours[p] += t.work_hours
    notes = []
    for t in tasks:
        t.flags = [f for f in t.flags if f != "BACKUP_BUSY"]
        slots = t.slots
        for idx, b in enumerate(list(t.backups)):
            if b is None and t.id in fill_for and idx < len(t.assigned) and t.assigned[idx] is not None:
                alt = sorted((m for m in members if m.id not in t.people and idx < len(slots)
                              and _role_ok(m, slots[idx]) and _backup_ok(t, m, count, hours, busy, start)),
                             key=lambda m: (count[m.id], m.id))
                if alt:
                    t.backups[idx] = alt[0].id
                    if idx == 0:
                        t.backup = alt[0].id
                continue
            if b is None or b not in mem:
                continue
            if b not in t.people and _backup_ok(t, mem[b], count, hours, busy, start):
                continue
            alt = sorted((m for m in members if m.id not in t.people and m.id != b and idx < len(slots)
                          and _role_ok(m, slots[idx]) and _backup_ok(t, m, count, hours, busy, start)),
                         key=lambda m: (count[m.id], m.id))
            new = alt[0].id if alt else None
            t.backups[idx] = new
            if idx == 0:
                t.backup = new
            if new:
                notes.append(f"{t.id}: người dự phòng {b} không còn rảnh, đổi sang {new}")
            else:
                if "BACKUP_BUSY" not in t.flags:
                    t.flags.append("BACKUP_BUSY")
                notes.append(f"{t.id}: người dự phòng {b} không còn rảnh và không có ai thay")
    return notes


# ---------------------------------------------------------------------------
# Bước 2 và 3 của thuật toán giao việc: sửa lỗi của Greedy
# ---------------------------------------------------------------------------
def _util(m: Member, items: list) -> float:
    """Mức độ bận của một người (0 đến 1+), dùng để cân tải."""
    if m.schedule is not None:
        return sum(t.work_hours for t, _ in items if not t.is_live) / max(weekly_free_hours(m.schedule), 1)
    if m.quota:
        return len(items) / m.quota
    return len(items) / UNLIMITED_QUOTA_DENOM


def _member_ok(m: Member, items: list, start: datetime) -> bool:
    """Tập việc này có hợp lệ với một người không (không phụ thuộc thứ tự giao)."""
    if m.quota is not None and len(items) > m.quota:
        return False
    if any(not _role_ok(m, t.slots[j]) for t, j in items):
        return False
    lives = [t for t, _ in items if t.is_live]
    for i, a in enumerate(lives):
        wa = _window(a)
        if m.schedule is not None and a.on_air is not None and free_hours_between(m.schedule, *wa) < a.duration - EPS:
            return False
        if any(wa[0] < _window(b)[1] and _window(b)[0] < wa[1] for b in lives[i + 1:]):
            return False
    cum = 0.0
    for t, _ in sorted((x for x in items if not x[0].is_live),
                       key=lambda x: (x[0].deadline is None,
                                      aware(x[0].deadline).timestamp() if x[0].deadline else 0, x[0].id)):
        if t.start == "creation" and m.schedule is not None:
            if free_hours_between(m.schedule, start, start + timedelta(hours=min(t.duration, 24))) <= 0:
                return False
        cum += t.work_hours
        free = _free(m, start, t.deadline)
        if free is not None and cum > free + EPS:
            return False
    return True


def improve_assignment(tasks: list, members: list, start: datetime) -> tuple:
    """
    Sửa kết quả của Greedy (Greedy giao từng việc một và không bao giờ quay lại):
      Bước 2 - SỬA: với mỗi vị trí chưa có người, thử chuyển MỘT việc đang giao của người phù hợp sang người
               khác để dành chỗ (chuỗi hoán đổi một bước). Chỉ nhận khi mọi ràng buộc vẫn đúng.
      Bước 3 - CÂN TẢI: chuyển việc từ người bận nhất sang người nhẹ hơn nếu làm mức bận tối đa của cặp giảm.
    Việc bị khóa (locked) không bị chuyển. Trả về (ghi chú, id task bị đổi, id task đã được giải quyết).
    """
    mem = {m.id: m for m in members}
    holds = defaultdict(list)
    for t in tasks:
        for i, p in enumerate(t.assigned):
            if p in mem:
                holds[p].append((t, i))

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

    notes, touched, fixed = [], set(), set()
    order = sorted(mem)

    # ---- Bước 2: lấp các vị trí còn trống ----
    for t in tasks:
        if t.type == "milestone":
            continue
        for j in range(len(t.assigned)):
            if t.assigned[j] is not None:
                continue
            placed = False
            for a in order:
                if a in t.assigned or not _role_ok(mem[a], t.slots[j]):
                    continue
                if _member_ok(mem[a], holds[a] + [(t, j)], start):
                    put(t, j, a)
                    placed = True
                    break
                for x, k in sorted(holds[a], key=lambda y: (y[0].id, y[1])):
                    if x.locked:
                        continue
                    for b in order:
                        if b == a or b in x.assigned or not _role_ok(mem[b], x.slots[k]):
                            continue
                        if (_member_ok(mem[b], holds[b] + [(x, k)], start)
                                and _member_ok(mem[a], without(holds[a], x, k) + [(t, j)], start)):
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
                t.flags = [f for f in t.flags if f not in ("NO_ROLE_MATCH", "OVER_QUOTA", "NO_FREE_TIME")]
                fixed.add(t.id)

    # ---- Bước 3: cân tải ----
    for _ in range(200):
        util = {pid: _util(mem[pid], holds[pid]) for pid in mem}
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
                if max(_util(mem[a], a_after), _util(mem[b], b_after)) >= util[a] - 1e-9:
                    continue
                if _member_ok(mem[b], b_after, start) and _member_ok(mem[a], a_after, start):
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
