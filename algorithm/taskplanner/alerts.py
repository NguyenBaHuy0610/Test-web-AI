"""Cảnh báo sắp trễ / quá hạn (giờ Việt Nam)."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from .models import VN_TZ, aware, hours_between

ALERT_HOURS = 12


@dataclass
class Alert:
    task_id: str
    level: str              # "red" = quá hạn, "yellow" = còn <= 12 giờ
    hours_left: float
    message: str


def check_deadline_alert(tasks: list, now: Optional[datetime] = None,
                         threshold_hours: float = ALERT_HOURS) -> list:
    now = aware(now) if now else datetime.now(VN_TZ)
    alerts = []
    for t in tasks:
        if t.type != "task" or t.status in ("updated", "done") or t.deadline is None:
            continue
        due, what = t.deadline, ""
        if t.status == "waiting_feedback":                   # đã gửi nháp: không còn trễ nộp nháp
            if t.feedback_at is None and t.feedback_due is not None:
                due, what = t.feedback_due, " (chờ feedback)"
            elif t.on_air is not None:
                due, what = t.on_air, " (chờ bản sửa)"
            else:
                continue
        left = hours_between(now, due)
        label = (f"{t.id} ({t.name})" if t.name else t.id) + what
        if left < 0:
            alerts.append(Alert(t.id, "red", left, f"🔴 {label}: ĐÃ QUÁ HẠN {abs(left):.1f} giờ!"))
        elif left <= threshold_hours:
            alerts.append(Alert(t.id, "yellow", left, f"🟡 {label}: Sắp trễ! Còn {left:.1f} giờ."))
    return sorted(alerts, key=lambda a: (a.hours_left, a.task_id))
