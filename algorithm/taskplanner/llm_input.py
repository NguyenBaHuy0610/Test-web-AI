"""Nhận dữ liệu task do AI sinh (CSV) và KIỂM TRA bằng code (sai khuôn thì từ chối).

AI chỉ sinh ĐẦU VÀO: duration, effort, on_air, start, complexity, roles, depends_on.
Deadline và feedback do code tính sau đó (deadlines.py), AI không quyết định.

Cột CSV: id,name,duration,roles,depends_on,complexity,on_air,start,effort,category
- duration: thời gian TRÔI QUA của task, ghi giờ hoặc "2d" = 2 ngày.
- effort: giờ công người làm thật sự (có thể ghi "1d"); để trống = bằng duration; không được lớn hơn duration.
- on_air: dạng "2026-11-09 08:00" (giờ VN); để trống thì hệ thống tự suy từ lúc sự kiện bắt đầu.
- start: "creation" = bắt đầu ngay khi tạo kế hoạch, "event" = bắt đầu lúc sự kiện bắt đầu, trống = khi phụ thuộc xong.
- category: onpage (content + design/editor), product (design, in ấn), onsite (photo, giờ cố định). Có category thì
  không cần cột roles. Task onsite không có hạn nộp nháp/feedback; on_air trống thì lấy lúc sự kiện bắt đầu.
- Trong ô nhiều giá trị dùng dấu ';' (ví dụ roles = "design;photo").
"""
from __future__ import annotations

import csv
import io
from datetime import datetime
from typing import Optional

from .models import Task, aware, round_hours

REQUIRED_COLUMNS = ["id", "name", "duration", "depends_on", "complexity"]
MAX_DURATION_HOURS = 24 * 14      # lớn hơn 14 ngày thì nhiều khả năng AI sinh sai
VALID_START = ("", "creation", "event")
VALID_CATEGORY = ("", "onpage", "product", "onsite")


class NeedMoreInfo(ValueError):
    """AI không tự giả định mà hỏi lại người dùng (thiếu ngày bắt đầu/kết thúc sự kiện...)."""


def build_ai_prompt(brief: str, plan_start: datetime, event_end: Optional[datetime] = None,
                    event_start: Optional[datetime] = None) -> str:
    """Prompt gửi AI. Người dùng chỉ nhập 2 mốc: bắt đầu kế hoạch và kết thúc sự kiện.
    AI tự sinh on_air cho từng task dựa trên thời lượng và phụ thuộc, không được tự giả định mốc."""
    def f(dt):
        return aware(dt).strftime("%Y-%m-%d %H:%M") if dt else "(chưa cung cấp)"
    start_line = f"- Sự kiện bắt đầu (nếu có): {f(event_start)}\n" if event_start else ""
    return f"""Bạn là trợ lý lập kế hoạch cho ban truyền thông CLB. Chỉ trả về CSV, không giải thích.

Mốc thời gian (giờ Việt Nam) do người dùng nhập:
- Bắt đầu kế hoạch (lúc tạo sự kiện): {f(plan_start)}
{start_line}- Kết thúc sự kiện: {f(event_end)}

Quy tắc:
1. Brief bên dưới LÀ nội dung sự kiện người dùng đã nhập khi tạo sự kiện: KHÔNG hỏi lại về nội dung, mục đích hay hình thức.
   Nếu thiếu lúc bắt đầu kế hoạch hoặc lúc kết thúc sự kiện, KHÔNG tự giả định. Chỉ trả về đúng một dòng: CAN_HOI: <câu hỏi>,
   và chỉ hỏi phần còn thiếu, bằng lời người dùng hiểu: "Ngày bắt đầu lên bài đầu tiên" và "Ngày đăng bài cuối cùng (recap)".
2. Bạn tự sinh on_air cho MỌI task dựa trên thời lượng và phụ thuộc: on_air phải đủ muộn để task kịp làm xong
   (cộng dồn duration của chuỗi phụ thuộc tính từ lúc bắt đầu kế hoạch), cộng thêm 1 đến 2 ngày nộp nháp và feedback
   (vật phẩm in ấn cộng thêm 2 ngày in). Không task nào được muộn hơn lúc kết thúc sự kiện.
   Lúc kết thúc sự kiện chính là on_air của task cuối cùng: ít nhất một task phải có on_air đúng bằng lúc đó.
   Tuyệt đối không đặt on_air trước lúc bắt đầu kế hoạch. Task nào độc lập thì cho chạy song song, không xếp thành một chuỗi.
3. category: onpage (bài đăng), product (vật phẩm in ấn), onsite (quay chụp tại chỗ, tự đặt on_air là giờ diễn ra).
4. duration: thời gian trôi qua của task. effort: giờ công người làm thật sự, không lớn hơn duration.
   Cả hai là SỐ GIỜ NGUYÊN, tối thiểu 1 (1, 2, 3...), hoặc ghi 2d = 2 ngày. Không dùng số lẻ như 0.5 hay 0.25.
5. KHÔNG tự đặt hạn nộp nháp hay hạn feedback, hệ thống sẽ tính.

6. Nếu ghi cột roles thì CHỈ dùng 5 giá trị: editor, content, design, photo, technician. "Manager"/trưởng ban không phải role.

Cột CSV: id,name,duration,roles,depends_on,complexity,on_air,start,effort,category
on_air dạng 2026-11-09 08:00. Ô nhiều giá trị ngăn bằng dấu ';'.

Brief:
{brief}
"""


