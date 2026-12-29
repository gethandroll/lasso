import { sessionPlanKey, webUrl, type Landing } from '../../shared/records';
import { View } from '../../shared/views';
import { json, refuse, type Routes } from '../ctx';

const hexToBytes = (hex: string): Uint8Array | null => {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/** Verifies GitHub's `X-Hub-Signature-256: sha256=<hex>` HMAC-SHA256 signature in constant time. */
export async function verifyGithubSignature(body: string, signatureHeader: string | null, secret: string): Promise<boolean> {
  if (!signatureHeader?.startsWith('sha256=')) return false;
  const sigBytes = hexToBytes(signatureHeader.slice(7));
  if (!sigBytes) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, sigBytes, enc.encode(body));
}

type GithubPayload = {
  action?: string;
  ref?: string;
  repository?: { full_name?: string; default_branch?: string };
  pull_request?: {
    html_url?: string;
    merged?: boolean;
    head?: { ref?: string; sha?: string; repo?: { full_name?: string } | null };
    base?: { ref?: string };
  };
  deployment?: { ref?: string; sha?: string; environment?: string };
  deployment_status?: { state?: string; environment?: string; environment_url?: string; target_url?: string };
  head_commit?: { id?: string };
};

/**
 * `POST /api/hooks/github`: translates GitHub PR, deployment_status, and push events into
 * automatic `plan.landing` updates (`pr`, `preview`, `main`) and unit PR links.
 * Signature verification runs in `src/worker/index.ts` before forwarding here.
 */
export const githubRoutes: Routes = async (request, ctx) => {
  const url = new URL(request.url);
  if (request.method !== 'POST' || url.pathname !== '/api/hooks/github') return null;
  let payload: GithubPayload;
  try {
    payload = (await request.json()) as GithubPayload;
  } catch {
    return refuse(400, 'the body is not JSON');
  }
  const event = request.headers.get('x-github-event') ?? '';
  const repo = payload.repository?.full_name;
  if (!repo) return json({ ok: true, updated: [] });

  const now = ctx.now();
  const defaultBranch = payload.repository?.default_branch ?? 'main';
  const allPlans = ctx.store.plans(View.parse({ group: 'none', filters: { repo: [repo] } }), now).groups.flatMap((g) => g.plans);
  const updated: string[] = [];

  const findByRefOrSha = (branch?: string, sha?: string, prUrl?: string): string[] => {
    const hits = new Set<string>();
    if (branch) {
      const direct = sessionPlanKey(repo, branch);
      if (ctx.store.plan(direct, now)) hits.add(direct);
    }
    for (const plan of allPlans) {
      if (sha && plan.landing?.commit === sha) hits.add(plan.key);
      if (prUrl && plan.landing?.pr === prUrl) hits.add(plan.key);
      const detail = ctx.store.plan(plan.key, now);
      if (!detail) continue;
      if (branch && detail.units.some((u) => u.branch === branch)) hits.add(plan.key);
      if (prUrl && detail.units.some((u) => u.pulls.includes(prUrl))) hits.add(plan.key);
    }
    return [...hits];
  };

  const isMain = (branch?: string) => branch !== undefined && (branch === defaultBranch || branch === 'main' || branch === 'master');
  const land = (planKey: string, landing: Landing, pr?: string) => {
    ctx.store.recordLanding(planKey, landing, now, pr);
    updated.push(planKey);
  };

  if (event === 'pull_request' && payload.pull_request) {
    const pr = payload.pull_request;
    const headRef = pr.head?.ref;
    const baseRef = pr.base?.ref;
    const sha = pr.head?.sha;
    const prUrl = pr.html_url;
    // A fork's branch can share a name with one of ours: only a PR from this repo's own branches is ours.
    if (pr.head?.repo?.full_name !== repo) return json({ ok: true, updated: [] });
    const merged = payload.action === 'closed' && pr.merged === true;
    if (merged && headRef === 'preview' && isMain(baseRef)) {
      // Promoting preview to main lands everything that was waiting on preview.
      for (const plan of allPlans) if (plan.landing?.where === 'preview') land(plan.key, { where: 'main', at: now });
    } else if (payload.action === 'closed' && !merged) {
      // A PR closed unmerged takes its plans back to their branch.
      for (const planKey of findByRefOrSha(headRef, undefined, prUrl)) {
        const landing = ctx.store.plan(planKey, now)?.plan.landing;
        if (landing?.where === 'pr' && landing.pr === prUrl) land(planKey, { where: 'branch', at: now });
      }
    } else {
      const where: Landing['where'] | null = merged
        ? baseRef === 'preview'
          ? 'preview'
          : isMain(baseRef)
            ? 'main'
            : null
        : payload.action === 'opened' || payload.action === 'reopened' || payload.action === 'synchronize'
          ? 'pr'
          : null;
      if (where) {
        for (const planKey of findByRefOrSha(headRef, sha, prUrl)) {
          land(planKey, { where, pr: prUrl, commit: sha, at: now }, prUrl);
          const matchUnit = prUrl ? ctx.store.plan(planKey, now)?.units.find((u) => u.branch === headRef) : undefined;
          if (prUrl && matchUnit && !matchUnit.pulls.includes(prUrl)) {
            const { last_at: _last, ...rest } = matchUnit;
            ctx.store.putUnit({ ...rest, pulls: [...matchUnit.pulls, prUrl] }, now);
          }
        }
      }
    }
  } else if (event === 'deployment_status' && payload.deployment_status?.state === 'success') {
    const envName = (payload.deployment_status.environment ?? payload.deployment?.environment ?? '').toLowerCase();
    const deployUrl = [payload.deployment_status.environment_url, payload.deployment_status.target_url].find((link) => webUrl.safeParse(link).success);
    const isProd = envName.includes('prod') || envName === 'main';
    const where: Landing['where'] = isProd ? 'main' : 'preview';
    const ref = payload.deployment?.ref;
    const sha = payload.deployment?.sha;
    for (const planKey of findByRefOrSha(ref, sha)) land(planKey, { where, url: deployUrl, commit: sha, at: now });
  } else if (event === 'push' && payload.ref) {
    const branch = payload.ref.replace(/^refs\/heads\//, '');
    const where: Landing['where'] | null = branch === 'preview' ? 'preview' : isMain(branch) ? 'main' : null;
    const sha = payload.head_commit?.id;
    if (where && sha) {
      for (const planKey of findByRefOrSha(undefined, sha)) land(planKey, { where, commit: sha, at: now });
    }
  }

  if (updated.length > 0) ctx.announce();
  return json({ ok: true, updated });
};
