import { type NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getDashboardExportData } from '@/features/dashboard/queries/dashboard.queries';
import { generateDashboardCsv } from '@/features/dashboard/lib/export.utils';
import { MANAGEMENT_TEAM_ID } from '@/features/team/constants';
import { getTeams } from '@/features/team/queries/team.queries';
import type { QuarterFilter } from '@/features/dashboard/types/dashboard.types';

/**
 * GET /api/dashboard/export
 *
 * Generates a CSV or Excel workbook containing the executive summary,
 * quarterly metrics, priority breakdown, team workload, and task items.
 * (PRD §9.5, Issue #33)
 */
export async function GET(request: NextRequest) {
  try {
    const supabase = await createClient();

    // 1. Authenticate user
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Sesi autentikasi tidak valid atau telah berakhir.' },
        { status: 401 }
      );
    }

    // 2. Fetch user profile & team context
    const { data: profile } = await supabase
      .from('profiles')
      .select('full_name, role, team_id, teams(name)')
      .eq('id', user.id)
      .single();

    if (!profile?.team_id) {
      return NextResponse.json(
        {
          error:
            'Kamu belum tergabung ke tim manapun untuk mengekspor data performa.',
        },
        { status: 400 }
      );
    }

    if (profile.role !== 'leader') {
      return NextResponse.json(
        { error: 'Hanya leader yang dapat mengekspor laporan performa.' },
        { status: 403 }
      );
    }

    // 3. Parse query filters (quarter and year)
    const { searchParams } = request.nextUrl;
    const qParam = searchParams.get('q');
    const yearParam = searchParams.get('year');

    const parsedQ = qParam ? parseInt(qParam, 10) : undefined;
    const quarter =
      parsedQ && [1, 2, 3, 4].includes(parsedQ)
        ? (parsedQ as 1 | 2 | 3 | 4)
        : undefined;

    const parsedYear = yearParam ? parseInt(yearParam, 10) : undefined;
    const year =
      parsedYear &&
      !isNaN(parsedYear) &&
      parsedYear >= 2000 &&
      parsedYear <= 2100
        ? parsedYear
        : undefined;

    const filters: QuarterFilter = {
      quarter,
      year,
    };

    // 4. Resolve target team for export (Management multi-team support)
    const teamParam = searchParams.get('team') ?? searchParams.get('teamId');
    let targetTeamId = profile.team_id;

    if (profile.team_id === MANAGEMENT_TEAM_ID) {
      if (teamParam === null || teamParam === 'all') {
        targetTeamId = 'all';
      } else {
        const teams = await getTeams();
        const byId = teams.find((team) => team.id === teamParam);
        const byName = teams.filter(
          (team) => team.name.toLowerCase() === teamParam.toLowerCase()
        );
        const requestedTeam = byId ?? (byName.length === 1 ? byName[0] : null);
        if (!requestedTeam) {
          return NextResponse.json(
            { error: 'Pilih tim yang valid untuk mengekspor laporan.' },
            { status: 400 }
          );
        }
        targetTeamId = requestedTeam.id;
      }
    } else if (
      teamParam !== null &&
      (teamParam === 'all' ||
        (teamParam !== profile.team_id &&
          teamParam.toLowerCase() !== profile.teams?.name.toLowerCase()))
    ) {
      return NextResponse.json(
        { error: 'Kamu hanya dapat mengekspor laporan tim sendiri.' },
        { status: 403 }
      );
    }

    // 5. Fetch aggregated performance and itemized tasks
    const exportData = await getDashboardExportData(targetTeamId, filters);

    if (!exportData) {
      return NextResponse.json(
        { error: 'Data laporan performa tim tidak ditemukan.' },
        { status: 404 }
      );
    }

    const { performanceData, tasks } = exportData;
    const exporterName = profile.full_name || user.email || 'Pengguna';
    const format = searchParams.get('format') === 'xlsx' ? 'xlsx' : 'csv';
    let content: BodyInit;
    let contentType: string;
    if (format === 'xlsx') {
      const { generateDashboardWorkbook } =
        await import('@/features/dashboard/lib/export-workbook');
      const workbook = await generateDashboardWorkbook(
        performanceData,
        tasks,
        exporterName
      );
      content = new Uint8Array(workbook).buffer;
      contentType =
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    } else {
      content = generateDashboardCsv(performanceData, tasks, exporterName);
      contentType = 'text/csv; charset=utf-8';
    }

    const sanitizedQuarter = performanceData.currentQuarter.label.replace(
      /\s+/g,
      '-'
    );
    const sanitizedTeam = performanceData.teamName
      .toLowerCase()
      .replace(/[^a-z0-9]/gi, '-');
    const filename = `laporan-performa-${sanitizedQuarter}-${sanitizedTeam}.${format}`;

    return new NextResponse(content, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store, max-age=0',
      },
    });
  } catch (error) {
    console.error('Error generating dashboard export:', error);
    return NextResponse.json(
      { error: 'Gagal men-generate file ekspor laporan performa.' },
      { status: 500 }
    );
  }
}
