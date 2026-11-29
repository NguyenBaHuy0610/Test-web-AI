# Task planner (TV2 - thuật toán)

Chạy demo:      python demo.py
Chạy test:      python -m unittest discover -s tests   (hoặc pytest; test mới: tests/test_resource_timeline.py, tests/test_simulate.py)
Benchmark 2:    python benchmark_timeline.py   (CPM so với timeline theo giờ rảnh, và Monte Carlo; ghi benchmark_timeline_results.md)
Benchmark:      python benchmark.py     (so Greedy với cách đơn giản và lời giải tối ưu, ghi benchmark_results.md)
Trang web demo: mở task-planner-demo.html bằng trình duyệt (JavaScript thuần, không cần cài gì)

Chuỗi xử lý (taskplanner/replan.py):
  AI sinh task (llm_input.py) -> check_dependency -> fill_missing_on_air -> apply_deadlines
  -> assign_task -> compute_timeline -> compute_resource_timeline (tùy chọn) -> simulate_completion (tùy chọn)
  -> check_deadline_alert

Mỗi file một nhiệm vụ: models, availability, dependency, deadlines, assignment, timeline,
alerts, editing, replan, llm_input. Test từng module nằm trong tests/.
