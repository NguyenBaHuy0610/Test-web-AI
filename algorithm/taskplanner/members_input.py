"""Đọc và kiểm tra dữ liệu thành viên.

Chuyên môn (roles) chỉ có 5 giá trị: editor, content, design, photo, technician.
Chức vụ như "Manager"/trưởng ban KHÔNG phải role: bị bỏ khỏi roles (phân quyền do phần khác xử lý).
"""
from __future__ import annotations

from dataclasses import dataclass, field

from .models import Member

ALL_ROLES = ("editor", "content", "design", "photo", "technician")

# Tên gọi khác của cùng một role ("Video" trong dữ liệu cũ nghĩa là editor)
ROLE_ALIASES = {"edit": "editor", "editor": "editor", "video": "editor", "content": "content",
                "design": "design", "designer": "design", "photo": "photo", "technician": "technician"}
# Những từ chỉ chức vụ, không phải chuyên môn
POSITION_WORDS = {"manager", "head", "admin", "trưởng ban", "truong ban", "leader"}
# "All" = làm được mọi việc = đủ cả 5 role
ALL_WORDS = {"all", "tất cả", "tat ca"}


@dataclass
class NormalizedRoles:
    roles: list = field(default_factory=list)
    notes: list = field(default_factory=list)    # điều đã tự bỏ hoặc chuyển đổi
    unknown: list = field(default_factory=list)  # giá trị không thuộc 5 role


def normalize_roles(raw) -> NormalizedRoles:
    """raw: danh sách hoặc chuỗi 'Content, Manager' (ngăn bằng dấu phẩy hoặc chấm phẩy)."""
    if isinstance(raw, str):
        raw = [x for part in raw.split(";") for x in part.split(",")]
    out = NormalizedRoles()
    for item in raw or []:
        word = str(item).strip()
        key = word.lower()
        if not key:
            continue
        if key in POSITION_WORDS:
            out.notes.append(f"'{word}' là chức vụ, không phải role nên đã bỏ khỏi roles")
        elif key in ALL_WORDS:
            out.roles += [r for r in ALL_ROLES if r not in out.roles]
        elif key in ROLE_ALIASES:
            r = ROLE_ALIASES[key]
            if r not in out.roles:
                out.roles.append(r)
        else:
            out.unknown.append(word)
    return out


def member_from_dict(d: dict, strict: bool = True) -> Member:
    """Tạo Member từ dữ liệu nhập. strict=True: role lạ bị từ chối kèm thông báo rõ ràng."""
    n = normalize_roles(d.get("roles"))
    if n.unknown and strict:
        raise ValueError(f"Thành viên {d.get('id') or d.get('name')}: role không hợp lệ {n.unknown}. "
                         f"Chỉ có 5 role: {', '.join(ALL_ROLES)}")
    return Member(id=str(d["id"]), name=d.get("name", ""), roles=n.roles, schedule=d.get("schedule"),
                  quota=d.get("quota"))
