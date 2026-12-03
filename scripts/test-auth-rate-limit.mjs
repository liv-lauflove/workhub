import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as crypto from 'node:crypto';
import * as net from 'node:net';
import { NextRequest, NextResponse } from 'next/server.js';
import ts from 'typescript';
import { z } from 'zod';

function load(file, dependencies) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', js)(exports, (name) => {
    assert.ok(Object.hasOwn(dependencies, name), 'Unexpected import: ' + name);
    return dependencies[name];
  });
  return exports;
}

process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-quota-test';
delete process.env.WORKHUB_TRUSTED_IP_HEADER;
const calls = [];
let allowed = false;
let available = true;
const quotas = load('src/lib/security-quota.ts', {
  'server-only': {},
  'node:crypto': crypto,
  '@/lib/supabase/admin': {
    createAdminClient: () => ({
      rpc(name, args) {
        assert.equal(name, 'consume_workhub_quota');
        calls.push(args);
        return {
          abortSignal: () => ({
            single: async () => ({
              data: available
                ? { allowed, retry_after: allowed ? 0 : 11, remaining: 0 }
                : null,
              error: available ? null : new Error('storage offline'),
            }),
          }),
        };
      },
    }),
  },
});
const { middleware } = load('src/middleware.ts', {
  'next/server': { NextResponse },
  '@/lib/security-quota': quotas,
  '@/lib/rate-limit': load('src/lib/rate-limit.ts', { 'node:net': net }),
  '@/lib/supabase/middleware': {
    updateSession: async () => NextResponse.next(),
  },
});
function request(path, headers) {
  return middleware(
    new NextRequest(new URL(path, 'https://workhub.test'), { headers })
  );
}

const proxyHeaders = {
  'x-real-ip': '2001:db8:0:0:0:0:0:1',
  'x-forwarded-for': '192.0.2.1',
};
assert.equal((await request('/login', proxyHeaders)).status, 200);
assert.equal(calls.length, 0);
process.env.WORKHUB_TRUSTED_IP_HEADER = 'x-real-ip';
assert.equal((await request('/api/health', {})).status, 200);
assert.equal((await request('/api/test', {})).status, 503);
assert.equal(
  (await request('/api/test', { 'x-real-ip': '192.0.2.10, 192.0.2.11' }))
    .status,
  503
);
assert.equal(calls.length, 0);
const apiDenied = await request('/api/test', proxyHeaders);
assert.equal(apiDenied.status, 429);
assert.equal(apiDenied.headers.get('Retry-After'), '11');
assert.equal((await apiDenied.json()).retryAfter, 11);
const networkKey = calls.at(-1).p_key;
proxyHeaders['x-real-ip'] = '2001:db8::1';
proxyHeaders['x-forwarded-for'] = '192.0.2.2';
await request('/api/test', proxyHeaders);
assert.equal(calls.at(-1).p_key, networkKey);
const pageDenied = await request('/login', proxyHeaders);
assert.equal(pageDenied.status, 429);
assert.equal(pageDenied.headers.get('Retry-After'), '11');
assert.match(await pageDenied.text(), /11 detik/);
assert.equal(calls.at(-1).p_limit, 20);
assert.notEqual(calls.at(-1).p_key, networkKey);
allowed = true;
assert.equal((await request('/api/test', proxyHeaders)).status, 200);
available = false;
const offline = await request('/api/test', proxyHeaders);
assert.equal(offline.status, 503);
assert.ok(Number(offline.headers.get('Retry-After')) > 0);
available = true;

let authCalls = 0;
async function authProvider() {
  authCalls++;
  return { error: { message: 'Synthetic provider response' } };
}
const auth = load('src/features/auth/actions/auth.actions.ts', {
  '@/lib/security-quota': quotas,
  '@/lib/supabase/server': {
    createClient: async () => ({
      auth: { signInWithPassword: authProvider, signUp: authProvider },
    }),
  },
  'next/navigation': {},
  'next/cache': {},
  '@/config/routes': {},
  '../types/auth.types': load('src/features/auth/types/auth.types.ts', {
    zod: { z },
  }),
});
const form = new FormData();
form.set('fullName', 'Synthetic User');
form.set('email', 'Actor@example.test');
const beforeInvalid = calls.length;
assert.equal((await auth.login(null, form)).success, false);
assert.equal(calls.length, beforeInvalid);
form.set('password', 'dummy-password');
allowed = false;
const denied = await auth.login(null, form);
assert.equal(denied.status, 429);
assert.equal(denied.retryAfter, 11);
assert.match(denied.error._form[0], /11 detik/);
const loginKey = calls.at(-1).p_key;
assert.match(loginKey, /^[a-f0-9]{64}$/);
form.set('email', 'actor@example.test');
await auth.login(null, form);
assert.equal(calls.at(-1).p_key, loginKey);
assert.equal((await auth.register(null, form)).status, 429);
assert.notEqual(calls.at(-1).p_key, loginKey);
available = false;
assert.equal((await auth.login(null, form)).status, 503);
assert.equal(authCalls, 0);
available = true;
allowed = true;
for (const action of [auth.login, auth.register]) {
  assert.deepEqual((await action(null, form)).error._form, [
    'Synthetic provider response',
  ]);
}
assert.equal(authCalls, 2);
console.log(
  'Trusted proxy identity, middleware 429 and health, and auth action quotas passed.'
);
