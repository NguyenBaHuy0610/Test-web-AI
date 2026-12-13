"""Test hồi quy 4 bug đối chiếu Python<->JS (sửa phía Python 13/12/2026).

Mỗi test tương ứng một bug JS live đã sửa trước; bản Python gốc
(task-tracker-merged) còn mắc cả 4 — xem CROSSCHECK-20261213.md.
"""
from datetime import datetime, timedelta

from taskplanner import (Member, Task, VN_TZ, assign_task, calibrate_spread,
                         compute_resource_timeline, compute_timeline,
                         find_schedule_conflicts)
from taskplanner.assignment import _member_ok
from taskplanner.calibrate import fit_triangular

START = datetime(2026, 12, 14, 8, 0, tzinfo=VN_TZ)   # thứ Hai 08:00


# --- Bug 1: hai live thiếu on_air cùng một người ---------------------------
def test_bug1_hai_live_thieu_on_air_cung_nguoi_chi_mot_duoc_gan():
    tasks = [Task("L1", duration=2, roles_required=["photo"], category="onsite"),
             Task("L2", duration=2, roles_required=["photo"], category="onsite")]
    res = assign_task(tasks, [Member("an", roles=["photo"])], start=START)
    got = [t.assignee for t in tasks if t.assignee]
    assert got == ["an"]
    assert any("NO_FREE_TIME" in t.flags for t in tasks)


def test_bug1_live_thieu_on_air_neo_dau_su_kien_va_bao_xung_dot():
    ev = START + timedelta(days=7)
    tasks = [Task("L1", duration=2, category="onsite", event_id="EVT_A",
                  assigned=["an"], assignee="an"),
             Task("L2", duration=2, category="onsite", event_id="EVT_A",
                  assigned=["an"], assignee="an")]
    rt = compute_resource_timeline(tasks, [Member("an", roles=["photo"])], START,
                                   event_starts={"EVT_A": ev})
    assert rt.schedule["L1"]["start"] == 168
    assert rt.schedule["L2"]["start"] == 168
    warnings = find_schedule_conflicts(tasks, rt, [Member("an", roles=["photo"])])
    assert any("chồng giờ" in w for w in warnings)


# --- Bug 2: cân tải bỏ qua phụ thuộc / fixed_hour --------------------------
def test_bug2_member_ok_ghim_fixed_hour():
    # fixed_hour=0 (08:00) nhưng lịch rảnh chỉ 17:00-21:00: không được xếp 17:00 rồi báo hợp lệ.
    m = Member("an", roles=["content"], schedule={"Monday": [(17, 21)]})
    t = Task("B", duration=2, roles_required=["content"], fixed_hour=0)
    assert _member_ok(m, [(t, 0)], START, min_gap_hours=2.0) is False


def test_bug2_member_ok_xep_sau_tien_le():
    # B hạn sớm hơn A nhưng phụ thuộc A: đoạn của B phải bắt đầu sau khi A xong.
    m = Member("an", roles=["content"])
    a = Task("A", duration=4, roles_required=["content"],
             deadline=START + timedelta(days=5))
    b = Task("B", duration=2, roles_required=["content"], depends_on=["A"],
             deadline=START + timedelta(days=1))
    ok, segs = _member_ok(m, [(b, 0), (a, 0)], START,
                          min_gap_hours=2.0, return_segs=True)
    assert ok
    spans = sorted(segs)
    assert spans[0][0] == START                       # A xếp trước
    assert (spans[0][1] - spans[0][0]) == timedelta(hours=4)   # đoạn đầu là A
    assert (spans[1][1] - spans[1][0]) == timedelta(hours=2)   # đoạn sau là B
    assert spans[1][0] >= spans[0][1]                 # B sau khi A xong


def test_bug2_tien_le_chua_gan_thi_gan_co_khong_gan_mu():
    a = Task("A", duration=2, roles_required=["design"])       # không ai design
    b = Task("B", duration=2, roles_required=["content"], depends_on=["A"])
    res = assign_task([a, b], [Member("an", roles=["content"])], start=START)
    assert res.assignments["A"][0] is None
    assert res.assignments["B"][0] is None
    assert "PREDECESSOR_UNASSIGNED" in b.flags


# --- Bug 3: CPM thiếu offset sự kiện / ghi đè LF ---------------------------
def test_bug3_cpm_fixed_hour_cong_offset_su_kien():
    f = Task("F", duration=1, fixed_hour=0, event_id="EVT_B")
    c = Task("C", duration=1, depends_on=["F"], event_id="EVT_B")
    tl = compute_timeline([f, c], START, event_starts={"EVT_B": START + timedelta(days=3)})
    assert tl.schedule["F"]["ES"] == 72
    assert tl.schedule["F"]["LF"] == tl.schedule["F"]["EF"] == 73
    assert tl.schedule["F"]["slack"] == 0


def test_bug3_cpm_sink_theo_moc_ket_thuc_su_kien_cua_no():
    a = Task("A1", duration=2, event_id="EVT_A")
    b = Task("B1", duration=2, fixed_hour=0, event_id="EVT_B")
    tl = compute_timeline([a, b], START,
                          event_starts={"EVT_A": START,
                                        "EVT_B": START + timedelta(days=3)},
                          event_ends={"EVT_A": START + timedelta(hours=2),
                                      "EVT_B": START + timedelta(days=3, hours=2)})
    assert tl.schedule["A1"]["LF"] == 2        # không phình theo sự kiện B kết thúc muộn hơn
    assert tl.schedule["B1"]["LF"] == 74


def test_bug3_cpm_live_lf_bang_ef_khi_tien_le_tre():
    prep = Task("P", duration=20)
    live = Task("L", duration=2, start="event", depends_on=["P"],
                on_air=START + timedelta(hours=10),
                deadline=START + timedelta(hours=11))
    tl = compute_timeline([prep, live], START)
    assert tl.schedule["L"]["EF"] == 22
    assert tl.schedule["L"]["LF"] == tl.schedule["L"]["EF"]


# --- Bug 4: fit_triangular / hiệu chuẩn chia 0 -----------------------------
def test_bug4_fit_triangular_suy_bien():
    assert fit_triangular(1.0, 1.0, 1.0) == (1.0, 1.0, 1.0)


def test_bug4_calibrate_spread_ti_le_dong_deu():
    history = [{"complexity": 2, "planned_hours": 4, "actual_hours": 4}
               for _ in range(8)]
    cal = calibrate_spread(history)
    lo, mode, hi = cal.spread[2]
    assert lo <= mode <= hi
