"""Dữ liệu cho bảng kế hoạch trên giao diện: số thứ tự liên tục 1, 2, 3..., giờ làm số nguyên, không có cột đường găng."""
from __future__ import annotations

from .models import format_hours, round_hours
from .workflow import LABELS


def plan_rows(plan, members=None, sort_by_on_air: bool = False) -> list:
    names = {m.id: (m.name or m.id) for m in (members or [])}
    tasks = list(plan.tasks)
    if sort_by_on_air:
        tasks.sort(key=lambda t: (t.on_air is None, t.on_air))
    rows = []
    for n, t in enumerate(tasks, start=1):
        rows.append({
            "stt": n,                                            # luôn 1, 2, 3... bất kể id
            "id": t.id,
            "name": t.name,
            "category": t.category,
            "duration": format_hours(t.duration), "duration_hours": round_hours(t.duration),
            "effort": format_hours(t.work_hours), "effort_hours": round_hours(t.work_hours),
            "people": [names.get(p, p) for p in t.people],
            "backups": [names.get(b, b) for b in t.backups if b] or ([names.get(t.backup, t.backup)] if t.backup else []),
            "on_air": t.on_air, "deadline": t.deadline, "feedback_due": t.feedback_due,
            "status": LABELS.get(t.status, t.status),
            "flags": list(t.flags),
        })
    return rows
