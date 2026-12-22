-- طبقة أمان تانية فوق RLS: الزائر المجهول (anon) مالوش أي صلاحية على جداول الشركة أصلاً،
-- والمستخدم المسجّل مايقدرش يفضّي جدول (TRUNCATE مابيمرّش على RLS).
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke execute on all functions in schema public from anon, public;
revoke truncate, trigger, references on all tables in schema public from authenticated;
grant execute on function public.llm_usage_for_day to authenticated, service_role;
grant execute on function public.agent_secret to service_role;

-- وأي جدول أو دالة تتعمل بعد كده تبدأ مقفولة برضه.
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke execute on functions from anon;
