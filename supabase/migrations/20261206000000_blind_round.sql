-- Blind Round: tables, access rules and functions.
--
-- Privacy model
--   * What a person writes goes into private_answers, which only that person can read.
--   * When the host opens a round, each person's page copies its answer into `answers`.
--     That table has no author column and no timestamp, so a row can't be traced to a
--     person from the data itself. Rows are accepted only while that round is open.
--   * Everyone in a meeting can see who has joined and who has sealed (participants.sealed),
--     never what anyone wrote before the round opens.
--   * Limits: whoever administers the Supabase project can read private answers and the
--     request logs, which record who sent each request and when.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Deep merge for jsonb objects: keys in b win, nested objects are merged.
create or replace function public.jsonb_merge_deep(a jsonb, b jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(a) = 'object' and jsonb_typeof(b) = 'object' then
      coalesce((
        select jsonb_object_agg(
          k,
          case
            when a ? k and b ? k then public.jsonb_merge_deep(a -> k, b -> k)
            when b ? k then b -> k
            else a -> k
          end)
        from (select jsonb_object_keys(a) as k union select jsonb_object_keys(b)) keys
      ), '{}'::jsonb)
    else b
  end
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  updated_at timestamptz not null default now()
);

create table public.meetings (
  -- The id is also the invite code in the meeting link: 122 random bits.
  id text primary key default replace(gen_random_uuid()::text, '-', ''),
  host uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  context text not null default '' check (char_length(context) <= 300),
  -- stage, open rounds, merges, agenda, timer and outcome: written only by the host.
  state jsonb not null default '{}'::jsonb
    check (jsonb_typeof(state) = 'object' and octet_length(state::text) <= 20000),
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create index meetings_host_idx on public.meetings (host);

create table public.participants (
  meeting_id text not null references public.meetings (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- Which rounds this person has sealed, e.g. {"q": true}. Never what they wrote.
  sealed jsonb not null default '{}'::jsonb
    check (jsonb_typeof(sealed) = 'object' and octet_length(sealed::text) <= 200),
  joined_at timestamptz not null default now(),
  primary key (meeting_id, user_id)
);
create index participants_user_idx on public.participants (user_id);

-- The shared pool. Deliberately no author column and no timestamp.
create table public.answers (
  meeting_id text not null references public.meetings (id) on delete cascade,
  id text not null check (id ~ '^[0-9a-f]{16,64}$'),
  kind text not null check (kind in ('q', 'v', 'r1', 'r2')),
  body jsonb not null check (jsonb_typeof(body) = 'object' and octet_length(body::text) <= 4000),
  primary key (meeting_id, id)
);

-- Each person's sealed answers, readable only by that person.
create table public.private_answers (
  meeting_id text not null references public.meetings (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb
    check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 20000),
  updated_at timestamptz not null default now(),
  primary key (meeting_id, user_id)
);

-- The team record: one scored forecast per meeting, kept after the meeting ends.
create table public.results (
  meeting_id text primary key,
  host uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null default '' check (char_length(title) <= 120),
  question text not null default '' check (char_length(question) <= 300),
  r1 numeric not null check (r1 between 0 and 100),
  r2 numeric not null check (r2 between 0 and 100),
  outcome smallint not null check (outcome in (0, 1)),
  n integer not null check (n between 0 and 1000),
  scored_at timestamptz not null default now()
);
create index results_host_idx on public.results (host);

-- ---------------------------------------------------------------------------
-- Membership checks (security definer, so policies don't recurse)
-- ---------------------------------------------------------------------------

create or replace function public.is_member(mid text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.meetings m where m.id = mid and m.host = auth.uid())
      or exists (select 1 from public.participants p where p.meeting_id = mid and p.user_id = auth.uid())
$$;

-- True when the caller may add an answer of this kind: a member, the meeting is running,
-- and the host has opened that round.
create or replace function public.can_post(mid text, k text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_member(mid) and exists (
    select 1 from public.meetings m
    where m.id = mid and m.ended_at is null and (m.state -> 'open' ->> k) = 'true'
  )
$$;

-- True when the caller has joined at least one meeting run by host h.
create or replace function public.is_teammate(h uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.participants p join public.meetings m on m.id = p.meeting_id
    where p.user_id = auth.uid() and m.host = h
  )
$$;

-- True when the caller and `other` are in at least one meeting together.
create or replace function public.shares_meeting(other uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select m.id from public.meetings m where m.host = auth.uid()
    union
    select p.meeting_id from public.participants p where p.user_id = auth.uid()
  )
  select exists (select 1 from public.meetings m join mine on mine.id = m.id where m.host = other)
      or exists (select 1 from public.participants p join mine on mine.id = p.meeting_id where p.user_id = other)
$$;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.meetings enable row level security;
alter table public.participants enable row level security;
alter table public.answers enable row level security;
alter table public.private_answers enable row level security;
alter table public.results enable row level security;

revoke all on public.profiles, public.meetings, public.participants, public.answers,
  public.private_answers, public.results from anon, authenticated;

-- profiles
grant select, insert, update on public.profiles to authenticated;
create policy "read own and fellow members' names" on public.profiles
  for select to authenticated using (id = (select auth.uid()) or public.shares_meeting(id));
create policy "write own profile" on public.profiles
  for insert to authenticated with check (id = (select auth.uid()));
create policy "update own profile" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- meetings: members read; only the host writes. Ending goes through end_meeting().
grant select on public.meetings to authenticated;
grant insert (title, context, state) on public.meetings to authenticated;
grant update (state) on public.meetings to authenticated;
create policy "members read meetings" on public.meetings
  for select to authenticated using (host = (select auth.uid()) or public.is_member(id));
create policy "anyone signed in can host" on public.meetings
  for insert to authenticated with check (host = (select auth.uid()));
create policy "host updates a running meeting" on public.meetings
  for update to authenticated
  using (host = (select auth.uid()) and ended_at is null)
  with check (host = (select auth.uid()));

-- participants: members see who joined and who sealed. Joining and sealing go through functions.
grant select on public.participants to authenticated;
create policy "members see the room" on public.participants
  for select to authenticated using (user_id = (select auth.uid()) or public.is_member(meeting_id));

-- answers: members read; anyone in the meeting can add one while that round is open;
-- nobody can change or delete one (ending the meeting removes them all).
grant select on public.answers to authenticated;
grant insert (meeting_id, id, kind, body) on public.answers to authenticated;
create policy "members read the pool" on public.answers
  for select to authenticated using (public.is_member(meeting_id));
create policy "add to an open round" on public.answers
  for insert to authenticated with check (public.can_post(meeting_id, kind));

-- private_answers: only the author, ever.
grant select, insert, update, delete on public.private_answers to authenticated;
create policy "read own sealed answers" on public.private_answers
  for select to authenticated using (user_id = (select auth.uid()));
create policy "write own sealed answers" on public.private_answers
  for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_member(meeting_id));
create policy "update own sealed answers" on public.private_answers
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "delete own sealed answers" on public.private_answers
  for delete to authenticated using (user_id = (select auth.uid()));

-- results: the host records them; the host's teammates can read them.
grant select on public.results to authenticated;
grant insert (meeting_id, title, question, r1, r2, outcome, n, scored_at) on public.results to authenticated;
grant update (title, question, r1, r2, outcome, n, scored_at) on public.results to authenticated;
create policy "host and teammates read the record" on public.results
  for select to authenticated using (host = (select auth.uid()) or public.is_teammate(host));
create policy "host records an outcome" on public.results
  for insert to authenticated
  with check (
    host = (select auth.uid())
    and exists (select 1 from public.meetings m where m.id = meeting_id and m.host = (select auth.uid()))
  );
create policy "host corrects an outcome" on public.results
  for update to authenticated
  using (host = (select auth.uid())) with check (host = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Functions the app calls
-- ---------------------------------------------------------------------------

-- Join a meeting from its link. Returns false when there's no running meeting with that id.
create or replace function public.join_meeting(mid text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if not exists (select 1 from public.meetings m where m.id = mid and m.ended_at is null) then
    return false;
  end if;
  insert into public.participants (meeting_id, user_id) values (mid, auth.uid())
  on conflict do nothing;
  return true;
end
$$;

-- Mark one of the caller's rounds as sealed, so the room can see it without seeing the answer.
create or replace function public.mark_sealed(mid text, k text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if k not in ('q', 'v', 'r1', 'r2') then
    raise exception 'unknown round' using errcode = '22023';
  end if;
  update public.participants p
     set sealed = p.sealed || jsonb_build_object(k, true)
   where p.meeting_id = mid and p.user_id = auth.uid();
end
$$;

-- The host changes the meeting state; nested objects are merged, not replaced.
create or replace function public.patch_meeting(mid text, patch jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  result jsonb;
begin
  if jsonb_typeof(patch) <> 'object' then
    raise exception 'patch must be an object' using errcode = '22023';
  end if;
  update public.meetings m
     set state = public.jsonb_merge_deep(m.state, patch)
   where m.id = mid
  returning m.state into result;
  if result is null then
    raise exception 'only the host of a running meeting can change it' using errcode = '42501';
  end if;
  return result;
end
$$;

-- The host records the outcome of a meeting's forecast in the team record (or corrects it).
create or replace function public.record_result(
  mid text, p_title text, p_question text, p_r1 numeric, p_r2 numeric, p_outcome smallint, p_n integer)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.results as r (meeting_id, title, question, r1, r2, outcome, n, scored_at)
  values (mid, left(coalesce(p_title, ''), 120), left(coalesce(p_question, ''), 300), p_r1, p_r2, p_outcome, p_n, now())
  on conflict (meeting_id) do update
     set title = excluded.title, question = excluded.question, r1 = excluded.r1, r2 = excluded.r2,
         outcome = excluded.outcome, n = excluded.n, scored_at = excluded.scored_at
$$;

-- The host ends a meeting: every answer, shared or private, is deleted.
-- The meeting row stays (marked ended) so the team record keeps its teammates.
create or replace function public.end_meeting(mid text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.meetings m where m.id = mid and m.host = auth.uid()) then
    raise exception 'only the host can end this meeting' using errcode = '42501';
  end if;
  delete from public.answers a where a.meeting_id = mid;
  delete from public.private_answers pa where pa.meeting_id = mid;
  update public.meetings m set ended_at = coalesce(m.ended_at, now()) where m.id = mid;
end
$$;

revoke execute on function public.jsonb_merge_deep(jsonb, jsonb), public.is_member(text),
  public.can_post(text, text), public.is_teammate(uuid), public.shares_meeting(uuid),
  public.join_meeting(text), public.mark_sealed(text, text), public.patch_meeting(text, jsonb),
  public.record_result(text, text, text, numeric, numeric, smallint, integer), public.end_meeting(text)
  from public, anon;
grant execute on function public.jsonb_merge_deep(jsonb, jsonb), public.is_member(text),
  public.can_post(text, text), public.is_teammate(uuid), public.shares_meeting(uuid),
  public.join_meeting(text), public.mark_sealed(text, text), public.patch_meeting(text, jsonb),
  public.record_result(text, text, text, numeric, numeric, smallint, integer), public.end_meeting(text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime: pages follow these tables live (each person only receives rows they may read).
-- ---------------------------------------------------------------------------

alter publication supabase_realtime add table public.meetings, public.participants, public.answers;
