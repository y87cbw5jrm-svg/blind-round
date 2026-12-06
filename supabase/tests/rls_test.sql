-- Access-rule tests. Run with: psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_test.sql
-- Everything runs in one transaction and is rolled back.
begin;

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'ana@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'ben@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000c', 'cai@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000ff', 'out@example.test', 'authenticated', 'authenticated');

create function pg_temp.act(u text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true)
$$;
-- Runs a statement and returns the error code, or 'ok'.
create function pg_temp.try(q text) returns text language plpgsql as $$
begin execute q; return 'ok';
exception when others then return sqlstate; end $$;
create function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got is distinct from want then raise exception 'FAIL %: got %, want %', label, got, want; end if;
  raise notice 'ok  %', label;
end $$;

set local role authenticated;

-- Ana hosts.
select pg_temp.act('00000000-0000-0000-0000-00000000000a');
insert into public.profiles (id, name) values (auth.uid(), 'Ana');
insert into public.meetings (title, context) values ('Q1 launch review', 'Keep the date?');
select pg_temp.expect('host sees own meeting', (select count(*)::text from public.meetings), '1');
select set_config('t.mid', (select id from public.meetings), true);
select pg_temp.expect('meeting id is 32 hex chars', (select (id ~ '^[0-9a-f]{32}$')::text from public.meetings), 'true');
select pg_temp.expect('host joins own meeting', public.join_meeting(current_setting('t.mid'))::text, 'true');
select pg_temp.expect('cannot choose the meeting id',
  pg_temp.try($q$insert into public.meetings (id, title) values ('abcd', 'x')$q$), '42501');
select pg_temp.expect('cannot host as someone else',
  pg_temp.try($q$insert into public.meetings (title, host) values ('x', '00000000-0000-0000-0000-00000000000b')$q$), '42501');

