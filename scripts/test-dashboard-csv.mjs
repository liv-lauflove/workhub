import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = new URL(
  '../src/features/dashboard/lib/export.utils.ts',
  import.meta.url
);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
});
const { escapeCsvCell, generateDashboardCsv } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputText).toString('base64')
);

test('CSV keeps punctuation, Unicode, multiline text and empty cells', () => {
  assert.equal(
    escapeCsvCell('Rapat "QA", café\r\n東京'),
    '"Rapat ""QA"", café\r\n東京"'
  );
  for (const empty of [null, undefined, '']) {
    assert.equal(escapeCsvCell(empty), '""');
  }
  assert.equal(escapeCsvCell('Bab 1 + Bab 2'), '"Bab 1 + Bab 2"');
});

test('formula-like text receives a marker while signed numbers retain their value', () => {
  for (const text of [
    '=1+1',
    '+2',
    '-5',
    '@draf',
    ' \t=1+1',
    '\r\n+2',
    '\u200B＝1',
  ]) {
    assert.equal(escapeCsvCell(text), `"\t${text}"`);
  }
  assert.equal(escapeCsvCell(-5), '"-5"');
});

test('dashboard export protects text fields and preserves report rows and numeric metrics', () => {
  const report = generateDashboardCsv(
    {
      teamName: '=Tim',
      currentQuarter: { label: 'Q4' },
      metrics: {
        totalTasks: 2,
        completedTasks: 1,
        inProgressTasks: 1,
        completionRate: 50,
        totalProjects: 1,
        activeProjects: 1,
        totalMilestones: 1,
        overloadedMembersCount: 0,
        teamCapacityPercentage: 50,
      },
      priorityDistribution: { urgent: 0, high: 0, medium: 2, low: 0, total: 2 },
      memberCapacities: [
        {
          fullName: '-Anggota',
          role: 'member',
          totalWeight: -5,
          capacityPercentage: -5,
          isOverloaded: false,
        },
      ],
    },
    [
      {
        title: '=1+1',
        projectName: '\t+Project',
        assigneeName: '@Nama',
        priority: 'medium',
        columnName: 'Draf "QA", café\n東京',
        dueDate: null,
        createdAt: null,
      },
    ],
    '+Pengekspor'
  );

  assert.ok(
    report.startsWith(
      '\uFEFF"LAPORAN PERFORMA & BEBAN KERJA TIM - WORKHUB"\r\n'
    )
  );
  const rows = report.split('\r\n');
  assert.ok(rows.includes('"--- DISTRIBUSI PRIORITAS TUGAS ---"'));
  assert.ok(rows.includes('"Tim","\t=Tim"'));
  assert.ok(rows.includes('"Diekspor Oleh","\t+Pengekspor"'));
  assert.ok(
    rows.includes('"\t-Anggota","Team Member","-5","-5%","Aman (Normal)"')
  );
  assert.equal(
    rows.at(-1),
    [
      '"1"',
      '"\t=1+1"',
      '"\t\t+Project"',
      '"\t@Nama"',
      '"MEDIUM"',
      '"Draf ""QA"", café\n東京"',
      '"-"',
      '"-"',
    ].join(',')
  );
  if (process.argv[2] === '--sample') {
    writeFileSync(process.argv[3], report, { flag: 'wx' });
  }
});