def missing_info(brief: str, plan_start: Optional[datetime] = None, event_end: Optional[datetime] = None) -> list:
    """Những thông tin còn thiếu, hỏi bằng code (không tốn lượt gọi AI). Brief lấy từ ô mô tả khi tạo sự kiện."""
    questions = []
    if not (brief or "").strip():
        questions.append("Tóm tắt nội dung sự kiện (mục đích, hình thức, hoạt động chính)")
    if plan_start is None:
        questions.append("Ngày bắt đầu lên bài đầu tiên")
    if event_end is None:
        questions.append("Ngày đăng bài cuối cùng (recap)")
    return questions


def retry_message(plan) -> Optional[str]:
    """Nếu kế hoạch có lỗi do AI sinh (on_air quá sát, vòng phụ thuộc...) thì tạo lời nhắn bảo AI sinh lại."""
    issues = list(plan.errors)
    if plan.ok:
        for t in plan.tasks:
            for flag in t.flags:
                if flag in ("INFEASIBLE", "COMPRESSED"):
                    issues.append(f"{t.id}: {flag}, on_air quá sát lúc bắt đầu kế hoạch hoặc quá ngắn so với duration")
        issues += plan.timeline.warnings
        issues += [w for w in plan.warnings if "on-air" in w or "kết thúc sự kiện" in w]
    if not issues:
        return None
    return ("Kế hoạch bạn sinh có lỗi. Hãy sửa on_air, duration hoặc depends_on rồi trả lại CSV mới:\n- "
            + "\n- ".join(issues))


def _split(cell: str) -> list:
    return [x.strip() for x in (cell or "").split(";") if x.strip()]


def _hours(cell: str) -> float:
    """'4' -> 4 giờ, '2d' -> 48 giờ."""
    cell = (cell or "").strip().lower()
    if cell.endswith("d"):
        return float(cell[:-1]) * 24
    return float(cell)


