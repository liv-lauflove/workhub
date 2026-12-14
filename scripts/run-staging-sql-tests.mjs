import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Mandatory synthetic, rollback-safe PostgreSQL/Supabase RLS & trigger suites
 * (Issue #162 / Audit B08).
 *
 * Every suite MUST wrap synthetic mutations in BEGIN; ... ROLLBACK; and MUST
 * ONLY be executed against an isolated staging database configured via
 * STAGING_SUPABASE_DB_URL — never against production.
 */
export const REQUIRED_STAGING_SQL_SUITES = [
  {
    id: 'activity-audit-log',
    file: 'supabase/tests/activity-audit-log.test.sql',
    issues: ['#158'],
    area: 'Trusted audit log insert/immutability RLS',
  },
  {
    id: 'ai-cache-isolation',
    file: 'supabase/tests/ai-cache-isolation.test.sql',
    issues: ['#149'],
    area: 'Private per-user AI cache isolation RLS',
  },
  {
    id: 'atomic-invitation-claim',
    file: 'supabase/tests/atomic-invitation-claim.test.sql',
    issues: ['#148'],
    area: 'Atomic email-verified invitation claim RPC',
  },
  {
    id: 'github-oauth',
    file: 'supabase/tests/github-oauth.test.sql',
    issues: ['#152'],
    area: 'GitHub OAuth Vault secret protection',
  },
  {
    id: 'member-task-creation-and-done-rules',
    file: 'supabase/tests/member-task-creation-and-done-rules.test.sql',
    issues: ['#146', '#151'],
    area: 'Member task creation and Done transition rules',
  },
  {
    id: 'profile-permissions',
    file: 'supabase/tests/profile-permissions.test.sql',
    issues: ['#145'],
    area: 'Profile role & team mutation RLS/triggers',
  },
  {
    id: 'task-attachments-authorization',
    file: 'supabase/tests/task-attachments-authorization.test.sql',
    issues: ['#147'],
    area: 'Task attachments storage & table RLS',
  },
  {
    id: 'task-column-project',
    file: 'supabase/tests/task-column-project.test.sql',
    issues: ['#160'],
    area: 'Cross-project task column integrity trigger',
  },
  {
    id: 'task-kanban-checklist-rls',
    file: 'supabase/tests/task-kanban-checklist-rls.test.sql',
    issues: ['#146'],
    area: 'Task, Kanban & checklist RLS authorization',
  },
  {
    id: 'team-ai-knowledge',
    file: 'supabase/tests/team-ai-knowledge.test.sql',
    issues: ['#149', '#171'],
    area: 'Team-scoped AI SOP knowledge isolation',
  },
  {
    id: 'workhub-quota',
    file: 'supabase/tests/workhub-quota.test.sql',
    issues: ['#153'],
    area: 'Per-account AI quota consumption & caps',
  },
];

function stripSqlComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--.*$/gm, '');
}

/**
 * Validates that every required staging SQL test exists, is non-empty,
 * opens a transaction with BEGIN, ends with ROLLBACK (no bare COMMIT),
 * and that no unregistered *.test.sql file is left out of the manifest.
 */
