"""Vẽ biểu đồ Monte Carlo cho slide từ dữ liệu demo. Chạy: python make_charts.py -> mc_chart.png"""
import random
from datetime import datetime

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

from taskplanner import (VN_TZ, apply_deadlines, call_ai_api, compute_timeline, fill_missing_on_air,
                         simulate_completion)
from taskplanner.simulate import SPREAD

created = datetime(2026, 11, 2, 8, tzinfo=VN_TZ)
event_end = datetime(2026, 11, 9, 21, tzinfo=VN_TZ)
tasks = call_ai_api("Làm sự kiện Workshop AI", plan_start=created, event_end=event_end)
fill_missing_on_air(tasks, event_end=event_end)
apply_deadlines(tasks, created)
sim = simulate_completion(tasks, created, runs=5000, seed=1)
cpm = compute_timeline(tasks, created)
by = {t.id: t for t in tasks}

fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13, 4.8), gridspec_kw={"width_ratios": [1, 1.25]})
fig.suptitle("Monte Carlo: CPM báo kịp hạn, nhưng thực tế kịp bao nhiêu phần trăm?", fontsize=14, fontweight="bold")

# --- trái: xác suất kịp hạn của từng task (chỉ task có hạn nộp) ---
ids = [i for i in sim.tasks if by[i].deadline is not None and not by[i].is_live]
ids.sort(key=lambda i: sim.tasks[i]["p_on_time"])
probs = [sim.tasks[i]["p_on_time"] * 100 for i in ids]
colors = ["#d64541" if p < 50 else "#f0a30a" if p < 90 else "#2e8b57" for p in probs]
ax1.barh([f"{i} {by[i].name}" for i in ids], probs, color=colors)
for y, p in enumerate(probs):
    ax1.text(min(p + 2, 88), y, f"{p:.0f}%", va="center", fontsize=11, fontweight="bold")
ax1.axvline(90, color="gray", ls="--", lw=1)
ax1.set_xlim(0, 100)
ax1.set_xlabel("Xác suất kịp hạn nộp (%)")
ax1.set_title(f"Xác suất kịp MỌI hạn: {sim.p_on_time:.0%}", fontsize=11)

# --- phải: phân phối thời điểm xong của task rủi ro nhất so với ước lượng CPM và hạn nộp ---
worst = sim.risky[0][0]
t = by[worst]
lo, mode, hi = SPREAD[t.complexity]
rng = random.Random(1)
samples = [rng.triangular(lo * t.duration, hi * t.duration, mode * t.duration) for _ in range(5000)]
dl = (t.deadline - created).total_seconds() / 3600
ax2.hist(samples, bins=40, color="#7aa6d8", edgecolor="white")
ax2.axvline(t.duration, color="#2e8b57", lw=2, label=f"Ước lượng CPM: {t.duration:g}h")
ax2.axvline(dl, color="#d64541", lw=2, label=f"Hạn nộp: {dl:g}h")
ax2.axvline(sim.tasks[worst]["p90"], color="gray", ls="--", lw=1.5, label=f"p90: {sim.tasks[worst]['p90']:.0f}h")
ax2.set_xlabel("Thời gian làm thực tế (giờ)")
ax2.set_ylabel("Số lần chạy")
ax2.set_title(f"{worst} {t.name}: dư {dl - t.duration:g}h trên {t.duration:g}h ước lượng", fontsize=11)
ax2.legend()
fig.tight_layout(rect=(0, 0, 1, 0.94))
fig.savefig("mc_chart.png", dpi=160)
print("ok", worst, f"{sim.tasks[worst]['p_on_time']:.0%}", f"CPM tổng {cpm.total_hours:g}h")
