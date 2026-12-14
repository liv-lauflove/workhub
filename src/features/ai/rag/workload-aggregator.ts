import 'server-only';

import { getTeamWorkload } from '@/features/workload/queries/workload.queries';
import { WorkloadAuthorizationError } from '@/features/workload/lib/workload-scope';
import type { TeamWorkloadSummary } from '@/features/workload/types/workload.types';
import {
  determineAvailabilityStatus,
  type AvailabilityStatus,
} from './workload-status';

export { determineAvailabilityStatus, type AvailabilityStatus };

/**
 * Controls how much workload detail is serialized into the outbound LLM prompt:
 * - `aggregate`: team-level counts and averages only (used for non-leader members).
 * - `aliased`: team-level summary plus pseudonymous member slots (`Anggota #1`, ...)
 *   without real names, emails, job titles, phone numbers, GitHub handles, or UUIDs.
 */
export type WorkloadPromptMode = 'aggregate' | 'aliased';

export interface MinimizedMemberAvailability {
  alias: string;
  roleCategory: 'leader' | 'member';
  activeTaskCount: number;
  totalPoints: number;
  capacityPercentage: number;
  status: AvailabilityStatus;
  priorityBreakdown: string;
  recommendation: string;
}

export interface MinimizedTeamWorkloadContext {
  mode: WorkloadPromptMode;
  teamName: string;
  totalMembers: number;
  availableCount: number;
  normalCount: number;
  overloadCount: number;
  teamCapacityPercentage: number;
  totalActiveTasks: number;
  /** Pseudonymous member slots included only when `mode === 'aliased'`. Never contains real names. */
  members: MinimizedMemberAvailability[];
  /**
   * Server-side only mapping from pseudonymous alias (`Anggota #1`) to named display label.
   * This map contains named member data (NOT anonymous) and MUST NEVER be sent to external LLM
   * providers or persisted in shared caches; it is only used locally to restore names in the
   * final reply returned to an authorized leader.
   */
  localAliasMap: Record<string, string>;
  /** Minimized markdown context safe to inject into the outbound LLM system prompt. */
  formattedContextString: string;
}

/** Backward-compatible type aliases */
export type SanitizedMemberAvailability = MinimizedMemberAvailability;
export type SanitizedTeamWorkloadContext = MinimizedTeamWorkloadContext;

const STATUS_SORT_ORDER: Record<AvailabilityStatus, number> = {
  AVAILABLE: 0,
  NORMAL: 1,
  OVERLOAD: 2,
};

function formatPriorityBreakdown(counts: {
  urgentCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
}): string {
  const parts: string[] = [];
  if (counts.urgentCount > 0)
    parts.push(`${counts.urgentCount} Critical/Urgent`);
  if (counts.highCount > 0) parts.push(`${counts.highCount} High`);
  if (counts.mediumCount > 0) parts.push(`${counts.mediumCount} Medium`);
  if (counts.lowCount > 0) parts.push(`${counts.lowCount} Low`);
  return parts.length > 0 ? parts.join(', ') : 'Tidak ada task aktif';
}

/**
 * Transforms a `TeamWorkloadSummary` into a minimized LLM prompt context.
 *
 * Data sent to external LLM providers is strictly limited to:
 * - `aggregate` mode: team name, member counts per availability status, average capacity %,
 *   and aggregate active task counts per priority.
 * - `aliased` mode: the above plus pseudonymous member slots (`Anggota #1`, ...), generic
 *   role category (`leader` | `member`), numeric capacity/task metrics, and availability status.
 *
 * Real member names, emails, positions, phone numbers, GitHub handles, user IDs, and task
 * titles/descriptions are NEVER included in `formattedContextString`.
 */
