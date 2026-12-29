import { githubBlob, type GithubBlob } from '../../shared/github';
import { refuse, type Routes } from '../ctx';

type SourceEnv = Env & { GITHUB_READ_TOKEN?: string };

/**
 * Where a GitHub file link's file may be: each split of its tail into a ref and a path, the shortest ref first,
 * then each path on the repository's default branch, for a link whose branch has since been merged and deleted.
 */
export function candidates(blob: GithubBlob): { ref?: string; path: string }[] {
  const splits = blob.tail.slice(1).map((_, i) => ({ ref: blob.tail.slice(0, i + 1).join('/'), path: blob.tail.slice(i + 1).join('/') }));
  return [...splits, ...splits.map(({ path }) => ({ path }))];
}

/** The file's text from GitHub's contents API, or null when no candidate holds it. */
async function read(blob: GithubBlob, token: string): Promise<string | null> {
  for (const { ref, path } of candidates(blob)) {
    const at = `https://api.github.com/repos/${blob.owner}/${blob.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
    const response = await fetch(ref === undefined ? at : `${at}?ref=${encodeURIComponent(ref)}`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github.raw+json',
        'user-agent': 'lasso',
        'x-github-api-version': '2022-11-28',
      },
    });
    if (response.ok) return response.text();
    if (response.status !== 404) throw new Error(`GitHub answered ${response.status}`);
  }
  return null;
}

/**
 * `GET /api/source?url=<GitHub file link>`: the file's text, read with the Worker secret `GITHUB_READ_TOKEN`, so the
 * app can show a plan document kept in a private repository. A page cannot read github.com itself.
 */
export const sourceRoutes: Routes = async (request, ctx) => {
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.pathname !== '/api/source') return null;
  const blob = githubBlob(url.searchParams.get('url') ?? '');
  if (!blob) return refuse(400, 'url is not a GitHub file link');
  const token = (ctx.env as SourceEnv).GITHUB_READ_TOKEN;
  if (!token) return refuse(503, 'Lasso cannot read GitHub yet: the Worker has no GITHUB_READ_TOKEN');
  try {
    const text = await read(blob, token);
    if (text === null) return refuse(404, 'no such file on GitHub');
    return new Response(text, { headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'private, max-age=60' } });
  } catch (error) {
    return refuse(502, error instanceof Error ? error.message : String(error));
  }
};
