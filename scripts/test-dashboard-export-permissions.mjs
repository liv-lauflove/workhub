import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { NextRequest, NextResponse } from 'next/server.js';
import ts from 'typescript';
import { MANAGEMENT_TEAM_ID } from '../src/features/team/constants.ts';

const route = new URL(
  '../src/app/api/dashboard/export/route.ts',
  import.meta.url
);
const { outputText } = ts.transpileModule(readFileSync(route, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const loadHandler = new Function('exports', 'require', outputText);
const team = { id: '00000000-0000-4000-8000-000000000001', name: 'Alpha' };
const other = { id: '00000000-0000-4000-8000-000000000002', name: 'Beta' };
const management = {
  id: MANAGEMENT_TEAM_ID,
  name: 'Management',
};
const teams = [
  team,
  other,
  management,
  { id: '00000000-0000-4000-8000-000000000004', name: 'Shared' },
  { id: '00000000-0000-4000-8000-000000000005', name: 'SHARED' },
];

async function requestReport({
  role = 'leader',
  teamId = team.id,
  query = {},
}) {
  const reports = [];
  const formats = [];
  const user = role ? { id: 'user-159' } : null;
  const profile = {
    id: user?.id,
    role,
    team_id: teamId,
    full_name: 'Penguji',
    teams: teams.find(({ id }) => id === teamId) ?? null,
  };
  const profileQuery = {
    select() {
      return this;
    },
    eq(field, id) {
      assert.equal(field, 'id');
      assert.equal(id, user.id);
      return this;
    },
    single: async () => ({ data: profile }),
  };
  const dependencies = {
    'next/server': { NextResponse },
    '@/lib/supabase/server': {
      createClient: async () => ({
        auth: { getUser: async () => ({ data: { user } }) },
        from(table) {
          assert.equal(table, 'profiles');
          return profileQuery;
        },
      }),
    },
    '@/features/team/queries/team.queries': {
      getTeams: async () => teams,
    },
    '@/features/team/constants': { MANAGEMENT_TEAM_ID },
    '@/features/dashboard/queries/dashboard.queries': {
      getDashboardExportData: async (id, filters) => {
        reports.push({ id, filters });
        return {
          performanceData: {
            teamName: 'Tim Uji',
            currentQuarter: { label: 'Q4 2026' },
          },
          tasks: [],
        };
      },
    },
    '@/features/dashboard/lib/export.utils': {
      generateDashboardCsv() {
        formats.push('csv');
        return 'report';
      },
    },
    '@/features/dashboard/lib/export-workbook': {
      generateDashboardWorkbook() {
        formats.push('xlsx');
        return Uint8Array.of(1, 2);
      },
    },
  };
  const handler = {};
  loadHandler(handler, (id) => {
    assert.ok(Object.hasOwn(dependencies, id), 'Unmocked dependency: ' + id);
    return dependencies[id];
  });
  const url = new URL('https://workhub.invalid/api/dashboard/export');
  url.search = new URLSearchParams({ q: '4', year: '2026', ...query });
  const response = await handler.GET(new NextRequest(url));
  return { response, reports, formats };
}

const denied = [
  ['guest', { role: null }, 401],
  ['leader without a team', { teamId: null }, 400],
  ['member', { role: 'member' }, 403],
  [
    'Management member',
    { role: 'member', teamId: management.id, query: { team: 'all' } },
    403,
  ],
  ['team leader requesting all teams', { query: { team: 'all' } }, 403],
  ['team leader requesting another team', { query: { teamId: other.id } }, 403],
  [
    'Management leader selecting an unknown team',
    { teamId: management.id, query: { team: 'unknown' } },
    400,
  ],
  [
    'Management leader selecting an empty team',
    { teamId: management.id, query: { team: '' } },
    400,
  ],
  [
    'Management leader selecting an ambiguous team name',
    { teamId: management.id, query: { team: 'shared' } },
    400,
  ],
];

for (const [label, actor, status] of denied) {
  test(
    label + ' receives a denial before the report is read or generated',
    async () => {
      for (const format of ['csv', 'xlsx']) {
        const { response, reports, formats } = await requestReport({
          ...actor,
          query: { ...actor.query, format },
        });
        assert.equal(response.status, status, format);
        assert.equal(response.headers.get('Content-Disposition'), null);
        assert.deepEqual(reports, []);
        assert.deepEqual(formats, []);
      }
    }
  );
}

const allowed = [
  ['team leader, default CSV', {}, team.id],
  [
    'team leader, own team name using teamId alias',
    { query: { teamId: 'aLpHa' } },
    team.id,
  ],
  [
    'team leader, own team ID',
    { query: { team: team.id, format: 'xlsx' } },
    team.id,
  ],
  ['Management leader, default scope', { teamId: management.id }, 'all'],
  [
    'Management leader, all teams',
    { teamId: management.id, query: { team: 'all' } },
    'all',
  ],
  [
    'Management leader, selected team ID',
    { teamId: management.id, query: { teamId: other.id } },
    other.id,
  ],
  [
    'Management leader, selected team name',
    { teamId: management.id, query: { team: 'beta', format: 'xlsx' } },
    other.id,
  ],
];

for (const [label, actor, expectedTeam] of allowed) {
  test(label + ' exports only the selected scope', async () => {
    const { response, reports, formats } = await requestReport(actor);
    const format = actor.query?.format ?? 'csv';
    assert.equal(response.status, 200);
    assert.deepEqual(reports, [
      { id: expectedTeam, filters: { quarter: 4, year: 2026 } },
    ]);
    assert.deepEqual(formats, [format]);
    assert.equal(
      response.headers.get('Content-Disposition'),
      `attachment; filename="laporan-performa-Q4-2026-tim-uji.${format}"`
    );
  });
}