export function buildMinimizedTeamWorkloadContext(
  summary: TeamWorkloadSummary,
  mode: WorkloadPromptMode = 'aggregate'
): MinimizedTeamWorkloadContext {
  const evaluated = summary.members.map((member) => {
    const status = determineAvailabilityStatus(member);
    return {
      member,
      status,
      capacityPercentage: Math.round(member.capacityPercentage),
      totalPoints: Math.round(member.totalWeight * 10) / 10,
    };
  });

  // Sort deterministically by availability and capacity (never by personal name)
  evaluated.sort((a, b) => {
    const statusDiff =
      STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status];
    if (statusDiff !== 0) return statusDiff;
    if (a.capacityPercentage !== b.capacityPercentage) {
      return a.capacityPercentage - b.capacityPercentage;
    }
    if (a.member.activeTaskCount !== b.member.activeTaskCount) {
      return a.member.activeTaskCount - b.member.activeTaskCount;
    }
    return a.member.userId.localeCompare(b.member.userId);
  });

  const availableCount = evaluated.filter(
    (item) => item.status === 'AVAILABLE'
  ).length;
  const normalCount = evaluated.filter(
    (item) => item.status === 'NORMAL'
  ).length;
  const overloadCount = evaluated.filter(
    (item) => item.status === 'OVERLOAD'
  ).length;

  const teamPriorityTotals = evaluated.reduce(
    (acc, item) => ({
      urgentCount: acc.urgentCount + item.member.tasksSummary.urgentCount,
      highCount: acc.highCount + item.member.tasksSummary.highCount,
      mediumCount: acc.mediumCount + item.member.tasksSummary.mediumCount,
      lowCount: acc.lowCount + item.member.tasksSummary.lowCount,
    }),
    { urgentCount: 0, highCount: 0, mediumCount: 0, lowCount: 0 }
  );

  const teamName = summary.teamName || 'Tim Aktif';
  const teamCapacityPercentage = Math.round(summary.teamCapacityPercentage);
  const totalActiveTasks = summary.totalActiveTasks;

  if (mode === 'aggregate') {
    const lines: string[] = [
      `[RINGKASAN AGREGASI KAPASITAS TIM REAL-TIME (WORKHUB RAG)]`,
      `Tim: ${teamName}`,
      `Total Anggota: ${evaluated.length} | Available: ${availableCount} | Normal: ${normalCount} | Overload: ${overloadCount}`,
      `Rata-rata Kapasitas Tim: ${teamCapacityPercentage}% | Total Task Aktif: ${totalActiveTasks} (${formatPriorityBreakdown(teamPriorityTotals)})`,
      `\nPanduan Privasi & Jawaban AI:\n` +
        `- Gunakan data agregasi tim di atas untuk menjawab ringkasan beban kerja dan risiko overload tim.\n` +
        `- Rincian kapasitas per individu hanya tersedia bagi Team Leader atau Management.\n` +
        `- Jangan mengarang nama anggota atau detail task individu yang tidak tersedia di konteks.`,
    ];

    return {
      mode: 'aggregate',
      teamName,
      totalMembers: evaluated.length,
      availableCount,
      normalCount,
      overloadCount,
      teamCapacityPercentage,
      totalActiveTasks,
      members: [],
      localAliasMap: {},
      formattedContextString: lines.join('\n'),
    };
  }

  const localAliasMap: Record<string, string> = {};
  const aliasedMembers: MinimizedMemberAvailability[] = evaluated.map(
    (item, idx) => {
      const alias = `Anggota #${idx + 1}`;
      const displayName = item.member.fullName?.trim() || alias;
      localAliasMap[alias] = displayName;

      const roleCategory: 'leader' | 'member' =
        item.member.role === 'leader' ? 'leader' : 'member';
      const priorityBreakdown = formatPriorityBreakdown(
        item.member.tasksSummary
      );

      let recommendation = '';
      if (item.status === 'AVAILABLE') {
        recommendation =
          'Sangat disarankan untuk diberikan task baru (kapasitas longgar).';
      } else if (item.status === 'NORMAL') {
        recommendation =
          'Kapasitas kerja optimal; dapat menerima task baru berbobot wajar.';
      } else {
        recommendation =
          'Overload / Kelebihan beban; JANGAN beri task baru untuk mencegah burnout.';
      }

      return {
        alias,
        roleCategory,
        activeTaskCount: item.member.activeTaskCount,
        totalPoints: item.totalPoints,
        capacityPercentage: item.capacityPercentage,
        status: item.status,
        priorityBreakdown,
        recommendation,
      };
    }
  );

  const lines: string[] = [
    `[DATA KAPASITAS & BEBAN KERJA TIM REAL-TIME BERALIAS (WORKHUB RAG)]`,
    `Tim: ${teamName}`,
    `Total Anggota: ${aliasedMembers.length} | Status Available: ${availableCount} orang | Status Normal: ${normalCount} orang | Status Overload: ${overloadCount} orang`,
    `Rata-rata Kapasitas Tim: ${teamCapacityPercentage}% | Total Task Aktif: ${totalActiveTasks}`,
    `\nRincian Kapasitas Setiap Slot Anggota (Pseudonim):`,
  ];

  aliasedMembers.forEach((m, idx) => {
    lines.push(
      `${idx + 1}. **${m.alias}** (Peran: ${m.roleCategory})` +
        `\n   - Status Kapasitas: **${m.status}** (${m.capacityPercentage}% terpakai, ${m.totalPoints} poin)` +
        `\n   - Jumlah Task Aktif: ${m.activeTaskCount} task (${m.priorityBreakdown})` +
        `\n   - Rekomendasi Sistem: ${m.recommendation}`
    );
  });

  lines.push(
    `\nPanduan Penugasan AI:\n` +
      `- Selalu sebut anggota persis dengan label aliasnya (misal **Anggota #1**, **Anggota #2**) agar server dapat memetakannya secara aman.\n` +
      `- Jika pengguna menanyakan siapa yang available untuk diberi task, prioritaskan merekomendasikan alias berstatus **AVAILABLE**.\n` +
      `- Jelaskan alasan kapasitas poin dan jumlah task aktif mereka.\n` +
      `- Larang atau peringatkan jika pengguna berniat memberikan task kepada alias berstatus **OVERLOAD**.`
  );

  return {
    mode: 'aliased',
    teamName,
    totalMembers: aliasedMembers.length,
    availableCount,
    normalCount,
    overloadCount,
    teamCapacityPercentage,
    totalActiveTasks,
    members: aliasedMembers,
    localAliasMap,
    formattedContextString: lines.join('\n'),
  };
}

