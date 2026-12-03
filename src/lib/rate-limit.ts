import { isIP } from 'node:net';

export const RATE_LIMIT_CONFIGS = {
  standard: 120,
  auth: 20,
  api: 60,
} as const;

/** Only trust a single address written by the deployment's ingress proxy. */
export function getClientIp(headers: Headers): string | null {
  const header = process.env.WORKHUB_TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (!header) return null;
  if (!['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip'].includes(header)) {
    throw new Error('Header IP proxy belum dikonfigurasi dengan benar.');
  }

  const ip = headers.get(header)?.trim() ?? '';
  const version = isIP(ip);
  if (!version || ip.includes('%')) {
    throw new Error('Proxy harus mengirim satu alamat IP yang valid.');
  }
  if (version === 4) return ip;
  return new URL(`http://[${ip}]`).hostname.slice(1, -1);
}
