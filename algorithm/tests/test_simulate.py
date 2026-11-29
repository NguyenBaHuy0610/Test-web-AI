import unittest
from datetime import datetime, timedelta

from taskplanner import Task, VN_TZ, simulate_completion

PS = datetime(2026, 11, 2, 8, tzinfo=VN_TZ)


class SimulateTest(unittest.TestCase):
    def test_reproducible_with_seed(self):
        ts = [Task(id="A", duration=10, complexity=2), Task(id="B", duration=10, depends_on=["A"], complexity=3)]
        a, b = simulate_completion(ts, PS, runs=300, seed=1), simulate_completion(ts, PS, runs=300, seed=1)
        self.assertEqual((a.p50, a.p95, a.p_on_time), (b.p50, b.p95, b.p_on_time))

    def test_percentiles_ordered_and_above_cpm_mode(self):
        ts = [Task(id="A", duration=10, complexity=3), Task(id="B", duration=10, depends_on=["A"], complexity=3)]
        r = simulate_completion(ts, PS, runs=1000, seed=2)
        self.assertLessEqual(r.p50, r.p80)
        self.assertLessEqual(r.p80, r.p95)
        self.assertGreater(r.p80, r.cpm_hours)         # phân phối lệch phải: p80 chắc chắn dài hơn ước lượng đơn
        self.assertEqual(sum(h[2] for h in r.histogram), 1000)

    def test_deadline_probability(self):
        loose = Task(id="A", duration=10, complexity=2, deadline=PS + timedelta(hours=100))
        tight = Task(id="B", duration=10, complexity=2, deadline=PS + timedelta(hours=10.5))
        r = simulate_completion([loose, tight], PS, runs=1000, seed=3)
        self.assertEqual(r.tasks["A"]["p_on_time"], 1.0)
        self.assertLess(r.tasks["B"]["p_on_time"], 0.5)
        self.assertEqual(r.risky[0][0], "B")
        self.assertLess(r.p_on_time, 1.0)

    def test_criticality_follows_longest_chain(self):
        ts = [Task(id="A", duration=100, complexity=1), Task(id="B", duration=1, complexity=1),
              Task(id="C", duration=1, depends_on=["A", "B"], complexity=1)]
        r = simulate_completion(ts, PS, runs=200, seed=4)
        self.assertEqual(r.tasks["A"]["criticality"], 1.0)
        self.assertEqual(r.tasks["B"]["criticality"], 0.0)

    def test_live_prerequisite_late_counts_as_failure(self):
        live = Task(id="L", duration=2, start="event", on_air=PS + timedelta(hours=10), depends_on=["A"])
        a = Task(id="A", duration=10, complexity=3)         # xong 8-20h, live bắt đầu lúc 10h => thường hỏng
        r = simulate_completion([a, live], PS, runs=500, seed=5)
        self.assertLess(r.tasks["L"]["p_on_time"], 0.5)

    def test_criticality_blames_chain_causing_miss(self):
        # đích là việc live cố định: chuỗi A -> L. A trễ thì A phải được gán "găng" dù ngày xong của kế hoạch không đổi
        a = Task(id="A", duration=10, complexity=3, deadline=PS + timedelta(hours=10.5))
        live = Task(id="L", duration=2, start="event", on_air=PS + timedelta(hours=40), depends_on=["A"])
        r = simulate_completion([a, live], PS, runs=500, seed=6)
        self.assertGreater(r.tasks["A"]["criticality"], 0.5)


if __name__ == "__main__":
    unittest.main()
