/** A link to a file on GitHub, as agents attach plan documents: https://github.com/<owner>/<repo>/blob/<ref>/<path>. */
export type GithubBlob = { owner: string; repo: string; tail: string[] };

/**
 * The one spelling of a pull request's link, https://github.com/<owner>/<repo>/pull/<n>, or null for any other URL. GitHub
 * ignores the letter case of the owner and the repo, and every page under a pull request (`/files`, `/commits`) is that pull request.
 */
export function pullLink(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return null;
  const [owner, repo, pull, number] = parsed.pathname.split('/').filter(Boolean);
  if (!owner || !repo || pull !== 'pull' || !/^[1-9]\d*$/.test(number ?? '')) return null;
  return `https://github.com/${owner}/${repo}/pull/${number}`.toLowerCase();
}

/** The parts of a GitHub file link, or null for any other URL. The ref and the path are not told apart: a branch may hold "/". */
export function githubBlob(url: string): GithubBlob | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return null;
  const [owner, repo, blob, ...tail] = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (!owner || !repo || blob !== 'blob' || tail.length < 2) return null;
  return { owner, repo, tail };
}
