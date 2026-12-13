import unittest
from datetime import datetime, timedelta

from taskplanner import (
    Event,
    Member,
    Task,
    VN_TZ,
    assign_task,
    calibrate_from_history,
    calibrate_member_pace,
    compute_resource_timeline,
    find_schedule_conflicts,
    plan_multi_events,
    rebalance_events,
    replan,
    suggest_fixes,
)

PS = datetime(2026, 11, 2, 8, tzinfo=VN_TZ)  # Thứ Hai 08:00


class MultiEventTest(unittest.TestCase):
    def test_one_role_per_event_but_different_roles_across_events(self):
        # M1 có cả 2 role [editor, content]; chỉ có 1 mình M1 làm được edit ở A và content ở B,
        # còn trong cùng sự kiện A thì M1 không được nhận cả edit lẫn content.
        m1 = Member("M1", "An", roles=["editor", "content"])
        m2 = Member("M2", "Bình", roles=["content"])

        ev_a = Event(
            id="EVT_A",
            name="Sự kiện A",
            plan_start=PS,
            event_end=PS + timedelta(days=7),
            tasks=[
                Task("A1", "Edit video A", duration=2, roles_required=["editor"], on_air=PS + timedelta(days=4)),
                Task("A2", "Viết bài A", duration=2, roles_required=["content"], on_air=PS + timedelta(days=5)),
            ],
        )
        ev_b = Event(
            id="EVT_B",
            name="Sự kiện B",
            plan_start=PS,
            event_end=PS + timedelta(days=10),
            tasks=[
                Task("B1", "Viết bài B", duration=2, roles_required=["content"], on_air=PS + timedelta(days=8)),
            ],
        )

        # Ở A: M1 bắt buộc làm A1 (editor) -> M1 bị khóa role editor trong A -> A2 (content) phải giao cho M2,
        # trong khi ở B: M1 hoàn toàn có thể nhận B1 với role content!
        plan = plan_multi_events([ev_a, ev_b], [m1, m2], now=PS)
        self.assertTrue(plan.ok)
        by_id = {t.id: t for t in plan.tasks}
        self.assertEqual(by_id["A1"].assignee, "M1")
        self.assertEqual(by_id["A2"].assignee, "M2")
        self.assertEqual(plan.assignment.event_roles[("M1", "EVT_A")], "editor")

        # Kiểm tra tường minh: M1 có thể giữ role khác ở EVT_B khi A chỉ có mình M1 giữ editor và B chỉ có M1 giữ content
        ev_b_only_m1 = Event(
            id="EVT_B",
            name="Sự kiện B",
            plan_start=PS,
            event_end=PS + timedelta(days=10),
            tasks=[Task("B1", "Viết bài B", duration=2, roles_required=["content"], on_air=PS + timedelta(days=8))],
        )
        ev_a_only_edit = Event(
            id="EVT_A",
            name="Sự kiện A",
            plan_start=PS,
            event_end=PS + timedelta(days=7),
            tasks=[Task("A1", "Edit video A", duration=2, roles_required=["editor"], on_air=PS + timedelta(days=4))],
        )
        plan2 = plan_multi_events([ev_a_only_edit, ev_b_only_m1], [m1], now=PS)
        self.assertTrue(plan2.ok)
        self.assertEqual(plan2.assignment.event_roles[("M1", "EVT_A")], "editor")
        self.assertEqual(plan2.assignment.event_roles[("M1", "EVT_B")], "content")

    def test_same_event_blocks_second_role_for_same_person(self):
        # Chỉ có 1 thành viên đa năng M1 [editor, content], cả 2 task cùng nằm trong EVT_A -> không được gán cả 2 role cho M1
        m1 = Member("M1", "An", roles=["editor", "content"])
        ev_a = Event(
            id="EVT_A",
            plan_start=PS,
            event_end=PS + timedelta(days=7),
            tasks=[
                Task("A1", duration=2, roles_required=["editor"], on_air=PS + timedelta(days=4)),
                Task("A2", duration=2, roles_required=["content"], on_air=PS + timedelta(days=6)),
            ],
        )
        plan = plan_multi_events([ev_a], [m1], now=PS)
        by_id = {t.id: t for t in plan.tasks}
        assigned_count = sum(1 for t in by_id.values() if t.assignee == "M1")
        self.assertEqual(assigned_count, 1)
        unassigned = [t for t in by_id.values() if t.assignee is None][0]
        self.assertIn("ROLE_CONFLICT_IN_EVENT", unassigned.flags)

    def test_respects_pinned_event_member_roles(self):
        m1 = Member("M1", roles=["editor", "content"])
        m2 = Member("M2", roles=["editor", "content"])
        ev = Event(
            id="EVT_A",
            plan_start=PS,
            event_end=PS + timedelta(days=7),
            member_roles={"M1": "content", "M2": "editor"},
            tasks=[
                Task("T1", duration=2, roles_required=["editor"], on_air=PS + timedelta(days=4)),
                Task("T2", duration=2, roles_required=["content"], on_air=PS + timedelta(days=5)),
            ],
        )
        plan = plan_multi_events([ev], [m1, m2], now=PS)
        by_id = {t.id: t for t in plan.tasks}
        self.assertEqual(by_id["T1"].assignee, "M2")
        self.assertEqual(by_id["T2"].assignee, "M1")

    def test_no_overlap_and_min_gap_between_tasks(self):
        # M1 chỉ rảnh Thứ Hai 08:00-12:00 (4h). Hai task mỗi task 2h đều rảnh vào Thứ Hai, nhưng min_gap_hours=2
        # -> M1 có thể làm tối đa ở 08-10 và 12-14 (không có 12-14 nên M1 chỉ làm được 1 task ở T2),
        # task thứ hai phải chuyển sang M2 (hoặc sang ngày khác).
        m1 = Member("M1", roles=["content"], schedule={"Monday": [(8, 12)]})
        m2 = Member("M2", roles=["content"], schedule={"Monday": [(8, 12)]})
        t1 = Task("A1", event_id="EVT_A", duration=2, effort=2, roles_required=["content"], deadline=PS + timedelta(hours=4))
        t2 = Task("B1", event_id="EVT_B", duration=2, effort=2, roles_required=["content"], deadline=PS + timedelta(hours=4))

        res = assign_task([t1, t2], [m1, m2], start=PS, min_gap_hours=2.0)
        self.assertNotEqual(t1.assignee, t2.assignee)
        self.assertEqual({t1.assignee, t2.assignee}, {"M1", "M2"})
        self.assertEqual(res.loads["M1"], 1)
        self.assertEqual(res.loads["M2"], 1)

    def test_min_gap_rejects_near_live_tasks(self):
        # Hai task live cách nhau chỉ 1h (< min_gap_hours=2h) -> không được giao cùng 1 người
        m1 = Member("M1", roles=["photo"], schedule={"Friday": [(8, 18)]})
        m2 = Member("M2", roles=["photo"], schedule={"Friday": [(8, 18)]})
        live1 = Task("L1", event_id="EVT_A", duration=2, category="onsite", start="event",
                     on_air=PS + timedelta(days=4, hours=1))   # Thứ Sáu 09:00-11:00
        live2 = Task("L2", event_id="EVT_B", duration=2, category="onsite", start="event",
                     on_air=PS + timedelta(days=4, hours=4))   # Thứ Sáu 12:00-14:00 (cách 1h!)
        assign_task([live1, live2], [m1, m2], start=PS, min_gap_hours=2.0)
        self.assertEqual({live1.assignee, live2.assignee}, {"M1", "M2"})

    def test_busy_in_event_a_gets_fewer_tasks_in_event_b(self):
        # M1 đã làm 3 task (12h) trong EVT_A (existing_tasks). M2 chưa có việc ở EVT_A, lịch rảnh bằng nhau.
        # Khi lập lịch EVT_B và EVT_C, M2 phải nhận phần lớn việc của B/C để cân tải liên sự kiện.
        sched = {d: [(8, 12), (13, 17)] for d in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]}
        m1 = Member("M1", roles=["design"], schedule=sched)
        m2 = Member("M2", roles=["design"], schedule=sched)

        existing_a = [
            Task(f"EA_{i}", event_id="EVT_A", duration=4, effort=4, roles_required=["design"],
                 assigned=["M1"], assigned_roles=["design"], assignee="M1", locked=True,
                 deadline=PS + timedelta(days=2 + i))
            for i in range(3)
        ]
        ev_b = Event(
            id="EVT_B",
            plan_start=PS,
            event_end=PS + timedelta(days=10),
            tasks=[
                Task(f"B{i}", duration=4, effort=4, roles_required=["design"],
                     on_air=PS + timedelta(days=5 + i))
                for i in range(3)
            ],
        )
        plan = plan_multi_events([ev_b], [m1, m2], now=PS, existing_tasks=existing_a)
        self.assertTrue(plan.ok)
        self.assertGreater(plan.assignment.loads["M2"], plan.assignment.loads["M1"])

    def test_spread_across_days_instead_of_clustering(self):
        # Một thành viên có lịch rảnh T2..T6 (mỗi ngày 8-12). 2 task độc lập 2h hạn T6 -> nên rải ra 2 ngày khác nhau!
        sched = {d: [(8, 12)] for d in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]}
        m1 = Member("M1", roles=["content"], schedule=sched)
        ev_a = Event(
            id="EVT_A",
            plan_start=PS,
            event_end=PS + timedelta(days=7),
            tasks=[Task("A1", duration=2, effort=2, roles_required=["content"], on_air=PS + timedelta(days=5))],
        )
        ev_b = Event(
            id="EVT_B",
            plan_start=PS,
            event_end=PS + timedelta(days=7),
            tasks=[Task("B1", duration=2, effort=2, roles_required=["content"], on_air=PS + timedelta(days=5))],
        )
        plan = plan_multi_events([ev_a, ev_b], [m1], now=PS, min_gap_hours=2.0, preferred_gap_hours=24.0, spread_tasks=True)
        self.assertTrue(plan.ok)
        self.assertEqual(plan.member_summary["M1"]["max_tasks_in_day"], 1)
        self.assertGreaterEqual(plan.member_summary["M1"]["min_gap_hours"], 20.0)

    def test_four_concurrent_events_and_id_collision_handling(self):
        # 4 sự kiện chạy cùng lúc và cả 4 đều dùng ID local T1, T2, T3
        sched_a = {"Monday": [(8, 12)], "Wednesday": [(8, 12)], "Friday": [(8, 12)]}
        sched_b = {"Tuesday": [(8, 12)], "Thursday": [(8, 12)], "Saturday": [(8, 12)]}
        members = [
            Member("M1", "An", roles=["content", "editor"], schedule=sched_a),
            Member("M2", "Bình", roles=["content", "design"], schedule=sched_b),
            Member("M3", "Chi", roles=["design", "photo"], schedule=sched_a),
            Member("M4", "Dũng", roles=["editor", "photo"], schedule=sched_b),
            Member("M5", "Hà", roles=["content", "design", "editor"], schedule=sched_a),
        ]
        events = []
        for idx in range(1, 5):
            ev_start = PS + timedelta(days=idx - 1)
            events.append(Event(
                id=f"EVT_{idx}",
                name=f"Sự kiện {idx}",
                plan_start=ev_start,
                event_start=ev_start + timedelta(days=7),
                event_end=ev_start + timedelta(days=8),
                tasks=[
                    Task("T1", f"Caption {idx}", duration=2, effort=2, roles_required=["content"],
                         on_air=ev_start + timedelta(days=4)),
                    Task("T2", f"Poster {idx}", duration=4, effort=2, roles_required=["design"],
                         depends_on=["T1"], on_air=ev_start + timedelta(days=6)),
                    Task("T3", f"Chụp ảnh {idx}", duration=2, roles_required=["photo"],
                         start="event", on_air=ev_start + timedelta(days=7)),
                ],
            ))
        plan = plan_multi_events(events, members, now=PS)
        self.assertTrue(plan.ok)
        self.assertEqual(len(plan.events), 4)
        self.assertEqual(len(plan.tasks), 12)
        # Không có xung đột lịch hay vi phạm 1 role/sự kiện
        conflicts = find_schedule_conflicts(plan.tasks, plan.resource_timeline, members,
                                            min_gap_hours=2.0, single_role_per_event=True)
        self.assertEqual(conflicts, [])
        for m_stat in plan.member_summary.values():
            if m_stat["min_gap_hours"] is not None:
                self.assertGreaterEqual(m_stat["min_gap_hours"], 2.0 - 1e-6)

    def test_rebalance_existing_moves_todo_keeps_doing_and_locked(self):
        # M1 đang cầm 2 task ở EVT_A: EA_todo (status="todo", mở khóa) và EA_doing (status="doing").
        # Thêm EVT_B có task nặng B1 chỉ mình M1 làm được (role photo), còn M2 làm được content.
        # Khi bật rebalance_existing=True, EA_todo chuyển sang M2 để nhường tải/lịch cho B1, còn EA_doing giữ nguyên M1!
        sched = {d: [(8, 12)] for d in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]}
        m1 = Member("M1", "An", roles=["content", "photo"], schedule=sched)
        m2 = Member("M2", "Bình", roles=["content"], schedule=sched)

        ea_doing = Task("EA_DOING", event_id="EVT_A", duration=4, effort=4, roles_required=["content"],
                        status="doing", assignee="M1", assigned=["M1"], assigned_roles=["content"],
                        deadline=PS + timedelta(days=2))
        ea_todo = Task("EA_TODO", event_id="EVT_A", duration=4, effort=4, roles_required=["content"],
                       status="todo", assignee="M1", assigned=["M1"], assigned_roles=["content"],
                       deadline=PS + timedelta(days=4))
        ev_b = Event(
            id="EVT_B",
            plan_start=PS,
            event_end=PS + timedelta(days=5),
            tasks=[
                Task("B1", "Chụp EVT_B", duration=4, effort=4, roles_required=["photo"],
                     on_air=PS + timedelta(days=4)),
            ],
        )

        plan = rebalance_events([ev_b], [m1, m2], existing_tasks=[ea_doing, ea_todo], now=PS)
        self.assertTrue(plan.ok)
        by_ext = {t.id: t for t in plan.existing_tasks}
        self.assertEqual(by_ext["EA_DOING"].assignee, "M1")
        self.assertEqual(by_ext["EA_TODO"].assignee, "M2")
        self.assertEqual(len(plan.reassigned_existing), 1)
        self.assertEqual(plan.reassigned_existing[0]["task_id"], "EA_TODO")
        self.assertEqual(plan.reassigned_existing[0]["to"], ["M2"])

    def test_daily_weekly_caps_and_blackout_windows(self):
        # M1 rảnh T2..T6 mỗi ngày 08-16 (8h/ngày), nhưng đặt trần: max 3h/ngày, max 1 task/ngày, max 5h/tuần,
        # và nghỉ đột xuất cả ngày Thứ Hai (2026-11-02) + khung Thứ Ba 08:00-11:00.
        sched = {d: [(8, 16)] for d in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]}
        m1 = Member(
            "M1", "An", roles=["content"], schedule=sched,
            max_hours_per_day=3.0, max_tasks_per_day=1, max_hours_per_week=5.0,
            blackout_dates=["2026-11-02"],
            unavailable_windows=[(datetime(2026, 11, 3, 8, tzinfo=VN_TZ), datetime(2026, 11, 3, 11, tzinfo=VN_TZ))],
        )
        ev = Event(
            id="EVT_CAP",
            plan_start=PS,
            event_end=PS + timedelta(days=14),
            tasks=[
                Task("T1", duration=4, effort=4, roles_required=["content"], on_air=PS + timedelta(days=12)),
                Task("T2", duration=4, effort=4, roles_required=["content"], on_air=PS + timedelta(days=13)),
            ],
        )
        plan = plan_multi_events([ev], [m1], now=PS, min_gap_hours=2.0, spread_tasks=False)
        self.assertTrue(plan.ok)
        summary = plan.member_summary["M1"]
        self.assertLessEqual(summary["max_hours_in_day"], 3.0 + 1e-6)
        self.assertLessEqual(summary["max_tasks_in_day"], 1)
        self.assertLessEqual(summary["max_hours_in_week"], 5.0 + 1e-6)
        # Kiểm tra không có segment nào rơi vào blackout 2026-11-02 hay unavailable Thứ Ba 08-11
        segs = [s for rec in plan.resource_timeline.schedule.values() for s in rec.get("segments", {}).get("M1", [])]
        for a, b in segs:
            self.assertNotEqual(a.astimezone(VN_TZ).strftime("%Y-%m-%d"), "2026-11-02")
            if a.astimezone(VN_TZ).strftime("%Y-%m-%d") == "2026-11-03":
                self.assertGreaterEqual(a.astimezone(VN_TZ).hour, 11)
        self.assertEqual(find_schedule_conflicts(plan.tasks, plan.resource_timeline, [m1], min_gap_hours=2.0), [])

    def test_blackout_blocks_live_task_assignment(self):
        live_dt = datetime(2026, 11, 6, 9, tzinfo=VN_TZ)
        m1 = Member("M1", roles=["photo"], blackout_dates=["2026-11-06"])
        m2 = Member("M2", roles=["photo"])
        ev = Event(
            id="EVT_LIVE",
            plan_start=PS,
            event_start=live_dt,
            event_end=live_dt + timedelta(hours=3),
            tasks=[Task("L1", roles_required=["photo"], duration=2, start="event", on_air=live_dt)],
        )
        plan = plan_multi_events([ev], [m1, m2], now=PS)
        self.assertEqual(plan.tasks[0].assignee, "M2")

    def test_history_calibration_pace_and_simulation(self):
        # M1 thường làm chậm 1.5x, M2 nhanh 0.8x -> hiệu chỉnh từ lịch sử sẽ tính đúng member_pace và phản ánh vào tải/simulation
        history = [
            {"complexity": 2, "planned_hours": 4, "actual_hours": 6.0, "lateness_hours": 2.0, "member_id": "M1"},
            {"complexity": 2, "planned_hours": 4, "actual_hours": 6.0, "lateness_hours": 1.0, "member_id": "M1"},
            {"complexity": 2, "planned_hours": 4, "actual_hours": 6.0, "lateness_hours": 3.0, "member_id": "M1"},
            {"complexity": 2, "planned_hours": 4, "actual_hours": 3.2, "lateness_hours": -2.0, "member_id": "M2"},
            {"complexity": 2, "planned_hours": 4, "actual_hours": 3.2, "lateness_hours": -1.0, "member_id": "M2"},
            {"complexity": 2, "planned_hours": 4, "actual_hours": 3.2, "lateness_hours": -1.5, "member_id": "M2"},
        ]
        pace, samples, _ = calibrate_member_pace(history, min_samples=3)
        self.assertGreater(pace["M1"], 1.1)
        self.assertLess(pace["M2"], 1.0)
        cal = calibrate_from_history(history, min_samples=5, min_member_samples=3)
        self.assertEqual(cal.samples[2], 6)
        self.assertEqual(cal.member_samples["M1"], 3)

        sched = {d: [(8, 12)] for d in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]}
        m1 = Member("M1", roles=["content"], schedule=sched)
        m2 = Member("M2", roles=["content"], schedule=sched)
        ev = Event(
            id="EVT_CAL",
            plan_start=PS,
            event_end=PS + timedelta(days=7),
            tasks=[Task("C1", duration=4, effort=4, complexity=2, roles_required=["content"], on_air=PS + timedelta(days=5))],
        )
        plan = plan_multi_events([ev], [m1, m2], now=PS, history=history, calibrate_pace=True, simulate=True, sim_runs=200)
        self.assertIsNotNone(plan.calibration)
        self.assertIsNotNone(plan.simulation)
        self.assertEqual(plan.tasks[0].assignee, "M2")

    def test_cross_event_free_up_person_suggestion(self):
        # M1 chỉ rảnh Thứ Hai 08-12 và Thứ Sáu 08-12.
        # B1 ở EVT_B gấp hơn (hạn Thứ Hai 12:00) nên chiếm trọn Thứ Hai 08-12 của M1 -> làm A1 (hạn Thứ Tư 12:00)
        # bị đẩy sang Thứ Sáu và trễ hạn! M2 rảnh Thứ Hai 08-12 và làm được content (B1).
        # suggest_fixes sẽ đề xuất FREE_UP_PERSON: chuyển B1 từ M1 sang M2 để M1 kịp làm A1 vào Thứ Hai.
        sched_m1 = {"Monday": [(8, 12)], "Friday": [(8, 12)]}
        sched_m2 = {"Monday": [(8, 12)], "Wednesday": [(8, 12)]}
        m1 = Member("M1", "An", roles=["editor", "content"], schedule=sched_m1)
        m2 = Member("M2", "Bình", roles=["content"], schedule=sched_m2)
        m3 = Member("M3", "Chi", roles=["design"])

        t_b = Task("B1", event_id="EVT_B", duration=4, effort=4, roles_required=["content"],
                   assignee="M1", assigned=["M1"], assigned_roles=["content"],
                   deadline=PS + timedelta(hours=4))          # hạn Thứ Hai 12:00 (LS=0 -> xếp trước)
        t_a = Task("A1", event_id="EVT_A", duration=4, effort=4, roles_required=["editor"],
                   assignee="M1", assigned=["M1"], assigned_roles=["editor"],
                   deadline=PS + timedelta(days=2, hours=4))  # hạn Thứ Tư 12:00 (LS lớn hơn -> bị đẩy sang Thứ Sáu!)
        # Một task dài ở EVT_C (của M3) giữ total_hours CPM ở mức 60h để LS của A1 > LS của B1
        t_c = Task("C1", event_id="EVT_C", duration=60, effort=4, roles_required=["design"],
                   assignee="M3", assigned=["M3"], assigned_roles=["design"],
                   deadline=PS + timedelta(days=4))

        fixes = suggest_fixes(
            [t_b, t_a, t_c], [m1, m2, m3], PS,
            single_role_per_event=True, min_gap_hours=2.0,
            event_starts={"EVT_A": PS, "EVT_B": PS, "EVT_C": PS},
        )
        free_up = [f for f in fixes if f.kind == "FREE_UP_PERSON"]
        self.assertTrue(len(free_up) > 0, f"Expected FREE_UP_PERSON in {[f.kind for f in fixes]}")
        self.assertTrue(free_up[0].resolves)
        self.assertEqual(free_up[0].new_late, [])
        self.assertEqual(free_up[0].detail["moved_task"], "B1")
        self.assertEqual(free_up[0].detail["to"], "M2")


if __name__ == "__main__":
    unittest.main()
