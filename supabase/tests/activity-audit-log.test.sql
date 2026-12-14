-- Run on development/staging after migration 20261209000000_trusted_activity_audit_log.sql.
-- Uses synthetic fixtures and rolls back all changes cleanly.
begin;
set local statement_timeout = '30s';
set local lock_timeout = '5s';
set local plpgsql.check_asserts = on;

-- 1. Verify privilege boundaries and policy removal on public.activity_log
do $$
begin
  assert not has_table_privilege('anon', 'public.activity_log', 'select');
  assert not has_table_privilege('anon', 'public.activity_log', 'insert');
  assert not has_table_privilege('anon', 'public.activity_log', 'update');
  assert not has_table_privilege('anon', 'public.activity_log', 'delete');

  assert has_table_privilege('authenticated', 'public.activity_log', 'select');
  assert not has_table_privilege('authenticated', 'public.activity_log', 'insert');
  assert not has_table_privilege('authenticated', 'public.activity_log', 'update');
  assert not has_table_privilege('authenticated', 'public.activity_log', 'delete');

  assert not has_function_privilege('anon', 'public.log_task_activity()', 'execute');
  assert not has_function_privilege('authenticated', 'public.log_task_activity()', 'execute');

  assert not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'activity_log'
      and policyname = 'activity_log_insert_own_actor'
  );

  assert (
    select count(*) = 1
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'tasks'
      and t.tgname = 'on_task_activity_updated'
      and not t.tgisinternal
  );
end $$;

-- 2. Seed synthetic fixtures for trigger, actor, and rollback assertions
insert into public.teams (id, name) values
  ('b1580000-0000-4000-8000-000000000001', 'Issue158 Squad');

insert into auth.users (id, email, email_confirmed_at) values
  ('a1580000-0000-4000-8000-000000000001', 'leader158@workhub.invalid', now()),
  ('a1580000-0000-4000-8000-000000000002', 'dev158@workhub.invalid', now()),
  ('a1580000-0000-4000-8000-000000000003', 'qa158@workhub.invalid', now());

update public.profiles
set full_name = 'Leader 158', role = 'leader', team_id = 'b1580000-0000-4000-8000-000000000001'
where id = 'a1580000-0000-4000-8000-000000000001';

update public.profiles
set full_name = 'Dev 158', role = 'member', team_id = 'b1580000-0000-4000-8000-000000000001'
where id = 'a1580000-0000-4000-8000-000000000002';

update public.profiles
set full_name = 'QA 158', role = 'member', team_id = 'b1580000-0000-4000-8000-000000000001'
where id = 'a1580000-0000-4000-8000-000000000003';

insert into public.milestones (id, title, start_date, target_date, status, pic_id, created_by) values (
  'c1580000-0000-4000-8000-000000000001', 'Milestone 158', current_date, current_date + 30, 'in_progress',
  'a1580000-0000-4000-8000-000000000001', 'a1580000-0000-4000-8000-000000000001'
);

insert into public.projects (id, milestone_id, team_id, name, status, pic_id, created_by) values (
  'd1580000-0000-4000-8000-000000000001', 'c1580000-0000-4000-8000-000000000001',
  'b1580000-0000-4000-8000-000000000001', 'Project 158', 'in_progress',
  'a1580000-0000-4000-8000-000000000001', 'a1580000-0000-4000-8000-000000000001'
);

insert into public.board_columns (id, project_id, name, position) values
  ('e1580000-0000-4000-8000-000000000001', 'd1580000-0000-4000-8000-000000000001', 'In Progress', 1),
  ('e1580000-0000-4000-8000-000000000002', 'd1580000-0000-4000-8000-000000000001', 'Testing', 2);

insert into public.tasks (
  id, project_id, column_id, title, priority,
  assignee_id, developer_id, tester_id,
  dev_status, test_status, test_notes, created_by
) values (
  'f1580000-0000-4000-8000-000000000001',
  'd1580000-0000-4000-8000-000000000001',
  'e1580000-0000-4000-8000-000000000001',
  'Audit Task 158',
  'medium',
  'a1580000-0000-4000-8000-000000000002',
  'a1580000-0000-4000-8000-000000000002',
  null,
  'todo',
  'pending',
  null,
  'a1580000-0000-4000-8000-000000000001'
);

-- 3. Authenticated client cannot forge, update, or delete activity_log directly via Data API
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1580000-0000-4000-8000-000000000002', true);
do $$
begin
  begin
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values (
      'f1580000-0000-4000-8000-000000000001',
      'a1580000-0000-4000-8000-000000000002',
      'user',
      'test_status',
      'testing',
      'passed'
    );
    raise exception 'Direct client INSERT into activity_log should have been blocked';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 4. Legitimate authenticated QA workflow update records exact user audit entries without leaking raw test_notes