-- Ben and Cai join with the link; the outsider never does.
select pg_temp.act('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect('before joining, the meeting is invisible', (select count(*)::text from public.meetings), '0');
select pg_temp.expect('Ana''s name is invisible before sharing a meeting', (select count(*)::text from public.profiles where name = 'Ana'), '0');
select pg_temp.expect('join with the link', public.join_meeting(current_setting('t.mid'))::text, 'true');
select pg_temp.expect('join a made-up meeting', public.join_meeting('ffffffffffffffffffffffffffffffff')::text, 'false');
insert into public.profiles (id, name) values (auth.uid(), 'Ben');
select pg_temp.expect('after joining, the meeting is visible', (select count(*)::text from public.meetings), '1');
select pg_temp.expect('after joining, the host''s name is visible', (select name from public.profiles where id = '00000000-0000-0000-0000-00000000000a'), 'Ana');
select pg_temp.expect('cannot write someone else''s profile',
  pg_temp.try($q$insert into public.profiles (id, name) values ('00000000-0000-0000-0000-00000000000c', 'Fake')$q$), '42501');
select pg_temp.act('00000000-0000-0000-0000-00000000000c');
select public.join_meeting(current_setting('t.mid'));

-- Sealing: private answers stay private.
select pg_temp.act('00000000-0000-0000-0000-00000000000b');
insert into public.private_answers (meeting_id, user_id, data)
  values (current_setting('t.mid'), auth.uid(), '{"q":[{"t":"Ben secret question","ty":"forecast"}]}');
select public.mark_sealed(current_setting('t.mid'), 'q');
select pg_temp.expect('cannot mark a made-up round', pg_temp.try($q$select public.mark_sealed(current_setting('t.mid'), 'zz')$q$), '22023');
select pg_temp.expect('cannot seal for someone else',
  pg_temp.try($q$insert into public.private_answers (meeting_id, user_id, data) values (current_setting('t.mid'), '00000000-0000-0000-0000-00000000000c', '{}')$q$), '42501');
select pg_temp.expect('cannot edit participants directly',
  pg_temp.try($q$update public.participants set sealed = '{"r2":true}'$q$), '42501');
select pg_temp.act('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect('host cannot read Ben''s sealed answer', (select count(*)::text from public.private_answers), '0');
select pg_temp.expect('host sees that Ben sealed',
  (select sealed->>'q' from public.participants where user_id = '00000000-0000-0000-0000-00000000000b'), 'true');
select pg_temp.expect('host sees three people in the room', (select count(*)::text from public.participants), '3');

-- Nothing enters the pool before the host opens the round.
select pg_temp.act('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect('pool closed before the round opens',
  pg_temp.try($q$insert into public.answers (meeting_id, id, kind, body) values (current_setting('t.mid'), '0123456789abcdef', 'q', '{"t":"x","ty":"forecast"}')$q$), '42501');
select pg_temp.expect('only the host can open a round',
  pg_temp.try($q$select public.patch_meeting(current_setting('t.mid'), '{"open":{"q":true}}')$q$), '42501');
select pg_temp.act('00000000-0000-0000-0000-00000000000a');
select public.patch_meeting(current_setting('t.mid'), '{"stage":1,"open":{"q":true},"merges":{}}');
select public.patch_meeting(current_setting('t.mid'), '{"merges":{"aaaa":"bbbb"}}');
select pg_temp.expect('patches merge deeply',
  (select state::text from public.meetings), '{"open": {"q": true}, "stage": 1, "merges": {"aaaa": "bbbb"}}');

select pg_temp.act('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect('pool open after the host opens the round',
  pg_temp.try($q$insert into public.answers (meeting_id, id, kind, body) values (current_setting('t.mid'), '0123456789abcdef', 'q', '{"t":"Ben secret question","ty":"forecast"}')$q$), 'ok');
select pg_temp.expect('other rounds stay closed',
  pg_temp.try($q$insert into public.answers (meeting_id, id, kind, body) values (current_setting('t.mid'), '1123456789abcdef', 'r1', '{"e":50}')$q$), '42501');
select pg_temp.expect('answers cannot be changed',
  pg_temp.try($q$update public.answers set body = '{"t":"changed"}'$q$), '42501');
select pg_temp.expect('answers cannot be deleted by members',
  (select pg_temp.try($q$delete from public.answers$q$) || ':' || (select count(*) from public.answers)::text), '42501:1');
select pg_temp.expect('the pool row carries no author',
  (select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns
    where table_schema = 'public' and table_name = 'answers'), 'meeting_id,id,kind,body');

-- The outsider sees nothing and can add nothing, even with an open round.
select pg_temp.act('00000000-0000-0000-0000-0000000000ff');
select pg_temp.expect('outsider: no meetings', (select count(*)::text from public.meetings), '0');
select pg_temp.expect('outsider: no pool', (select count(*)::text from public.answers), '0');
select pg_temp.expect('outsider: no room', (select count(*)::text from public.participants), '0');
select pg_temp.expect('outsider: no names', (select count(*)::text from public.profiles), '0');
select pg_temp.expect('outsider cannot add to an open round',
  pg_temp.try($q$insert into public.answers (meeting_id, id, kind, body) values (current_setting('t.mid'), '2123456789abcdef', 'q', '{"t":"spam","ty":"forecast"}')$q$), '42501');
select pg_temp.expect('outsider cannot end it', pg_temp.try($q$select public.end_meeting(current_setting('t.mid'))$q$), '42501');

-- Members see the pool once open.
select pg_temp.act('00000000-0000-0000-0000-00000000000c');
select pg_temp.expect('member sees the opened pool', (select body->>'t' from public.answers), 'Ben secret question');
select pg_temp.expect('member cannot read others'' sealed answers', (select count(*)::text from public.private_answers), '0');
select pg_temp.expect('member cannot end it', pg_temp.try($q$select public.end_meeting(current_setting('t.mid'))$q$), '42501');
select pg_temp.expect('member cannot record an outcome',
  pg_temp.try($q$select public.record_result(current_setting('t.mid'), 't', 'q', 40, 50, 1::smallint, 3)$q$), '42501');

-- The host scores and ends the meeting; the record stays for the team.
select pg_temp.act('00000000-0000-0000-0000-00000000000a');
select public.record_result(current_setting('t.mid'), 'Q1 launch review', 'Launch by March 31?', 40, 55, 1::smallint, 3);
select public.record_result(current_setting('t.mid'), 'Q1 launch review', 'Launch by March 31?', 40, 55, 0::smallint, 3);
select pg_temp.expect('outcome can be corrected', (select outcome::text from public.results), '0');
select public.end_meeting(current_setting('t.mid'));
select pg_temp.expect('ending clears the pool', (select count(*)::text from public.answers), '0');
select pg_temp.expect('ended meetings refuse changes',
  pg_temp.try($q$select public.patch_meeting(current_setting('t.mid'), '{"stage":2}')$q$), '42501');
reset role;
select pg_temp.expect('ending clears everyone''s sealed answers', (select count(*)::text from public.private_answers where meeting_id = current_setting('t.mid')), '0');
set local role authenticated;
select pg_temp.act('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect('teammate still sees the record', (select count(*)::text from public.results), '1');
select pg_temp.expect('cannot join an ended meeting', public.join_meeting(current_setting('t.mid'))::text, 'false');
select pg_temp.act('00000000-0000-0000-0000-0000000000ff');
select pg_temp.expect('outsider cannot see the record', (select count(*)::text from public.results), '0');

-- Signed-out requests get nothing.
reset role;
set local role anon;
select pg_temp.expect('anon cannot read meetings', pg_temp.try($q$select * from public.meetings$q$), '42501');
select pg_temp.expect('anon cannot call functions', pg_temp.try($q$select public.join_meeting('x')$q$), '42501');
select pg_temp.expect('anon cannot read sign-up log', pg_temp.try($q$select * from public.account_creations$q$), '42501');
select pg_temp.expect('anon cannot take sign-up slots', pg_temp.try($q$select public.claim_account_slot('x', 99, 999)$q$), '42501');
reset role;
set local role authenticated;
select pg_temp.act('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect('user cannot take sign-up slots', pg_temp.try($q$select public.claim_account_slot('x', 99, 999)$q$), '42501');
reset role;
set local role service_role;
select pg_temp.expect('sign-up slots: first is free', public.claim_account_slot('t', 2, 999)::text, 'true');
select pg_temp.expect('sign-up slots: second is free', public.claim_account_slot('t', 2, 999)::text, 'true');
select pg_temp.expect('sign-up slots: third is refused', public.claim_account_slot('t', 2, 999)::text, 'false');
select pg_temp.expect('sign-up slots: other address is free', public.claim_account_slot('u', 2, 999)::text, 'true');

rollback;
