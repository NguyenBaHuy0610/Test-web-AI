import unittest
from datetime import datetime, timedelta

from taskplanner import Member, Task, VN_TZ, compute_resource_timeline, compute_timeline, replan

PS = datetime(2026, 11, 2, 8, tzinfo=VN_TZ)          # thứ Hai 08:00


def task(i, dur, deps=(), effort=None, people=(), **kw):
    t = Task(id=i, duration=dur, effort=effort, depends_on=list(deps), **kw)
    t.assigned, t.backups = list(people), [None] * len(people)
    t.assignee = t.assigned[0] if t.assigned else None
    return t


class ResourceTimelineTest(unittest.TestCase):
    def test_no_schedule_equals_cpm(self):
        ts = [task("A", 4, people=["x"]), task("B", 6, ["A"], people=["x"])]
        r = compute_resource_timeline(ts, [Member("x")], PS)
        self.assertAlmostEqual(r.total_hours, compute_timeline(ts, PS).total_hours)
        self.assertEqual(r.hidden_late, [])

    def test_sparse_schedule_delays_finish(self):
        # task 2h làm trong 1 ngày theo CPM, nhưng người làm chỉ rảnh thứ Tư 18-20 => xong lúc thứ Tư 20:00
        m = Member("x", schedule={"Wednesday": [(18, 20)]})
        ts = [task("A", 24, effort=2, people=["x"])]
        r = compute_resource_timeline(ts, [m], PS)
        self.assertAlmostEqual(r.schedule["A"]["finish"], 2 * 24 + 12)       # T4 20:00 = 2 ngày + 12h sau T2 08:00
        self.assertTrue(r.schedule["A"]["resource_bound"])
        self.assertGreater(r.delay_hours, 0)

    def test_person_never_double_booked(self):
        m = Member("x", schedule={"Monday": [(8, 12)], "Tuesday": [(8, 12)]})
        ts = [task("A", 4, effort=4, people=["x"]), task("B", 4, effort=4, people=["x"])]
        r = compute_resource_timeline(ts, [m], PS)
        segs = sorted(s for rec in r.schedule.values() for ss in rec["segments"].values() for s in ss)
        for a, b in zip(segs, segs[1:]):
            self.assertLessEqual(a[1], b[0])                                    # không chồng nhau
        self.assertAlmostEqual(r.total_hours, 24 + 4)                            # việc thứ hai làm sáng thứ Ba

    def test_hidden_late_detected(self):
        m = Member("x", schedule={"Wednesday": [(18, 20)]})
        t = task("A", 24, effort=2, people=["x"])
        t.deadline = PS + timedelta(days=2)                                      # hạn thứ Tư 08:00: CPM kịp (24h)
        r = compute_resource_timeline([t], [m], PS)
        self.assertEqual(r.late, ["A"])
        self.assertEqual(r.hidden_late, ["A"])
        self.assertTrue(any("dù CPM báo kịp" in w for w in r.warnings))

    def test_live_task_blocks_person(self):
        m = Member("x", schedule={"Monday": [(8, 12)]})
        live = task("L", 2, people=["x"], start="event", on_air=PS + timedelta(hours=1))   # 09:00-11:00
        a = task("A", 4, effort=2, people=["x"])
        r = compute_resource_timeline([live, a], [m], PS)
        seg = r.schedule["A"]["segments"]["x"]
        for s, e in seg:                                                         # không đè lên 09:00-11:00
            self.assertTrue(e <= PS + timedelta(hours=1) or s >= PS + timedelta(hours=3))

    def test_finish_never_before_cpm_random(self):
        import random
        for seed in range(200):
            r = random.Random(seed)
            n = r.randint(2, 8)
            ts = [task(f"T{i}", r.choice([2, 4, 24]), [f"T{j}" for j in r.sample(range(i), min(i, r.randint(0, 2)))],
                       effort=r.choice([1, 2]), people=[r.choice("xy")]) for i in range(n)]
            ms = [Member(c, schedule={"Monday": [(8, 12)], "Thursday": [(13, 18)]}) for c in "xy"]
            rt = compute_resource_timeline(ts, ms, PS)
            for i, rec in rt.schedule.items():
                self.assertGreaterEqual(rec["finish"] + 1e-6, rec["cpm_finish"])

    def test_replan_option_is_opt_in(self):
        ts = [Task(id="A", duration=4, roles_required=["design"], on_air=PS + timedelta(days=5))]
        ms = [Member("m", roles=["design"], schedule={"Monday": [(8, 12)]})]
        self.assertIsNone(replan(ts, ms, plan_start=PS, now=PS).resource_timeline)
        self.assertIsNotNone(replan(ts, ms, plan_start=PS, now=PS, resource_timeline=True).resource_timeline)


if __name__ == "__main__":
    unittest.main()
