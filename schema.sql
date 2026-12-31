-- One row per saved thing on the page. Each person can only reach their own rows.
create table public.entries (
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('settings','goals','ticks','short','miles','sleep','weight','food','lifts')),
  id text not null check (length(id) between 1 and 200),
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (owner, kind, id)
);

alter table public.entries enable row level security;
revoke all on public.entries from anon, authenticated;
grant select, insert, update, delete on public.entries to authenticated;

create policy "own entries: read" on public.entries for select to authenticated
  using (owner = (select auth.uid()));
create policy "own entries: add" on public.entries for insert to authenticated
  with check (owner = (select auth.uid()));
create policy "own entries: change" on public.entries for update to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
create policy "own entries: delete" on public.entries for delete to authenticated
  using (owner = (select auth.uid()));

create function public.entries_touch() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at = clock_timestamp(); return new; end $$;
create trigger entries_touch before insert or update on public.entries
  for each row execute function public.entries_touch();

-- Changes only the fields that are sent, so two devices don't undo each other.
create function public.merge_entry(p_kind text, p_id text, p_patch jsonb) returns jsonb
language sql security invoker set search_path = '' as $$
  update public.entries set data = data || p_patch
  where owner = (select auth.uid()) and kind = p_kind and id = p_id
  returning data;
$$;

-- A short stamp that changes whenever anything is added, changed or deleted.
create function public.entries_stamp() returns text
language sql stable security invoker set search_path = '' as $$
  select count(*)::text || ' ' || coalesce(max(updated_at)::text, '')
  from public.entries where owner = (select auth.uid());
$$;

revoke execute on function public.merge_entry(text, text, jsonb), public.entries_stamp(), public.entries_touch() from public, anon;
grant execute on function public.merge_entry(text, text, jsonb), public.entries_stamp() to authenticated;
