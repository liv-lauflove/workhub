import writeXlsxFile, {
  type CellObject,
  type Row,
} from 'write-excel-file/node';
import type {
  DashboardExportTaskItem,
  DashboardPerformanceData,
} from '../types/dashboard.types';

type Style = Omit<CellObject, 'type' | 'value'>;

const navy = '#15324A';
const teal = '#11675F';
const white = '#FFFFFF';
const stripe = '#F1F5F8';

function text(value: string, style?: Style): CellObject {
  return { type: String, value, ...style };
}

function number(
  value: number,
  format = Number.isInteger(value) ? '#,##0' : '#,##0.##'
): CellObject {
  return { type: Number, value, format, align: 'right' };
}

function percent(value: number): CellObject {
  return number(value / 100, '0%');
}

function dateCell(value: string | null): CellObject {
  if (!value) return {};
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return text(value);

  // DATE stores a calendar day. A TIMESTAMPTZ is shown in the report's local time.
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const day = dateOnly
    ? date
    : new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const isoDay = day.toISOString().slice(0, 10);
  if (
    (dateOnly && isoDay !== value) ||
    isoDay < '1900-03-01' ||
    day.getUTCFullYear() > 9999
  ) {
    return text(value);
  }
  return { type: Date, value: day, format: 'dd mmm yyyy', align: 'center' };
}

function banner(value: string, columnSpan: number, style: Style): Row {
  return [
    text(value, {
      columnSpan,
      align: 'left',
      alignVertical: 'center',
      indent: 1,
      ...style,
    }),
  ];
}

function sheetTitle(title: string, context: string, columns: number): Row[] {
  return [
    banner(title, columns, {
      fontSize: 21,
      fontWeight: 'bold',
      textColor: white,
      backgroundColor: navy,
      height: 43,
    }),
    banner(context, columns, {
      fontSize: 11,
      textColor: white,
      backgroundColor: teal,
      height: 26,
      wrap: true,
    }),
  ];
}

const headerStyle: Style = {
  fontWeight: 'bold',
  textColor: white,
  backgroundColor: '#31536B',
  alignVertical: 'center',
  height: 28,
  wrap: true,
  indent: 1,
};

function header(labels: string[]): CellObject[] {
  return labels.map((label) => text(label, headerStyle));
}

function tableRow(cells: CellObject[], widths: number[], index: number): Row {
  let lines = 1;
  for (const [i, cell] of cells.entries()) {
    if (typeof cell.value !== 'string') continue;
    const usableWidth = Math.max(1, (widths[i] - 2) * 0.85);
    const wrapped = cell.value
      .split(/\r\n|\r|\n/)
      .reduce(
        (sum, line) => sum + Math.max(1, Math.ceil(line.length / usableWidth)),
        0
      );
    lines = Math.max(lines, wrapped);
  }
  return cells.map((cell, i) => ({
    backgroundColor: index % 2 === 0 ? white : stripe,
    textColor: navy,
    alignVertical: 'center',
    wrap: true,
    indent: 1,
    ...(i === 0 ? { height: Math.min(409, 10 + 16 * lines) } : {}),
    ...cell,
  }));
}

// The summary uses three pairs of columns so the cards and tables align.
function summaryRow(cells: CellObject[], style?: Style): Row {
  return cells.flatMap((cell) => [
    {
      alignVertical: 'center' as const,
      indent: 1,
      columnSpan: 2,
      wrap: true,
      ...cell,
      ...style,
    },
    null,
  ]);
}

