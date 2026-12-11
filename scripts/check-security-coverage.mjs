import fs from 'node:fs';
import path from 'node:path';
import { REQUIRED_SECURITY_SUITES, runSuites } from './run-security-tests.mjs';
import {
  REQUIRED_STAGING_SQL_SUITES,
  validateSqlSuites,
} from './run-staging-sql-tests.mjs';

const RUNNER_SELF_TEST_FILES = new Set(['test-runner-guards.mjs']);

function appendStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    fs.appendFileSync(summaryPath, `${markdown}\n`, 'utf8');
  } catch {
    // Non-fatal outside GitHub Actions
  }
}

function main() {
  const cwd = process.cwd();
  const errors = [];

  // 1. Verify package.json test script is no longer a placeholder
  const pkgPath = path.join(cwd, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const testScript = String(pkg.scripts?.test ?? '');
  if (
    !testScript ||
    /no tests specified/i.test(testScript) ||
    !testScript.includes('run-security-tests.mjs')
  ) {
    errors.push(
      `package.json "test" script must invoke scripts/run-security-tests.mjs (found: "${testScript}").`
    );
  }

  // 2. Verify all mandatory application regression suites exist
  const appCheck = runSuites(REQUIRED_SECURITY_SUITES, { checkOnly: true, cwd });
  if (!appCheck.ok) {
    errors.push(appCheck.error);
  }

  // 3. Verify no unregistered scripts/test-*.mjs file is silently omitted from the manifest
  const scriptsDir = path.join(cwd, 'scripts');
  const registeredAppFiles = new Set(
    REQUIRED_SECURITY_SUITES.map((s) => path.basename(s.file))
  );
  const diskTestFiles = fs
    .readdirSync(scriptsDir)
    .filter((name) => /^test-.*\.mjs$/.test(name));
  const unregisteredAppFiles = diskTestFiles.filter(
    (name) => !registeredAppFiles.has(name) && !RUNNER_SELF_TEST_FILES.has(name)
  );
  if (unregisteredAppFiles.length > 0) {
    errors.push(
      `Unregistered test suite file(s) in scripts/: ${unregisteredAppFiles.join(', ')}. Register them in REQUIRED_SECURITY_SUITES.`
    );
  }

  // 4. Verify all mandatory synthetic staging SQL suites exist and enforce BEGIN/ROLLBACK
  const sqlCheck = validateSqlSuites(REQUIRED_STAGING_SQL_SUITES, cwd);
  if (!sqlCheck.ok) {
    errors.push(...sqlCheck.errors);
  }

  if (errors.length > 0) {
    console.error('❌ Security regression coverage check FAILED:');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const stagingConfigured = Boolean((process.env.STAGING_SUPABASE_DB_URL ?? '').trim());
  const stagingStatus = stagingConfigured
    ? 'CONFIGURED (isolated staging SQL verification enabled)'
    : 'PENDING_STAGING_CONFIG (pre-deployment; live staging DB verification not yet executed)';

  console.log('=== WorkHub Security Verification Coverage Report (Issue #162 / B08) ===');
  console.log(
    `Application regression suites (real implementation, synthetic fixtures): ${REQUIRED_SECURITY_SUITES.length}/${REQUIRED_SECURITY_SUITES.length}`
  );
  for (const suite of REQUIRED_SECURITY_SUITES) {
    console.log(`  - [OK] ${suite.id} (${suite.issues.join(', ')}): ${suite.area}`);
  }
  console.log(
    `\nStaging SQL RLS & trigger suites (synthetic BEGIN/ROLLBACK): ${REQUIRED_STAGING_SQL_SUITES.length}/${REQUIRED_STAGING_SQL_SUITES.length}`
  );
  for (const suite of REQUIRED_STAGING_SQL_SUITES) {
    console.log(`  - [OK] ${suite.id} (${suite.issues.join(', ')}): ${suite.area}`);
  }
  console.log(`\nStaging DB status: ${stagingStatus}`);
  console.log(
    'Scan note: Historical Windows Codex Security crashes are NOT treated as zero vulnerabilities. Repeatable Linux SCA (`pnpm audit --prod --audit-level=critical` + full advisory summary) and real-implementation regression suites form the CI verification baseline.'
  );

  const summaryMarkdown = [
    '## Security Verification Coverage (Issue #162 / B08)',
    '',
    `- **Application security regression suites:** ${REQUIRED_SECURITY_SUITES.length}/${REQUIRED_SECURITY_SUITES.length} registered & fail-closed`,
    `- **Staging SQL RLS/trigger suites:** ${REQUIRED_STAGING_SQL_SUITES.length}/${REQUIRED_STAGING_SQL_SUITES.length} registered & rollback-verified`,
    `- **Staging DB verification status:** ${stagingStatus}`,
    '- **Audit scan note:** Historical Windows Codex Security crashes are **not** interpreted as zero vulnerabilities; repeatable Linux SCA (`pnpm audit --prod --audit-level=critical` + full advisory summary) and real-implementation regressions form the CI baseline.',
    '',
    '| App Suite | Issues | Coverage Area |',
    '| --- | --- | --- |',
    ...REQUIRED_SECURITY_SUITES.map(
      (s) => `| \`${s.id}\` | ${s.issues.join(', ')} | ${s.area} |`
    ),
    '',
  ].join('\n');

  appendStepSummary(summaryMarkdown);
  console.log('\n✅ Security coverage manifest verified cleanly.');
}

main();
