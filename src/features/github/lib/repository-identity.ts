const webRemote = /^https?:\/\/(?:www\.)?github\.com(?::(?:443|80))?\//i;
const sshRemote =
  /^(?:git@github\.com:|ssh:\/\/(?:git@)?(?:github\.com(?::22)?|ssh\.github\.com:443)\/)/i;
const fullName = /^[a-z0-9][a-z0-9_-]*\/[a-z0-9._-]+$/i;

export function normalizeGithubRepository(
  input: string | null | undefined
): string {
  if (typeof input !== 'string') return '';
  const value = input.trim();
  let path = value.replace(/\/+$/, '');
  if (webRemote.test(value)) {
    const url = new URL(value);
    if (url.port) return '';
    path = url.pathname
      .split('/')
      .slice(1, 3)
      .join('/')
      .replace(/\.git$/i, '');
  } else if (sshRemote.test(value)) {
    path = path.replace(sshRemote, '').replace(/\.git$/i, '');
  }
  if (!fullName.test(path) || /\/\.{1,2}$/.test(path)) return '';
  return path.toLowerCase();
}

export function extractRepositoryFromCommitUrl(
  commitUrl: string | null | undefined
): string | null {
  if (typeof commitUrl !== 'string' || !webRemote.test(commitUrl.trim()))
    return null;
  const url = new URL(commitUrl);
  if (!/^\/[^/]+\/[^/]+\/commit\//.test(url.pathname)) return null;
  return normalizeGithubRepository(url.href) || null;
}