export function validateSqlSuites(
  suites = REQUIRED_STAGING_SQL_SUITES,
  cwd = process.cwd()
) {
  const errors = [];

  if (!Array.isArray(suites) || suites.length === 0) {
    return {
      ok: false,
      total: 0,
      errors: ['Staging SQL suite manifest is empty.'],
    };
  }

  const registeredBasenames = new Set();

  for (const suite of suites) {
    const absPath = path.isAbsolute(suite.file)
      ? suite.file
      : path.join(cwd, suite.file);
    registeredBasenames.add(path.basename(absPath));

    if (!fs.existsSync(absPath)) {
      errors.push(`Missing staging SQL suite: ${suite.file}`);
      continue;
    }

    const content = fs.readFileSync(absPath, 'utf8');
    if (content.trim().length === 0) {
      errors.push(`Empty staging SQL suite: ${suite.file}`);
      continue;
    }

    const uncommented = stripSqlComments(content);
    const hasBegin = /^\s*begin\s*;/im.test(uncommented);
    const hasRollback = /^\s*rollback\s*;/im.test(uncommented);
    const hasCommit = /^\s*commit\s*;/im.test(uncommented);

    if (!hasBegin || !hasRollback) {
      errors.push(
        `SQL suite ${suite.file} must wrap synthetic tests in BEGIN; ... ROLLBACK; (begin=${hasBegin}, rollback=${hasRollback}).`
      );
    }
    if (hasCommit) {
      errors.push(
        `SQL suite ${suite.file} contains a top-level COMMIT; statement, which is forbidden for synthetic rollback-only tests.`
      );
    }
  }

  const sqlDir = path.join(cwd, 'supabase', 'tests');
  if (fs.existsSync(sqlDir)) {
    const onDisk = fs
      .readdirSync(sqlDir)
      .filter((name) => name.endsWith('.test.sql'));
    const unregistered = onDisk.filter((name) => !registeredBasenames.has(name));
    if (unregistered.length > 0) {
      errors.push(
        `Unregistered SQL test file(s) in supabase/tests/: ${unregistered.join(', ')}. Register them in REQUIRED_STAGING_SQL_SUITES.`
      );
    }
  }

  return {
    ok: errors.length === 0,
    total: suites.length,
    errors,
  };
}

/**
 * Ensures the configured staging DB connection string points strictly to an
 * approved, non-production PostgreSQL host. Never logs credentials.
 */
