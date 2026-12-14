import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = process.cwd();
const requireProject = createRequire(path.join(root, 'package.json'));
const ts = requireProject('typescript');

function loadSource(relative, dependencies = {}, cache = new Map()) {
  const file = path.join(root, relative);
  if (cache.has(file)) {
    return cache.get(file);
  }

  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;

  const sourceModule = { exports: {} };
  cache.set(file, sourceModule.exports);

  const requireSource = (name) => {
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    if (name === 'zod') return requireProject(name);
    if (name === 'server-only') return {};
    if (name.startsWith('node:')) return createRequire(import.meta.url)(name);
    if (name.startsWith('.')) {
      const resolved = path.resolve(path.dirname(file), name);
      const targetTs = resolved.endsWith('.ts') ? resolved : `${resolved}.ts`;
      if (fs.existsSync(targetTs)) {
        return loadSource(path.relative(root, targetTs), dependencies, cache);
      }
    }
    if (name.startsWith('@/')) {
      const target = path.join(root, name.replace(/^@\//, 'src/'));
      const targetTs = target.endsWith('.ts') ? target : `${target}.ts`;
      if (fs.existsSync(targetTs)) {
        return loadSource(path.relative(root, targetTs), dependencies, cache);
      }
    }
    throw new Error(
      `Unexpected dependency in audit log regression test (${relative}): ${name}`
    );
  };

  new Function('require', 'module', 'exports', output)(
    requireSource,
    sourceModule,
    sourceModule.exports
  );
  cache.set(file, sourceModule.exports);
  return sourceModule.exports;
}

function captureConsole(fn) {
  const captured = [];
  const orig = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };

  const recorder =
    (level) =>
    (...args) => {
      captured.push({ level, args });
    };

  console.log = recorder('log');
  console.info = recorder('info');
  console.warn = recorder('warn');
  console.error = recorder('error');

  return Promise.resolve()
    .then(() => fn(captured))
    .finally(() => {
      console.log = orig.log;
      console.info = orig.info;
      console.warn = orig.warn;
      console.error = orig.error;
    });
}

let passed = 0;
async function runTest(name, fn) {
  await fn();
  passed += 1;
  console.log(`✔ Test ${passed} Passed: ${name}`);
}

console.log(
  '--- RUNNING AUDIT LOG & LOG REDACTION REGRESSION TESTS (ISSUE #158) ---'
);

// Test 1: Real src/lib/log-sanitizer.ts redacts tokens, emails, and profile fields
await runTest(
  'log-sanitizer redacts emails, GitHub/Bearer/JWT tokens, full profiles, and circular objects safely',
  async () => {
    const sanitizer = loadSource('src/lib/log-sanitizer.ts');

    assert.equal(
      sanitizer.redactEmail('alice.secret@Workhub.Invalid'),
      'a***@workhub.invalid'
    );
    assert.equal(sanitizer.redactEmail('x@y.io'), '***@y.io');
    assert.equal(sanitizer.redactEmail('not-an-email'), '[redacted]');
    assert.equal(sanitizer.redactEmail(null), '[redacted]');

    const scrubbed = sanitizer.redactSensitiveText(
      'Failed for alice@workhub.invalid using Bearer abc123.token and gho_1234567890abcdef and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.sig12345678'
    );
    assert.ok(!scrubbed.includes('alice@workhub.invalid'));
    assert.ok(!scrubbed.includes('abc123.token'));
    assert.ok(!scrubbed.includes('gho_1234567890abcdef'));
    assert.ok(!scrubbed.includes('eyJhbGciOiJIUzI1NiJ9'));
    assert.match(scrubbed, /a\*\*\*@workhub\.invalid/);
    assert.match(scrubbed, /Bearer \[REDACTED\]/);
    assert.match(scrubbed, /\[REDACTED_TOKEN\]/);
    assert.match(scrubbed, /\[REDACTED_JWT\]/);

    const circular = {
      id: 'inv-1',
      token: 'secret-invite-uuid-token',
      access_token: 'gho_secret_oauth_token_value',
      email: 'target@workhub.invalid',
      phone: '+628123456789',
      full_name: 'Alice Secret Name',
      github_username: 'alice-private-gh',
      role: 'member',
    };
    circular.self = circular;

    const clean = sanitizer.sanitizeLogPayload(circular);
    assert.equal(clean.id, 'inv-1');
    assert.equal(clean.role, 'member');
    assert.equal(clean.token, '[REDACTED]');
    assert.equal(clean.access_token, '[REDACTED]');
    assert.equal(clean.phone, '[REDACTED]');
    assert.equal(clean.full_name, '[REDACTED]');
    assert.equal(clean.github_username, '[REDACTED]');
    assert.equal(clean.email, 't***@workhub.invalid');
    assert.equal(clean.self, '[Circular]');

    const summary = sanitizer.summarizeInvitationForLog({
      id: 'inv-99',
      teamId: 'team-1',
      role: 'member',
      status: 'pending',
      actorId: 'actor-1',
    });
    assert.deepEqual(summary, {
      invitationId: 'inv-99',
      teamId: 'team-1',
      role: 'member',
      status: 'pending',
      actorId: 'actor-1',
    });
  }
);

// Test 2: Real inviteTeamMember never prints invitation token, raw email, OAuth token, or full profile
await runTest(
  'Real inviteTeamMember selects only id and never logs invitation tokens, raw emails, or full profile objects',
  async () => {
    const TEAM_A = 'b1580000-0000-4000-8000-000000000001';
    const LEADER_ID = 'a1580000-0000-4000-8000-000000000001';
    const INVITEE_EMAIL = 'new.hire.secret@workhub.invalid';

    const sensitiveLeaderProfile = {
      id: LEADER_ID,
      full_name: 'Leader Rahasia',
      email: 'leader.private@workhub.invalid',
      phone: '+6289999888877',
      avatar_url: 'https://cdn.workhub.invalid/private-avatar.png',
      github_username: 'leader-gh-private',
      role: 'leader',
      team_id: TEAM_A,
    };

    let insertedToken = '';
    let selectArg = null;
    let simulateInsertError = false;

    const mockAdmin = {
      from(table) {
        assert.equal(table, 'team_invitations');
        return {
          select() {
            return {
              ilike() {
                return {
                  eq: async () => ({ data: [], error: null }),
                };
              },
            };
          },
          insert(record) {
            insertedToken = record.token;
            return {
              select(columns) {
                selectArg = columns;
                return {
                  single: async () => {
                    if (simulateInsertError) {
                      return {
                        data: null,
                        error: {
                          message: `DB error for ${INVITEE_EMAIL} token gho_0000000000secret0000`,
                        },
                      };
                    }
                    return {
                      data: { id: 'inv-158-created' },
                      error: null,
                    };
                  },
                };
              },
            };
          },
        };
      },
    };

    const teamActions = loadSource('src/features/team/actions/team.actions.ts', {
      'next/cache': { revalidatePath: () => {} },
      '@/lib/supabase/server': { createClient: async () => ({}) },
      '@/lib/supabase/admin': { createAdminClient: () => mockAdmin },
      '@/features/auth/queries/auth.queries': {
        getUserProfile: async () => sensitiveLeaderProfile,
      },
      '../queries/team.queries': {
        isManagementTeam: async () => false,
      },
    });

    await captureConsole(async (captured) => {
      const okRes = await teamActions.inviteTeamMember({
        email: INVITEE_EMAIL,
        role: 'member',
        teamId: TEAM_A,
      });
      assert.equal(okRes.success, true);
      assert.equal(
        selectArg,
        'id',
        'team_invitations insert must select only id, not full row with token'
      );
      assert.ok(insertedToken.length >= 16);

      // Also exercise error-logging path with synthetic email + OAuth token inside DB error message
      simulateInsertError = true;
      const errRes = await teamActions.inviteTeamMember({
        email: INVITEE_EMAIL,
        role: 'member',
        teamId: TEAM_A,
      });
      assert.equal(errRes.success, false);

      const serializedLogs = JSON.stringify(captured);
      const forbiddenInLogs = [
        insertedToken,
        INVITEE_EMAIL,
        sensitiveLeaderProfile.full_name,
        sensitiveLeaderProfile.email,
        sensitiveLeaderProfile.phone,
        sensitiveLeaderProfile.avatar_url,
        sensitiveLeaderProfile.github_username,
        'gho_0000000000secret0000',
      ];

      for (const secret of forbiddenInLogs) {
        assert.ok(
          !serializedLogs.includes(secret),
          `Server log output leaked forbidden sensitive value: ${secret}`
        );
      }
    });
  }
);

// Test 3: Client invite-modal does not console.log invite form emails or responses
await runTest(
  'invite-modal.tsx contains no console.log statements leaking invitation form data',
  async () => {
    const modalSource = fs.readFileSync(
      path.join(root, 'src/features/team/components/invite-modal.tsx'),
      'utf8'
    );
    assert.ok(
      !/console\.log\s*\(/.test(modalSource),
      'invite-modal.tsx must not call console.log with form payloads or responses'
    );
  }
);

// Test 4: Migration SQL contract guarantees trusted RLS, system actor, and QA workflow field tracking
await runTest(
  '20261209000000_trusted_activity_audit_log.sql enforces RLS lockout, system actor distinction, and 5 QA fields',
  async () => {
    const migrationSql = fs.readFileSync(
      path.join(
        root,
        'supabase/migrations/20261209000000_trusted_activity_audit_log.sql'
      ),
      'utf8'
    );

    const requiredChecks = [
      [/drop policy if exists "activity_log_insert_own_actor"/i, 'drops permissive client INSERT policy'],
      [/revoke all on table public\.activity_log from public, anon, authenticated/i, 'revokes direct table write privileges from client roles'],
      [/grant select on table public\.activity_log to authenticated/i, 'retains read-only SELECT for authenticated'],
      [/alter column actor_id drop not null/i, 'allows NULL actor_id for system actors'],
      [/add column if not exists actor_type text not null default 'user'/i, 'adds explicit actor_type column'],
      [/chk_activity_log_actor_consistency/i, 'adds actor_type/actor_id consistency constraint'],
      [/security definer/i, 'runs trigger as security definer'],
      [/set search_path = ''/i, 'locks down trigger search_path'],
      [/v_actor_type := 'system'/i, 'assigns explicit system actor type'],
      [/old\.developer_id is distinct from new\.developer_id/i, 'tracks developer_id'],
      [/old\.tester_id is distinct from new\.tester_id/i, 'tracks tester_id'],
      [/old\.dev_status is distinct from new\.dev_status/i, 'tracks dev_status'],
      [/old\.test_status is distinct from new\.test_status/i, 'tracks test_status'],
      [/old\.test_notes is distinct from new\.test_notes/i, 'tracks test_notes'],
      [/present \(' \|\| char_length/i, 'redacts raw test_notes content to length metadata'],
      [/revoke all on function public\.log_task_activity\(\)/i, 'revokes direct function execution from clients'],
      [/drop trigger if exists on_task_activity_updated on public\.tasks/i, 'prevents duplicate triggers'],
    ];

    for (const [regex, desc] of requiredChecks) {
      assert.match(migrationSql, regex, `Migration missing: ${desc}`);
    }

    assert.ok(
      !/coalesce\s*\(\s*new\.created_by/i.test(migrationSql),
      'Trigger must NEVER fall back to created_by for backend/system mutations'
    );
  }
);

// Test 5: Real getTaskActivityLogs selects actor_type and handles both user & system rows
await runTest(
  'Real getTaskActivityLogs queries actor_type and cleanly returns both user and system audit rows',
  async () => {
    let selectedQuery = '';
    const sampleRows = [
      {
        id: 'log-1',
        task_id: 'task-1',
        actor_id: null,
        actor_type: 'system',
        field_name: 'priority',
        old_value: 'medium',
        new_value: 'critical',
        created_at: '2026-12-09T02:00:00Z',
        actor: null,
      },
      {
        id: 'log-2',
        task_id: 'task-1',
        actor_id: 'user-1',
        actor_type: 'user',
        field_name: 'test_status',
        old_value: 'testing',
        new_value: 'passed',
        created_at: '2026-12-09T01:00:00Z',
        actor: {
          id: 'user-1',
          full_name: 'QA Engineer',
          avatar_url: null,
          role: 'member',
        },
      },
    ];

    const taskQueries = loadSource('src/features/tasks/queries/task.queries.ts', {
      '@/lib/supabase/server': {
        createClient: async () => ({
          from(table) {
            assert.equal(table, 'activity_log');
            return {
              select(q) {
                selectedQuery = q;
                return {
                  eq() {
                    return {
                      order: async () => ({ data: sampleRows, error: null }),
                    };
                  },
                };
              },
            };
          },
        }),
      },
    });

    const rows = await taskQueries.getTaskActivityLogs('task-1');
    assert.match(selectedQuery, /\bactor_type\b/);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].actor_type, 'system');
    assert.equal(rows[0].actor_id, null);
    assert.equal(rows[1].actor_type, 'user');
    assert.equal(rows[1].field_name, 'test_status');
  }
);

console.log(
  `\n--- ALL ${passed} AUDIT LOG & LOG REDACTION REGRESSION TESTS PASSED! ---`
);
