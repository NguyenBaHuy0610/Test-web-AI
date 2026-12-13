"""Độ dư thời gian (slack) tới hạn nộp của từng task.

slack = (số giờ từ `now` tới deadline) - (số giờ công việc còn phải làm theo chuỗi phụ thuộc, tính cả task đó).
slack < 0  : dù mọi người làm liên tục cũng không kịp hạn.
slack nhỏ  : task sát hạn, nên được xếp người sớm (assign_task dùng làm khóa ưu tiên).

LƯU Ý: file này được DỰNG LẠI từ cách gọi trong replan.py, multi_event.py, assignment.py
vì bản gốc không có trong gói nhận được. Nếu có bản gốc thì thay thế file này.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from .models import aware, hours_between

DONE_STATUSES = ("updated", "done")


@dataclass
class SlackInfo:
    task_id: str
    slack: Optional[float]          # giờ dư; None = task không có deadline
    available: Optional[float]      # giờ từ now tới deadline (âm = đã quá hạn)
    required: float                 # giờ công việc còn lại theo chuỗi phụ thuộc (gồm chính task)

    @property
    def is_critical(self) -> bool:
        return self.slack is not None and self.slack <= 0


def _remaining(task) -> float:
    """Giờ còn phải làm của chính task (task đã xong = 0)."""
    if getattr(task, "status", "todo") in DONE_STATUSES:
        return 0.0
    return max(0.0, float(task.duration or 0.0))


def deadline_slack(tasks: list, now: Optional[datetime] = None) -> dict:
    """Trả về {task_id: SlackInfo} cho mọi task (type == "task" mới có slack, milestone thì slack = None)."""
    base = aware(now) if now is not None else None
    by_id = {t.id: t for t in tasks}
    memo: dict = {}

    def chain(tid: str, trail: tuple) -> float:
        """Đường dài nhất (giờ) từ các task chưa xong dẫn tới tid, tính cả tid."""
        if tid in memo:
            return memo[tid]
        t = by_id.get(tid)
        if t is None or tid in trail:           # phụ thuộc không tồn tại / vòng lặp: bỏ qua
            return 0.0
        deps = [chain(d, trail + (tid,)) for d in (t.depends_on or [])]
        total = _remaining(t) + (max(deps) if deps else 0.0)
        memo[tid] = total
        return total

    result = {}
    for t in tasks:
        required = chain(t.id, ())
        if base is None or t.type != "task" or t.deadline is None:
            result[t.id] = SlackInfo(t.id, None, None, required)
            continue
        available = hours_between(base, t.deadline)
        result[t.id] = SlackInfo(t.id, round(available - required, 2), round(available, 2), required)
    return result
