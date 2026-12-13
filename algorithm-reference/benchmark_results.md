# Kết quả benchmark (300 bài toán ngẫu nhiên, seed 2026)

| Cách giao | Đạt số task tối đa | Giao được so với tối ưu | Chênh lệch tải TB |
|---|---|---|---|
| Giao theo thứ tự, người đầu tiên | 81.3% | 96.4% | 2.03 |
| Giao theo thứ tự, cân tải | 82.0% | 96.6% | 1.36 |
| Greedy thuần (task hiếm trước) | 98.3% | 99.7% | 1.24 |
| Greedy + sửa bằng hoán đổi + cân tải | 100.0% | 100.0% | 1.31 |
| Tối ưu (vét cạn) | 100.0% | 100.0% | 1.20 |

Ghi chú: chênh lệch tải đo bằng (số bài nhiều nhất - ít nhất). Bản nâng cấp cân tải theo tỉ lệ so với quota và giao được nhiều task hơn Greedy thuần, nên con số này hơi cao hơn; cả hai đều gần mức tối ưu.

## Tốc độ khi tăng quy mô (hàm replan, thời gian trung bình 3 lần chạy)

| Số task | Số thành viên | Thời gian |
|---|---|---|
| 20 | 10 | 3 ms |
| 50 | 30 | 16 ms |
| 200 | 30 | 149 ms |
