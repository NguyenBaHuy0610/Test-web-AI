"""Quy trình nộp sản phẩm của một task (chỉ xử lý trạng thái; AI QUYỀN ĐƯỢC LÀM GÌ do phần phân quyền khác lo).

  todo ──bắt đầu──> doing ──gửi bản nháp──> waiting_feedback (đang đợi feedback)
        ──có feedback──> (vẫn waiting_feedback, đã có feedback)
        ──gửi bản đã sửa──> updated (cập nhật, tự động)  ──đóng task──> done

Việc on-site (giờ cố định) không có bản nháp và feedback: gửi kết quả thì chuyển thẳng sang updated.
"""
from __future__ import annotations

from datetime import datetime
from typing import Optional

from .models import VN_TZ, Task, aware

TODO, DOING, WAITING, UPDATED, DONE = "todo", "doing", "waiting_feedback", "updated", "done"
LABELS = {TODO: "Chưa làm", DOING: "Đang làm", WAITING: "Đang đợi feedback",
          UPDATED: "Đã cập nhật", DONE: "Hoàn tất"}


class WorkflowError(ValueError):
    pass


def _now(at: Optional[datetime]) -> datetime:
    return aware(at) if at else datetime.now(VN_TZ)


def _flag(task: Task, flag: str) -> None:
    if flag not in task.flags:
        task.flags.append(flag)


def start_task(task: Task) -> None:
    if task.status != TODO:
        raise WorkflowError(f"Chỉ bắt đầu được task đang ở trạng thái '{LABELS[TODO]}'")
    task.status = DOING


def submit_draft(task: Task, ref: str, at: Optional[datetime] = None) -> None:
    """Gửi bản nháp: trạng thái thành 'Đang đợi feedback'."""
    if task.is_live:
        raise WorkflowError("Việc on-site không có bản nháp, hãy gửi kết quả bằng submit_revision")
    if task.status not in (TODO, DOING):
        raise WorkflowError(f"Không gửi nháp được khi task đang '{LABELS.get(task.status, task.status)}'")
    if not ref.strip():
        raise WorkflowError("Cần đính kèm sản phẩm (link hoặc tên file)")
    at = _now(at)
    task.draft_ref, task.draft_at, task.status = ref.strip(), at, WAITING
    if task.deadline is not None and at > aware(task.deadline):
        _flag(task, "DRAFT_LATE")


def give_feedback(task: Task, note: str, at: Optional[datetime] = None, by: str = "") -> None:
    """Ghi feedback (by = id người feedback, chỉ để lưu lại). Trạng thái vẫn là đang đợi cho tới khi có bản sửa."""
    if task.status != WAITING:
        raise WorkflowError("Chỉ cho feedback khi task đang đợi feedback")
    task.feedback_note, task.feedback_at, task.feedback_by = note.strip(), _now(at), by


def submit_revision(task: Task, ref: str, at: Optional[datetime] = None) -> None:
    """Gửi bản đã sửa theo feedback: tự động chuyển sang 'Đã cập nhật'."""
    if not ref.strip():
        raise WorkflowError("Cần đính kèm sản phẩm (link hoặc tên file)")
    if task.is_live:
        if task.status not in (TODO, DOING):
            raise WorkflowError("Việc on-site này đã được cập nhật")
    else:
        if task.status != WAITING:
            raise WorkflowError("Chỉ gửi bản sửa khi task đang đợi feedback")
        if task.feedback_at is None:
            raise WorkflowError("Chưa có feedback để sửa")
    at = _now(at)
    task.final_ref, task.final_at, task.status = ref.strip(), at, UPDATED
    if task.on_air is not None and at > aware(task.on_air):
        _flag(task, "REVISION_LATE")


def mark_done(task: Task) -> None:
    if task.status != UPDATED:
        raise WorkflowError("Chỉ đóng task sau khi đã cập nhật")
    task.status = DONE
