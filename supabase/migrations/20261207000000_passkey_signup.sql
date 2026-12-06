-- Sign-up without email: the create-account edge function makes accounts that sign in with
-- passkeys only. This table rate-limits it. It holds a hash of the caller's network address
-- and a time, for one day at most; the address itself is never stored.
create table public.account_creations (
  ip_hash text not null,
  created_at timestamptz not null default now()
);
create index account_creations_idx on public.account_creations (ip_hash, created_at);
alter table public.account_creations enable row level security;
revoke all on public.account_creations from anon, authenticated;

-- Takes one sign-up slot for this address if it is under both limits, all in one step.
create or replace function public.claim_account_slot(p_hash text, p_per_ip int, p_total int)
returns boolean language plpgsql security definer set search_path = '' as $$
declare n_ip int; n_all int;
begin
  perform pg_advisory_xact_lock(hashtext('blind-round-account-slots'));
  delete from public.account_creations where created_at < now() - interval '1 day';
  select count(*) filter (where ip_hash = p_hash), count(*) into n_ip, n_all
    from public.account_creations where created_at > now() - interval '1 hour';
  if n_ip >= p_per_ip or n_all >= p_total then return false; end if;
  insert into public.account_creations (ip_hash) values (p_hash);
  return true;
end $$;
revoke all on function public.claim_account_slot(text, int, int) from public, anon, authenticated;
grant execute on function public.claim_account_slot(text, int, int) to service_role;
