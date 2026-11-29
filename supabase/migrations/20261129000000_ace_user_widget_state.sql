-- =========================================================================
-- TÁCH LỊCH SỬ CHAT ACE SANG user_widget_state.conversations
-- Chạy trong Supabase Dashboard -> SQL Editor, TRƯỚC KHI deploy sidebar.js mới.
-- An toàn khi chạy lại: chỉ chuyển khi conversations còn rỗng.
--
-- Thiết kế đã chốt (29/11/2026):
--   * Dashboard AI chat: ở lại bảng public.ai_conversations (1 dòng / 1 cuộc).
--   * ACE chatbot: sang bảng public.user_widget_state, 1 dòng / 1 user,
--     cột conversations JSONB chứa tối đa 20 cuộc, mới nhất trước,
--     mỗi cuộc: { id, title, messages, activeEventId, updatedAt }.
--     id vẫn giữ dạng "ace_<timestamp>-<random>".
--   * Cột messages cũ được đồng bộ = messages của cuộc mới nhất, để tương
--     thích ngược; is_first_chat / last_visit giữ nguyên ý nghĩa.
-- =========================================================================

BEGIN;

-- 1. Đảm bảo bảng user_widget_state tồn tại, đúng như migration cũ
--    supabase/migrations/20261126000000_ace_chat_messages.sql
CREATE TABLE IF NOT EXISTS public.user_widget_state (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    is_first_chat BOOLEAN NOT NULL DEFAULT TRUE,
    last_visit TIMESTAMPTZ,
    messages JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.user_widget_state
    ADD COLUMN IF NOT EXISTS is_first_chat BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS last_visit TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS messages JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS conversations JSONB NOT NULL DEFAULT '[]'::jsonb;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_widget_state TO authenticated;
ALTER TABLE public.user_widget_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage their own user_widget_state" ON public.user_widget_state;
CREATE POLICY "Users can manage their own user_widget_state"
    ON public.user_widget_state
    FOR ALL
    TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

-- 2. Chuyển các cuộc ACE (id bắt đầu bằng "ace_") từ ai_conversations sang.
--    Chỉ chuyển cho user chưa có conversations (rỗng), tối đa 20 cuộc / user,
--    mới nhất trước. Chạy lại lần 2 sẽ không ghi đè dữ liệu đã chuyển.
WITH ranked AS (
    SELECT
        user_id, id, title, messages, active_event_id, updated_at,
        ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY updated_at DESC) AS rn
    FROM public.ai_conversations
    WHERE id LIKE 'ace\_%' ESCAPE '\'
),
grouped AS (
    SELECT
        user_id,
        jsonb_agg(
            jsonb_build_object(
                'id', id,
                'title', title,
                'messages', COALESCE(messages, '[]'::jsonb),
                'activeEventId', active_event_id,
                'updatedAt', updated_at
            )
            ORDER BY updated_at DESC
        ) AS conversations,
        -- messages của cuộc mới nhất, để đồng bộ cột messages cũ
        (array_agg(COALESCE(messages, '[]'::jsonb) ORDER BY updated_at DESC))[1] AS latest_messages
    FROM ranked
    WHERE rn <= 20
    GROUP BY user_id
)
INSERT INTO public.user_widget_state
    (user_id, is_first_chat, last_visit, messages, conversations, updated_at)
SELECT user_id, FALSE, NOW(), latest_messages, conversations, NOW()
FROM grouped
ON CONFLICT (user_id) DO UPDATE
    SET conversations = EXCLUDED.conversations,
        messages = EXCLUDED.messages,
        is_first_chat = FALSE,
        last_visit = NOW(),
        updated_at = NOW()
WHERE public.user_widget_state.conversations = '[]'::jsonb
   OR public.user_widget_state.conversations IS NULL;

COMMIT;

-- =========================================================================
-- KIỂM TRA SAU KHI CHẠY (chạy riêng, không nằm trong transaction trên):
--   SELECT user_id, jsonb_array_length(conversations) AS ace_count,
--          jsonb_array_length(messages) AS latest_msg_count
--   FROM public.user_widget_state WHERE conversations <> '[]'::jsonb;
--   SELECT user_id, count(*) FROM public.ai_conversations
--   WHERE id LIKE 'ace\_%' ESCAPE '\' GROUP BY user_id;
-- Hai số lượng theo user phải khớp nhau (tối đa 20).
--
-- BƯỚC XÓA DỮ LIỆU CŨ — CHỈ CHẠY SAU KHI ĐÃ KIỂM TRA XONG VÀ ĐÃ DEPLOY
-- sidebar.js mới, thấy ACE tải được lịch sử từ user_widget_state:
--   DELETE FROM public.ai_conversations WHERE id LIKE 'ace\_%' ESCAPE '\';
-- Sau bước này, ai_conversations chỉ còn chat Dashboard.
-- =========================================================================
