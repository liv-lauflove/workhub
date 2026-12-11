import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { loadSource } from './helpers/load-source.mjs';

/**
 * Real-implementation regression suite for GitHub Webhook HMAC signature verification,
 * multi-repository identity isolation, and `/api/github-webhook` handler (Issue #162 / Audit B08).
 */

class MockNextResponse {
  constructor(body, init = {}) {
    this.body = body;
    this.status = init.status ?? 200;
    this.headers = new Headers(init.headers ?? {});
  }
  async json() {
    return typeof this.body === 'string' ? JSON.parse(this.body) : this.body;
  }
  static json(body, init = {}) {
    return new MockNextResponse(body, init);
  }
}

function signPayload(rawBody, secret) {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

let passed = 0;
async function runTest(name, fn) {
  await fn();
  passed += 1;
  console.log(`✔ Test ${passed} Passed: ${name}`);
}

console.log(
  '--- RUNNING REAL-IMPLEMENTATION GITHUB WEBHOOK SECURITY REGRESSIONS (ISSUE #162) ---'
);

const verifier = loadSource('src/features/github/lib/webhook-verifier.ts');

await runTest(
  'HMAC-SHA256 verification accepts valid signatures and rejects tampered, malformed, or missing signatures',
  async () => {
    const secret = 'synthetic-webhook-secret-162';
    const body = JSON.stringify({ ref: 'refs/heads/feat/issue-162' });
    const sig = signPayload(body, secret);

    assert.equal(verifier.verifyGithubWebhookSignature(body, sig, secret), true);
    assert.equal(
      verifier.verifyGithubWebhookSignature(`${body} `, sig, secret),
      false
    );
    assert.equal(
      verifier.verifyGithubWebhookSignature(
        body,
        'sha256=0000000000000000000000000000000000000000000000000000000000000000',
        secret
      ),
      false
    );
    assert.equal(
      verifier.verifyGithubWebhookSignature(body, 'sha1=deadbeef', secret),
      false
    );
    assert.equal(
      verifier.verifyGithubWebhookSignature(body, null, secret),
      false
    );
    assert.equal(
      verifier.verifyGithubWebhookSignature(body, sig, undefined),
      false
    );
  }
);

await runTest(
  'Repository normalization and owner/repo matching isolate distinct repositories sharing the same branch',
  async () => {
    assert.equal(
      verifier.extractBranchNameFromRef('refs/heads/feat/issue-162-ci'),
      'feat/issue-162-ci'
    );
    assert.equal(
      verifier.normalizeGithubRepository(
        'https://github.com/liv-lauflove/workhub.git'
      ),
      'liv-lauflove/workhub'
    );
    assert.equal(
      verifier.normalizeGithubRepository(
        'git@github.com:liv-lauflove/workhub.git'
      ),
      'liv-lauflove/workhub'
    );
    assert.equal(
      verifier.normalizeGithubRepository(
        'https://github.com/liv-lauflove/workhub/tree/dev'
      ),
      'liv-lauflove/workhub'
    );

    const payloadRepo = {
      name: 'workhub',
      full_name: 'liv-lauflove/workhub',
      html_url: 'https://github.com/liv-lauflove/workhub',
    };

    assert.equal(
      verifier.matchesTaskRepository('liv-lauflove/workhub', payloadRepo),
      true
    );
    assert.equal(
      verifier.matchesTaskRepository('LIV-LAUFLOVE/WORKHUB', payloadRepo),
      true
    );
    assert.equal(
      verifier.matchesTaskRepository('other-org/workhub', payloadRepo),
      false,
      'Same repo name under a different owner must NOT match an explicit owner/repo binding'
    );
    assert.equal(
      verifier.matchesTaskRepository('liv-lauflove/other-repo', payloadRepo),
      false
    );
    assert.equal(
      verifier.matchesTaskRepository('liv-lauflove/workhub', null),
      false
    );
  }
);

await runTest(
  'Real POST /api/github-webhook enforces secret/signature and isolates commits to matching owner/repo tasks',
  async () => {
    const prevSecret = process.env.GITHUB_WEBHOOK_SECRET;
    const upserts = [];
    const revalidated = [];

    const candidateTasks = [
      {
        id: 'task-workhub-match',
        title: 'Workhub Task',
        project_id: 'proj-1',
        github_branch: 'feat/shared-branch',
        github_repo: 'liv-lauflove/workhub',
      },
      {
        id: 'task-other-org-isolated',
        title: 'Foreign Org Task',
        project_id: 'proj-2',
        github_branch: 'feat/shared-branch',
        github_repo: 'foreign-org/workhub',
      },
    ];

    const cache = new Map();
    const deps = {
      'next/server': { NextResponse: MockNextResponse },
      'next/cache': { revalidatePath: (p) => revalidated.push(p) },
      '@/lib/supabase/admin': {
        createAdminClient: () => ({
          from(table) {
            if (table === 'tasks') {
              return {
                select() {
                  return {
                    eq: async (_col, branch) => ({
                      data: candidateTasks.filter(
                        (t) => t.github_branch === branch
                      ),
                      error: null,
                    }),
                  };
                },
              };
            }
            if (table === 'github_commits') {
              return {
                upsert: async (records, options) => {
                  upserts.push({ records, options });
                  return { error: null };
                },
              };
            }
            throw new Error(`Unexpected table: ${table}`);
          },
        }),
      },
    };

    const route = loadSource('src/app/api/github-webhook/route.ts', deps, cache);

    try {
      // Missing secret fails closed with 500
      delete process.env.GITHUB_WEBHOOK_SECRET;
      const noSecretRes = await route.POST(
        new Request('http://localhost/api/github-webhook', {
          method: 'POST',
          body: '{}',
        })
      );
      assert.equal(noSecretRes.status, 500);

      // Invalid signature rejected with 401 before touching DB
      const secret = 'synthetic-webhook-secret-162';
      process.env.GITHUB_WEBHOOK_SECRET = secret;
      const pushBody = JSON.stringify({
        ref: 'refs/heads/feat/shared-branch',
        repository: {
          name: 'workhub',
          full_name: 'liv-lauflove/workhub',
          html_url: 'https://github.com/liv-lauflove/workhub',
        },
        commits: [
          {
            id: '1621621621621621621621621621621621621621',
            message: 'fix(security): verify webhook isolation',
            timestamp: '2026-12-11T00:00:00Z',
            url: 'https://github.com/liv-lauflove/workhub/commit/1621621',
            author: { username: 'synthetic-dev' },
          },
        ],
      });

      const badSigRes = await route.POST(
        new Request('http://localhost/api/github-webhook', {
          method: 'POST',
          headers: {
            'x-github-event': 'push',
            'x-hub-signature-256': 'sha256=deadbeef',
          },
          body: pushBody,
        })
      );
      assert.equal(badSigRes.status, 401);
      assert.equal(upserts.length, 0);

      // Valid signature records commit ONLY on the matching `liv-lauflove/workhub` task
      const validRes = await route.POST(
        new Request('http://localhost/api/github-webhook', {
          method: 'POST',
          headers: {
            'x-github-event': 'push',
            'x-hub-signature-256': signPayload(pushBody, secret),
          },
          body: pushBody,
        })
      );
      assert.equal(validRes.status, 200);
      const validJson = await validRes.json();
      assert.equal(validJson.success, true);
      assert.equal(validJson.matchedTasksCount, 1);
      assert.equal(validJson.insertedCommitsCount, 1);
      assert.equal(upserts.length, 1);
      assert.equal(upserts[0].records.length, 1);
      assert.equal(upserts[0].records[0].task_id, 'task-workhub-match');
      assert.equal(upserts[0].options.onConflict, 'task_id, commit_sha');
      assert.ok(revalidated.includes('/tasks/task-workhub-match'));
      assert.ok(!revalidated.includes('/tasks/task-other-org-isolated'));
    } finally {
      if (prevSecret === undefined) {
        delete process.env.GITHUB_WEBHOOK_SECRET;
      } else {
        process.env.GITHUB_WEBHOOK_SECRET = prevSecret;
      }
    }
  }
);

console.log(
  `\n--- ALL ${passed} GITHUB WEBHOOK SECURITY REGRESSION TESTS PASSED! ---`
);