select set_config('request.jwt.claim.sub', 'a1580000-0000-4000-8000-000000000001', true);
update public.tasks
set
  developer_id = 'a1580000-0000-4000-8000-000000000001',
  tester_id = 'a1580000-0000-4000-8000-000000000003',
  dev_status = 'in_progress',
  test_status = 'testing',
  test_notes = 'QA log containing secret gho_1234567890abcdef token must not leak'
where id = 'f1580000-0000-4000-8000-000000000001';

-- No-op update must produce zero duplicate rows
update public.tasks
set dev_status = dev_status
where id = 'f1580000-0000-4000-8000-000000000001';

do $$
declare
  v_total integer;
  v_notes_new text;
begin
  select count(*) into strict v_total
  from public.activity_log
  where task_id = 'f1580000-0000-4000-8000-000000000001';
  assert v_total = 5, 'Expected exactly 5 QA workflow audit rows, got ' || v_total;

  assert (
    select count(*) = 5
    from public.activity_log
    where task_id = 'f1580000-0000-4000-8000-000000000001'
      and actor_type = 'user'
      and actor_id = 'a1580000-0000-4000-8000-000000000001'
  );

  assert exists (
    select 1 from public.activity_log
    where task_id = 'f1580000-0000-4000-8000-000000000001'
      and field_name = 'developer_id'
      and old_value = 'a1580000-0000-4000-8000-000000000002'
      and new_value = 'a1580000-0000-4000-8000-000000000001'
  );
  assert exists (
    select 1 from public.activity_log
    where task_id = 'f1580000-0000-4000-8000-000000000001'
      and field_name = 'tester_id'
      and old_value is null
      and new_value = 'a1580000-0000-4000-8000-000000000003'
  );
  assert exists (
    select 1 from public.activity_log
    where task_id = 'f1580000-0000-4000-8000-000000000001'
      and field_name = 'dev_status'
      and old_value = 'todo'
      and new_value = 'in_progress'
  );
  assert exists (
    select 1 from public.activity_log
    where task_id = 'f1580000-0000-4000-8000-000000000001'
      and field_name = 'test_status'
      and old_value = 'pending'
      and new_value = 'testing'
  );

  select new_value into strict v_notes_new
  from public.activity_log
  where task_id = 'f1580000-0000-4000-8000-000000000001'
    and field_name = 'test_notes';
  assert v_notes_new like 'present (% chars)' and v_notes_new not like '%gho_%';

  -- Authenticated client cannot tamper with or delete existing audit entries
  begin
    update public.activity_log set new_value = 'tampered'
    where task_id = 'f1580000-0000-4000-8000-000000000001';
    raise exception 'Direct client UPDATE on activity_log should have been blocked';
  exception when insufficient_privilege then null;
  end;

  begin
    delete from public.activity_log
    where task_id = 'f1580000-0000-4000-8000-000000000001';
    raise exception 'Direct client DELETE on activity_log should have been blocked';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- 5. Backend/system update without auth.uid() records actor_type = 'system' and actor_id IS NULL
--    (must NEVER attribute the mutation to created_by)
select set_config('request.jwt.claim.sub', '', true);
set local role service_role;
update public.tasks
set priority = 'critical'
where id = 'f1580000-0000-4000-8000-000000000001';

do $$
declare
  r record;
begin
  select actor_type, actor_id, old_value, new_value into strict r
  from public.activity_log
  where task_id = 'f1580000-0000-4000-8000-000000000001'
    and field_name = 'priority';

  assert r.actor_type = 'system', 'Expected system actor_type';
  assert r.actor_id is null, 'System actor must keep actor_id NULL instead of forging created_by';
  assert r.old_value = 'medium' and r.new_value = 'critical';

  -- Constraint check: inconsistent actor_type / actor_id pairs must be rejected
  begin
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values ('f1580000-0000-4000-8000-000000000001', null, 'user', 'priority', 'medium', 'high');
    raise exception 'user actor with NULL actor_id should fail check constraint';
  exception when check_violation then null;
  end;

  begin
    insert into public.activity_log (task_id, actor_id, actor_type, field_name, old_value, new_value)
    values ('f1580000-0000-4000-8000-000000000001', 'a1580000-0000-4000-8000-000000000001', 'system', 'priority', 'medium', 'high');
    raise exception 'system actor with non-NULL actor_id should fail check constraint';
  exception when check_violation then null;
  end;

  -- 6. Rolled-back mutation must leave zero audit entries behind
  begin
    update public.tasks
    set priority = 'low'
    where id = 'f1580000-0000-4000-8000-000000000001';
    raise exception 'simulated_mutation_rollback';
  exception when raise_exception then null;
  end;

  assert not exists (
    select 1 from public.activity_log
    where task_id = 'f1580000-0000-4000-8000-000000000001'
      and field_name = 'priority'
      and new_value = 'low'
  );
end $$;
reset role;

rollback;
select 'Trusted activity_log RLS, QA workflow tracking, system actor, and rollback checks passed; fixtures rolled back' as result;