export function assertSafeStagingDbUrl(rawUrl, options = {}) {
  const allowedHost = (options.allowedHost ?? '').trim().toLowerCase();
  const denylist = (options.denylist ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  if (!rawUrl || !rawUrl.trim()) {
    throw new Error('STAGING_SUPABASE_DB_URL is empty.');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('STAGING_SUPABASE_DB_URL is not a valid PostgreSQL URL.');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(
      `Unsupported protocol "${parsed.protocol}" for STAGING_SUPABASE_DB_URL; expected postgres: or postgresql:.`
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) {
    throw new Error('STAGING_SUPABASE_DB_URL is missing a hostname.');
  }

  for (const denied of denylist) {
    if (host === denied || host.includes(denied) || parsed.username.toLowerCase().includes(denied)) {
      throw new Error(
        `Refusing to run staging SQL tests against denylisted target host "${host}".`
      );
    }
  }

  if (allowedHost && host !== allowedHost) {
    throw new Error(
      `Refusing to run staging SQL tests: host "${host}" does not match STAGING_DB_ALLOWED_HOST ("${allowedHost}").`
    );
  }

  const looksLikeProduction = /(^|[.-])prod(uction)?([.-]|$)/i.test(host);
  if (looksLikeProduction && (!allowedHost || host !== allowedHost)) {
    throw new Error(
      `Refusing to run staging SQL tests against host "${host}" because it resembles a production database. Set STAGING_DB_ALLOWED_HOST explicitly only if verified isolated.`
    );
  }

  return {
    host,
    port: parsed.port || '5432',
    database: parsed.pathname.replace(/^\//, '') || 'postgres',
  };
}

function appendStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    fs.appendFileSync(summaryPath, `${markdown}\n`, 'utf8');
  } catch {
    // Non-fatal outside GitHub Actions
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = new Set(process.argv.slice(2));
  const checkOnly = args.has('--check-only');
  const requireConfigured = args.has('--require-configured');

  const validation = validateSqlSuites(REQUIRED_STAGING_SQL_SUITES);
  if (!validation.ok) {
    console.error('❌ Staging SQL manifest validation failed:');
    for (const err of validation.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  if (checkOnly) {
    console.log(
      `✅ Verified all ${validation.total} synthetic staging SQL suites exist and enforce BEGIN/ROLLBACK isolation.`
    );
    process.exit(0);
  }

  // Strictly read STAGING_SUPABASE_DB_URL — never fall back to DATABASE_URL or production env vars.
  const stagingDbUrl = process.env.STAGING_SUPABASE_DB_URL ?? '';
  if (!stagingDbUrl.trim()) {
    const statusLine =
      'PENDING_STAGING_CONFIG: STAGING_SUPABASE_DB_URL is not configured. Staging DB RLS/trigger verification was NOT executed.';
    console.warn(`\n⚠️  ${statusLine}`);
    console.warn(
      '   Configure the isolated GitHub Environment "staging" secret STAGING_SUPABASE_DB_URL (and optional variable STAGING_DB_ALLOWED_HOST) to execute all 11 synthetic SQL suites.'
    );

    appendStepSummary(
      [
        '### Staging SQL Verification',
        '',
        '- **Status:** `PENDING_STAGING_CONFIG` (NOT PASSED — awaiting isolated staging DB secret)',
        `- **Registered synthetic SQL suites:** ${validation.total}/${validation.total} validated rollback-safe`,
        '- **Action required before production release:** Configure `STAGING_SUPABASE_DB_URL` (and `STAGING_DB_ALLOWED_HOST`) in the GitHub `staging` environment and run `Security Verification` workflow.',
        '',
      ].join('\n')
    );

    process.exit(requireConfigured ? 1 : 0);
  }

  let target;
  try {
    target = assertSafeStagingDbUrl(stagingDbUrl, {
      allowedHost: process.env.STAGING_DB_ALLOWED_HOST ?? '',
      denylist: process.env.STAGING_DB_DENYLIST ?? '',
    });
  } catch (err) {
    console.error(`❌ Staging DB safety guard rejected target: ${err.message}`);
    process.exit(1);
  }

  const psqlCheck = spawnSync('psql', ['--version'], {
    stdio: 'pipe',
    encoding: 'utf8',
  });
  if (psqlCheck.error || psqlCheck.status !== 0) {
    console.error(
      '❌ PostgreSQL client (`psql`) is required to run staging SQL verification suites.'
    );
    process.exit(1);
  }

  console.log(
    `Running ${REQUIRED_STAGING_SQL_SUITES.length} synthetic rollback-safe SQL suites against isolated staging target ${target.host}:${target.port}/${target.database}...`
  );

  const summaryRows = [];
  const startedAt = Date.now();

  for (let i = 0; i < REQUIRED_STAGING_SQL_SUITES.length; i += 1) {
    const suite = REQUIRED_STAGING_SQL_SUITES[i];
    const absPath = path.join(process.cwd(), suite.file);
    const suiteStart = Date.now();
    console.log(
      `\n=== [${i + 1}/${REQUIRED_STAGING_SQL_SUITES.length}] ${suite.id} (${suite.file}) ===`
    );

    const run = spawnSync(
      'psql',
      ['--set=ON_ERROR_STOP=1', '--no-psqlrc', '--file', absPath, stagingDbUrl.trim()],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          PGCONNECT_TIMEOUT: '15',
        },
      }
    );

    const durationMs = Date.now() - suiteStart;
    const failed = Boolean(run.error) || run.status !== 0 || Boolean(run.signal);
    summaryRows.push(
      `| \`${suite.id}\` | ${suite.issues.join(', ')} | ${failed ? 'FAILED' : 'PASSED'} | ${(durationMs / 1000).toFixed(2)}s |`
    );

    if (failed) {
      appendStepSummary(
        [
          '### Staging SQL Verification',
          '',
          `- **Status:** FAILED at \`${suite.id}\` (target \`${target.host}\`)`,
          '',
          '| Suite | Issues | Result | Duration |',
          '| --- | --- | --- | --- |',
          ...summaryRows,
          '',
        ].join('\n')
      );
      console.error(`\n❌ Staging SQL suite "${suite.id}" failed (exit=${run.status ?? 'null'}).`);
      process.exit(1);
    }
  }

  const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  appendStepSummary(
    [
      '### Staging SQL Verification',
      '',
      `- **Status:** PASSED (${REQUIRED_STAGING_SQL_SUITES.length}/${REQUIRED_STAGING_SQL_SUITES.length} synthetic rollback-safe suites in ${totalSec}s against \`${target.host}\`)`,
      '',
      '| Suite | Issues | Result | Duration |',
      '| --- | --- | --- | --- |',
      ...summaryRows,
      '',
    ].join('\n')
  );

  console.log(
    `\n✅ ALL ${REQUIRED_STAGING_SQL_SUITES.length}/${REQUIRED_STAGING_SQL_SUITES.length} STAGING SQL SUITES PASSED in ${totalSec}s.`
  );
}
