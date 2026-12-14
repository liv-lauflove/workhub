import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateDashboardWorkbook } from '../src/features/dashboard/lib/export-workbook.ts';

// The timestamp below falls on the following calendar day in Makassar.
process.env.TZ = 'Asia/Makassar';

const performanceData = {
  teamName: 'Tim Uji',
  currentQuarter: { year: 2026, quarter: 4, label: 'Q4 2026' },
  metrics: {
    totalTasks: 2,
    completedTasks: 1,
    inProgressTasks: 1,
    completionRate: 50,
    totalProjects: 1,
    activeProjects: 1,
    totalMilestones: 0,
    overloadedMembersCount: 1,
    teamCapacityPercentage: 125,
    teamMembersCount: 1,
  },
  priorityDistribution: { urgent: 0, high: 2, medium: 0, low: 0, total: 2 },
  memberCapacities: [
    {
      fullName: 'Anggota Uji',
      role: 'member',
      totalWeight: -5,
      capacityPercentage: 125,
      isOverloaded: true,
    },
  ],
};

const task = {
  id: '000123',
  title: '=1+1',
  projectName: 'Riset & Uji',
  priority: 'high',
  columnName: 'Done',
  assigneeName: null,
  dueDate: '2026-12-14',
  createdAt: '2026-12-07T19:00:00Z',
};

const inspectWorkbook = fileURLToPath(
  new URL('./verify-dashboard-workbook.py', import.meta.url)
);

async function verify(data, tasks, scenario) {
  const bytes = await generateDashboardWorkbook(data, tasks, 'Penguji');
  assert.deepEqual([...bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  execFileSync(
    process.platform === 'win32' ? 'python' : 'python3',
    [inspectWorkbook, scenario],
    {
      input: bytes,
      stdio: ['pipe', 'inherit', 'inherit'],
    }
  );
}

await verify(
  performanceData,
  [
    task,
    { ...task, id: '000124', title: 'Tugas tanpa tenggat', dueDate: null },
  ],
  'populated'
);
await verify(
  {
    ...performanceData,
    metrics: Object.fromEntries(
      Object.keys(performanceData.metrics).map((key) => [key, 0])
    ),
    priorityDistribution: { urgent: 0, high: 0, medium: 0, low: 0, total: 0 },
    memberCapacities: [],
  },
  [],
  'empty'
);
console.log('Dashboard workbook passed for populated and empty reports.');
