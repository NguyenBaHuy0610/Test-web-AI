"""Cảnh báo sắp trễ / quá hạn (giờ Việt Nam)."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from .models import VN_TZ, aware, hours_between
from .slack import deadline_slack

ALERT_HOURS = 12


@dataclass
class Alert:
    task_id: str
    level: str              # "red" = quá hạn / dự kiến trễ, "yellow" = còn <= 12 giờ / sát hạn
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


def check_slack_alert(tasks: list, now: Optional[datetime] = None, slack: Optional[dict] = None,
                      threshold_hours: float = ALERT_HOURS) -> list:
    """Cảnh báo theo độ dư (slack): chưa quá hạn nhưng không kịp (slack < 0) hoặc dư rất ít (<= ngưỡng).

    Bản dựng lại (không có bản gốc trong gói nhận được): xem slack.py.
    """
    now = aware(now) if now else datetime.now(VN_TZ)
    slack = slack if slack is not None else deadline_slack(tasks, now)
    alerts = []
    for t in tasks:
        info = slack.get(t.id)
        if (t.type != "task" or t.status in ("updated", "done", "waiting_feedback")
                or info is None or info.slack is None or info.available is None or info.available < 0):
            continue                                # đã xong / đang chờ feedback / đã quá hạn (do check_deadline_alert lo)
        label = f"{t.id} ({t.name})" if t.name else t.id
        if info.slack < 0:
            alerts.append(Alert(t.id, "red", info.slack,
                                f"🔴 {label}: DỰ KIẾN TRỄ HẠN, thiếu {abs(info.slack):.1f} giờ so với chuỗi việc phải làm."))
        elif info.slack <= threshold_hours:
            alerts.append(Alert(t.id, "yellow", info.slack,
                                f"🟡 {label}: Sát hạn, chỉ còn dư {info.slack:.1f} giờ."))
    return sorted(alerts, key=lambda a: (a.hours_left, a.task_id))


def check_alerts(tasks: list, now: Optional[datetime] = None,
                 threshold_hours: float = ALERT_HOURS) -> list:
    """Cảnh báo đầy đủ: quá hạn/sắp trễ theo giờ + cảnh báo theo slack (mỗi task giữ cảnh báo nặng nhất)."""
    now = aware(now) if now else datetime.now(VN_TZ)
    merged = {a.task_id: a for a in check_deadline_alert(tasks, now, threshold_hours)}
    for a in check_slack_alert(tasks, now, threshold_hours=threshold_hours):
        cur = merged.get(a.task_id)
        if cur is None or (cur.level != "red" and a.level == "red"):
            merged[a.task_id] = a
    return sorted(merged.values(), key=lambda a: (a.hours_left, a.task_id))
