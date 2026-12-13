"""Chỉnh sửa kế hoạch: xóa task cha và nối lại phụ thuộc (hướng B)."""
from __future__ import annotations

import copy
from datetime import datetime

from .models import VN_TZ, Task, aware

EDITABLE = {"name", "duration", "effort", "roles_required", "depends_on", "complexity", "category",
            "start", "on_air", "deadline", "feedback_due", "status", "role_slots"}


def renumber_tasks(tasks: list, prefix: str = "T", sort_by_on_air: bool = False) -> tuple:
    """
    Đánh lại id liên tục T1, T2, T3... (không còn T1.1) và cập nhật depends_on theo id mới.
    Trả về (danh_sách_mới, bảng_đổi_id cũ -> mới).
    """
    order = list(tasks)
    if sort_by_on_air:
        far = datetime(2100, 1, 1, tzinfo=VN_TZ)
        order = [t for _, t in sorted(enumerate(tasks), key=lambda x: (aware(x[1].on_air) if x[1].on_air else far, x[0]))]
    mapping = {t.id: f"{prefix}{i}" for i, t in enumerate(order, start=1)}
    out = []
    for t in order:
        n = copy.deepcopy(t)
        n.id = mapping[t.id]
        n.depends_on = [mapping[d] for d in t.depends_on if d in mapping]
        out.append(n)
    return out, mapping


def delete_task(tasks: list, task_id: str, skip: bool = False, renumber: bool = False) -> tuple:
    """
    Xóa task: task con thừa hưởng phụ thuộc của task bị xóa (A->B->C, xóa B => C phụ thuộc A).
    Mốc template không xóa được, chỉ 'bỏ qua' (skip=True) với cách nối lại giống nhau.
    Trả về (danh_sách_mới, ghi_chú).
    """
    target = next((t for t in tasks if t.id == task_id), None)
    if target is None:
        raise ValueError(f"Không có task {task_id}")
    if target.source == "template" and not skip:
        raise ValueError(f"{task_id} là mốc template: không xóa, hãy dùng skip=True")

    new, notes = [], []
    for t in tasks:
        if t.id == task_id:
            continue
        t = copy.deepcopy(t)
        if task_id in t.depends_on:
            merged = [d for d in t.depends_on if d != task_id]
            for d in target.depends_on:
                if d not in merged and d != t.id:
                    merged.append(d)
            t.depends_on = merged
            notes.append((t.id, merged))
        new.append(t)
    if renumber:
        new, mapping = renumber_tasks(new)
        notes = [(mapping[i], [mapping[d] for d in m]) for i, m in notes]
    notes = [f"{i} được nối lại: phụ thuộc {m or 'không có'}" for i, m in notes]
    return new, notes


def edit_task(tasks: list, task_id: str, changes: dict) -> Task:
    """Sửa task tại chỗ. Chỉ cho sửa các trường trong EDITABLE (kết quả giao việc phải do thuật toán tính)."""
    t = next((x for x in tasks if x.id == task_id), None)
    if t is None:
        raise ValueError(f"Không có task {task_id}")
    bad = set(changes) - EDITABLE
    if bad:
        raise ValueError(f"Không được sửa trường: {', '.join(sorted(bad))}")
    for k, v in changes.items():
        setattr(t, k, v)
    return t


def add_task(tasks: list, task: Task, after: str = None, renumber: bool = False) -> list:
    """Thêm task mới. after = chèn ngay sau task đó; renumber = đánh lại T1, T2, T3..."""
    if any(t.id == task.id for t in tasks):
        raise ValueError(f"Trùng id {task.id}")
    pos = len(tasks)
    if after is not None:
        idx = next((i for i, t in enumerate(tasks) if t.id == after), None)
        if idx is None:
            raise ValueError(f"Không có task {after}")
        pos = idx + 1
    out = list(tasks[:pos]) + [task] + list(tasks[pos:])
    return renumber_tasks(out)[0] if renumber else out
