import { afterEach, describe, expect, it, vi } from 'vitest';
import { githubBlob } from '../src/shared/github';
import { candidates } from '../src/worker/api/source';
import type { Ctx } from '../src/worker/ctx';
import { FakeFiles } from '../src/worker/fake-files';
import { FakeStore } from '../src/worker/fake-store';
import { route } from '../src/worker/router';

const LINK = 'https://github.com/acme/app/blob/plan/guide-cut/docs/plans/PLAN-guide-cut.md';
const enc = encodeURIComponent;

/** Asks the Worker for `link`'s text, with GitHub answering each contents URL as `files` says and 404 otherwise. */
async function source(link: string, files: Record<string, string | number>, token: string | null = 'gh-token') {
  const asked: { url: string; auth: string | null }[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    asked.push({ url: request.url, auth: request.headers.get('authorization') });
    const answer = files[request.url];
    if (typeof answer === 'number') return new Response('', { status: answer });
    return answer === undefined ? new Response('{}', { status: 404 }) : new Response(answer);
  });
  const ctx: Ctx = {
    caller: { kind: 'person', email: 'me@example.com' },
    store: new FakeStore(),
    files: new FakeFiles(),
    announce: () => undefined,
    env: (token === null ? {} : { GITHUB_READ_TOKEN: token }) as unknown as Env,
    now: () => '2026-12-01T00:00:00.000Z',
  };
  const response = await route(new Request(`https://lasso.test/api/source?url=${enc(link)}`), ctx);
  return { response, asked };
}
afterEach(() => vi.unstubAllGlobals());

const API = 'https://api.github.com/repos/acme/app/contents/';

describe('a GitHub file link', () => {
  it('is read only from a github.com blob link', () => {
    expect(githubBlob(LINK)).toEqual({ owner: 'acme', repo: 'app', tail: ['plan', 'guide-cut', 'docs', 'plans', 'PLAN-guide-cut.md'] });
    expect(githubBlob('https://example.com/acme/app/blob/main/a.md')).toBeNull();
    expect(githubBlob('https://github.com/acme/app/tree/main/docs')).toBeNull();
    expect(githubBlob('not a url')).toBeNull();
  });
  it('tries each split of ref and path, then each path on the default branch', () => {
    expect(candidates(githubBlob('https://github.com/a/b/blob/x/y/z.md')!)).toEqual([
      { ref: 'x', path: 'y/z.md' },
      { ref: 'x/y', path: 'z.md' },
      { path: 'y/z.md' },
      { path: 'z.md' },
    ]);
  });
});

describe('GET /api/source', () => {
  it('reads a file on a branch whose name holds a slash, with the token', async () => {
    const { response, asked } = await source(LINK, { [`${API}docs/plans/PLAN-guide-cut.md?ref=${enc('plan/guide-cut')}`]: '# Guide cut' });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('# Guide cut');
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(asked.map((each) => each.url)).toEqual([
      `${API}guide-cut/docs/plans/PLAN-guide-cut.md?ref=plan`,
      `${API}docs/plans/PLAN-guide-cut.md?ref=${enc('plan/guide-cut')}`,
    ]);
    expect(asked.every((each) => each.auth === 'Bearer gh-token')).toBe(true);
  });
  it('reads the file from the default branch once its branch is gone', async () => {
    const { response } = await source(LINK, { [`${API}docs/plans/PLAN-guide-cut.md`]: '# Merged' });
    expect(await response.text()).toBe('# Merged');
  });
  it('answers 404 when GitHub has no such file', async () => {
    const { response } = await source(LINK, {});
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: 'no such file on GitHub' });
  });
  it('answers 502 when GitHub refuses the token', async () => {
    const { response } = await source(LINK, { [`${API}guide-cut/docs/plans/PLAN-guide-cut.md?ref=plan`]: 401 });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: 'GitHub answered 401' });
  });
  it('answers 503 without a token, and 400 for a link that is not a GitHub file', async () => {
    expect((await source(LINK, {}, null)).response.status).toBe(503);
    expect((await source('https://example.com/a.md', {})).response.status).toBe(400);
  });
});
