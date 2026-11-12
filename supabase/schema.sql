create extension if not exists pgcrypto;

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  guidebook text not null default '',
  guidebook_filename text,
  guidebook_mime text,
  guidebook_file_base64 text,
  labels jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.members (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null,
  email text,
  role text not null check (role in ('lead', 'manager', 'annotator')),
  code_hash text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, project_id)
);

create table if not exists public.records (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  position bigint generated always as identity,
  external_id text,
  text text not null,
  source_row jsonb,
  adjudication text,
  created_at timestamptz not null default now(),
  unique (id, project_id)
);

alter table public.projects add column if not exists guidebook_filename text;
alter table public.projects add column if not exists guidebook_mime text;
alter table public.projects add column if not exists guidebook_file_base64 text;
alter table public.members add column if not exists email text;
alter table public.records add column if not exists external_id text;
alter table public.records add column if not exists source_row jsonb;

alter table public.members drop constraint if exists members_role_check;
alter table public.members add constraint members_role_check check (role in ('lead', 'manager', 'annotator'));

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
create unique index if not exists members_project_email_active_idx on public.members(project_id, lower(email)) where active and email is not null;
create index if not exists records_project_position_idx on public.records(project_id, position);
create unique index if not exists records_project_external_id_idx on public.records(project_id, external_id) where external_id is not null;
create index if not exists annotations_project_record_idx on public.annotations(project_id, record_id);

alter table public.projects enable row level security;
alter table public.members enable row level security;
alter table public.records enable row level security;
alter table public.annotations enable row level security;

revoke all on public.projects, public.members, public.records, public.annotations from anon, authenticated;
grant usage on schema public to service_role;
grant all on public.projects, public.members, public.records, public.annotations to service_role;
grant usage, select on all sequences in schema public to service_role;

drop function if exists public.create_project(text, text, jsonb, text, text);

create or replace function public.create_project(
  p_name text,
  p_guidebook text,
  p_labels jsonb,
  p_lead_name text,
  p_lead_email text,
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

  insert into public.members (project_id, name, email, role, code_hash)
  values (new_project_id, p_lead_name, p_lead_email, 'lead', p_code_hash)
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
  from public.annotations a
  join public.members m on m.id = a.member_id and m.project_id = a.project_id
  where a.project_id = p_project_id and a.record_id = p_record_id
    and m.active and m.role = 'annotator';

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

revoke execute on function public.create_project(text, text, jsonb, text, text, text) from public, anon, authenticated;
revoke execute on function public.adjudicate_record(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.create_project(text, text, jsonb, text, text, text) to service_role;
grant execute on function public.adjudicate_record(uuid, uuid, text) to service_role;

alter table public.records add column if not exists prediction text;

-- Revised decisions invalidate any previous adjudication.
create or replace function public.invalidate_adjudication() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  update public.records set adjudication = null where id = NEW.record_id and project_id = NEW.project_id;
  return NEW;
end;
$$;
drop trigger if exists annotation_revision on public.annotations;
create trigger annotation_revision after insert or update of label on public.annotations
for each row execute function public.invalidate_adjudication();


create table if not exists public.datasets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null,
  labels jsonb not null check (jsonb_typeof(labels) = 'array' and jsonb_array_length(labels) between 1 and 12),
  created_at timestamptz not null default now(),
  unique (id, project_id)
);
alter table public.records add column if not exists dataset_id uuid;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'records_dataset_project_fk' and conrelid = 'public.records'::regclass) then
    alter table public.records add constraint records_dataset_project_fk
      foreign key (dataset_id, project_id) references public.datasets(id, project_id) on delete cascade;
  end if;
end $$;
create index if not exists datasets_project_idx on public.datasets(project_id);
create index if not exists records_dataset_idx on public.records(dataset_id);
alter table public.datasets enable row level security;
revoke all on public.datasets from anon, authenticated;
grant all on public.datasets to service_role;
