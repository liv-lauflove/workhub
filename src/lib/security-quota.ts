import 'server-only';
import { createHmac } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/admin';

export class QuotaError extends Error {
  constructor(
    public readonly status: 429 | 503,
    public readonly retryAfter: number
  ) {
    super(
      status === 429
        ? `Batas permintaan tercapai. Coba lagi dalam ${retryAfter} detik.`
        : `Pembatas permintaan sedang tidak tersedia. Coba lagi dalam ${retryAfter} detik.`
    );
  }
}

export async function consumeSharedQuota(
  key: string,
  limit: number,
  windowSeconds: number
) {
  try {
    // A shared server secret keeps email and IP keys opaque even in database logs.
    const digest = createHmac('sha256', process.env.SUPABASE_SERVICE_ROLE_KEY!)
      .update('workhub-quota:v1:')
      .update(key)
      .digest('hex');
    const { data, error } = await createAdminClient()
      .rpc('consume_workhub_quota', {
        p_key: digest,
        p_limit: limit,
        p_window_seconds: windowSeconds,
      })
      .abortSignal(AbortSignal.timeout(5000))
      .single();
    if (error || !data) throw new Error('Quota unavailable');
    return {
      allowed: data.allowed,
      retryAfter: data.retry_after,
      remaining: data.remaining,
    };
  } catch {
    throw new QuotaError(503, 5);
  }
}

async function enforceMinuteQuota(key: string, limit: number) {
  const result = await consumeSharedQuota(key, limit, 60);
  if (!result.allowed) throw new QuotaError(429, result.retryAfter);
}

export function consumeAiQuota(userId: string) {
  return enforceMinuteQuota(`ai:${userId}`, 10);
}

export function consumeAuthQuota(
  operation: 'login' | 'register',
  email: string
) {
  return enforceMinuteQuota(
    `auth:${operation}:${email.trim().toLowerCase()}`,
    20
  );
}
