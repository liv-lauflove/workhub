/**
 * Utility functions for exporting dashboard performance reports to CSV format (PRD §9.5, Issue #33).
 */

import type {
  DashboardPerformanceData,
  DashboardExportTaskItem,
} from '../types/dashboard.types';

function quoteCsvText(text: string): string {
  return `"${text.replace(/"/g, '""')}"`;
}

// Spreadsheets may ignore leading whitespace and control characters before a formula.
const formulaPrefix = /^[\s\p{Cc}\p{Cf}]*[=+@＝＋－＠-]/u;

export function escapeCsvCell(value: unknown): string {
  const text = String(value ?? '');
  if (typeof value !== 'number' && text !== '-' && formulaPrefix.test(text)) {
    return quoteCsvText('\t' + text);
  }
  return quoteCsvText(text);
}

type ReportCell = string | number | { percent: number } | { heading: string };

function renderReportCell(cell: ReportCell): string {
  if (typeof cell === 'object' && cell !== null) {
    return 'percent' in cell
      ? quoteCsvText(`${Number(cell.percent)}%`)
      : quoteCsvText(`--- ${cell.heading} ---`);
  }
  return escapeCsvCell(cell);
}

/**
 * Formats a date string into readable Indonesian format.
 */
function formatDate(dateStr: string | null | undefined): string {
  if (!dateStr) return '-';
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return dateStr;
  }
}

/**
 * Generates an RFC 4180 compliant CSV document string with UTF-8 BOM.
 */
export function generateDashboardCsv(
  performanceData: DashboardPerformanceData,
  tasks: DashboardExportTaskItem[],
  exporterName?: string
): string {
  const rows: ReportCell[][] = [];

  const {
    teamName,
    currentQuarter,
    metrics,
    priorityDistribution,
    memberCapacities,
  } = performanceData;

  // 1. Report Title & Metadata
  rows.push(['LAPORAN PERFORMA & BEBAN KERJA TIM - WORKHUB']);
  rows.push(['Tim', teamName]);
  rows.push(['Periode Kuartal', currentQuarter.label]);
  rows.push([
    'Waktu Ekspor',
    new Date().toLocaleString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }),
  ]);
  if (exporterName) {
    rows.push(['Diekspor Oleh', exporterName]);
  }
  rows.push([]); // Empty row separator

  // 2. Metric Summary (KPIs)
  rows.push([{ heading: 'RINGKASAN METRIK PERFORMA (KPIS)' }]);
  rows.push(['Metrik', 'Nilai', 'Keterangan']);
  rows.push([
    'Total Tugas (Kuartal Ini)',
    metrics.totalTasks,
    'Total tugas aktif maupun selesai pada kuartal ini',
  ]);
  rows.push([
    'Tugas Selesai (Done)',
    metrics.completedTasks,
    'Tugas yang telah rampung',
  ]);
  rows.push([
    'Tugas Berjalan (In Progress/To Do)',
    metrics.inProgressTasks,
    'Tugas yang masih dalam pengerjaan',
  ]);
  rows.push([
    'Persentase Penyelesaian',
    { percent: metrics.completionRate },
    'Tingkat keberhasilan penyelesaian tugas',
  ]);
  rows.push([
    'Total Project Aktif',
    `${metrics.activeProjects} dari ${metrics.totalProjects}`,
    'Project tim yang sedang berjalan',
  ]);
  rows.push([
    'Total Milestone Terkait',
    metrics.totalMilestones,
    'Milestone strategis tim',
  ]);
  rows.push([
    'Kapasitas Rata-rata Tim',
    { percent: metrics.teamCapacityPercentage },
    'Persentase utilisasi kapasitas beban kerja',
  ]);
  rows.push([
    'Anggota Overload',
    metrics.overloadedMembersCount,
    'Anggota yang kapasitasnya melebihi ambang batas aman',
  ]);
  rows.push([]);

  // 3. Priority Distribution
  rows.push([{ heading: 'DISTRIBUSI PRIORITAS TUGAS' }]);
  rows.push(['Tingkat Prioritas', 'Jumlah Tugas', 'Persentase']);
  const totalPri = Math.max(priorityDistribution.total, 1);
  rows.push([
    'Urgent / Critical',
    priorityDistribution.urgent,
    { percent: Math.round((priorityDistribution.urgent / totalPri) * 100) },
  ]);
  rows.push([
    'High',
    priorityDistribution.high,
    { percent: Math.round((priorityDistribution.high / totalPri) * 100) },
  ]);
  rows.push([
    'Medium',
    priorityDistribution.medium,
    { percent: Math.round((priorityDistribution.medium / totalPri) * 100) },
  ]);
  rows.push([
    'Low',
    priorityDistribution.low,
    { percent: Math.round((priorityDistribution.low / totalPri) * 100) },
  ]);
  rows.push(['Total', priorityDistribution.total, '100%']);
  rows.push([]);

  // 4. Member Capacity Utilization
  rows.push([{ heading: 'KAPASITAS BEBAN KERJA ANGGOTA TIM' }]);
  rows.push([
    'Nama Anggota',
    'Role',
    'Total Bobot (Poin)',
    'Utilisasi Kapasitas',
    'Status Beban Kerja',
  ]);
  if (memberCapacities.length === 0) {
    rows.push(['Tidak ada anggota tim terdaftar', '-', '-', '-', '-']);
  } else {
    for (const member of memberCapacities) {
      rows.push([
        member.fullName,
        member.role === 'leader' ? 'Team Leader' : 'Team Member',
        member.totalWeight,
        { percent: member.capacityPercentage },
        member.isOverloaded ? 'OVERLOAD (>100%)' : 'Aman (Normal)',
      ]);
    }
  }
  rows.push([]);

  // 5. Itemized Task List
  rows.push([{ heading: 'DAFTAR RINCIAN TUGAS PERIODE KUARTAL INI' }]);
  rows.push([
    'No',
    'Judul Tugas',
    'Project',
    'Penanggung Jawab (Assignee)',
    'Prioritas',
    'Status (Kolom)',
    'Tenggat Waktu (Due Date)',
    'Tanggal Dibuat',
  ]);

  if (tasks.length === 0) {
    rows.push([
      '-',
      'Tidak ada tugas yang terdaftar pada kuartal ini',
      '-',
      '-',
      '-',
      '-',
      '-',
      '-',
    ]);
  } else {
    tasks.forEach((task, idx) => {
      rows.push([
        idx + 1,
        task.title,
        task.projectName || 'Tanpa Project',
        task.assigneeName || 'Belum Ditugaskan',
        task.priority.toUpperCase(),
        task.columnName,
        formatDate(task.dueDate),
        formatDate(task.createdAt),
      ]);
    });
  }

  // Prepend UTF-8 Byte Order Mark (\uFEFF) and join lines with CRLF
  const csvContent =
    '\uFEFF' +
    rows.map((row) => row.map(renderReportCell).join(',')).join('\r\n');
  return csvContent;
}
