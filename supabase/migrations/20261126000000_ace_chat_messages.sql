-- Lưu nội dung hội thoại của chatbot ACE theo từng người dùng.
-- An toàn khi chạy lại: bảng đã có thì chỉ bổ sung cột còn thiếu.
CREATE TABLE IF NOT EXISTS public.user_widget_state (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    is_first_chat BOOLEAN NOT NULL DEFAULT TRUE,
    last_visit TIMESTAMPTZ,
    messages JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Bổ sung cột còn thiếu nếu bảng đã tồn tại từ trước (dùng DO để tương thích SQL Editor của Supabase)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'user_widget_state' AND column_name = 'messages'
    ) THEN
        ALTER TABLE public.user_widget_state ADD COLUMN messages JSONB NOT NULL DEFAULT '[]'::jsonb;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'user_widget_state' AND column_name = 'updated_at'
    ) THEN
        ALTER TABLE public.user_widget_state ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    END IF;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_widget_state TO authenticated;
ALTER TABLE public.user_widget_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage their own user_widget_state" ON public.user_widget_state;
CREATE POLICY "Users can manage their own user_widget_state"
    ON public.user_widget_state
    FOR ALL
    TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);