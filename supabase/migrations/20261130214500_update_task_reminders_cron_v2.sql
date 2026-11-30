-- Migration: 20261130214500_update_task_reminders_cron_v2.sql
-- v2 (FIX-EMAIL-PATCH-v2): cron nhắc việc phải gửi thêm 2 header để qua được
-- verify_jwt (đã BẬT trên send-task-reminders) và cổng CRON_SECRET của hàm mới:
--   Authorization: Bearer <publishable key>
--   X-Cron-Secret: lấy từ Supabase Vault lúc cron chạy (KHÔNG ghi secret vào file này).
-- Yêu cầu: secret 'cron_secret' đã tạo trong Vault và CRON_SECRET đã đặt trong
-- Edge Functions Secrets TRƯỚC khi chạy migration này. Chạy bằng tay trên
-- Supabase SQL Editor (không dùng supabase db push nếu chưa link CLI).

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        RAISE EXCEPTION 'pg_cron chưa bật trên project này.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'cron_secret') THEN
        RAISE EXCEPTION 'Vault secret cron_secret chưa tồn tại — tạo secret trong Vault và đặt CRON_SECRET trong Edge Functions Secrets trước rồi chạy lại migration này.';
    END IF;

    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'aecpt_task_reminders_cron') THEN
        PERFORM cron.unschedule('aecpt_task_reminders_cron');
    END IF;

    PERFORM cron.schedule(
        'aecpt_task_reminders_cron',
        '*/15 * * * *',
        $cron$
        SELECT net.http_post(
            url := 'https://roxgrvqmctdnajiorwcv.supabase.co/functions/v1/send-task-reminders',
            headers := jsonb_build_object(
                'Content-Type', 'application/json',
                'apikey', 'sb_publishable_EhTobuwuCQFKhJQqs-gFRQ_LXbyXHqk',
                'Authorization', 'Bearer sb_publishable_EhTobuwuCQFKhJQqs-gFRQ_LXbyXHqk',
                'X-Cron-Secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')
            ),
            body := '{"force_all": false}'::jsonb
        );
        $cron$
    );
END;
$$;
