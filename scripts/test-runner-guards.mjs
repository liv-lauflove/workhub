import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  REQUIRED_SECURITY_SUITES,
  runSuites,
} from './run-security-tests.mjs';

/**
 * Verifies the CI test runner itself fails closed (Issue #162 / Audit B08):
 * - Rejects empty suite manifests.
 * - Rejects missing suite files.
 * - Fails non-zero when any assertion fails.
 * - Verifies package.json no longer contains a placeholder `test` script.
 */

console.log('--- RUNNING CI TEST RUNNER FAIL-CLOSED GUARD TESTS (ISSUE #162) ---');

// 1. Empty manifest MUST fail
const emptyOutcome = runSuites([], { quiet: true });
assert.equal(emptyOutcome.ok, false);
assert.equal(emptyOutcome.reason, 'empty_manifest');
console.log('✔ Test 1 Passed: Empty test manifest fails closed');

// 2. Missing suite file MUST fail before running
const missingOutcome = runSuites(
  [{ id: 'ghost-suite', file: 'scripts/does-not-exist-162.mjs' }],
  { quiet: true }
);
assert.equal(missingOutcome.ok, false);
assert.equal(missingOutcome.reason, 'missing_file');
assert.equal(missingOutcome.executed, 0);
console.log('✔ Test 2 Passed: Missing test suite fails closed');

// 3. Failing assertion inside a suite MUST fail non-zero and stop immediately
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workhub-runner-162-'));
try {
  const passFile = path.join(tmpDir, 'pass.mjs');
  const failFile = path.join(tmpDir, 'fail.mjs');
  const afterFailFile = path.join(tmpDir, 'after-fail.mjs');
  const markerFile = path.join(tmpDir, 'should-not-exist.txt');

  fs.writeFileSync(passFile, 'import assert from "node:assert/strict"; assert.equal(1 + 1, 2);\n');
  fs.writeFileSync(failFile, 'import assert from "node:assert/strict"; assert.equal(1, 2);\n');
  fs.writeFileSync(
    afterFailFile,
    `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(markerFile)}, "ran");\n`
  );

  const failOutcome = runSuites(
    [
      { id: 'synthetic-pass', file: passFile },
      { id: 'synthetic-fail', file: failFile },
      { id: 'synthetic-after', file: afterFailFile },
    ],
    { quiet: true }
  );
  assert.equal(failOutcome.ok, false);
  assert.equal(failOutcome.reason, 'suite_failed');
  assert.equal(failOutcome.failedSuite, 'synthetic-fail');
  assert.equal(failOutcome.executed, 2);
  assert.equal(fs.existsSync(markerFile), false);
  console.log('✔ Test 3 Passed: Assertion failure terminates runner fail-fast with non-zero status');

  const okOutcome = runSuites([{ id: 'synthetic-pass', file: passFile }], {
    quiet: true,
  });
  assert.equal(okOutcome.ok, true);
  assert.equal(okOutcome.executed, 1);
  console.log('✔ Test 4 Passed: Valid passing suite returns ok=true with exact execution count');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 5. Verify package.json replaced placeholder test script and all required suites exist
const pkg = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')
);
assert.ok(
  pkg.scripts?.test && !/no tests specified/i.test(pkg.scripts.test),
  'package.json scripts.test must not contain placeholder text'
);
assert.match(
  pkg.scripts.test,
  /run-security-tests\.mjs/,
  'package.json scripts.test must execute scripts/run-security-tests.mjs'
);
assert.ok(
  REQUIRED_SECURITY_SUITES.length >= 15,
  'Required security suite manifest must cover all security regression domains'
);
const checkOnly = runSuites(REQUIRED_SECURITY_SUITES, {
  checkOnly: true,
  quiet: true,
});
assert.equal(checkOnly.ok, true, checkOnly.error);
console.log(
  `✔ Test 5 Passed: package.json placeholder removed and all ${REQUIRED_SECURITY_SUITES.length} required suites verified present`
);

console.log('\n--- ALL 5 CI TEST RUNNER GUARD TESTS PASSED! ---');
