-- Additive, append-only research workflow. Run after schema.sql / dataset migration.
create table if not exists public.research_revisions (
  project_id uuid primary key references public.projects(id),
  revision bigint not null default 0
);
create table if not exists public.research_schemas (
  id uuid primary key,
  project_id uuid not null references public.projects(id),
  payload jsonb not null
);
create table if not exists public.research_submissions (like public.research_schemas including all);
create table if not exists public.research_answers (like public.research_schemas including all);
create table if not exists public.research_decisions (like public.research_schemas including all);
create table if not exists public.research_events (like public.research_schemas including all);

alter table public.research_decisions add column if not exists sequence bigint generated always as identity;
alter table public.research_events add column if not exists sequence bigint generated always as identity;

create table if not exists public.research_fields (
  schema_id uuid not null references public.research_schemas(id),
  project_id uuid not null references public.projects(id),
  field_key text not null,
  position integer not null,
  name text not null,
  type text not null,
  required boolean not null,
  configuration jsonb not null,
  primary key(schema_id,field_key)
);
create table if not exists public.research_field_options (
  schema_id uuid not null,
  field_key text not null,
  value text not null,
  description text not null default '',
  position integer not null,
  primary key(schema_id,field_key,value),
  foreign key(schema_id,field_key) references public.research_fields(schema_id,field_key)
);
alter table public.research_fields enable row level security;
alter table public.research_field_options enable row level security;
revoke all on public.research_fields,public.research_field_options from anon,authenticated;
grant select,insert on public.research_fields,public.research_field_options to service_role;

alter table public.research_submissions add column if not exists schema_id uuid generated always as ((payload->>'schema_id')::uuid) stored references public.research_schemas(id);
alter table public.research_submissions add column if not exists record_id uuid generated always as ((payload->>'record_id')::uuid) stored references public.records(id);
alter table public.research_answers add column if not exists submission_id uuid generated always as ((payload->>'submission_id')::uuid) stored references public.research_submissions(id);
alter table public.research_decisions add column if not exists schema_id uuid generated always as ((payload->>'schema_id')::uuid) stored references public.research_schemas(id);
alter table public.research_decisions add column if not exists record_id uuid generated always as ((payload->>'record_id')::uuid) stored references public.records(id);

do $$ declare table_name text; begin
  foreach table_name in array array['research_submissions','research_answers','research_decisions','research_events'] loop
    if not exists(select 1 from pg_constraint where conname=table_name || '_project_fk' and conrelid=('public.' || table_name)::regclass) then
      execute format('alter table public.%I add constraint %I foreign key(project_id) references public.projects(id)',table_name,table_name || '_project_fk');
    end if;
  end loop;
end $$;

-- Each answer occupies its own row; new field keys never require a database column.
create index if not exists research_schemas_project on public.research_schemas(project_id);
create index if not exists research_submissions_project on public.research_submissions(project_id);
create index if not exists research_answers_project on public.research_answers(project_id);
create index if not exists research_decisions_project on public.research_decisions(project_id);
create index if not exists research_events_project on public.research_events(project_id);
create index if not exists research_answers_submission on public.research_answers((payload->>'submission_id'));
create unique index if not exists research_answers_field on public.research_answers((payload->>'submission_id'), (payload->>'field_key'));
create unique index if not exists research_submission_revision on public.research_submissions(project_id, (payload->>'schema_id'), (payload->>'record_id'), (payload->>'member_id'), ((payload->>'revision')::integer));
create unique index if not exists research_schema_version on public.research_schemas(project_id, (payload->>'dataset_id'), ((payload->>'version')::integer));

alter table public.research_revisions enable row level security;
alter table public.research_schemas enable row level security;
alter table public.research_submissions enable row level security;
alter table public.research_answers enable row level security;
alter table public.research_decisions enable row level security;
alter table public.research_events enable row level security;
revoke all on public.research_revisions, public.research_schemas, public.research_submissions, public.research_answers, public.research_decisions, public.research_events from anon, authenticated;
grant select, insert, update on public.research_revisions to service_role;
grant select, insert on public.research_schemas, public.research_submissions, public.research_answers, public.research_decisions, public.research_events to service_role;

create or replace function public.research_snapshot(p_project_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'revision', coalesce((select revision from research_revisions where project_id=p_project_id),0),
    'schemas', coalesce((select jsonb_agg(payload order by (payload->>'version')::integer) from research_schemas where project_id=p_project_id),'[]'::jsonb),
    'submissions', coalesce((select jsonb_agg(payload order by (payload->>'revision')::integer) from research_submissions where project_id=p_project_id),'[]'::jsonb),
    'answers', coalesce((select jsonb_agg(payload) from research_answers where project_id=p_project_id),'[]'::jsonb),
    'decisions', coalesce((select jsonb_agg(payload order by sequence) from research_decisions where project_id=p_project_id),'[]'::jsonb),
    'events', coalesce((select jsonb_agg(payload order by sequence) from research_events where project_id=p_project_id),'[]'::jsonb)
  );
$$;

