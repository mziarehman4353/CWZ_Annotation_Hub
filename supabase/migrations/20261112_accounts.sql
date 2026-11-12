-- Run after schema.sql and before deploying the account invitation workflow.
create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  created_at timestamptz not null default now()
);
alter table public.members add column if not exists account_id uuid references public.accounts(id);
alter table public.members add column if not exists invite_expires_at timestamptz;
create table if not exists public.account_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  account_id uuid not null references public.accounts(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  expires_at timestamptz not null
);
create table if not exists public.account_attempts (
  key text primary key,
  since timestamptz not null default now(),
  count integer not null default 0
);
alter table public.accounts enable row level security;
alter table public.account_sessions enable row level security;
alter table public.account_attempts enable row level security;
revoke all on public.accounts, public.account_sessions, public.account_attempts from anon, authenticated;
grant select, insert, update on public.accounts, public.account_sessions, public.account_attempts to service_role;
grant delete on public.account_sessions to service_role;

create or replace function public.account_login_attempt(p_key text) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare attempts account_attempts%rowtype;
begin
  insert into account_attempts(key) values(p_key) on conflict do nothing;
  select * into attempts from account_attempts where key=p_key for update;
  if attempts.since < now()-interval '15 minutes' then
    update account_attempts set since=now(), count=1 where key=p_key;
  elsif attempts.count >= 20 then
    raise exception using errcode='P0001',message='Too many sign-in attempts. Try again in 15 minutes.';
  else
    update account_attempts set count=count+1 where key=p_key;
  end if;
end;
$$;
create or replace function public.account_accept_invitation(
  p_code_hash text, p_account_id uuid, p_email text, p_password_hash text,
  p_replacement_hash text, p_token_hash text, p_expires_at timestamptz
) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare invited members%rowtype;
begin
  select * into invited from members where code_hash=p_code_hash and active and account_id is null and invite_expires_at>now() for update;
  if not found or lower(invited.email)<>p_email then raise exception using errcode='P0001',message='Invitation is invalid, expired or already used.'; end if;
  insert into accounts(id,email,password_hash) values(p_account_id,p_email,p_password_hash) on conflict(id) do nothing;
  if not exists(select 1 from accounts where id=p_account_id and email=p_email) then raise exception 'Invalid account'; end if;
  update members set account_id=p_account_id, code_hash=p_replacement_hash, invite_expires_at=null where id=invited.id;
  insert into account_sessions(token_hash,account_id,member_id,expires_at) values(p_token_hash,p_account_id,invited.id,p_expires_at);
end;
$$;
revoke all on function public.account_login_attempt(text), public.account_accept_invitation(text,uuid,text,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.account_login_attempt(text), public.account_accept_invitation(text,uuid,text,text,text,text,timestamptz) to service_role;
