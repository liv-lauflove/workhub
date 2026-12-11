import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { loadSource } from './helpers/load-source.mjs';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const linkedProject = readFileSync('supabase/.temp/project-ref', 'utf8').trim();
assert.equal(
  new URL(url).hostname,
  linkedProject + '.supabase.co',
  'Use the linked dev/test project'
);
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, options);
const user = createClient(
  url,
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  options
);
const { calculateMemberDynamicWorkload } = loadSource(
  'src/features/workload/lib/capacity.utils.ts'
);
const { updateTaskColumnAction } = loadSource(
  'src/features/kanban/actions/kanban.actions.ts',
  {
    '@/lib/supabase/server': { createClient: async () => user },
    'next/cache': { revalidatePath() {} },
  }
);

const team = randomUUID();
const milestone = randomUUID();
const board = randomUUID();
const otherBoard = randomUUID();
const start = randomUUID();
const progress = randomUUID();
const review = randomUUID();
const other = randomUUID();
const card = randomUUID();
const email = 'kanban-160-' + team + '@workhub.invalid';
const password = randomBytes(24).toString('base64url');
const referenceDate = new Date();
let actor;

async function checked(request) {
  const { data, error } = await request;
  if (error) throw new Error(error.code + ': ' + error.message);
  return data;
}

async function snapshot() {
  const row = await checked(
    user
      .from('tasks')
      .select(
        'id,project_id,column_id,updated_at,priority,due_date,assignee_id,developer_id,tester_id,dev_status,test_status,column:board_columns(id,name,project_id)'
      )
      .eq('id', card)
      .single()
  );
  const columns = await checked(
    user.from('board_columns').select('id,tasks(id)').eq('project_id', board)
  );
  assert.equal(row.column.project_id, board);
  assert.deepEqual(
    columns.flatMap((c) => c.tasks.map((task) => [c.id, task.id])),
    [[row.column_id, card]]
  );
  const { activeTaskCount, totalWeight } = calculateMemberDynamicWorkload(
    actor,
    [{ ...row, column_name: row.column.name }],
    referenceDate
  );
  assert.equal(activeTaskCount, 1);
  assert.ok(totalWeight > 0);
  return { row, activeTaskCount, totalWeight };
}

try {
  console.log('Creating dev/test fixtures for team', team);
  actor = (
    await checked(
      admin.auth.admin.createUser({ email, password, email_confirm: true })
    )
  ).user.id;
  await checked(
    admin.from('teams').insert({ id: team, name: 'Kanban 160 ' + team })
  );
  await checked(
    admin
      .from('profiles')
      .update({ team_id: team, role: 'leader' })
      .eq('id', actor)
      .select('id')
      .single()
  );
  await checked(
    admin.from('milestones').insert({
      id: milestone,
      title: 'Kanban 160 staging',
      start_date: '2026-12-01',
      target_date: '2026-12-31',
      created_by: actor,
    })
  );
  await checked(
    admin.from('projects').insert(
      [board, otherBoard].map((id, i) => ({
        id,
        name: 'Fixture ' + i,
        team_id: team,
        milestone_id: milestone,
        created_by: actor,
      }))
    )
  );
  await checked(
    admin.from('board_columns').insert([
      { id: start, project_id: board, name: 'To Do', position: 0 },
      { id: progress, project_id: board, name: 'In Progress', position: 1 },
      { id: review, project_id: board, name: 'Review', position: 2 },
      { id: other, project_id: otherBoard, name: 'To Do', position: 0 },
    ])
  );
  await checked(
    admin.from('tasks').insert({
      id: card,
      title: 'Kanban 160 fixture',
      project_id: board,
      column_id: start,
      created_by: actor,
      developer_id: actor,
    })
  );
  await checked(user.auth.signInWithPassword({ email, password }));

  const move = await updateTaskColumnAction({
    taskId: card,
    targetColumnId: progress,
  });
  assert.equal(
    move.success,
    true,
    'The real action must allow the assigned move'
  );
  const before = await snapshot();
  assert.equal(before.row.column_id, progress);
  for (const target of [other, randomUUID()]) {
    const result = await user
      .from('tasks')
      .update({ column_id: target })
      .eq('id', card)
      .select('id');
    assert.ok(
      ['23514', '23503'].includes(result.error?.code),
      'Expected a task/column integrity error'
    );
    assert.deepEqual(await snapshot(), before);
  }

  // Two authorized moves can commit, but the board must still contain a single card.
  const simultaneousMoves = await Promise.all(
    [start, progress].map((column_id) =>
      user
        .from('tasks')
        .update({ column_id })
        .eq('id', card)
        .select('column_id')
        .single()
    )
  );
  assert.deepEqual(
    simultaneousMoves.map((result) => result.data?.column_id),
    [start, progress]
  );
  const concurrent = await snapshot();
  assert.ok([start, progress].includes(concurrent.row.column_id));
  assert.equal(concurrent.totalWeight, before.totalWeight);

  // The leader can delete an empty column or move a card into it. Only one edit may commit.
  const [taskMove, columnDelete] = await Promise.all([
    user
      .from('tasks')
      .update({ column_id: review })
      .eq('id', card)
      .select('id')
      .single(),
    user.from('board_columns').delete().eq('id', review).select('id').single(),
  ]);
  assert.notEqual(
    Boolean(taskMove.error),
    Boolean(columnDelete.error),
    'Exactly one competing edit must commit'
  );
  assert.ok(
    ['23514', '23503'].includes((taskMove.error ?? columnDelete.error).code)
  );
  const after = await snapshot();
  assert.equal(
    after.row.column_id,
    taskMove.error ? concurrent.row.column_id : review
  );
  assert.equal(after.totalWeight, before.totalWeight);
  const target = await checked(
    user
      .from('board_columns')
      .select('project_id')
      .eq('id', review)
      .maybeSingle()
  );
  assert.equal(target?.project_id, columnDelete.error ? board : undefined);
  console.log(
    'Real action, Data API, board embeds and simultaneous edits passed. Active tasks:',
    after.activeTaskCount,
    'Workload points:',
    after.totalWeight
  );
} finally {
  await checked(admin.from('milestones').delete().eq('id', milestone));
  if (actor) await checked(admin.auth.admin.deleteUser(actor));
  await checked(admin.from('teams').delete().eq('id', team));
  assert.deepEqual(
    await checked(admin.from('tasks').select('id').eq('id', card)),
    []
  );
  console.log('Synthetic fixtures removed.');
}
