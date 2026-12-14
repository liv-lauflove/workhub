import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { loadSource } from './helpers/load-source.mjs';

const verifier = loadSource('src/features/github/lib/webhook-verifier.ts');
const secret = 'synthetic-issue-161-key';
const branch = 'feat/shared';
const repository = {
  name: 'shared',
  full_name: 'example-team/shared',
  html_url: 'https://github.com/example-team/shared',
};
const commit = {
  id: 'a'.repeat(40),
  message: 'Update fixture',
  timestamp: '2026-12-14T00:00:00Z',
  url: repository.html_url + '/commit/' + 'a'.repeat(40),
  author: { username: 'fixture-author' },
};
const push = { ref: 'refs/heads/' + branch, repository, commits: [commit] };

function sign(body) {
  return (
    'sha256=' + createHmac('sha256', secret).update(body, 'utf8').digest('hex')
  );
}

function routeFixture(t) {
  const previous = process.env.GITHUB_WEBHOOK_SECRET;
  process.env.GITHUB_WEBHOOK_SECRET = secret;
  t.after(() => {
    if (previous === undefined) delete process.env.GITHUB_WEBHOOK_SECRET;
    else process.env.GITHUB_WEBHOOK_SECRET = previous;
  });
  const candidates = [
    ['linked', 'git@github.com:Example-Team/Shared.git', branch],
    ['other-owner', 'another-team/shared', branch],
    ['empty', null, branch],
    ['legacy', 'shared', branch],
    ['other-branch', 'example-team/shared', 'other-branch'],
  ].map(([id, github_repo, github_branch]) => ({
    id,
    github_repo,
    github_branch,
    project_id: 'project-' + id,
  }));
  const commits = new Map();
  const paths = [];
  let taskReads = 0;
  const { POST } = loadSource('src/app/api/github-webhook/route.ts', {
    'next/server': { NextResponse: Response },
    'next/cache': { revalidatePath: (path) => paths.push(path) },
    '@/lib/supabase/admin': {
      createAdminClient: () => ({
        from(table) {
          if (table === 'tasks') {
            return {
              select: () => ({
                eq: async (field, value) => {
                  assert.equal(field, 'github_branch');
                  taskReads++;
                  return {
                    data: candidates.filter((row) => row[field] === value),
                    error: null,
                  };
                },
              }),
            };
          }
          assert.equal(table, 'github_commits');
          return {
            upsert: async (rows, options) => {
              assert.equal(
                options.onConflict.replaceAll(' ', ''),
                'task_id,commit_sha'
              );
              assert.equal(options.ignoreDuplicates, true);
              assert.equal(options.count, 'exact');
              const previousSize = commits.size;
              for (const row of rows) {
                const key = row.task_id + ':' + row.commit_sha;
                if (commits.has(key)) continue;
                commits.set(key, row);
              }
              return { count: commits.size - previousSize, error: null };
            },
          };
        },
      }),
    },
  });
  async function post(
    body,
    {
      signature = sign(body),
      event = 'push',
      delivery = 'fixture-delivery',
    } = {}
  ) {
    const headers = { 'x-github-event': event, 'x-github-delivery': delivery };
    if (signature !== null) headers['x-hub-signature-256'] = signature;
    return POST(
      new Request('http://localhost/api/github-webhook', {
        method: 'POST',
        headers,
        body,
      })
    );
  }
  return { commits, paths, post, taskReads: () => taskReads };
}

test('repository normalization retains complete owner/repo identities', () => {
  for (const input of [
    ' Example-Team/Shared/ ',
    'https://github.com/Example-Team/Shared.git',
    'https://github.com/Example-Team/Shared/tree/dev',
    'git@github.com:Example-Team/Shared.git',
    'ssh://git@github.com/Example-Team/Shared.git',
  ]) {
    assert.equal(
      verifier.normalizeGithubRepository(input),
      repository.full_name,
      input
    );
    assert.equal(
      verifier.matchesTaskRepository(input, repository),
      true,
      input
    );
  }
  for (const input of [
    null,
    '',
    '   ',
    'shared',
    'https://gitlab.com/example-team/shared',
  ]) {
    assert.equal(verifier.normalizeGithubRepository(input), '', String(input));
    assert.equal(verifier.matchesTaskRepository(input, repository), false);
  }
  assert.equal(
    verifier.matchesTaskRepository('another-team/shared', repository),
    false
  );
  assert.equal(
    verifier.matchesTaskRepository('example-team/frontend', repository),
    false
  );
  assert.equal(
    verifier.matchesTaskRepository(repository.full_name, { name: 'shared' }),
    false
  );
  assert.equal(
    verifier.matchesTaskRepository(repository.full_name, null),
    false
  );
  assert.equal(
    verifier.matchesTaskRepository(repository.full_name, {
      html_url: repository.html_url,
    }),
    true
  );
  assert.equal(
    verifier.matchesTaskRepository(repository.full_name, {
      full_name: repository.full_name,
      html_url: 'https://github.com/another-team/shared',
    }),
    false
  );
});

