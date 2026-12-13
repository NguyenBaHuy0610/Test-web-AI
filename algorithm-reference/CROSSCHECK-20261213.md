# Đối chiếu Python ↔ JS — 2026-12-13

Bộ Python chép từ task-tracker-merged (43 file, SHA256 khớp 43/43).
Rà soát an toàn: không gọi mạng, không eval/exec/subprocess, không đọc
khóa/mật khẩu/biến môi trường; ghi file chỉ benchmark_results.md /
benchmark_timeline_results.md / mc_chart.png trong thư mục làm việc;
`call_ai_api` là stub CSV giả. Chạy trong workspace Muse, dữ liệu giả lập.

Test Python: **78/78 đạt** (pytest 9.2.0, Python 3.12.3, 1,03s) — đúng
tuyên bố README. Test JS live chạy lại trên bản sao engine live: **28/28**.

## Bốn bug đã sửa ở JS — Python gốc còn mắc

| Bug | Python gốc | JS live |
|---|---|---|
| 1. Live thiếu on_air | Gán được, CPM/resource neo đầu sự kiện (không đầu độc task con trong kịch bản này), NHƯNG hai live thiếu on_air cùng một người đều được gán (cửa sổ FAR_FUTURE 2100 chồng nhau bị bỏ qua khi kiểm tra) | Chỉ một được gán, xung đột được chặn |
| 2. Cân tải bỏ qua phụ thuộc/fixed_hour | `_member_ok` xếp task con sau tiền lệ nhưng bỏ qua fixed_hour (xếp 17:00 thay vì mốc 08:00, vẫn trả hợp lệ); `_place_task_segments` nhận ready = đầu sự kiện, không qua `_task_ready_dt` | Kiểm tra tiền lệ + ghim fixed_hour, tiền lệ chưa gán thì gắn cờ |
| 3. CPM thiếu offset sự kiện | Rõ: task fixed_hour ở sự kiện lệch 3 ngày cho slack −74, LS/LF không cộng offset; LF live ghi đè bỏ deadline (có cảnh báo trễ riêng) | Cộng offset, pin LF=EF cho live/fixed |
| 4. fit_triangular chia 0 | `fit_triangular(1,1,1)` và `calibrate_spread` với tỉ lệ lịch sử đồng đều đều ZeroDivisionError | Guard mẫu số 0, trả phân phối suy biến |

Kết luận lệch: cả 4 lệch đều là JS đã sửa bug, không thấy lệch đáng ngờ ở JS
trong các kịch bản đã chạy.

## Hành vi cốt lõi khớp

- Primary/Backup: gán đúng, backup khác primary.
- Một chức năng/người/sự kiện: người đã giữ design trong sự kiện không
  backup photo cùng sự kiện (backup để trống thay vì gán sai) — khớp JS.
- Live thiếu on_air + task con: cả hai phía gán được, lịch hữu hạn.

## Dùng làm lưới kiểm chứng lâu dài

Được, với điều kiện: sửa 4 bug ở phía Python trước khi dùng làm chuẩn đối
chiếu (nếu không, test đối chiếu sẽ báo lệch giả đúng 4 chỗ đã biết), và ghi
rõ slack.py/alerts.py là dựng lại. Đề xuất vị trí trong repo bản chính:
`algorithm-reference/` ở gốc repo (ngoài frontend, không deploy), kèm
PROVENANCE.md + file đối chiếu này; chờ user duyệt riêng mới đưa vào.

## Cập nhật sau khi sửa 4 bug phía Python — 2026-12-13

User duyệt sửa 4 bug phía Python rồi đưa vào repo bản chính tại
`algorithm-reference/` làm lưới kiểm chứng. Test mới
`tests/test_bugfixes_crosscheck.py` (10 test) chạy đỏ 10/10 trên bản gốc,
xanh sau khi sửa; toàn bộ test Python **88/88** (78 cũ + 10 mới), test JS
live chạy lại **28/28**.

Khác bản gốc task-tracker-merged ở:
1. `assignment.py`: live thiếu on_air neo đầu sự kiện + fixed_hour (bỏ cửa
   sổ 2100 khi biết anchor) trong gán/backup/cân tải; fixed_hour ghim đúng
   mốc khi xếp đoạn; `_member_ok` xếp theo phụ thuộc, ready từ tiền lệ;
   tiền lệ chưa có người thì task con gắn cờ PREDECESSOR_UNASSIGNED,
   không gán mù (cả bước sửa/cân tải).
2. `timeline.py`: live thiếu on_air neo đầu sự kiện; CPM backward cộng
   offset sự kiện cho fixed_hour, ghim LF=EF cho live/fixed, sink lấy LF
   theo `event_ends` của sự kiện của chính nó (tham số mới, mặc định giữ
   mốc cuối toàn kế hoạch). `multi_event.py`/`suggest.py`/
   `resource_timeline.py` truyền event_ends xuống.
3. `resource_timeline.py` + `conflicts.py`: live thiếu on_air ghim đầu sự
   kiện nên chồng giờ cùng người bị cảnh báo TIME_CONFLICT.
4. `calibrate.py`: guard mẫu số 0, lịch sử đồng đều trả phân phối suy biến.

Đối chiếu lại: 4 lệch cũ biến mất — hai live thiếu on_air cùng người chỉ
một được gán; fixed_hour không còn xếp trễ rồi báo hợp lệ; CPM fixed_hour
ở sự kiện lệch 3 ngày slack 0 thay vì âm lớn; hiệu chuẩn đồng đều không
chia 0. Hành vi cốt lõi vẫn khớp JS: Primary/Backup khác người, một chức
năng/người/sự kiện (photo chuyển người khác thay vì dồn M1), live thiếu
on_air + task con gán được với lịch hữu hạn (ES/EF 0/3, con EF 5).