function summarySheet(
  data: DashboardPerformanceData,
  context: string,
  exportedAt: Date,
  exporterName?: string
) {
  const { metrics, priorityDistribution: priority } = data;
  const when = exportedAt.toLocaleString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  });
  const rows: Row[] = [
    ...sheetTitle('Laporan performa & beban kerja tim', context, 6),
    banner(
      exporterName
        ? `Diekspor oleh ${exporterName}  ·  ${when}`
        : `Diekspor ${when}`,
      6,
      { height: 28, textColor: '#425B70', wrap: true }
    ),
  ];
  const highlights = [
    { label: 'Total tugas', cell: number(metrics.totalTasks), fill: '#E4EFF8' },
    {
      label: 'Penyelesaian tugas',
      cell: percent(metrics.completionRate),
      fill: '#DCF1EB',
    },
    {
      label: 'Kapasitas tim',
      cell: percent(metrics.teamCapacityPercentage),
      fill: '#E4EFF8',
    },
  ];
  rows.push(
    summaryRow(
      highlights.map(({ label, fill }) =>
        text(label, { backgroundColor: fill })
      ),
      { height: 24, textColor: navy, fontWeight: 'bold' }
    ),
    summaryRow(
      highlights.map(({ cell, fill }) => ({ ...cell, backgroundColor: fill })),
      {
        height: 39,
        fontSize: 23,
        fontWeight: 'bold',
        align: 'left',
        textColor: navy,
      }
    ),
    []
  );

  const section = (title: string) =>
    banner(title, 6, {
      height: 31,
      fontWeight: 'bold',
      fontSize: 14,
      textColor: navy,
    });
  rows.push(
    section('Performa kuartal'),
    summaryRow(header(['Metrik', 'Nilai', 'Keterangan']))
  );
  const metricsRows: [string, CellObject, string][] = [
    [
      'Total tugas',
      number(metrics.totalTasks),
      'Tugas aktif dan selesai pada kuartal ini.',
    ],
    ['Tugas selesai', number(metrics.completedTasks), 'Tugas di kolom Done.'],
    [
      'Tugas berjalan',
      number(metrics.inProgressTasks),
      'Tugas yang masih dalam pengerjaan.',
    ],
    [
      'Persentase penyelesaian',
      percent(metrics.completionRate),
      'Bagian dari total tugas yang telah selesai.',
    ],
    [
      'Proyek aktif',
      number(metrics.activeProjects),
      `Dari ${metrics.totalProjects} proyek tim.`,
    ],
    [
      'Milestone terkait',
      number(metrics.totalMilestones),
      'Milestone strategis tim.',
    ],
    [
      'Kapasitas rata-rata tim',
      percent(metrics.teamCapacityPercentage),
      'Rata-rata utilisasi kapasitas anggota.',
    ],
    [
      'Anggota kelebihan beban',
      number(metrics.overloadedMembersCount),
      'Anggota dengan utilisasi di atas 100%.',
    ],
  ];
  for (const [index, [label, value, note]] of metricsRows.entries()) {
    rows.push(
      summaryRow([text(label), value, text(note)], {
        height: 32,
        textColor: navy,
        backgroundColor: index % 2 ? stripe : white,
      })
    );
  }
  rows.push(
    [],
    section('Distribusi prioritas tugas'),
    summaryRow(header(['Tingkat prioritas', 'Jumlah tugas', 'Persentase']))
  );
  const priorities: [string, number][] = [
    ['Urgent / Critical', priority.urgent],
    ['High', priority.high],
    ['Medium', priority.medium],
    ['Low', priority.low],
  ];
  for (const [index, [label, count]] of priorities.entries()) {
    rows.push(
      summaryRow(
        [
          text(label),
          number(count),
          number(priority.total ? count / priority.total : 0, '0%'),
        ],
        {
          height: 25,
          textColor: navy,
          backgroundColor: index % 2 ? stripe : white,
        }
      )
    );
  }
  rows.push(
    summaryRow(
      [
        text('Total'),
        number(priority.total),
        percent(priority.total ? 100 : 0),
      ],
      {
        height: 27,
        fontWeight: 'bold',
        textColor: navy,
        backgroundColor: '#DCF1EB',
      }
    )
  );
  return {
    sheet: 'Ringkasan',
    data: rows,
    showGridLines: false,
    columns: [23, 15, 12, 14, 20, 23].map((width) => ({ width })),
  };
}

export async function generateDashboardWorkbook(
  performanceData: DashboardPerformanceData,
  tasks: DashboardExportTaskItem[],
  exporterName?: string,
  exportedAt = new Date()
): Promise<Uint8Array> {
  const context = `${performanceData.teamName}  ·  ${performanceData.currentQuarter.label}  ·  Workhub`;
  const members = performanceData.memberCapacities;
  const memberWidths = [42, 23, 18, 19, 25];
  const memberRows = [
    ...sheetTitle('Beban kerja anggota', context, memberWidths.length),
    header([
      'Nama anggota',
      'Peran',
      'Bobot (poin)',
      'Utilisasi',
      'Status beban kerja',
    ]),
  ];
  for (const [index, member] of members.entries()) {
    memberRows.push(
      tableRow(
        [
          text(member.fullName, { fontWeight: 'bold' }),
          text(member.role === 'leader' ? 'Team Leader' : 'Team Member'),
          number(member.totalWeight),
          percent(member.capacityPercentage),
          text(member.isOverloaded ? 'Kelebihan beban' : 'Aman', {
            textColor: member.isOverloaded ? '#932E25' : teal,
            fontWeight: 'bold',
          }),
        ],
        memberWidths,
        index
      )
    );
  }
  if (!members.length)
    memberRows.push(
      banner('Belum ada anggota tim.', memberWidths.length, { height: 28 })
    );

  const taskWidths = [8, 54, 30, 28, 14, 21, 18, 18];
  const taskHeaders = [
    'No.',
    'Judul tugas',
    'Proyek',
    'Penanggung jawab',
    'Prioritas',
    'Status',
    'Tenggat',
    'Tanggal dibuat',
  ];
  const taskRows = [
    ...sheetTitle('Daftar tugas', context, taskWidths.length),
    header(taskHeaders),
  ];
  for (const [index, task] of tasks.entries()) {
    const cells = [
      number(index + 1),
      text(task.title, { fontWeight: 'bold' }),
      text(task.projectName || 'Tanpa proyek'),
      text(task.assigneeName || 'Belum ditugaskan'),
      text(task.priority.toUpperCase()),
      text(task.columnName),
      dateCell(task.dueDate),
      dateCell(task.createdAt),
    ];
    taskRows.push(tableRow(cells, taskWidths, index));
  }
  if (!tasks.length)
    taskRows.push(
      banner('Belum ada tugas pada kuartal ini.', taskWidths.length, {
        height: 28,
      })
    );

  const detailSheet = (sheet: string, data: Row[], widths: number[]) => ({
    sheet,
    data,
    columns: widths.map((width) => ({ width })),
    stickyRowsCount: 3,
    showGridLines: false,
    orientation: 'landscape' as const,
  });
  return writeXlsxFile(
    [
      summarySheet(performanceData, context, exportedAt, exporterName),
      detailSheet('Beban Tim', memberRows, memberWidths),
      detailSheet('Daftar Tugas', taskRows, taskWidths),
    ],
    { fontFamily: 'Calibri', fontSize: 11 }
  ).toBuffer();
}
