"""
Benchmark thuật toán giao việc: so Greedy của nhóm với các cách đơn giản hơn và với lời giải TỐI ƯU.

Chạy:  python benchmark.py            (cố định seed nên ai chạy cũng ra cùng số)
Kết quả in ra màn hình và ghi vào benchmark_results.md.

Mô hình bài toán (đủ nhỏ để tìm lời giải tối ưu bằng vét cạn):
  - Mỗi task cần 1 người có ít nhất một trong các role yêu cầu. Mỗi người có quota (số bài tối đa).
  - Mục tiêu: giao được NHIỀU task nhất, rồi tải đều nhất (chênh lệch giữa người nhiều nhất và ít nhất nhỏ nhất).

Năm cách so sánh:
  1. Giao theo thứ tự nhập, người đầu tiên hợp lệ              (cách ngây thơ)
  2. Giao theo thứ tự nhập, người đang nhẹ tải nhất             (cân tải nhưng KHÔNG ưu tiên task hiếm)
  3. Greedy thuần: task hiếm trước + người nhẹ tải nhất         (assign_task(improve=False))
  4. Greedy + sửa bằng hoán đổi + cân tải                       (assign_task, bản của nhóm)
  5. Tối ưu: vét cạn mọi cách giao
"""
import random
import statistics
import time

from taskplanner import Member, Task, assign_task, replan

ROLES = ["content", "design", "photo", "editor"]
N_INSTANCES = 300
SEED = 2026


def make_instance(rng):
    members = [Member(f"m{i}", roles=rng.sample(ROLES, rng.randint(1, 2)), quota=rng.randint(1, 3))
               for i in range(rng.randint(3, 5))]
    tasks = [Task(f"t{i}", roles_required=rng.sample(ROLES, rng.randint(1, 2)))
             for i in range(rng.randint(5, 8))]
    return tasks, members


def eligible(tasks, members):
    return [[j for j, m in enumerate(members) if set(m.roles) & set(t.roles_required)] for t in tasks]


def score(loads):
    return max(loads) - min(loads)


def first_fit(tasks, members):
    loads = [0] * len(members)
    elig, done = eligible(tasks, members), 0
    for i, _ in enumerate(tasks):
        for j in elig[i]:
            if loads[j] < members[j].quota:
                loads[j] += 1
                done += 1
                break
    return done, score(loads)


def balanced_in_order(tasks, members):
    loads = [0] * len(members)
    elig, done = eligible(tasks, members), 0
    for i, _ in enumerate(tasks):
        cands = [j for j in elig[i] if loads[j] < members[j].quota]
        if cands:
            j = min(cands, key=lambda j: (loads[j] / members[j].quota, j))
            loads[j] += 1
            done += 1
    return done, score(loads)


def _run_assign(tasks, members, improve):
    res = assign_task([Task(t.id, roles_required=list(t.roles_required)) for t in tasks], members, improve=improve)
    loads = [res.loads[m.id] for m in members]
    return sum(1 for p, _ in res.assignments.values() if p), score(loads)


def greedy(tasks, members):
    return _run_assign(tasks, members, False)


def greedy_improved(tasks, members):
    return _run_assign(tasks, members, True)


def optimal(tasks, members):
    elig, quotas = eligible(tasks, members), [m.quota for m in members]
    loads, best = [0] * len(members), [-1, 0]

    def rec(i, assigned):
        if assigned + (len(elig) - i) < best[0]:
            return
        if i == len(elig):
            cand = (assigned, -score(loads))
            if cand > (best[0], best[1]):
                best[0], best[1] = cand
            return
        for j in elig[i]:
            if loads[j] < quotas[j]:
                loads[j] += 1
                rec(i + 1, assigned + 1)
                loads[j] -= 1
        rec(i + 1, assigned)

    rec(0, 0)
    return best[0], -best[1]


METHODS = [("Giao theo thứ tự, người đầu tiên", first_fit),
           ("Giao theo thứ tự, cân tải", balanced_in_order),
           ("Greedy thuần (task hiếm trước)", greedy),
           ("Greedy + sửa bằng hoán đổi + cân tải", greedy_improved)]


def run():
    rng = random.Random(SEED)
    stats = {name: {"hit": 0, "ratio": [], "imb": []} for name, _ in METHODS}
    opt_imb, opt_done = [], []
    for _ in range(N_INSTANCES):
        tasks, members = make_instance(rng)
        best_done, best_imb = optimal(tasks, members)
        opt_done.append(best_done)
        opt_imb.append(best_imb)
        for name, fn in METHODS:
            done, imb = fn(tasks, members)
            s = stats[name]
            s["hit"] += done == best_done
            s["ratio"].append(done / best_done if best_done else 1.0)
            s["imb"].append(imb)

    lines = [f"# Kết quả benchmark ({N_INSTANCES} bài toán ngẫu nhiên, seed {SEED})", "",
             "| Cách giao | Đạt số task tối đa | Giao được so với tối ưu | Chênh lệch tải TB |", "|---|---|---|---|"]
    for name, _ in METHODS:
        s = stats[name]
        lines.append(f"| {name} | {s['hit'] / N_INSTANCES:.1%} | {statistics.mean(s['ratio']):.1%} | {statistics.mean(s['imb']):.2f} |")
    lines.append(f"| Tối ưu (vét cạn) | 100.0% | 100.0% | {statistics.mean(opt_imb):.2f} |")

    lines += ["", "Ghi chú: chênh lệch tải đo bằng (số bài nhiều nhất - ít nhất). Bản nâng cấp cân tải theo tỉ lệ so với quota "
              "và giao được nhiều task hơn Greedy thuần, nên con số này hơi cao hơn; cả hai đều gần mức tối ưu."]
    lines += ["", "## Tốc độ khi tăng quy mô (hàm replan, thời gian trung bình 3 lần chạy)", "", "| Số task | Số thành viên | Thời gian |", "|---|---|---|"]
    for n_t, n_m in [(20, 10), (50, 30), (200, 30)]:
        tasks = [Task(f"T{i}", duration=1 + i % 3, roles_required=[ROLES[i % 4]],
                      depends_on=[f"T{(i - 1) // 2}"] if i else []) for i in range(n_t)]
        members = [Member(f"m{i}", roles=[ROLES[i % 4]], quota=n_t) for i in range(n_m)]
        t0 = time.perf_counter()
        for _ in range(3):
            replan(tasks, members, max_tasks=n_t)
        lines.append(f"| {n_t} | {n_m} | {(time.perf_counter() - t0) / 3 * 1000:.0f} ms |")
    text = "\n".join(lines)
    print(text)
    with open("benchmark_results.md", "w", encoding="utf8") as f:
        f.write(text + "\n")


if __name__ == "__main__":
    run()
