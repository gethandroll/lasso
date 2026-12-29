import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { Verify } from '../src/worker/access';
import { handle } from '../src/worker/index';

const SECRET = 'whsec_test_lasso_secret';
const verify: Verify = async (request, audiences) => {
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return null;
  const claims = JSON.parse(token) as { aud: string; email?: string; common_name?: string };
  return audiences.includes(claims.aud) ? claims : null;
};

async function sign(body: string, secret = SECRET): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  return 'sha256=' + [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('POST /api/hooks/github', () => {
  const baseEnv = { ...env, ACCESS_AUD: 'aud-site' } as Env & { GITHUB_WEBHOOK_SECRET?: string };
  const agentHeaders = { 'cf-access-jwt-assertion': JSON.stringify({ aud: 'aud-site', common_name: 'bot' }), 'content-type': 'application/json' };

  it('fails closed with 503 when GITHUB_WEBHOOK_SECRET is unset', async () => {
    const res = await handle(new Request('https://lasso.test/api/hooks/github', { method: 'POST', body: '{}' }), baseEnv, verify);
    expect(res.status).toBe(503);
  });

  it('refuses missing or invalid HMAC signatures with 403', async () => {
    const withSecret = { ...baseEnv, GITHUB_WEBHOOK_SECRET: SECRET } as Env;
    expect((await handle(new Request('https://lasso.test/api/hooks/github', { method: 'POST', body: '{}' }), withSecret, verify)).status).toBe(403);
    expect(
      (
        await handle(
          new Request('https://lasso.test/api/hooks/github', { method: 'POST', body: '{}', headers: { 'x-hub-signature-256': 'sha256=deadbeef' } }),
          withSecret,
          verify,
        )
      ).status,
    ).toBe(403);
  });

  it('updates landing on PR open, deployment preview URL, and PR merge to main', async () => {
    const withSecret = { ...baseEnv, GITHUB_WEBHOOK_SECRET: SECRET } as Env;
    const key = 'acme/lasso/gh-feature';
    await handle(
      new Request(`https://lasso.test/api/plans/${encodeURIComponent(key)}`, {
        method: 'PUT',
        headers: agentHeaders,
        body: JSON.stringify({ key, repo: 'acme/lasso', title: 'GitHub feature', stage: 'building', session_made: true }),
      }),
      withSecret,
      verify,
    );
    await handle(
      new Request(`https://lasso.test/api/units/${encodeURIComponent(`${key}/session`)}`, {
        method: 'PUT',
        headers: agentHeaders,
        body: JSON.stringify({ key: `${key}/session`, plan: key, title: 'Session', state: 'done', branch: 'gh-feature' }),
      }),
      withSecret,
      verify,
    );

    const postHook = async (event: string, payload: object) => {
      const body = JSON.stringify(payload);
      return handle(
        new Request('https://lasso.test/api/hooks/github', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-github-event': event, 'x-hub-signature-256': await sign(body) },
          body,
        }),
        withSecret,
        verify,
      );
    };

    // 1. PR opened
    const prOpen = await postHook('pull_request', {
      action: 'opened',
      repository: { full_name: 'acme/lasso', default_branch: 'main' },
      pull_request: {
        html_url: 'https://github.com/acme/lasso/pull/99',
        merged: false,
        head: { ref: 'gh-feature', sha: 'abc123', repo: { full_name: 'acme/lasso' } },
        base: { ref: 'main' },
      },
    });
    expect(prOpen.status).toBe(200);
    expect(await prOpen.json()).toEqual({ ok: true, updated: [key] });

    // 2. Preview deploy succeeds
    const deploy = await postHook('deployment_status', {
      repository: { full_name: 'acme/lasso', default_branch: 'main' },
      deployment: { ref: 'gh-feature', sha: 'abc123', environment: 'Preview' },
      deployment_status: { state: 'success', environment_url: 'https://gh-feature.acme.pages.dev' },
    });
    expect(deploy.status).toBe(200);

    const afterPreview = (await (
      await handle(new Request(`https://lasso.test/api/plans/${encodeURIComponent(key)}`, { headers: agentHeaders }), withSecret, verify)
    ).json()) as { plan: { landing?: { where: string; url?: string; pr?: string }; stage: string } };
    expect(afterPreview.plan.landing).toMatchObject({
      where: 'preview',
      url: 'https://gh-feature.acme.pages.dev',
      pr: 'https://github.com/acme/lasso/pull/99',
    });

    // 3. PR merged to main
    const merged = await postHook('pull_request', {
      action: 'closed',
      repository: { full_name: 'acme/lasso', default_branch: 'main' },
      pull_request: {
        html_url: 'https://github.com/acme/lasso/pull/99',
        merged: true,
        head: { ref: 'gh-feature', sha: 'abc123', repo: { full_name: 'acme/lasso' } },
        base: { ref: 'main' },
      },
    });
    expect(merged.status).toBe(200);

    const afterMain = (await (
      await handle(new Request(`https://lasso.test/api/plans/${encodeURIComponent(key)}`, { headers: agentHeaders }), withSecret, verify)
    ).json()) as { plan: { landing?: { where: string }; stage: string } };
    expect(afterMain.plan.landing?.where).toBe('main');
    expect(afterMain.plan.stage).toBe('done');
  });
});

