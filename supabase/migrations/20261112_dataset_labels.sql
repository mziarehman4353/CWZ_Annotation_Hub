-- Apply once in the existing Annotation Hub project SQL Editor.
-- Additive update: existing records and decisions are preserved.
begin;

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

notify pgrst, 'reload schema';
commit;
