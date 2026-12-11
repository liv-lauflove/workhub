-- Run against Supabase dev/test after the task/column foreign key migration.
begin;
set local statement_timeout = '30s';
set local lock_timeout = '5s';
set local plpgsql.check_asserts = on;

do $$
declare
  actor uuid := gen_random_uuid();
  teammate uuid := gen_random_uuid();
  team uuid := gen_random_uuid();
  milestone uuid := gen_random_uuid();
  project_a uuid := gen_random_uuid();
  project_b uuid := gen_random_uuid();
  todo uuid := gen_random_uuid();
  in_progress uuid := gen_random_uuid();
  other_project_column uuid := gen_random_uuid();
  card uuid := gen_random_uuid();
  invalid_destination uuid;
  board_snapshot jsonb;
  activity_count bigint;
begin
  -- PostgREST must have a single validated task-to-column relationship to embed.
  assert (
    select count(*) = 1 and bool_and(convalidated and cardinality(conkey) = 2)
    from pg_constraint
    where contype = 'f' and conrelid = 'public.tasks'::regclass
      and confrelid = 'public.board_columns'::regclass
  ), 'Expected one validated composite FK from tasks to board_columns';

  insert into public.teams (id, name) values (team, 'issue160-' || team);
  insert into auth.users (id, email) values
    (actor, actor || '@workhub.invalid'), (teammate, teammate || '@workhub.invalid');
  update public.profiles set team_id = team where id in (actor, teammate);
  insert into public.milestones (id, title, start_date, target_date, created_by)
    values (milestone, 'Issue 160', current_date, current_date + 7, actor);
  insert into public.projects (id, milestone_id, team_id, name, created_by) values
    (project_a, milestone, team, 'Board A', actor),
    (project_b, milestone, team, 'Board B', actor);
  insert into public.board_columns (id, project_id, name, position) values
    (todo, project_a, 'To Do', 0),
    (in_progress, project_a, 'In Progress', 1),
    (other_project_column, project_b, 'Review', 0);
  insert into public.tasks (id, project_id, column_id, title, assignee_id, developer_id, created_by)
    values (card, project_a, todo, 'Fixture 160', actor, actor, actor);

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  update public.tasks set column_id = in_progress where id = card;
  assert found, 'Assigned developer could not move the card within its project';

  select jsonb_build_array(to_jsonb(t), c.name) into strict board_snapshot
  from public.tasks t
  join public.board_columns c on (t.project_id, t.column_id) = (c.project_id, c.id)
  where t.id = card and t.project_id = project_a and c.id = in_progress;
  select count(*) into activity_count from public.activity_log where task_id = card;

  foreach invalid_destination in array array[other_project_column, gen_random_uuid()] loop
    begin
      update public.tasks set column_id = invalid_destination where id = card;
      raise exception 'An invalid destination did not produce a constraint error';
    exception when check_violation or foreign_key_violation then null;
    end;
  end loop;
  perform set_config('request.jwt.claim.sub', teammate::text, true);
  begin
    update public.tasks set column_id = todo where id = card;
    assert not found, 'Unassigned member moved a teammate''s task';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  reset role;

  -- Change the referenced key from the column side, where the task trigger does not run.
  begin
    update public.board_columns set project_id = project_b where id = in_progress;
    raise exception 'The referenced column was allowed to leave its project';
  exception when foreign_key_violation then null;
  end;

  set local role authenticated;
  assert exists (
    select 1 from public.tasks t
    join public.board_columns c on (t.project_id, t.column_id) = (c.project_id, c.id)
    where t.id = card and t.project_id = project_a and c.id = in_progress
      and jsonb_build_array(to_jsonb(t), c.name) = board_snapshot
  ), 'The board entry or the workload task inputs changed after a rejected move';
  assert (select count(*) = activity_count from public.activity_log where task_id = card),
    'A rejected move changed the activity count used in workload';
  reset role;
end $$;

rollback;
select 'Task/column relationship, assigned move, board and workload inputs passed; fixtures rolled back' as result;