create or replace function public.research_export_snapshot(p_project_id uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object(
    'research',research_snapshot(p_project_id),
    'project',(select jsonb_build_object('id',id,'name',name) from projects where id=p_project_id),
    'records',coalesce((select jsonb_agg(to_jsonb(r) order by position) from records r where project_id=p_project_id),'[]'::jsonb),
    'datasets',coalesce((select jsonb_agg(to_jsonb(d) order by created_at,id) from datasets d where project_id=p_project_id),'[]'::jsonb)
  );
$$;
revoke all on function public.research_export_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.research_export_snapshot(uuid) to service_role;

create or replace function public.research_commit(p_project_id uuid, p_revision bigint, p_writes jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare current_revision bigint; table_key text; entry jsonb; field_entry jsonb; option_entry jsonb; option_position integer;
begin
  -- A project lock serializes schema, submission and finalization operations.
  perform 1 from projects where id=p_project_id for update;
  if not found then raise exception 'Project not found'; end if;
  insert into research_revisions(project_id) values(p_project_id) on conflict do nothing;
  select revision into current_revision from research_revisions where project_id=p_project_id for update;
  if current_revision <> p_revision then raise exception using errcode='P0001', message='Research data changed. Reload and retry.'; end if;
  foreach table_key in array array['schemas','submissions','answers','decisions','events'] loop
    for entry in select value from jsonb_array_elements(coalesce(p_writes->table_key,'[]'::jsonb)) loop
      if (entry->>'project_id')::uuid is distinct from p_project_id then raise exception 'Invalid project scope'; end if;
      execute format('insert into public.%I(id,project_id,payload) values($1,$2,$3)', 'research_' || table_key)
      using (entry->>'id')::uuid, p_project_id, entry;
      if table_key='schemas' then
        if exists(select 1 from annotations a join records r on r.id=a.record_id where r.project_id=p_project_id and r.dataset_id=(entry->>'dataset_id')::uuid) then
          raise exception using errcode='P0001',message='Dataset contains legacy annotations. Import a separate dataset for a versioned schema.';
        end if;
        for field_entry in select value from jsonb_array_elements(entry->'fields') loop
          insert into research_fields(schema_id,project_id,field_key,position,name,type,required,configuration)
          values((entry->>'id')::uuid,p_project_id,field_entry->>'key',(field_entry->>'order')::integer,field_entry->>'name',field_entry->>'type',(field_entry->>'required')::boolean,field_entry);
          option_position := 0;
          for option_entry in select value from jsonb_array_elements(field_entry->'options') loop
            insert into research_field_options(schema_id,field_key,value,description,position)
            values((entry->>'id')::uuid,field_entry->>'key',option_entry->>'value',coalesce(option_entry->>'description',''),option_position);
            option_position := option_position+1;
          end loop;
        end loop;
      end if;
    end loop;
  end loop;
  update research_revisions set revision=revision+1 where project_id=p_project_id;
  return jsonb_build_object('revision',current_revision+1);
end;
$$;
revoke all on function public.research_snapshot(uuid), public.research_commit(uuid,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.research_snapshot(uuid), public.research_commit(uuid,bigint,jsonb) to service_role;

create or replace function public.protect_research_source() returns trigger
language plpgsql set search_path=public,pg_temp as $$
declare project_uuid uuid; dataset_uuid uuid; is_frozen boolean;
begin
  if tg_table_name='projects' then project_uuid:=old.id;
  elsif tg_op='INSERT' then project_uuid:=new.project_id;
  else project_uuid:=old.project_id;
  end if;
  perform 1 from projects where id=project_uuid for update;
  select exists(select 1 from research_events where project_id=project_uuid and payload->>'type'='project_frozen') into is_frozen;
  if tg_table_name='members' then
    if tg_op='DELETE' and (exists(select 1 from research_schemas where project_id=project_uuid and (payload->'annotator_ids' ? old.id::text or payload->>'created_by'=old.id::text)) or exists(select 1 from research_events where project_id=project_uuid and payload->>'actor_id'=old.id::text)) then raise exception 'Research members cannot be deleted'; end if;
    if tg_op='UPDATE' and old.role<>new.role and exists(select 1 from research_schemas where project_id=project_uuid and payload->'annotator_ids' ? old.id::text) then raise exception 'Assigned research roles are versioned'; end if;
    if tg_op='DELETE' then return old; else return new; end if;
  end if;
  if is_frozen then raise exception 'Research project is frozen'; end if;
  if tg_table_name='projects' and tg_op='DELETE' and exists(select 1 from research_schemas where project_id=project_uuid) then raise exception 'Versioned research projects cannot be deleted'; end if;
  if tg_table_name='datasets' then dataset_uuid:=old.id;
  elsif tg_table_name='records' then if tg_op='INSERT' then dataset_uuid:=new.dataset_id; else dataset_uuid:=old.dataset_id; end if;
  elsif tg_table_name='annotations' then select dataset_id into dataset_uuid from records where id=new.record_id;
  end if;
  if dataset_uuid is not null and exists(select 1 from research_schemas where project_id=project_uuid and (payload->>'dataset_id')::uuid=dataset_uuid) then raise exception 'Published research source data and submissions are immutable'; end if;
  if tg_op='DELETE' then return old; else return new; end if;
end;
$$;
drop trigger if exists research_protect_records on public.records;
create trigger research_protect_records before insert or update or delete on public.records for each row execute function public.protect_research_source();
drop trigger if exists research_protect_datasets on public.datasets;
create trigger research_protect_datasets before update or delete on public.datasets for each row execute function public.protect_research_source();
drop trigger if exists research_protect_projects on public.projects;
create trigger research_protect_projects before update or delete on public.projects for each row execute function public.protect_research_source();
drop trigger if exists research_protect_members on public.members;
create trigger research_protect_members before update or delete on public.members for each row execute function public.protect_research_source();
drop trigger if exists research_protect_legacy_answers on public.annotations;
create trigger research_protect_legacy_answers before insert or update on public.annotations for each row execute function public.protect_research_source();
