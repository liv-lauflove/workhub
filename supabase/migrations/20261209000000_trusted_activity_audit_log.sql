-- =====================================================================
-- Migration: Trusted Audit Trail (activity_log) & QA Workflow Tracking
-- Issue #158: fix(db): jadikan audit log tepercaya dan catat perubahan workflow qa
-- Audit Reference: S13 (Medium Priority)
-- =====================================================================

-- 1. Support explicit distinction between authenticated user actors and backend system actors
--    without ever forging the task creator's identity (`created_by`).
alter table public.activity_log
  alter column actor_id drop not null;

alter table public.activity_log
  add column if not exists actor_type text not null default 'user';

update public.activity_log
set actor_type = 'system'
where actor_id is null and actor_type <> 'system';

alter table public.activity_log
  drop constraint if exists chk_activity_log_actor_type;

alter table public.activity_log
  add constraint chk_activity_log_actor_type
  check (actor_type in ('user', 'system'));

alter table public.activity_log
  drop constraint if exists chk_activity_log_actor_consistency;

alter table public.activity_log
  add constraint chk_activity_log_actor_consistency
  check (
    (actor_type = 'user' and actor_id is not null)
    or (actor_type = 'system' and actor_id is null)
  );

create index if not exists idx_activity_log_task_created_at
  on public.activity_log (task_id, created_at desc);

-- 2. Lock down Data API privileges and RLS:
--    Clients may only read audit logs; all writes happen atomically via the trusted
--    task trigger (or service_role maintenance), preventing forged audit entries.
alter table public.activity_log enable row level security;

drop policy if exists "activity_log_insert_own_actor" on public.activity_log;
drop policy if exists "activity_log_select_authenticated" on public.activity_log;

create policy "activity_log_select_authenticated"
  on public.activity_log for select
  to authenticated
  using (true);

revoke all on table public.activity_log from public, anon, authenticated;
grant select on table public.activity_log to authenticated;
grant all privileges on table public.activity_log to service_role;

-- 3. Harden log_task_activity() trigger function:
--    - Runs as SECURITY DEFINER with empty search_path.
--    - Distinguishes authenticated user actors (`actor_type = 'user'`, `actor_id = auth.uid()`)
--      from backend/system operations (`actor_type = 'system'`, `actor_id = null`).
--    - Tracks core task fields plus QA workflow fields:
--      developer_id, tester_id, dev_status, test_status, and redacted test_notes metadata.
create or replace function public.log_task_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_auth_uid uuid;
  v_actor_id uuid;
  v_actor_type text;
  v_old_notes_meta text;
  v_new_notes_meta text;
begin
  v_auth_uid := auth.uid();

  if v_auth_uid is not null and exists (
    select 1 from public.profiles p where p.id = v_auth_uid
  ) then
    v_actor_type := 'user';
    v_actor_id := v_auth_uid;
  else
    -- Backend/service_role or system update: never attribute to created_by
    v_actor_type := 'system';
    v_actor_id := null;
  end if;

  if old.column_id is distinct from new.column_id then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'column_id', old.column_id::text, new.column_id::text);
  end if;

  if old.priority is distinct from new.priority then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'priority', old.priority::text, new.priority::text);
  end if;

  if old.assignee_id is distinct from new.assignee_id then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'assignee_id', old.assignee_id::text, new.assignee_id::text);
  end if;

  if old.developer_id is distinct from new.developer_id then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'developer_id', old.developer_id::text, new.developer_id::text);
  end if;

  if old.tester_id is distinct from new.tester_id then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'tester_id', old.tester_id::text, new.tester_id::text);
  end if;

  if old.dev_status is distinct from new.dev_status then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'dev_status', old.dev_status::text, new.dev_status::text);
  end if;

  if old.test_status is distinct from new.test_status then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'test_status', old.test_status::text, new.test_status::text);
  end if;

  if old.test_notes is distinct from new.test_notes then
    -- Record presence and length metadata only so sensitive tokens/PII pasted into notes are never duplicated into audit rows
    v_old_notes_meta := case
      when nullif(btrim(old.test_notes), '') is null then null
      else 'present (' || char_length(btrim(old.test_notes)) || ' chars)'
    end;
    v_new_notes_meta := case
      when nullif(btrim(new.test_notes), '') is null then null
      else 'present (' || char_length(btrim(new.test_notes)) || ' chars)'
    end;

    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'test_notes', v_old_notes_meta, v_new_notes_meta);
  end if;

  if old.due_date is distinct from new.due_date then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'due_date', old.due_date::text, new.due_date::text);
  end if;

  if old.title is distinct from new.title then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'title', old.title::text, new.title::text);
  end if;

  if old.description is distinct from new.description then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'description', old.description::text, new.description::text);
  end if;

  if old.project_id is distinct from new.project_id then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'project_id', old.project_id::text, new.project_id::text);
  end if;

  if old.github_branch is distinct from new.github_branch then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'github_branch', old.github_branch::text, new.github_branch::text);
  end if;

  if old.github_repo is distinct from new.github_repo then
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (new.id, v_actor_id, v_actor_type, 'github_repo', old.github_repo::text, new.github_repo::text);
  end if;

  return new;
end;
$$;

revoke all on function public.log_task_activity()
  from public, anon, authenticated, service_role;

-- Ensure exactly one AFTER UPDATE trigger is attached so entries are atomic and never duplicated
drop trigger if exists on_task_activity_updated on public.tasks;

create trigger on_task_activity_updated
  after update on public.tasks
  for each row
  execute function public.log_task_activity();

notify pgrst, 'reload schema';
