-- قاعدة الأماكن اللي الكشّاف بياخد منها (بتتملي من places.py، من بيانات Overture Maps المفتوحة).
create table if not exists public.places (
  id text primary key,
  name text not null,
  category text not null,
  city text not null,
  address text,
  phone text not null,
  social_url text,
  lat double precision,
  lon double precision,
  priority integer not null,
  confidence real not null,
  used_at timestamptz,          -- امتى الكشّاف حوّله لعميل محتمل (أو عرف إنه عندنا)
  created_at timestamptz not null default now()
);
create index if not exists places_pick_idx on public.places (city, priority desc, confidence desc) where used_at is null;
alter table public.places enable row level security;
drop policy if exists owner_all on public.places;
create policy owner_all on public.places for all to authenticated
  using (private.is_owner()) with check (private.is_owner());
revoke all on public.places from anon;
