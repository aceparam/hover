/**
 * Looks for a newer release of Hover. It asks GitHub's public API for the latest
 * release and compares version numbers; nothing about the user or the computer is
 * sent beyond what any web request carries. Hover never downloads or installs an
 * update itself: it only tells the user and links to the release page.
 */
export interface UpdateInfo {
  version: string;
  url: string;
}

export const RELEASES_PAGE = 'https://github.com/aceparam/hover/releases/latest';
const LATEST_API = 'https://api.github.com/repos/aceparam/hover/releases/latest';

function parts(version: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True when `latest` is a plain x.y.z version higher than `current`. Pre-releases and anything unparseable are not. */
export function isNewer(latest: string, current: string): boolean {
  const a = parts(latest);
  const b = parts(current);
  if (!a || !b) return false;
  const i = a.findIndex((n, at) => n !== b[at]);
  return i >= 0 && a[i]! > b[i]!;
}

type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Resolves with the newer release, or null when there is none or the check could not be made. */
export async function checkForUpdate(current: string, fetchFn: Fetch = fetch): Promise<UpdateInfo | null> {
  try {
    const res = await fetchFn(LATEST_API, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { tag_name?: unknown; draft?: unknown; prerelease?: unknown } | null;
    if (!body || typeof body.tag_name !== 'string' || body.draft === true || body.prerelease === true) return null;
    if (!isNewer(body.tag_name, current)) return null;
    // The link is fixed rather than taken from the response, so a tampered reply cannot send the user elsewhere.
    return { version: body.tag_name.trim().replace(/^v/, ''), url: RELEASES_PAGE };
  } catch {
    return null;
  }
}
