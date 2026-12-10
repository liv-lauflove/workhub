/**
 * Server and client logging sanitization utilities (Issue #158 / Audit S13).
 *
 * Ensures diagnostic logs never leak invitation tokens, OAuth/Bearer tokens,
 * passwords, secrets, full user profiles, or raw personal email addresses.
 */

const SENSITIVE_KEY_PATTERN =
  /(token|secret|password|authorization|cookie|api[_-]?key|service[_-]?role|phone|full_name|avatar_url|github_username|session)/i;

const EMAIL_KEY_PATTERN = /^e?mail$|email/i;

const GITHUB_TOKEN_REGEX =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})\b/g;
const BEARER_TOKEN_REGEX = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_REGEX =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const INLINE_EMAIL_REGEX =
  /\b([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;

/**
 * Masks an email address to minimize PII in operational logs (e.g. `a***@example.com`).
 */
export function redactEmail(email: string | null | undefined): string {
  const trimmed = email?.trim();
  if (!trimmed || !trimmed.includes('@')) return '[redacted]';

  const atIndex = trimmed.lastIndexOf('@');
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1).toLowerCase();
  if (!local || !domain) return '[redacted]';

  const prefix = local.length >= 2 ? `${local[0]}***` : '***';
  return `${prefix}@${domain}`;
}

/**
 * Redacts GitHub tokens, Bearer/JWT tokens, and inline email addresses from free-form text.
 */
export function redactSensitiveText(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(GITHUB_TOKEN_REGEX, '[REDACTED_TOKEN]')
    .replace(BEARER_TOKEN_REGEX, 'Bearer [REDACTED]')
    .replace(JWT_REGEX, '[REDACTED_JWT]')
    .replace(INLINE_EMAIL_REGEX, (match) => redactEmail(match));
}

/**
 * Recursively strips/redacts sensitive keys and token patterns from structured log payloads.
 */
export function sanitizeLogPayload(
  value: unknown,
  maxDepth: number = 5,
  seen: WeakSet<object> = new WeakSet()
): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return redactSensitiveText(value);
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveText(value.message),
    };
  }

  if (typeof value !== 'object') {
    return String(value);
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  if (maxDepth <= 0) {
    return '[Truncated]';
  }

  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogPayload(item, maxDepth - 1, seen));
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = '[REDACTED]';
    } else if (EMAIL_KEY_PATTERN.test(key) && typeof entry === 'string') {
      output[key] = redactEmail(entry);
    } else {
      output[key] = sanitizeLogPayload(entry, maxDepth - 1, seen);
    }
  }
  return output;
}

/**
 * Builds a minimal, PII- and token-free log summary for team invitation operations.
 */
export function summarizeInvitationForLog(input: {
  id?: string | null;
  teamId?: string | null;
  role?: string | null;
  status?: string | null;
  actorId?: string | null;
}): Record<string, string | null> {
  return {
    invitationId: input.id ?? null,
    teamId: input.teamId ?? null,
    role: input.role ?? null,
    status: input.status ?? null,
    actorId: input.actorId ?? null,
  };
}
