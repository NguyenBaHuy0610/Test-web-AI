# Nguồn gốc bộ Python thuật toán (tài sản kiểm chứng đối chiếu)

- Chép ngày 2026-12-13 từ `C:\Users\bahoa\Downloads\task-tracker-merged\algorithm\` (bản gộp 13/12/2026), theo duyệt của user: "Lấy bộ Python thuật toán làm tài sản kiểm chứng đối chiếu".
- 43 file, SHA256 đối chiếu từng file với bản gốc: khớp 43/43.
- Theo README của bản gộp: `taskplanner/slack.py` và phần cảnh báo trong `alerts.py` là dựng lại từ cách gọi, công thức có thể khác bản gốc.
- Mục đích: lưới kiểm chứng đối chiếu Python↔JS cho engine timeline live (đã port, sửa 4 bug, test 28/28, live 195a2ff). Không thay engine live, không deploy.
- Chưa đưa vào repo bản chính; chờ user duyệt riêng.
- 2026-12-13 (sau đối chiếu): user duyệt sửa 4 bug phía Python cho khớp JS
  live và đưa vào repo bản chính tại `algorithm-reference/` (gốc repo,
  ngoài frontend, không deploy) làm lưới kiểm chứng. Từ mốc này bản trong
  repo khác bản gốc task-tracker-merged ở 4 điểm sửa bug + test mới
  `tests/test_bugfixes_crosscheck.py`; chi tiết trong CROSSCHECK-20261213.md.
  Test Python 88/88, JS live 28/28.