def tasks_from_csv(text: str, plan_start: Optional[datetime] = None,
                   event_end: Optional[datetime] = None,
                   max_duration: float = MAX_DURATION_HOURS) -> list:
    if text.strip().upper().startswith("CAN_HOI"):
        raise NeedMoreInfo(text.strip().split(":", 1)[-1].strip() or "AI cần thêm thông tin")
    reader = csv.DictReader(io.StringIO(text.strip()))
    missing = [c for c in REQUIRED_COLUMNS if c not in (reader.fieldnames or [])]
    if missing:
        raise ValueError(f"Thiếu cột: {', '.join(missing)}")

    tasks, errors, seen = [], [], set()
    for n, row in enumerate(reader, start=2):
        tid = (row["id"] or "").strip()
        if not tid:
            errors.append(f"Dòng {n}: thiếu id")
            continue
        if tid in seen:
            errors.append(f"Dòng {n}: id trùng {tid}")
        seen.add(tid)
        where = f"Dòng {n} ({tid})"
        try:
            duration = _hours(row["duration"])
            if duration <= 0:
                raise ValueError
        except (TypeError, ValueError):
            errors.append(f"{where}: duration phải là số > 0 (giờ, hoặc 2d = 2 ngày)")
            continue
        if duration > max_duration:
            errors.append(f"{where}: duration {duration:g}h vượt {max_duration:g}h, nghi AI sinh sai")
            continue

        effort = None
        raw_effort = (row.get("effort") or "").strip()
        if raw_effort:
            try:
                effort = _hours(raw_effort)
                if effort <= 0:
                    raise ValueError
            except ValueError:
                errors.append(f"{where}: effort phải là số > 0")
                continue
            if effort > duration + 1e-9:
                errors.append(f"{where}: effort {effort:g}h lớn hơn thời lượng {duration:g}h")
                continue

        try:
            complexity = int(row["complexity"])
            if complexity not in (1, 2, 3):
                raise ValueError
        except (TypeError, ValueError):
            errors.append(f"{where}: complexity phải là 1, 2 hoặc 3")
            continue

        start = (row.get("start") or "").strip().lower()
        if not start and (row.get("live") or "").strip().lower() in ("yes", "y", "1", "có", "co"):
            start = "event"                                   # tương thích cột live cũ
        if start not in VALID_START:
            errors.append(f"{where}: start phải là creation, event hoặc để trống")
            continue

        category = (row.get("category") or "").strip().lower()
        if category not in VALID_CATEGORY:
            errors.append(f"{where}: category phải là onpage, product, onsite hoặc để trống")
            continue

        on_air = None
        raw = (row.get("on_air") or "").strip()
        if raw:
            try:
                on_air = aware(datetime.fromisoformat(raw.replace(" ", "T")))
            except ValueError:
                errors.append(f"{where}: on_air phải có dạng 2026-11-09 08:00")
                continue
            if plan_start is not None and on_air < aware(plan_start):
                errors.append(f"{where}: on_air nằm trước lúc bắt đầu kế hoạch")
                continue
            if event_end is not None and on_air > aware(event_end):
                errors.append(f"{where}: on_air nằm sau ngày kết thúc sự kiện")
                continue

        duration = round_hours(duration)                          # số giờ luôn là số nguyên (0.33h -> 1h)
        effort = round_hours(effort) if effort is not None else None
        tasks.append(Task(id=tid, name=(row["name"] or "").strip(), duration=duration, effort=effort,
                          roles_required=_split(row.get("roles")), depends_on=_split(row["depends_on"]),
                          complexity=complexity, start=start, on_air=on_air, category=category))
    if errors:
        raise ValueError("\n".join(errors))
    return tasks


def call_ai_api(user_brief: str, plan_start: Optional[datetime] = None,
                event_end: Optional[datetime] = None) -> list:
    """GIẢ LẬP LLM (stub cho demo). Bản thật: gọi Gemini với build_ai_prompt, nhận CSV rồi đưa qua tasks_from_csv.
    AI tự sinh on_air cho từng task; code kiểm tra khoảng thời gian và tính khả thi."""
    fake_csv = (
        "id,name,duration,roles,depends_on,complexity,on_air,start,effort,category\n"
        "T1,Bài đăng mở đơn,2,,,1,2026-11-05 08:00,creation,,onpage\n"
        "T2,Thiết kế standee,2d,,,3,2026-11-08 12:00,creation,8,product\n"
        "T3,Chụp workshop,3,,,2,2026-11-09 08:00,,,onsite\n"
        "T4,Giấy chứng nhận,3d,,,2,2026-11-08 12:00,,3,product\n"
        "T5,Photoshoot BGK,2,,,2,2026-11-05 14:00,,,onsite\n"
    )
    return tasks_from_csv(fake_csv, plan_start, event_end)
