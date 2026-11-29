"""So CPM chuẩn với timeline theo giờ rảnh, và đo Monte Carlo. Chạy: python benchmark_timeline.py
Ghi benchmark_timeline_results.md."""
import random
import statistics
import time
from datetime import datetime, timedelta

from taskplanner import Member, Task, VN_TZ, replan, simulate_completion

DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
SEED, CASES = 2026, 300
PS = datetime(2026, 11, 2, 8, tzinfo=VN_TZ)


def make_case(r):
    members = []
    for i in range(r.randint(4, 10)):
        members.append(Member(id=f"M{i + 1}", roles=r.sample(["content", "design", "editor", "photo"], r.randint(1, 2)),
                              schedule={d: [(r.randint(7, 12), r.randint(13, 22))] for d in r.sample(DAYS, r.randint(1, 3))}))
    tasks = []
    for i in range(r.randint(5, 15)):
        cat = r.choice(["onpage", "product", "onpage", "product", "onsite"])
        dur = r.choice([2, 4, 8, 24, 48])
        t = Task(id=f"T{i + 1}", duration=dur, effort=min(dur, r.choice([1, 2, 3, 4, 8])), category=cat,
                 complexity=r.randint(1, 3), on_air=PS + timedelta(days=r.randint(6, 20), hours=r.randint(0, 12)))
        if cat == "onsite":
            t.start = "event"
        elif i and r.random() < 0.4:
            t.depends_on = [f"T{j + 1}" for j in r.sample(range(i), r.randint(1, min(2, i)))]
        tasks.append(t)
    return tasks, members


def main():
    r = random.Random(SEED)
    used = hidden = late_any = bound = total_tasks = 0
    delays, cpm_hours, rt_hours = [], [], []
    plans = []
    for _ in range(CASES):
        tasks, members = make_case(r)
        p = replan(tasks, members, plan_start=PS, now=PS, resource_timeline=True)
        if not p.ok:
            continue
        used += 1
        rt = p.resource_timeline
        plans.append(p)
        hidden += bool(rt.hidden_late)
        late_any += bool(rt.late)
        delays.append(rt.delay_hours)
        cpm_hours.append(rt.cpm_total_hours)
        rt_hours.append(rt.total_hours)
        for rec in rt.schedule.values():
            total_tasks += 1
            bound += rec["resource_bound"]
    lines = [f"# Benchmark timeline ({used} kế hoạch ngẫu nhiên hợp lệ, seed {SEED})", "",
             "| Chỉ số | Giá trị |", "|---|---|",
             f"| Tổng thời gian trung bình theo CPM (ai cũng rảnh) | {statistics.mean(cpm_hours):.0f}h |",
             f"| Tổng thời gian trung bình theo giờ rảnh người làm | {statistics.mean(rt_hours):.0f}h |",
             f"| Chênh lệch trung vị / trung bình | {statistics.median(delays):.0f}h / {statistics.mean(delays):.0f}h |",
             f"| Task bị trễ do người làm không đủ giờ rảnh (resource-bound) | {bound / total_tasks:.1%} |",
             f"| Kế hoạch có task trễ hạn nộp (theo giờ rảnh) | {late_any / used:.1%} |",
             f"| Kế hoạch mà CPM báo kịp hạn nhưng thực tế trễ | {hidden / used:.1%} |", ""]
    # Monte Carlo: tốc độ và độ chênh với CPM
    p80_over, speeds, pok = [], [], []
    for p in plans[:100]:
        t0 = time.perf_counter()
        s = simulate_completion(p.tasks, PS, runs=1000, seed=SEED)
        speeds.append(time.perf_counter() - t0)
        p80_over.append(s.p80 / s.cpm_hours - 1 if s.cpm_hours else 0)
        pok.append(s.p_on_time)
    lines += ["## Monte Carlo (1000 lần chạy mỗi kế hoạch, 100 kế hoạch đầu)", "", "| Chỉ số | Giá trị |", "|---|---|",
              f"| Thời gian chạy trung bình | {statistics.mean(speeds) * 1000:.0f} ms |",
              f"| p80 dài hơn ước lượng CPM trung bình | {statistics.mean(p80_over):+.1%} |",
              f"| Xác suất kịp mọi hạn trung bình | {statistics.mean(pok):.1%} |",
              f"| Kế hoạch có xác suất kịp hạn dưới 50% | {sum(1 for x in pok if x < 0.5) / len(pok):.1%} |", ""]
    open("benchmark_timeline_results.md", "w", encoding="utf-8").write("\n".join(lines))
    print("\n".join(lines))


if __name__ == "__main__":
    main()
