# Task planner (TV2 - thuật toán)

Chạy demo:      python demo.py
Chạy test:      pip install pytest && pytest        (123 test)
Benchmark:      python benchmark.py     (so Greedy với cách đơn giản và lời giải tối ưu, ghi benchmark_results.md)
Trang web demo: mở task-planner-demo.html bằng trình duyệt (JavaScript thuần, không cần cài gì)

Chuỗi xử lý (taskplanner/replan.py):
  AI sinh task (llm_input.py) -> check_dependency -> fill_missing_on_air -> apply_deadlines
  -> assign_task -> compute_timeline -> check_deadline_alert

Mỗi file một nhiệm vụ: models, availability, dependency, deadlines, assignment, timeline,
alerts, editing, replan, llm_input. Test từng module nằm trong tests/.