test('existing branch and commit URL helpers retain their output', () => {
  for (const ref of [push.ref, branch])
    assert.equal(verifier.extractBranchNameFromRef(ref), branch);
  assert.equal(verifier.extractBranchNameFromRef(''), '');
  assert.equal(
    verifier.extractRepositoryFromCommitUrl(commit.url),
    repository.full_name
  );
});

test('the webhook verifies the HMAC of the exact request body before reading tasks', async (t) => {
  const fixture = routeFixture(t);
  const body = JSON.stringify(push);
  delete process.env.GITHUB_WEBHOOK_SECRET;
  assert.equal((await fixture.post(body)).status, 500);
  process.env.GITHUB_WEBHOOK_SECRET = secret;
  for (const signature of [
    null,
    'sha1=abcd',
    'sha256=' + '0'.repeat(64),
    sign(body + ' '),
  ]) {
    assert.equal((await fixture.post(body, { signature })).status, 401);
  }
  assert.equal(fixture.taskReads(), 0);
  assert.equal(fixture.commits.size, 0);
});

test('signed pushes reach only the bound repository and commit history is idempotent', async (t) => {
  const fixture = routeFixture(t);
  for (const [index, delivery] of [
    'first-delivery',
    'first-delivery',
    'second-delivery',
  ].entries()) {
    const payload =
      index === 2
        ? { ...push, commits: [{ ...commit, message: 'Repeated SHA' }] }
        : push;
    fixture.paths.length = 0;
    const res = await fixture.post(JSON.stringify(payload), { delivery });
    assert.equal(res.status, 200);
    const result = await res.json();
    assert.equal(result.matchedTasksCount, 1);
    assert.equal(result.insertedCommitsCount, index === 0 ? 1 : 0);
    assert.deepEqual(
      [...fixture.commits.values()],
      [
        {
          task_id: 'linked',
          commit_sha: commit.id,
          commit_message: commit.message,
          author_username: commit.author.username,
          committed_at: commit.timestamp,
          url: commit.url,
        },
      ]
    );
    assert.deepEqual(
      new Set(fixture.paths),
      new Set(
        index === 0
          ? ['/tasks/linked', '/projects/project-linked', '/tasks']
          : []
      )
    );
  }
  const next = { ...commit, id: 'b'.repeat(40), message: 'Another commit' };
  const batch = await fixture.post(
    JSON.stringify({ ...push, commits: [commit, next] })
  );
  assert.equal(batch.status, 200);
  assert.equal((await batch.json()).insertedCommitsCount, 1);
  assert.equal(fixture.commits.size, 2);
  assert.equal(
    fixture.commits.get('linked:' + next.id).commit_message,
    next.message
  );
});

test('a signed push without a full repository identity leaves history untouched', async (t) => {
  const fixture = routeFixture(t);
  const body = JSON.stringify({
    ...push,
    repository: { name: repository.name },
  });
  const res = await fixture.post(body);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).matchedTasksCount ?? 0, 0);
  assert.equal(fixture.commits.size, 0);
  assert.deepEqual(fixture.paths, []);
});

test('ping and unsupported events leave commit history untouched', async (t) => {
  const fixture = routeFixture(t);
  for (const event of ['ping', 'create']) {
    const res = await fixture.post(JSON.stringify({ zen: 'test' }), { event });
    assert.equal(res.status, 200);
  }
  assert.equal(fixture.taskReads(), 0);
  assert.equal(fixture.commits.size, 0);
});
