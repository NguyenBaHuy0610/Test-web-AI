"""Chạy thử lập lịch ĐỒNG THỜI 4 sự kiện trong cùng khoảng thời gian. Chạy: python demo_multi_event.py"""
from datetime import datetime, timedelta

from taskplanner import Event, Member, Task, VN_TZ, plan_multi_events

PS = datetime(2026, 11, 2, 8, tzinfo=VN_TZ)  # Thứ Hai 02/11 08:00

members = [
    Member("M1", "An", roles=["editor", "content"],
           schedule={"Monday": [(8, 12), (17, 21)], "Wednesday": [(8, 12), (18, 22)], "Friday": [(8, 12)]}),
    Member("M2", "Bình", roles=["content", "design"],
           schedule={"Tuesday": [(8, 12), (14, 18)], "Thursday": [(8, 12), (14, 18)], "Saturday": [(9, 13)]}),
    Member("M3", "Chi", roles=["design", "photo"],
           schedule={"Monday": [(13, 18)], "Wednesday": [(13, 18)], "Friday": [(13, 18)], "Sunday": [(8, 12)]}),
    Member("M4", "Dũng", roles=["editor", "photo"],
           schedule={"Tuesday": [(13, 18)], "Thursday": [(13, 18)], "Saturday": [(13, 18)], "Sunday": [(13, 18)]}),
    Member("M5", "Hà", roles=["content", "design", "editor"],
           schedule={"Monday": [(8, 12)], "Tuesday": [(8, 12)], "Thursday": [(8, 12)], "Friday": [(8, 12)]}),
]

events = [
    Event(
        id="EVT_A", name="Workshop AI",
        plan_start=PS, event_start=PS + timedelta(days=6, hours=1), event_end=PS + timedelta(days=6, hours=10),
        tasks=[
            Task("T1", "Bài mở đơn Workshop", duration=2, effort=2, roles_required=["content"], on_air=PS + timedelta(days=3)),
            Task("T2", "Trailer Workshop", duration=4, effort=3, roles_required=["editor"], on_air=PS + timedelta(days=5)),
            Task("T3", "Poster Workshop", duration=3, effort=2, roles_required=["design"], depends_on=["T1"], on_air=PS + timedelta(days=5, hours=6)),
            Task("T4", "Chụp ảnh Workshop", duration=3, roles_required=["photo"], start="event"),
        ],
    ),
    Event(
        id="EVT_B", name="Minigame Online",
        plan_start=PS + timedelta(days=1), event_start=PS + timedelta(days=8), event_end=PS + timedelta(days=9),
        tasks=[
            Task("T1", "Luật chơi Minigame", duration=2, effort=2, roles_required=["content"], on_air=PS + timedelta(days=5)),
            Task("T2", "Banner Minigame", duration=3, effort=2, roles_required=["design"], on_air=PS + timedelta(days=6)),
            Task("T3", "Clip công bố giải", duration=3, effort=2, roles_required=["editor"], depends_on=["T1"], on_air=PS + timedelta(days=9)),
        ],
    ),
    Event(
        id="EVT_C", name="Talkshow Hướng nghiệp",
        plan_start=PS + timedelta(days=1), event_start=PS + timedelta(days=9, hours=6), event_end=PS + timedelta(days=9, hours=12),
        tasks=[
            Task("T1", "Profile diễn giả", duration=2, effort=2, roles_required=["content"], on_air=PS + timedelta(days=6)),
            Task("T2", "Standee Talkshow", duration=4, effort=3, roles_required=["design"], on_air=PS + timedelta(days=8)),
            Task("T3", "Quay Talkshow", duration=3, roles_required=["photo"], start="event"),
        ],
    ),
    Event(
        id="EVT_D", name="Recap Tuyển quân",
        plan_start=PS + timedelta(days=2), event_start=PS + timedelta(days=11), event_end=PS + timedelta(days=11),
        tasks=[
            Task("T1", "Kịch bản Recap", duration=2, effort=2, roles_required=["content"], on_air=PS + timedelta(days=8)),
            Task("T2", "Dựng video Recap", duration=4, effort=3, roles_required=["editor"], depends_on=["T1"], on_air=PS + timedelta(days=11)),
            Task("T3", "Ảnh bìa Recap", duration=2, effort=2, roles_required=["design"], on_air=PS + timedelta(days=11)),
        ],
    ),
]

plan = plan_multi_events(events, members, now=PS, min_gap_hours=2.0, preferred_gap_hours=24.0)
print("OK:", plan.ok, "| Tổng task:", len(plan.tasks))

print("\n=== PHÂN CÔNG THEO SỰ KIỆN ===")
for ev_id, info in plan.events.items():
    print(f"\n[{ev_id}] {info['event'].name}")
    for t in info["tasks"]:
        rec = plan.resource_timeline.schedule.get(t.id, {})
        segs = rec.get("segments", {}).get(t.assignee, [])
        seg_txt = ", ".join(f"{a:%d/%m %H:%M}-{b:%H:%M}" for a, b in segs) or "chưa xếp"
        role_txt = t.assigned_roles[0] if t.assigned_roles else ""
        print(f"  - {t.id} ({t.name}): {t.assignee} [{role_txt}] | lịch làm: {seg_txt} | dự phòng: {t.backup}")

print("\n=== THỐNG KÊ THEO THÀNH VIÊN ===")
for mid, s in plan.member_summary.items():
    print(
        f"- {mid} ({s['name']}): {s['total_tasks']} task ({s['total_hours']:g}h) | "
        f"role/sự kiện={s['roles_by_event']} | min_gap={s['min_gap_hours']}h | max_task/ngày={s['max_tasks_in_day']}"
    )

if plan.warnings:
    print("\n=== CẢNH BÁO ===")
    for w in plan.warnings:
        print("-", w)