describe('POST /api/hooks/github: preview-first repos, closed PRs, forks and links', () => {
  const withSecret = { ...env, ACCESS_AUD: 'aud-site', GITHUB_WEBHOOK_SECRET: SECRET } as Env;
  const agentHeaders = { 'cf-access-jwt-assertion': JSON.stringify({ aud: 'aud-site', common_name: 'bot' }), 'content-type': 'application/json' };
  const repository = { full_name: 'acme/site', default_branch: 'main' };
  let n = 0;

  const send = (method: string, path: string, body?: object) =>
    handle(new Request(`https://lasso.test${path}`, { method, headers: agentHeaders, body: body && JSON.stringify(body) }), withSecret, verify);
  const postHook = async (event: string, payload: object) => {
    const body = JSON.stringify({ repository, ...payload });
    return handle(
      new Request('https://lasso.test/api/hooks/github', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-github-event': event, 'x-hub-signature-256': await sign(body) },
        body,
      }),
      withSecret,
      verify,
    );
  };
  const putUnit = (key: string, branch: string, state: string) =>
    send('PUT', `/api/units/${encodeURIComponent(`${key}/session`)}`, { key: `${key}/session`, plan: key, title: 'Session', state, branch });
  /** A session-made plan on its own branch, its one unit working. */
  async function planOn(branch: string) {
    const key = `acme/site/${branch}`;
    await send('PUT', `/api/plans/${encodeURIComponent(key)}`, { key, repo: 'acme/site', title: branch, stage: 'building', session_made: true });
    await putUnit(key, branch, 'working');
    return key;
  }
  const read = async (key: string) =>
    (await (await send('GET', `/api/plans/${encodeURIComponent(key)}`)).json()) as {
      plan: { landing?: { where: string; url?: string }; stage: string; state: string };
      units: { pulls: string[] }[];
    };
  const pr = (branch: string, base: string, extra: object = {}) => ({
    html_url: `https://github.com/acme/site/pull/${++n}`,
    merged: true,
    head: { ref: branch, sha: `sha-${branch}`, repo: { full_name: 'acme/site' } },
    base: { ref: base },
    ...extra,
  });

  it('lands a plan merged to preview on main, and finishes it, when preview is promoted to main', async () => {
    const key = await planOn('promo-a');
    await postHook('pull_request', { action: 'closed', pull_request: pr('promo-a', 'preview') });
    await putUnit(key, 'promo-a', 'done');
    expect((await read(key)).plan).toMatchObject({ landing: { where: 'preview' }, stage: 'building', state: 'quiet' });
    await postHook('pull_request', { action: 'closed', pull_request: pr('preview', 'main') });
    expect((await read(key)).plan).toMatchObject({ landing: { where: 'main' }, stage: 'done' });
  });

  it('takes a plan back to its branch when its PR closes unmerged', async () => {
    const key = await planOn('closed-b');
    const opened = pr('closed-b', 'main', { merged: false });
    await postHook('pull_request', { action: 'opened', pull_request: opened });
    expect((await read(key)).plan.landing?.where).toBe('pr');
    await postHook('pull_request', { action: 'closed', pull_request: opened });
    expect((await read(key)).plan.landing?.where).toBe('branch');
  });

  it("ignores a fork's PR whose branch shares a name with ours", async () => {
    const key = await planOn('fork-c');
    const res = await postHook('pull_request', {
      action: 'opened',
      pull_request: pr('fork-c', 'main', { merged: false, head: { ref: 'fork-c', sha: 'x', repo: { full_name: 'stranger/site' } } }),
    });
    expect(await res.json()).toEqual({ ok: true, updated: [] });
    expect((await read(key)).plan.landing).toBeUndefined();
  });

  it("attaches a PR only to the unit on the PR's branch", async () => {
    const key = await planOn('units-d');
    await send('PUT', `/api/units/${encodeURIComponent(`${key}/other`)}`, {
      key: `${key}/other`,
      plan: key,
      title: 'Other',
      state: 'done',
      branch: 'elsewhere',
    });
    const opened = pr('units-d', 'main', { merged: false });
    await postHook('pull_request', { action: 'opened', pull_request: opened });
    expect((await read(key)).units.map((u) => u.pulls)).toEqual([[opened.html_url], []]);
    // Matched by its PR link, a plan with no unit on the branch gets no pull on an unrelated unit.
    const stray = await planOn('units-e');
    await send('POST', `/api/plans/${encodeURIComponent(stray)}/landing`, { where: 'pr', pr: 'https://github.com/acme/site/pull/999' });
    await postHook('pull_request', {
      action: 'synchronize',
      pull_request: { ...pr('renamed', 'main', { merged: false }), html_url: 'https://github.com/acme/site/pull/999' },
    });
    expect((await read(stray)).units.map((u) => u.pulls)).toEqual([[]]);
  });

  it('keeps a deployment link only when it is http or https', async () => {
    const key = await planOn('deploy-f');
    await postHook('deployment_status', {
      deployment: { ref: 'deploy-f', sha: 's', environment: 'Preview' },
      deployment_status: { state: 'success', environment_url: 'javascript:alert(1)', target_url: 'https://deploy-f.acme.pages.dev' },
    });
    expect((await read(key)).plan.landing).toMatchObject({ where: 'preview', url: 'https://deploy-f.acme.pages.dev' });
    await postHook('deployment_status', {
      deployment: { ref: 'deploy-f', sha: 's', environment: 'Preview' },
      deployment_status: { state: 'success', environment_url: 'javascript:alert(2)' },
    });
    expect((await read(key)).plan.landing?.url).toBe('https://deploy-f.acme.pages.dev');
  });
});
