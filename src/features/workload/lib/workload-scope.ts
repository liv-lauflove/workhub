import { MANAGEMENT_TEAM_ID } from '@/features/team/constants';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class WorkloadAuthorizationError extends Error {
  status: 400 | 401 | 403;

  constructor(message: string, status: 400 | 401 | 403 = 403) {
    super(message);
    this.name = 'WorkloadAuthorizationError';
    this.status = status;
  }
}

export interface WorkloadActorProfile {
  userId: string;
  teamId: string | null;
  role?: string | null;
}

export interface AuthorizedWorkloadScope {
  effectiveTeamId: string | null;
  isAllTeams: boolean;
  isManagement: boolean;
}

export function isManagementTeamId(teamId: string | null | undefined): boolean {
  return Boolean(teamId && teamId === MANAGEMENT_TEAM_ID);
}

/**
 * Normalizes a requested team scope identifier.
 * Canonicalizes case-insensitive `'all'` and UUID strings; returns `undefined` when blank.
 */
export function normalizeRequestedTeamScope(
  rawTeamId: string | null | undefined
): string | undefined {
  const trimmed = rawTeamId?.trim();
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase() === 'all') return 'all';
  if (UUID_REGEX.test(trimmed)) return trimmed.toLowerCase();
  return trimmed;
}

/**
 * Enforces server-derived team scope authorization for workload queries and AI RAG:
 * - Management team (`MANAGEMENT_TEAM_ID`): may target `'all'`, any valid team UUID, or own team.
 * - Non-Management users (member or squad leader): strictly limited to their own `teamId`;
 *   requesting `'all'` or any foreign team raises `WorkloadAuthorizationError(403)`.
 * - Accounts without a team (`teamId === null`): cannot access any team or `'all'`;
 *   explicit requests raise `WorkloadAuthorizationError(403)`, implicit scope resolves to `null`.
 */
export function resolveAuthorizedWorkloadTeamScope(
  actor: Pick<WorkloadActorProfile, 'teamId' | 'role'>,
  requestedTeamId?: string | null
): AuthorizedWorkloadScope {
  const userTeamId = actor.teamId?.trim() || null;
  const isManagement = isManagementTeamId(userTeamId);
  const normalizedRequest = normalizeRequestedTeamScope(requestedTeamId);

  if (normalizedRequest !== undefined) {
    if (!isManagement) {
      if (
        !userTeamId ||
        normalizedRequest === 'all' ||
        normalizedRequest.toLowerCase() !== userTeamId.toLowerCase()
      ) {
        throw new WorkloadAuthorizationError(
          'Forbidden: Anda tidak memiliki akses ke beban kerja tim tersebut.',
          403
        );
      }
      return {
        effectiveTeamId: userTeamId,
        isAllTeams: false,
        isManagement: false,
      };
    }

    if (normalizedRequest !== 'all' && !UUID_REGEX.test(normalizedRequest)) {
      throw new WorkloadAuthorizationError('ID tim tidak valid.', 400);
    }

    return {
      effectiveTeamId: normalizedRequest,
      isAllTeams: normalizedRequest === 'all',
      isManagement: true,
    };
  }

  return {
    effectiveTeamId: userTeamId,
    isAllTeams: false,
    isManagement,
  };
}

/**
 * Ensures the caller may read a specific member's workload:
 * allowed only for self, members of the same team, or Management.
 */
export function assertCanReadMemberWorkload(
  actor: Pick<WorkloadActorProfile, 'userId' | 'teamId'>,
  target: Pick<WorkloadActorProfile, 'userId' | 'teamId'>
): void {
  if (actor.userId === target.userId) return;
  if (isManagementTeamId(actor.teamId)) return;
  if (actor.teamId && target.teamId && actor.teamId === target.teamId) return;

  throw new WorkloadAuthorizationError(
    'Forbidden: Anda tidak memiliki akses ke beban kerja anggota tim lain.',
    403
  );
}
