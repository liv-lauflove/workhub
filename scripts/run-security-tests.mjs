import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Mandatory security & authorization regression suite manifest (Issue #162 / Audit B08).
 *
 * Every entry MUST execute real application handlers, Server Actions, or helpers
 * using synthetic fixtures only (zero production database or external provider calls).
 */
export const REQUIRED_SECURITY_SUITES = [
  {
    id: 'profile-permissions',
    file: 'scripts/test-profile-permissions.mjs',
    issues: ['#145'],
    area: 'Role & team profile permissions',
  },
  {
    id: 'task-kanban-checklist',
    file: 'scripts/test-task-kanban-checklist.mjs',
    issues: ['#146', '#160'],
    area: 'Task, Kanban move & checklist authorization',
  },
  {
    id: 'workflow-actors',
    file: 'scripts/test-workflow-actor-validation.mjs',
    issues: ['#151'],
    area: 'QA reviewer & developer workflow transitions',
  },
  {
    id: 'task-attachments',
    file: 'scripts/test-task-attachments-authorization.mjs',
    issues: ['#147'],
    area: 'Task attachment object authorization',
  },
  {
    id: 'atomic-invitation-claim',
    file: 'scripts/test-atomic-invitation-claim.mjs',
    issues: ['#148'],
    area: 'Atomic email-verified invitation claim',
  },
  {
    id: 'ai-cache-isolation',
    file: 'scripts/test-ai-cache-isolation.mjs',
    issues: ['#149', '#153', '#171'],
    area: 'Private AI cache, team SOP & account quotas',
  },
  {
    id: 'ai-scope',
    file: 'scripts/test-ai-scope-and-workload.mjs',
    issues: ['#157'],
    area: 'AI team scope & workload minimization',
  },
  {
    id: 'audit-log',
    file: 'scripts/test-audit-log-and-redaction.mjs',
    issues: ['#158'],
    area: 'Trusted audit log & server log redaction',
  },
  {
    id: 'auth-rate-limit',
    file: 'scripts/test-auth-rate-limit.mjs',
    issues: ['#153'],
    area: 'Trusted proxy IP & auth/middleware rate limits',
  },
  {
    id: 'github-oauth',
    file: 'scripts/test-github-oauth.mjs',
    issues: ['#152', '#155'],
    area: 'GitHub OAuth Vault protection & origin redirects',
  },
  {
    id: 'dashboard-export-permissions',
    file: 'scripts/test-dashboard-export-permissions.mjs',
    issues: ['#159'],
    area: 'Leader-only dashboard export authorization',
  },
  {
    id: 'dashboard-csv',
    file: 'scripts/test-dashboard-csv.mjs',
    issues: ['#154'],
    area: 'CSV formula neutralization',
  },
  {
    id: 'dashboard-workbook',
    file: 'scripts/test-dashboard-workbook.mjs',
    issues: ['#154'],
    area: 'Formatted Excel workbook generation',
  },
  {
    id: 'archive-authorization',
    file: 'scripts/test-archive-authorization.mjs',
    issues: ['#140', '#162'],
    area: 'Milestone & project archive/restore authorization',
  },
  {
    id: 'github-webhook-security',
    file: 'scripts/test-github-webhook-security.mjs',
    issues: ['#41', '#133', '#161', '#162'],
    area: 'GitHub webhook HMAC & repository identity',
  },
  {
    id: 'dependency-security',
    file: 'scripts/test-dependency-security.mjs',
    issues: ['#150'],
    area: 'Dependency patch & reachability policy',
  },
];

/**
 * Executes a list of required Node test suites with strict fail-closed semantics:
 * - Rejects empty suite manifests.
 * - Rejects missing or empty suite files before execution.
 * - Fails on any non-zero exit code, signal termination, or skipped suite.
 */
export function runSuites(
  suites = REQUIRED_SECURITY_SUITES,
  options = {}
) {
  const cwd = options.cwd ?? process.cwd();
  const quiet = Boolean(options.quiet);
  const checkOnly = Boolean(options.checkOnly);
  const env = options.env ?? process.env;

  if (!Array.isArray(suites) || suites.length === 0) {
    return {
      ok: false,
      reason: 'empty_manifest',
      executed: 0,
      total: 0,
      results: [],
      error: 'Test manifest is empty; refusing to exit with false success.',
    };
  }

  // Pre-flight existence check so missing suites are never silently skipped
  const missing = [];
  for (const suite of suites) {
    const absPath = path.isAbsolute(suite.file)
      ? suite.file
      : path.join(cwd, suite.file);
    if (!fs.existsSync(absPath) || fs.statSync(absPath).size === 0) {
      missing.push(suite.file);
    }
  }

  if (missing.length > 0) {
    return {
      ok: false,
      reason: 'missing_file',
      executed: 0,
      total: suites.length,
      results: [],
      error: `Missing or empty required test suite file(s): ${missing.join(', ')}`,
    };
  }

  if (checkOnly) {
    return {
      ok: true,
      reason: 'check_only_ok',
      executed: 0,
      total: suites.length,
      results: suites.map((s) => ({
        id: s.id,
        file: s.file,
        status: 'verified_present',
        durationMs: 0,
      })),
    };
  }

  const results = [];
  let executed = 0;

  for (const suite of suites) {
    const absPath = path.isAbsolute(suite.file)
      ? suite.file
      : path.join(cwd, suite.file);
    const start = Date.now();

    if (!quiet) {
      console.log(`\n=== [${executed + 1}/${suites.length}] ${suite.id} (${suite.file}) ===`);
    }

    const child = spawnSync(process.execPath, [absPath], {
      cwd,
      env,
      stdio: quiet ? 'pipe' : 'inherit',
      encoding: 'utf8',
    });

    const durationMs = Date.now() - start;
    executed += 1;

    const failed = Boolean(child.error) || child.status !== 0 || Boolean(child.signal);
    const entry = {
      id: suite.id,
      file: suite.file,
      status: failed ? 'failed' : 'passed',
      exitCode: child.status ?? 1,
      signal: child.signal ?? null,
      durationMs,
      ...(quiet && failed
        ? { stderr: child.stderr?.slice(0, 1000), stdout: child.stdout?.slice(0, 1000) }
        : {}),
    };
    results.push(entry);

    if (failed) {
      return {
        ok: false,
        reason: 'suite_failed',
        failedSuite: suite.id,
        exitCode: child.status ?? 1,
        executed,
        total: suites.length,
        results,
        error: `Suite "${suite.id}" failed (exit=${child.status ?? 'null'}, signal=${child.signal ?? 'none'}).`,
      };
    }
  }

  if (executed !== suites.length) {
    return {
      ok: false,
      reason: 'skipped_suite',
      executed,
      total: suites.length,
      results,
      error: `Expected ${suites.length} suites to execute, but ran ${executed}.`,
    };
  }

  return {
    ok: true,
    reason: 'all_passed',
    executed,
    total: suites.length,
    results,
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = new Set(process.argv.slice(2));

  if (args.has('--list-json')) {
    console.log(JSON.stringify(REQUIRED_SECURITY_SUITES, null, 2));
    process.exit(0);
  }

  const checkOnly = args.has('--check-only');
  const startedAt = Date.now();
  const outcome = runSuites(REQUIRED_SECURITY_SUITES, { checkOnly });
  const elapsedMs = Date.now() - startedAt;

  if (!outcome.ok) {
    console.error(`\n❌ Security regression runner failed: ${outcome.error}`);
    process.exit(1);
  }

  if (checkOnly) {
    console.log(
      `✅ Verified all ${outcome.total} required security regression suites exist.`
    );
    process.exit(0);
  }

  console.log(
    `\n✅ ALL ${outcome.executed}/${outcome.total} MANDATORY SECURITY REGRESSION SUITES PASSED in ${(elapsedMs / 1000).toFixed(1)}s.`
  );
}
