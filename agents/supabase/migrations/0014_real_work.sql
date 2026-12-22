-- الفريق بيشتغل بأدوات حقيقية: كل حاجة بتتعمل بتتسجل هنا بدليلها، ومفيش مهمة بتتقفل من غير دليل.
create table if not exists public.work_log (
  id bigint generated always as identity primary key,
  agent_id text not null references public.agents(id),
  action text not null,
  ok boolean not null,
  changed boolean not null default false,   -- غيّر حاجة فعلًا أو لقى مشكلة (مش مجرد «كله تمام»)
  summary text not null,
  evidence jsonb not null default '{}'::jsonb,
  task_id bigint references public.tasks(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists work_log_created_idx on public.work_log (created_at desc);
create index if not exists work_log_action_idx on public.work_log (action, created_at desc);
create index if not exists work_log_task_idx on public.work_log (task_id) where task_id is not null;
create index if not exists work_log_agent_idx on public.work_log (agent_id);
alter table public.work_log enable row level security;
drop policy if exists owner_all on public.work_log;
create policy owner_all on public.work_log for all to authenticated
  using (private.is_owner()) with check (private.is_owner());

alter table public.tasks add column if not exists action text;
alter table public.tasks add column if not exists args jsonb not null default '{}'::jsonb;
alter table public.tasks add column if not exists source text not null default 'team';
alter table public.tasks drop constraint if exists tasks_status_check;
alter table public.tasks add constraint tasks_status_check
  check (status in ('todo','doing','done','blocked','cancelled'));

alter table public.outreach_messages drop constraint if exists outreach_messages_status_check;
alter table public.outreach_messages add constraint outreach_messages_status_check
  check (status in ('draft','held','sent','failed','received','superseded'));

-- مسودة واحدة بس لكل محل: التكرار القديم بيتعلّم عليه «اتستبدلت» (مابيتمسحش)
update public.outreach_messages m set status = 'superseded'
where m.status = 'draft' and m.direction = 'out' and exists (
  select 1 from public.outreach_messages n
  where n.lead_id = m.lead_id and n.channel = m.channel and n.direction = 'out' and n.status = 'draft' and n.id > m.id);
create unique index if not exists outreach_one_open_draft
  on public.outreach_messages (lead_id, channel) where status in ('draft','held') and direction = 'out';

-- المهام القديمة المفتوحة كانت كلام مالوش أداة تنفّذه. طلبات رئيس مجلس الإدارة نفسه بتفضل مفتوحة.
update public.tasks set status = 'cancelled', result = 'اتلغت مع إعادة بناء الفريق: مالهاش أداة حقيقية تنفّذها.'
where status in ('todo','doing') and coalesce(details, '') not like 'بطلب من رئيس مجلس الإدارة%';
update public.tasks set source = 'chairman' where coalesce(details, '') like 'بطلب من رئيس مجلس الإدارة%';

-- كل احتياج بيتطلب مرة واحدة بس طول ما هو لسه مفتوح
create unique index if not exists approvals_one_open_need
  on public.approvals ((payload->>'key')) where status = 'pending' and kind = 'need';

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'work_log') then
    alter publication supabase_realtime add table public.work_log;
  end if;
end $$;
