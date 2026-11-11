create extension if not exists pgcrypto;

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  guidebook text not null default '',
  labels jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.members (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null,
  role text not null check (role in ('lead', 'annotator')),
  code_hash text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, project_id)
);

create table if not exists public.records (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  position bigint generated always as identity,
  text text not null,
  adjudication text,
  created_at timestamptz not null default now(),
  unique (id, project_id)
);

create table if not exists public.annotations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  record_id uuid not null,
  member_id uuid not null,
  label text not null,
  created_at timestamptz not null default now(),
  unique (record_id, member_id),
  foreign key (record_id, project_id) references public.records(id, project_id) on delete cascade,
  foreign key (member_id, project_id) references public.members(id, project_id) on delete cascade
);

create index if not exists members_project_role_idx on public.members(project_id, role) where active;
create index if not exists records_project_position_idx on public.records(project_id, position);
create index if not exists annotations_project_record_idx on public.annotations(project_id, record_id);

alter table public.projects enable row level security;
alter table public.members enable row level security;
alter table public.records enable row level security;
alter table public.annotations enable row level security;

revoke all on public.projects, public.members, public.records, public.annotations from anon, authenticated;
grant usage on schema public to service_role;
grant all on public.projects, public.members, public.records, public.annotations to service_role;
grant usage, select on all sequences in schema public to service_role;

create or replace function public.create_project(
  p_name text,
  p_guidebook text,
  p_labels jsonb,
  p_lead_name text,
  p_code_hash text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  new_project_id uuid;
  new_member_id uuid;
begin
  insert into public.projects (name, guidebook, labels)
  values (p_name, p_guidebook, p_labels)
  returning id into new_project_id;

  insert into public.members (project_id, name, role, code_hash)
  values (new_project_id, p_lead_name, 'lead', p_code_hash)
  returning id into new_member_id;

  return jsonb_build_object('project_id', new_project_id, 'member_id', new_member_id);
end;
$$;

create or replace function public.adjudicate_record(
  p_project_id uuid,
  p_record_id uuid,
  p_label text
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  expected_count integer;
  submitted_count integer;
begin
  select count(*) into expected_count
  from public.members
  where project_id = p_project_id and role = 'annotator' and active;

  select count(*) into submitted_count
  from public.annotations
  where project_id = p_project_id and record_id = p_record_id;

  if expected_count < 2 or submitted_count < expected_count then
    raise exception using errcode = 'P0001', message = 'Every annotator must submit before adjudication.';
  end if;

  update public.records
  set adjudication = p_label
  where id = p_record_id and project_id = p_project_id;

  if not found then
    raise exception using errcode = 'P0001', message = 'Record not found.';
  end if;
end;
$$;

revoke execute on function public.create_project(text, text, jsonb, text, text) from public, anon, authenticated;
revoke execute on function public.adjudicate_record(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.create_project(text, text, jsonb, text, text) to service_role;
grant execute on function public.adjudicate_record(uuid, uuid, text) to service_role;
