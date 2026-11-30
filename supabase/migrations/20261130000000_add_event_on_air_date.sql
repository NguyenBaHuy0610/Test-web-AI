-- Ngày on-air chính của sự kiện (người dùng nhập khi tạo sự kiện, không bắt buộc).
-- Task live (vd: chụp hình tại ngày on-air) neo on-air theo ngày này; nếu trống thì
-- thuật toán lấy ngày bắt đầu sự kiện (event_start) làm mốc.
-- Chạy file này trong Supabase SQL Editor trước khi dùng tính năng ngày on-air.
-- Code frontend đã viết để chịu được khi cột chưa có (bỏ qua im lặng khi lưu).
alter table public.events
    add column if not exists on_air_date date;

comment on column public.events.on_air_date is
    'Ngày on-air chính của sự kiện (không bắt buộc). Task live neo theo ngày này; nếu trống thì lấy ngày bắt đầu sự kiện.';
