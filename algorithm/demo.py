"""Chạy thử toàn bộ chuỗi (dữ liệu giả lập). Chạy: python demo.py"""
from datetime import datetime

from taskplanner import (Member, VN_TZ, apply_deadlines, assign_task, call_ai_api,
                         check_deadline_alert, check_dependency, compute_resource_timeline, compute_timeline,
                         fill_missing_on_air, simulate_completion)

created = datetime(2026, 11, 2, 8, tzinfo=VN_TZ)         # NGƯỜI DÙNG NHẬP: bắt đầu kế hoạch (thứ Hai)
event_end = datetime(2026, 11, 9, 21, tzinfo=VN_TZ)      # NGƯỜI DÙNG NHẬP: kết thúc sự kiện

print("=== 1. AI ĐỌC BRIEF: SINH TASK, DURATION, EFFORT, ON-AIR ===")
tasks = call_ai_api("Làm sự kiện Workshop AI", plan_start=created, event_end=event_end)
for t in tasks:
    print(f"{t.id} {t.name} [{t.category}]: kéo dài {t.duration:g}h, giờ công {t.work_hours:g}h, on-air {t.on_air:%H:%M %d/%m}")

print("\n=== 2. THÀNH VIÊN VÀ LỊCH RẢNH ===")
members = [
    Member("M1", "An", roles=["design", "photo"],
           schedule={"Monday": [(8, 12), (17, 21)], "Tuesday": [(8, 12)], "Wednesday": [(18, 22)]}),
    Member("M2", "Bình", roles=["content"], schedule={"Monday": [(8, 12)], "Tuesday": [(8, 12)]}),
    Member("M3", "Chi", roles=["photo", "design"], schedule={"Thursday": [(13, 18)], "Monday": [(8, 12)]}),
    Member("M4", "Dũng", roles=["editor"], schedule={"Monday": [(8, 12)], "Tuesday": [(8, 12)]}),
]
for m in members:
    print(f"- {m.name}: {', '.join(m.roles)}")

print("\n=== 3. KIỂM TRA PHỤ THUỘC ===")
r = check_dependency(tasks)
print("Hợp lệ" if r.ok else f"Lỗi: {r.problems}")

print("\n=== 4. CODE TÍNH DEADLINE VÀ FEEDBACK TỪ ON-AIR CỦA AI ===")
fill_missing_on_air(tasks, event_end=event_end)      # chỉ chạy nếu AI sót on_air
apply_deadlines(tasks, created)
for t in tasks:
    if t.is_live:
        print(f"{t.id}: LIVE, bắt đầu {t.on_air:%H:%M %d/%m}")
    else:
        print(f"{t.id}: on-air {t.on_air:%H:%M %d/%m} | nộp nháp {t.deadline:%H:%M %d/%m} | feedback xong {t.feedback_due:%H:%M %d/%m} {t.flags or ''}")

print("\n=== 5. PHÂN CÔNG (GREEDY, TASK HIẾM TRƯỚC) ===")
res = assign_task(tasks, members, start=created)
for t in tasks:
    team = res.teams[t.id]
    desc = " + ".join(f"{p} (dự phòng {b})" for p, b in team if p)
    print(f"{t.id} ({t.name}) -> {desc}" if desc else f"{t.id} ({t.name}) -> CHƯA PHÂN CÔNG {t.flags}")

print("\n=== 6. TIMELINE ===")
tl = compute_timeline(tasks, created)
print(f"Tổng thời gian: {tl.total_hours:g}h")
for w in tl.warnings:
    print("Cảnh báo:", w)

print("\n=== 7. CẢNH BÁO 12H ===")
from datetime import timedelta
alerts = check_deadline_alert(tasks, min(t.deadline for t in tasks if t.deadline) - timedelta(hours=10))
print("\n".join(a.message for a in alerts) or "Không có cảnh báo.")

print("\n=== 8. TIMELINE THEO GIỜ RẢNH CỦA NGƯỜI LÀM ===")
rt = compute_resource_timeline(tasks, members, created, tl)
print(f"CPM (ai cũng rảnh): {rt.cpm_total_hours:g}h | theo giờ rảnh thật: {rt.total_hours:g}h (chênh {rt.delay_hours:+g}h)")
for t in tasks:
    rec = rt.schedule[t.id]
    if rec["resource_bound"]:
        print(f"{t.id}: CPM xong lúc {rec['cpm_finish']:g}h, thực tế {rec['finish']:g}h (chờ người làm rảnh)")
for w in rt.warnings:
    print("Cảnh báo:", w)

print("\n=== 9. MONTE CARLO: XÁC SUẤT KỊP HẠN ===")
sim = simulate_completion(tasks, created, runs=1000, seed=1)
print(f"Xác suất kịp mọi hạn: {sim.p_on_time:.0%} | hoàn thành p50 {sim.p50:g}h, p80 {sim.p80:g}h, p95 {sim.p95:g}h (CPM: {sim.cpm_hours:g}h)")
for tid, p_ok, crit in sim.risky[:3]:
    print(f"Dễ trễ: {tid} kịp {p_ok:.0%}, nằm trên đường găng {crit:.0%} số lần chạy")
