import { ROUTES } from '@/config/routes';

type OAuthPath = (typeof ROUTES)[
  'authCallback' | 'dashboard' | 'login' | 'settings'];

export function oauthUrl(path: OAuthPath): URL {
  const site =
    process.env.NEXT_PUBLIC_SITE_URL ||
    (process.env.NODE_ENV === 'development' ? 'http://localhost:3000' : '');
  if (URL.canParse(site)) {
    const url = new URL(site);
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password
    ) {
      return new URL(path, url.origin);
    }
  }
  throw new Error(
    'Alamat Workhub untuk login belum dikonfigurasi dengan benar.'
  );
}