/**
 * Replaces pseudonymous aliases (`Anggota #1`, ...) in an LLM reply with named display
 * labels locally on the server before returning the response to an authorized leader.
 * Uses negative lookahead so `Anggota #1` never collides with `Anggota #10`.
 */
export function restoreWorkloadAliasesInReply(
  reply: string,
  localAliasMap: Record<string, string>
): string {
  const entries = Object.entries(localAliasMap);
  if (!reply || entries.length === 0) return reply;

  // Sort longest aliases first to avoid any prefix overlap
  entries.sort((a, b) => b[0].length - a[0].length);

  let restored = reply;
  for (const [alias, displayName] of entries) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`${escaped}(?![0-9])`, 'gi');
    restored = restored.replace(pattern, () => displayName);
  }
  return restored;
}

/**
 * Fetches authorized team workload and converts it into a minimized context for LLM prompts.
 * Defaults to `aggregate` mode so un-elevated callers never receive individual breakdowns.
 * Re-throws `WorkloadAuthorizationError` so unauthorized cross-team requests fail closed.
 */
export async function getSanitizedTeamWorkloadContext(
  targetTeamId?: string,
  options?: { mode?: WorkloadPromptMode }
): Promise<MinimizedTeamWorkloadContext | null> {
  if (!targetTeamId) {
    return null;
  }

  try {
    const summary: TeamWorkloadSummary | null =
      await getTeamWorkload(targetTeamId);

    if (!summary || !summary.members || summary.members.length === 0) {
      return null;
    }

    return buildMinimizedTeamWorkloadContext(
      summary,
      options?.mode ?? 'aggregate'
    );
  } catch (err) {
    if (err instanceof WorkloadAuthorizationError) {
      throw err;
    }
    console.warn(
      '[RAG Workload Aggregator] Failed to fetch team workload context:',
      err
    );
    return null;
  }
}
