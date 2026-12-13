"""taskplanner - thuật toán lập kế hoạch cho ban truyền thông CLB (TV2).

Mỗi file một nhiệm vụ:
    models.py        Task, Member, hằng số, hàm thời gian
    availability.py  giờ rảnh từ lịch tuần
    dependency.py    check_dependency, topo_layers
    deadlines.py     hạn nộp nháp và hạn feedback
    assignment.py    assign_task (Greedy)
    timeline.py      compute_timeline (topo, đường găng)
    resource_timeline.py  timeline theo giờ rảnh của người làm (list scheduling)
    simulate.py      Monte Carlo: xác suất kịp hạn, task dễ trễ
    alerts.py        check_deadline_alert
    editing.py       delete_task
    conflicts.py     trùng giờ cùng người, chuyển sang Backup
    workhours.py     khung giờ làm việc cho deadline
    workflow.py      nộp nháp, đợi feedback, tự chuyển sang cập nhật (không xử lý phân quyền)
    display.py       dữ liệu bảng kế hoạch (số thứ tự 1,2,3, giờ nguyên, không cột đường găng)
    replan.py        replan, what_if
    llm_input.py     đọc và kiểm tra CSV từ LLM
"""
from .alerts import Alert, check_alerts, check_deadline_alert, check_slack_alert
from .slack import SlackInfo, deadline_slack
from .assignment import AssignResult, assign_task, check_backups, improve_assignment
from .availability import (allocate_hours, allocate_hours_spread, free_hours_between,
                           member_blocked_intervals, weekly_free_hours)
from .deadlines import (DeadlineResult, apply_deadlines, check_on_air_consistency, compute_deadlines,
                        compute_deadlines_dynamic, compute_deadlines_fixed_days, fill_missing_on_air)
from .conflicts import find_schedule_conflicts, find_time_conflicts, resolve_with_backup
from .dependency import DependencyResult, check_dependency, topo_layers
from .display import plan_rows
from .editing import add_task, delete_task, edit_task, renumber_tasks
from .llm_input import NeedMoreInfo, build_ai_prompt, call_ai_api, missing_info, retry_message, tasks_from_csv
from .members_input import ALL_ROLES, member_from_dict, normalize_roles
from .models import MAX_MEMBERS, MAX_TASKS, MIN_TASKS, VN_TZ, Event, Member, Task, format_hours, round_hours
from .multi_event import MultiEventPlan, build_member_summary, plan_multi_events, rebalance_events
from .replan import Plan, replan, what_if
from .resource_timeline import ResourceTimeline, compute_resource_timeline
from .simulate import SPREAD, SimulationResult, simulate_completion
from .suggest import Suggestion, suggest_fixes
from .calibrate import (Calibration, FullCalibration, calibrate_from_history, calibrate_member_pace,
                        calibrate_spread, coverage, history_from_rows, lateness_report)
from .timeline import Timeline, compute_timeline
from .workhours import AVOID_SUNDAY, WORK_END, WORK_START, to_work_window
from .workflow import (LABELS, WorkflowError, give_feedback, mark_done, start_task, submit_draft,
                       submit_revision)
