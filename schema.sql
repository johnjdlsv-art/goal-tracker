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

-- ---- Adding a goal from a goal card (see GOALS.md) ----
-- One card is one goal with its own subgoals. Nothing outside that goal is touched, and progress is always kept.
-- It sits in a schema the website can't reach: only the project's owner can run it.
create schema private;
revoke all on schema private from public, anon, authenticated;

create function private.put_goal(card jsonb) returns text
language plpgsql set search_path = '' as $$
declare
  me uuid; gid text := card->>'id'; old jsonb; new jsonb; sub jsonb; sid text; was jsonb; list jsonb; belongs text;
  rename boolean := coalesce((card->>'rename')::boolean, false); added int := 0; changed int := 0;
begin
  if (select count(*) from auth.users) <> 1 then raise exception 'Expected exactly one login'; end if;
  select id into me from auth.users;
  if gid is null or gid !~ '^[a-z][a-z0-9-]{1,30}$' then raise exception 'The goal needs an id such as "reading"'; end if;
  select data into old from public.entries where owner = me and kind = 'goals' and id = gid;

  new := card - 'id' - 'subgoals' - 'rename';
  if old is null then
    if coalesce(new->>'name', '') = '' then raise exception 'A new goal needs a name'; end if;
    if coalesce(new->>'mode', '') not in ('pieces', 'streak') then raise exception 'A new goal needs the mode "pieces" or "streak"'; end if;
    if coalesce(jsonb_typeof(new->'tasks'), '') <> 'array' or jsonb_array_length(new->'tasks') = 0 then raise exception 'A new goal needs at least one session in tasks'; end if;
    if not new ? 'order' then new := new || jsonb_build_object('order',
      (select coalesce(max((data->>'order')::numeric), 0) + 1 from public.entries where owner = me and kind = 'goals')); end if;
  else
    if not rename then new := new - 'name'; end if; -- a title changed on the site stays
    if new ? 'mode' and new->>'mode' is distinct from old->>'mode' then raise exception 'The mode of a goal can''t change'; end if;
  end if;
  if new ? 'tasks' then
    if exists (select 1 from jsonb_array_elements(new->'tasks') t where coalesce(t->>'id', '') !~ '^[a-z0-9-]+$' or coalesce(t->>'name', '') = ''
        or coalesce(jsonb_typeof(t->'pts'), '') <> 'number' or coalesce(jsonb_typeof(t->'per'), '') <> 'number')
      then raise exception 'Every session needs id, name, pts and per (times a week)'; end if;
    if (select count(*) <> count(distinct t->>'id') from jsonb_array_elements(new->'tasks') t) then raise exception 'Two sessions share an id'; end if;
    -- a session left off the card is hidden, so the points it earned stay
    new := jsonb_set(new, '{tasks}', (new->'tasks') || coalesce((select jsonb_agg(o || '{"hidden": true}') from jsonb_array_elements(coalesce(old->'tasks', '[]')) o
      where not exists (select 1 from jsonb_array_elements(new->'tasks') t where t->>'id' = o->>'id')), '[]'));
  end if;
  insert into public.entries (owner, kind, id, data) values (me, 'goals', gid, coalesce(old, '{}') || new)
    on conflict (owner, kind, id) do update set data = excluded.data;

  for sub in select * from jsonb_array_elements(coalesce(card->'subgoals', '[]')) loop
    sid := sub->>'id';
    if sid is null or sid !~ '^[a-z0-9-]{1,60}$' then raise exception 'Every subgoal needs an id'; end if;
    was := null; belongs := null;
    select data, data->>'goal' into was, belongs from public.entries where owner = me and kind = 'miles' and id = sid;
    if was is not null and belongs is distinct from gid then raise exception 'Subgoal id "%" is already used by the goal "%"', sid, belongs; end if;
    if was is null and (coalesce(sub->>'title', '') = '' or coalesce(sub->>'due', '') !~ '^\d{4}-\d\d-\d\d$') then raise exception 'Subgoal "%" needs a title and a due date (YYYY-MM-DD)', sid; end if;
    if sub ? 'due' and coalesce(sub->>'due', '') !~ '^\d{4}-\d\d-\d\d$' then raise exception 'Subgoal "%" has a due date that isn''t YYYY-MM-DD', sid; end if;
    new := sub - 'id' - 'goal' - 'pieces' - 'done';
    if was is not null and not rename then new := new - 'title'; end if;
    if sub ? 'pieces' then
      if exists (select 1 from jsonb_array_elements(sub->'pieces') p where jsonb_typeof(p) <> 'string') then raise exception 'The pieces of "%" are plain texts', sid; end if;
      -- same words keep their done date; a finished piece left off the card stays, in front
      select coalesce((select jsonb_agg(o order by n) from jsonb_array_elements(coalesce(was->'pieces', '[]')) with ordinality x(o, n)
          where o->>'done' is not null and not (sub->'pieces') ? (o->>'t')), '[]')
        || coalesce((select jsonb_agg(jsonb_build_object('t', p, 'done',
          (select o->'done' from jsonb_array_elements(coalesce(was->'pieces', '[]')) o where o->>'t' = p limit 1)) order by n)
          from jsonb_array_elements_text(sub->'pieces') with ordinality y(p, n)), '[]') into list;
      new := new || jsonb_build_object('pieces', list);
    end if;
    insert into public.entries (owner, kind, id, data)
      values (me, 'miles', sid, coalesce(was, '{"done": null, "note": null, "pts": 25}') || new || jsonb_build_object('goal', gid))
      on conflict (owner, kind, id) do update set data = excluded.data;
    if was is null then added := added + 1; else changed := changed + 1; end if;
  end loop;
  return format('%s goal "%s": %s subgoals added, %s updated', case when old is null then 'Added' else 'Updated' end,
    (select data->>'name' from public.entries where owner = me and kind = 'goals' and id = gid), added, changed);
end $$;
revoke all on function private.put_goal(jsonb) from public, anon, authenticated;

-- ---- What the iPhone sends (supabase/functions/intake) ----
-- The key is made in the browser and shown to its owner only. This table holds its SHA-256, which can't be turned back into the key.
create table public.device_keys (
  owner uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  hash text not null unique check (hash ~ '^[0-9a-f]{64}$'),
  made_at timestamptz not null default now(),
  sleep_at timestamptz,
  strong_at timestamptz,
  sleep_say text -- what the last sleep export led to, shown under Connect iPhone
);
alter table public.device_keys enable row level security;
revoke all on public.device_keys from anon, authenticated;
grant select, delete on public.device_keys to authenticated;
grant insert (owner, hash) on public.device_keys to authenticated;
grant select, update on public.device_keys to service_role;
create policy "own key: read" on public.device_keys for select to authenticated using (owner = (select auth.uid()));
create policy "own key: add" on public.device_keys for insert to authenticated with check (owner = (select auth.uid()));
create policy "own key: turn off" on public.device_keys for delete to authenticated using (owner = (select auth.uid()));
