import assert from 'node:assert/strict';
import { loadSource } from './helpers/load-source.mjs';

/**
 * Real-implementation regression suite for Milestone & Project Archive/Restore authorization.
 * Replaces copied-logic checks in `scripts/test-archive-management.ts` (Issue #162 / Audit B08).
 */

const MILESTONE_ID = 'c1620000-0000-4000-8000-000000000001';
const PROJECT_ID = 'd1620000-0000-4000-8000-000000000001';
const USER_LEADER = 'a1620000-0000-4000-8000-000000000001';
const USER_MEMBER = 'a1620000-0000-4000-8000-000000000002';

function createFixture({
  userId = USER_LEADER,
  role = 'leader',
  updateError = null,
} = {}) {
  const dbUpdates = [];
  const revalidated = [];

  const mockSupabase = {
    auth: {
      async getUser() {
        if (!userId) {
          return { data: { user: null }, error: { message: 'Unauthorized' } };
        }
        return { data: { user: { id: userId } }, error: null };
      },
    },
    from(table) {
      return {
        select() {
          return {
            eq() {
              return {
                async single() {
                  if (table === 'profiles') {
                    return { data: { role }, error: null };
                  }
                  return { data: null, error: null };
                },
              };
            },
          };
        },
        update(payload) {
          return {
            eq(col, val) {
              const entry = { table, col, val, payload };
              const exec = async () => {
                dbUpdates.push(entry);
                if (updateError) {
                  return { data: null, error: { message: updateError } };
                }
                return {
                  data:
                    table === 'projects'
                      ? { id: val, milestone_id: MILESTONE_ID }
                      : { id: val },
                  error: null,
                };
              };

              return {
                select() {
                  return {
                    single: exec,
                  };
                },
                then(resolve, reject) {
                  return exec().then(resolve, reject);
                },
              };
            },
          };
        },
      };
    },
  };

  const deps = {
    '@/lib/supabase/server': { createClient: async () => mockSupabase },
    'next/cache': { revalidatePath: (p) => revalidated.push(p) },
    'next/navigation': { redirect: () => {} },
    '@/config/routes': {
      ROUTES: { milestones: '/milestones', projects: '/projects' },
    },
  };

  const milestoneActions = loadSource(
    'src/features/milestones/actions/milestone.actions.ts',
    deps
  );
  const projectActions = loadSource(
    'src/features/projects/actions/project.actions.ts',
    deps
  );

  return { milestoneActions, projectActions, dbUpdates, revalidated };
}

let passed = 0;
async function runTest(name, fn) {
  await fn();
  passed += 1;
  console.log(`✔ Test ${passed} Passed: ${name}`);
}

console.log(
  '--- RUNNING REAL-IMPLEMENTATION ARCHIVE AUTHORIZATION REGRESSIONS (ISSUE #162) ---'
);

await runTest(
  'Empty milestone/project IDs are rejected before any database calls',
  async () => {
    const f = createFixture();
    assert.equal((await f.milestoneActions.archiveMilestone('')).success, false);
    assert.equal((await f.milestoneActions.restoreMilestone('')).success, false);
    assert.equal((await f.projectActions.archiveProject('')).success, false);
    assert.equal((await f.projectActions.restoreProject('')).success, false);
    assert.equal(f.dbUpdates.length, 0);
  }
);

await runTest(
  'Unauthenticated callers cannot archive or restore milestones or projects',
  async () => {
    const f = createFixture({ userId: null });
    for (const res of [
      await f.milestoneActions.archiveMilestone(MILESTONE_ID),
      await f.milestoneActions.restoreMilestone(MILESTONE_ID),
      await f.projectActions.archiveProject(PROJECT_ID),
      await f.projectActions.restoreProject(PROJECT_ID),
    ]) {
      assert.equal(res.success, false);
      assert.match(res.error._form[0], /login|sesi/i);
    }
    assert.equal(f.dbUpdates.length, 0);
  }
);

await runTest(
  'Non-leader members are blocked from archiving or restoring milestones and projects',
  async () => {
    const f = createFixture({ userId: USER_MEMBER, role: 'member' });
    for (const res of [
      await f.milestoneActions.archiveMilestone(MILESTONE_ID),
      await f.milestoneActions.restoreMilestone(MILESTONE_ID),
      await f.projectActions.archiveProject(PROJECT_ID),
      await f.projectActions.restoreProject(PROJECT_ID),
    ]) {
      assert.equal(res.success, false);
      assert.match(res.error._form[0], /hanya leader/i);
    }
    assert.equal(f.dbUpdates.length, 0);
  }
);

await runTest(
  'Authorized leader archives and restores milestones with valid timestamps and path revalidation',
  async () => {
    const f = createFixture({ userId: USER_LEADER, role: 'leader' });

    const archiveRes = await f.milestoneActions.archiveMilestone(MILESTONE_ID);
    assert.equal(archiveRes.success, true);
    assert.equal(f.dbUpdates.length, 1);
    assert.equal(f.dbUpdates[0].table, 'milestones');
    assert.ok(!Number.isNaN(Date.parse(f.dbUpdates[0].payload.archived_at)));
    assert.ok(f.revalidated.includes('/milestones'));
    assert.ok(f.revalidated.includes(`/milestones/${MILESTONE_ID}`));
    assert.ok(f.revalidated.includes('/archive'));

    const restoreRes = await f.milestoneActions.restoreMilestone(MILESTONE_ID);
    assert.equal(restoreRes.success, true);
    assert.equal(f.dbUpdates.length, 2);
    assert.equal(f.dbUpdates[1].payload.archived_at, null);
  }
);

await runTest(
  'Authorized leader archives and restores projects and revalidates parent milestone routes',
  async () => {
    const f = createFixture({ userId: USER_LEADER, role: 'leader' });

    const archiveRes = await f.projectActions.archiveProject(PROJECT_ID);
    assert.equal(archiveRes.success, true);
    assert.equal(f.dbUpdates.length, 1);
    assert.equal(f.dbUpdates[0].table, 'projects');
    assert.ok(!Number.isNaN(Date.parse(f.dbUpdates[0].payload.archived_at)));
    assert.ok(f.revalidated.includes('/projects'));
    assert.ok(f.revalidated.includes(`/projects/${PROJECT_ID}`));
    assert.ok(f.revalidated.includes(`/milestones/${MILESTONE_ID}`));
    assert.ok(f.revalidated.includes('/archive'));

    const restoreRes = await f.projectActions.restoreProject(PROJECT_ID);
    assert.equal(restoreRes.success, true);
    assert.equal(f.dbUpdates[1].payload.archived_at, null);
  }
);

await runTest(
  'Database/RLS rejection on cross-team project archive surfaces failure cleanly without revalidating',
  async () => {
    const f = createFixture({
      userId: USER_LEADER,
      role: 'leader',
      updateError: 'new row violates row-level security policy',
    });

    const res = await f.projectActions.archiveProject(PROJECT_ID);
    assert.equal(res.success, false);
    assert.match(res.error._form[0], /row-level security/i);
    assert.equal(f.revalidated.length, 0);
  }
);

console.log(
  `\n--- ALL ${passed} ARCHIVE AUTHORIZATION REGRESSION TESTS PASSED! ---`
);
