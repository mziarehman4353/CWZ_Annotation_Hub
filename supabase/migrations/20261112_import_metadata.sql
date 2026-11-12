alter table public.datasets add column if not exists source_hash text;
alter table public.datasets add column if not exists import_settings jsonb not null default '{}'::jsonb;
create unique index if not exists datasets_project_source_hash on public.datasets(project_id,source_hash) where source_hash is not null;
