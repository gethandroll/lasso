import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Ctx } from '../src/worker/ctx';
import { FakeFiles } from '../src/worker/fake-files';
import { FakeStore } from '../src/worker/fake-store';
import { mcp } from '../src/worker/mcp/server';
import skill from '../plugin/skills/coordinate/SKILL.md?raw';
import watch from '../plugin/skills/coordinate/references/watch.md?raw';

const NOW = '2026-01-01T00:00:00.000Z';
let store: FakeStore;
let files: FakeFiles;
let announce: Mock<() => void>;
let ctx: Ctx;

beforeEach(() => {
  store = new FakeStore();
  files = new FakeFiles();
  announce = vi.fn<() => void>();
  ctx = { caller: { kind: 'agent', name: 'agent.access' }, store, files, announce, env: {} as Env, now: () => NOW };
});

const send = (body: unknown, method = 'POST') =>
  mcp(new Request('https://lasso.test/mcp', { method, body: method === 'POST' ? JSON.stringify(body) : undefined }), ctx);
const rpc = async (method: string, params?: unknown) => {
  const response = await send({ jsonrpc: '2.0', id: 1, method, params });
  expect(response.status).toBe(200);
  return (await response.json()) as { id: number; result?: any; error?: { code: number; message: string } };
};
const callTool = async (name: string, args: unknown) => (await rpc('tools/call', { name, arguments: args })).result;

const plan = { key: 'lasso/mvp', repo: 'lasso', title: 'The MVP' };
const decision = {
  key: 'lasso/mvp/take-it',
  on: { plan: 'lasso/mvp' },
  type: 'decision',
  summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
  kind: 'question',
  question: 'Which way',
  options: [{ label: 'This way' }, { label: 'That way' }],
  recommended: 0,
};

describe('the protocol', () => {
  it('answers initialize with the client version when it is known', async () => {
    const { result } = await rpc('initialize', { protocolVersion: '2025-03-26' });
    expect(result).toMatchObject({ protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'lasso', version: '1' } });
    expect(result.instructions).toContain('never free text');
  });
  it('answers initialize with the newest version when it is not', async () => {
    expect((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion).toBe('2025-06-18');
    expect((await rpc('initialize', {})).result.protocolVersion).toBe('2025-06-18');
  });
  it('answers ping', async () => {
    expect((await rpc('ping')).result).toEqual({});
  });
  it('answers a notification 202 with no body', async () => {
    const response = await send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
  });
  it('refuses a batch', async () => {
    const response = await send([{ jsonrpc: '2.0', id: 1, method: 'ping' }]);
    expect((await response.json()) as { error: { code: number } }).toMatchObject({ error: { code: -32600 } });
  });
  it('refuses an unknown method', async () => {
    expect((await rpc('resources/list')).error?.code).toBe(-32601);
  });
  it('refuses what is not POST with 405', async () => {
    expect((await send(undefined, 'GET')).status).toBe(405);
  });
  it('refuses a body that is not JSON', async () => {
    const response = await mcp(new Request('https://lasso.test/mcp', { method: 'POST', body: 'not json' }), ctx);
    expect(((await response.json()) as { error: { code: number } }).error.code).toBe(-32700);
  });
  it('refuses an unknown tool as invalid params', async () => {
    expect((await rpc('tools/call', { name: 'answer_ask', arguments: {} })).error?.code).toBe(-32602);
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('brief', () => {
  it("answers the coordinator's state as plain text, narrowed to the repos named", async () => {
    store.putPlan({ ...plan, stage: 'building' }, NOW);
    store.putUnit({ key: 'lasso/mvp/coordinator', plan: 'lasso/mvp', title: 'Coordinator', state: 'idle', owes: 'land #9 after CI' }, NOW);
    const result = await callTool('brief', {});
    expect(result.structuredContent).toBeUndefined();
    expect(result.content).toEqual([
      {
        type: 'text',
        text: 'lasso\n  owes mvp/coordinator: land #9 after CI\n  plan building mvp · quiet · no now · The MVP · Coordinator idle\nPut `now` on the 1 marked: where each plan stands and what comes next, in plain words.',
      },
    ]);
    expect((await callTool('brief', { repos: ['other'] })).content[0].text).toBe('Nothing in motion.');
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('tools/list', () => {
  it('names exactly the eleven tools, each with an object schema and annotations', async () => {
    const { tools } = (await rpc('tools/list')).result;
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual([
      'put_plan',
      'put_unit',
      'file_ask',
      'close_ask',
      'list_plans',
      'brief',
      'get_plan',
      'list_asks',
      'list_dispatches',
      'close_dispatches',
      'list_rules',
      'put_file',
    ]);
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.description.length).toBeGreaterThan(40);
      expect(tool.annotations).toMatchObject({ openWorldHint: false });
      expect(Object.keys(tool.annotations).sort()).toEqual(['destructiveHint', 'idempotentHint', 'openWorldHint', 'readOnlyHint']);
    }
    expect(tools.find((tool: { name: string }) => tool.name === 'list_plans').annotations.readOnlyHint).toBe(true);
    expect(tools.find((tool: { name: string }) => tool.name === 'put_plan').annotations.readOnlyHint).toBe(false);
  });
});

describe('the tools', () => {
  it('put_plan, put_unit and file_ask write through the store and announce once each', async () => {
    const put = await callTool('put_plan', plan);
    expect(put.structuredContent).toMatchObject({ key: 'lasso/mvp', stage: 'idea', state: 'idle', captured: NOW });
    expect(JSON.parse(put.content[0].text)).toEqual(put.structuredContent);
    expect(announce).toHaveBeenCalledTimes(1);

    const unit = await callTool('put_unit', { key: 'lasso/mvp/m1', plan: 'lasso/mvp', title: 'The endpoint' });
    expect(unit.structuredContent).toMatchObject({ key: 'lasso/mvp/m1', state: 'working', last_at: NOW });
    expect(announce).toHaveBeenCalledTimes(2);

    const ask = await callTool('file_ask', decision);
    expect(ask.structuredContent).toMatchObject({ key: 'lasso/mvp/take-it', status: 'open', asked: NOW });
    expect(announce).toHaveBeenCalledTimes(3);
    expect(store.plan('lasso/mvp', NOW)?.asks).toHaveLength(1);
  });

  it('put_plan moves the stage of a plan already there, and refuses to park it', async () => {
    store.putPlan(plan, NOW);
    const moved = await callTool('put_plan', { key: 'lasso/mvp', stage: 'building' });
    expect(moved.structuredContent).toMatchObject({ stage: 'building', title: 'The MVP' });
    expect(moved.structuredContent.events.at(-1)).toEqual({ at: NOW, kind: 'stage', text: 'Moved to building by an agent' });
    const parked = await callTool('put_plan', { key: 'lasso/mvp', stage: 'parked' });
    expect(parked.isError).toBe(true);
    expect(store.plan('lasso/mvp', NOW)!.plan.stage).toBe('building');
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('close_ask closes an open ask and announces', async () => {
    store.putPlan(plan, NOW);
    store.fileAsk(decision as never, NOW);
    const closed = await callTool('close_ask', { key: 'lasso/mvp/take-it', status: 'dropped', reason: 'moot' });
    expect(closed.structuredContent).toMatchObject({ status: 'dropped', reason: 'moot', closed: NOW });
    expect(announce).toHaveBeenCalledTimes(1);
    const again = await callTool('close_ask', { key: 'lasso/mvp/take-it', status: 'done', reason: 'twice' });
    expect(again.isError).toBe(true);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('close_ask closes an answered decision once it is carried out', async () => {
    store.putPlan(plan, NOW);
    store.fileAsk(decision as never, NOW);
    store.answerAsk('lasso/mvp/take-it', 0, NOW);
    const closed = await callTool('close_ask', { key: 'lasso/mvp/take-it', status: 'done', reason: 'Landed it.' });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent).toMatchObject({ status: 'done', answer: 0, reason: 'Landed it.' });
    expect(store.dispatches({ status: ['pending'] })).toEqual([]);
  });

  it('list_dispatches finds the pending ones and close_dispatches closes them in one call, refusing each it cannot', async () => {
    store.putPlan(plan, NOW);
    for (const name of ['one', 'two']) {
      store.fileAsk({ ...decision, key: `lasso/mvp/${name}` } as never, NOW);
      store.answerAsk(`lasso/mvp/${name}`, 0, NOW);
    }
    const listed = await callTool('list_dispatches', { status: ['pending'], plan: 'lasso/mvp' });
    const ids = listed.structuredContent.dispatches.map((d: { id: string }) => d.id);
    expect(ids).toHaveLength(2);
    expect(announce).not.toHaveBeenCalled();
    const result = await callTool('close_dispatches', { ids: [...ids, 'ans-none'], status: 'cancelled' });
    expect(result.structuredContent.closed).toEqual(ids.map((id: string) => ({ id, status: 'cancelled' })));
    expect(store.dispatches({ plan: 'lasso/mvp' })[0]).toMatchObject({ status: 'cancelled', done_at: NOW });
    expect(result.structuredContent.refused).toEqual([{ id: 'ans-none', reason: 'no dispatch ans-none' }]);
    expect(announce).toHaveBeenCalledTimes(1);
    const again = await callTool('close_dispatches', { ids: [ids[0]], status: 'done' });
    expect(again.structuredContent).toEqual({ closed: [], refused: [{ id: ids[0], reason: `dispatch ${ids[0]} is cancelled` }] });
  });

  it('close_ask never answers: a status of answered is refused', async () => {
    store.putPlan(plan, NOW);
    store.fileAsk(decision as never, NOW);
    const result = await callTool('close_ask', { key: 'lasso/mvp/take-it', status: 'answered', reason: 'x' });
    expect(result.isError).toBe(true);
    expect(store.asks({})[0]?.status).toBe('open');
  });

  it('list_plans, get_plan and list_asks read and never announce', async () => {
    store.putPlan(plan, NOW);
    store.fileAsk(decision as never, NOW);
    const plans = await callTool('list_plans', {});
    expect(plans.structuredContent.groups[0]).toMatchObject({ name: 'waits on you' });
    expect(plans.structuredContent.groups[0].plans[0]).toMatchObject({ key: 'lasso/mvp', asks_open: 1 });
    expect(plans.structuredContent.groups[0].plans[0]).not.toHaveProperty('events');
    const filtered = await callTool('list_plans', { view: { group: 'stage', filters: { stage: ['building'] } } });
    expect(filtered.structuredContent.groups).toEqual([]);

    const detail = await callTool('get_plan', { key: 'lasso/mvp' });
    expect(detail.structuredContent.plan.key).toBe('lasso/mvp');
    expect(detail.structuredContent.asks).toHaveLength(1);

    const asks = await callTool('list_asks', { status: ['open'], plan: 'lasso/mvp' });
    expect(asks.structuredContent.asks).toHaveLength(1);
    expect((await callTool('list_asks', { status: ['done'] })).structuredContent.asks).toEqual([]);
    expect(announce).not.toHaveBeenCalled();
  });

  it('list_asks keeps to the repos named, each ask once', async () => {
    await callTool('put_plan', { key: 'acme/app/one', repo: 'acme/app', title: 'One' });
    await callTool('put_plan', { key: 'acme/site/two', repo: 'acme/site', title: 'Two' });
    await callTool('put_plan', plan);
    for (const [key, on] of [
      ['acme/app/one/q', 'acme/app/one'],
      ['acme/site/two/q', 'acme/site/two'],
      ['lasso/mvp/q', 'lasso/mvp'],
    ])
      await callTool('file_ask', { ...decision, key, on: { plan: on } });
    const keys = async (args: object) => (await callTool('list_asks', args)).structuredContent.asks.map((ask: { key: string }) => ask.key);
    expect(await keys({ repos: ['acme/app'] })).toEqual(['acme/app/one/q']);
    expect(await keys({ repos: ['acme/app', 'site', 'acme/site'] })).toEqual(['acme/app/one/q', 'acme/site/two/q']);
    expect(await keys({})).toHaveLength(3);
  });
  it('a read refuses an argument it does not have, rather than answering as if it were not there', async () => {
    const result = await callTool('list_asks', { repo: 'acme/app' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('"repo"');
  });
  it('list_asks and get_plan name the option the owner chose, and list_asks takes closed_since', async () => {
    store.putPlan(plan, NOW);
    store.fileAsk(decision as never, NOW);
    store.answerAsk('lasso/mvp/take-it', 1, NOW);
    const asks = await callTool('list_asks', { status: ['answered'], closed_since: NOW });
    const label = decision.options[1]!.label;
    expect(asks.structuredContent.asks).toMatchObject([{ answer: 1, answer_label: label }]);
    expect((await callTool('list_asks', { closed_since: '2026-01-02T00:00:00.000Z' })).structuredContent.asks).toEqual([]);
    const detail = await callTool('get_plan', { key: 'lasso/mvp' });
    expect(detail.structuredContent.recent_answers).toMatchObject([{ answer_label: label }]);
  });

  it('list_plans takes a repo by its bare name and says how filters are shaped', async () => {
    store.putPlan({ key: 'acme/lasso/mvp', repo: 'acme/lasso', title: 'The MVP' }, NOW);
    const filtered = await callTool('list_plans', { view: { group: 'none', filters: { repo: ['lasso'], stage: ['idea'] } } });
    expect(filtered.structuredContent.groups[0].plans).toMatchObject([{ key: 'acme/lasso/mvp' }]);
    const { tools } = (await rpc('tools/list')).result;
    expect(tools.find((tool: { name: string }) => tool.name === 'list_plans').description).toContain('"repo": ["acme/app"]');
  });

  it('names the owner’s projects, and no one else’s', async () => {
    const { tools } = (await rpc('tools/list')).result;
    const about = (name: string) => tools.find((tool: { name: string }) => tool.name === name).description;
    expect(about('put_plan')).toContain('project is "Kite", "Marketing", "Operations", or "Dev"; leave it out');
    expect(about('list_plans')).toContain('project takes "Kite", "Marketing", "Operations", "Dev", or "No project"');
  });

  it('takes whoever calls it for an agent, a person signed in through a connector too', async () => {
    ctx = { ...ctx, caller: { kind: 'person', email: 'me@example.com' } };
    store.putPlan({ key: 'acme/app/a', repo: 'acme/app', title: 'A' }, NOW);
    const { structuredContent: ask } = await callTool('file_ask', { ...decision, key: 'acme/app/a/q', on: { plan: 'acme/app/a' } });
    expect(ask.filed_by).toBe('agent');
    await callTool('put_plan', { key: 'acme/app/a', stage: 'planned' });
    expect(store.plan('acme/app/a', NOW)!.plan.events.at(-1)!.text).toBe('Moved to planned by an agent');
  });

  it('put_file keeps the file and answers the attachment', async () => {
    const result = await callTool('put_file', { key: 'lasso/mvp/note.md', type: 'text/markdown', name: 'Note', base64: btoa('# hi') });
    expect(result.structuredContent).toEqual({ name: 'Note', type: 'text/markdown', key: 'lasso/mvp/note.md' });
    const kept = await files.get('lasso/mvp/note.md');
    expect(new TextDecoder().decode(kept?.bytes as ArrayBuffer)).toBe('# hi');
    expect(announce).toHaveBeenCalledTimes(1);
  });
});

describe('a call that is refused is a tool error', () => {
  it('names the field of an ask with one option', async () => {
    store.putPlan(plan, NOW);
    const result = await callTool('file_ask', { ...decision, options: [{ label: 'Only one' }] });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('options');
    expect(result.structuredContent).toBeUndefined();
    expect(announce).not.toHaveBeenCalled();
  });
  it('names a missing field', async () => {
    const result = await callTool('put_plan', { key: 'lasso/mvp' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('title');
  });
  it('refuses an ask on a plan that does not exist', async () => {
    const result = await callTool('file_ask', decision);
    expect(result).toMatchObject({ isError: true });
    expect(result.content[0].text).toContain('lasso/mvp');
    expect(announce).not.toHaveBeenCalled();
  });
  it('refuses get_plan for an unknown key', async () => {
    const result = await callTool('get_plan', { key: 'lasso/nothing' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('lasso/nothing');
    expect(announce).not.toHaveBeenCalled();
  });
  it('refuses put_file of a type not kept', async () => {
    const result = await callTool('put_file', { key: 'lasso/mvp/a.exe', type: 'application/x-msdownload', base64: btoa('x') });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('not kept');
    expect(announce).not.toHaveBeenCalled();
  });
  it('refuses put_file of base64 that is not', async () => {
    const result = await callTool('put_file', { key: 'lasso/mvp/a.md', type: 'text/markdown', base64: '***' });
    expect(result.isError).toBe(true);
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('what the tools tell an agent', () => {
  const described = async (name: string) =>
    ((await rpc('tools/list')).result.tools as { name: string; description: string }[]).find((tool) => tool.name === name)!.description;
  it('file_ask says what shape on takes when it is sent as a string or left out', async () => {
    await callTool('put_plan', plan);
    for (const on of ['lasso/mvp', undefined]) {
      const result = await callTool('file_ask', { ...decision, on });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('on: an object naming what the ask hangs on: {"plan": "<plan key>"}, with "wave" or "unit" beside it if narrower');
    }
  });
  it('file_ask says what a summary holds and asks for the scores', async () => {
    const text = await described('file_ask');
    expect(text).toContain('what each option leads to');
    for (const word of [
      '`why`',
      '`risk`',
      '`undo`',
      'at most 500 characters',
      'one that carries `why`, `risk` or `undo` is refused',
      'at least 80 characters',
      'Every decision should also carry',
      'low, med or high',
      'easy:',
      'hard:',
      'never:',
    ])
      expect(text).toContain(word);
  });
  it('put_plan asks for a summary', async () => {
    const text = await described('put_plan');
    expect(text).toContain('summary');
    expect(text).toContain('high, med or low');
    expect(text).toContain('at most 2000 characters');
    expect(text).toContain('med when left out');
    expect(text).toContain('a number is refused');
  });
  it('put_plan says an edit merges and null clears', async () => {
    const text = await described('put_plan');
    expect(text).toContain('An edit merges');
    expect(text).toContain('sent as null is cleared');
  });
  it('put_plan edits with only the fields that change', async () => {
    await callTool('put_plan', { key: 'lasso/mvp', repo: 'lasso', title: 'MVP', summary: 'What it does.', priority: 'high' });
    const edited = await callTool('put_plan', { key: 'lasso/mvp', title: 'MVP two' });
    expect(edited.structuredContent).toMatchObject({ title: 'MVP two', summary: 'What it does.', priority: 'high' });
  });
});

describe('who filed an ask', () => {
  it('list_asks and get_plan answer that an agent filed it beside the name it states, and never the token it used', async () => {
    await callTool('put_plan', plan);
    await callTool('file_ask', { ...decision, stated_name: ' Grok Bot ' });
    const filed = { stated_name: 'Grok Bot', filed_by: 'agent' };
    for (const answer of [await callTool('list_asks', {}), await callTool('get_plan', { key: plan.key })]) {
      expect(answer.structuredContent.asks).toMatchObject([filed]);
      expect(answer.content[0].text).not.toContain('agent.access');
    }
  });
  it('a filer cannot write what Lasso knows of it, and an ask with no name has none', async () => {
    await callTool('put_plan', plan);
    const { structuredContent: ask } = await callTool('file_ask', { ...decision, filed_by: 'person' });
    expect(ask.filed_by).toBe('agent');
    expect(ask).not.toHaveProperty('stated_name');
  });
});

describe('a land ask', () => {
  it('is refused, naming the first, when another already lands the pull request', async () => {
    await callTool('put_plan', plan);
    await callTool('file_ask', { ...decision, lands: 'https://github.com/acme/app/pull/7' });
    announce.mockClear();
    const second = await callTool('file_ask', { ...decision, key: 'lasso/mvp/land-7', lands: 'https://github.com/Acme/App/pull/7/files' });
    expect(second.isError).toBe(true);
    expect(second.content[0].text).toBe(
      'ask lasso/mvp/take-it (open) already asks to land https://github.com/acme/app/pull/7: read that ask, and file under its key to change it',
    );
    expect(announce).not.toHaveBeenCalled();
    expect(store.asks({})).toHaveLength(1);
  });
});

describe('standing rules', () => {
  it('list_rules answers the rules a standing option set, only for that repo', async () => {
    await callTool('put_plan', plan);
    await callTool('file_ask', {
      ...decision,
      lands: 'https://github.com/acme/app/pull/7',
      options: [{ label: 'Land it' }, { label: 'Anything, really', standing: { base: 'preview', paths: ['docs/**'] } }],
    });
    store.answerAsk(decision.key, 1, NOW);
    const { rules } = (await callTool('list_rules', { repo: 'lasso' })).structuredContent;
    expect(rules).toMatchObject([{ repo: 'lasso', kind: 'merge', base: 'preview', paths: ['docs/**'], ask: decision.key }]);
    expect(rules[0].words).toBe('Always for lasso: merge a pull request into `preview` when every changed file matches `docs/**`, once CI is green.');
    expect((await callTool('list_rules', { repo: 'other' })).structuredContent.rules).toEqual([]);
  });
  it('file_ask refuses a standing option as the recommended one', async () => {
    await callTool('put_plan', plan);
    const result = await callTool('file_ask', { ...decision, options: [{ label: 'Always', standing: { base: 'preview', paths: ['**'] } }, { label: 'No' }] });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('never the recommended option');
  });
});

describe("the coordinator's cloud watch (plugin/skills/coordinate/references/watch.md)", () => {
  /** What one check finds: the calls as the prompt writes them, and what it calls new. */
  const check = async (mark: string) => {
    const args = (tool: string) =>
      JSON.parse(new RegExp(`Call ${tool} with (\\{.*?\\})\\.`).exec(watch)![1]!.replace('<owner/repo>', 'lasso').replace('<A>', mark)) as object;
    const { asks } = JSON.parse((await callTool('list_asks', args('list_asks'))).content[0].text);
    const { dispatches } = JSON.parse((await callTool('list_dispatches', args('list_dispatches'))).content[0].text);
    return [
      ...asks.filter((ask: any) => ask.closed > mark && (ask.status === 'answered' || (ask.status === 'done' && !ask.reason))).map((ask: any) => ask.key),
      ...dispatches.filter((each: any) => each.created_at > mark && ['kickoff', 'nudge'].includes(each.kind) && !each.by).map((each: any) => each.kind),
    ];
  };
  const at = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();
  const step = { key: 'lasso/mvp/step', on: { plan: 'lasso/mvp' }, type: 'sitting' as const, question: 'Set the key.', where: 'desk' as const };

  it('finds an answer once, also when its plan finished before the check', async () => {
    store.putPlan(plan, at(0));
    store.fileAsk(decision as never, at(0));
    expect(await check(at(0))).toEqual([]);
    store.answerAsk(decision.key, 0, at(1));
    store.putPlan({ ...plan, stage: 'done' }, at(2));
    store.settle(at(2));
    expect(await check(at(0))).toEqual([decision.key]);
    expect(await check(at(1))).toEqual([]);
  });
  it('finds a step the owner marked done, and not one an agent closed', async () => {
    store.putPlan(plan, at(0));
    store.fileAsk(step, at(0));
    store.fileAsk({ ...step, key: 'lasso/mvp/other' }, at(0));
    store.setAskStatus(step.key, 'done', at(1));
    store.closeAsk('lasso/mvp/other', 'done', 'It happened', at(1));
    expect(await check(at(0))).toEqual([step.key]);
  });
  it("finds a kickoff and the owner's nudge, and not Lasso's own", async () => {
    store.putPlan({ ...plan, stage: 'building' }, at(0));
    store.settle(at(60 * 49));
    expect(store.dispatches({ status: ['pending'] })).toMatchObject([{ kind: 'nudge', by: 'lasso' }]);
    expect(await check(at(0))).toEqual([]);
    store.kickoffPlan(plan.key, 'building', at(60 * 49.2));
    expect(await check(at(0))).toEqual(['kickoff']);
    store.nudgePlan(plan.key, at(60 * 50));
    expect(await check(at(60 * 49.5))).toEqual(['nudge']);
  });
});

describe("the coordinator's read of open answers (plugin/skills/coordinate/SKILL.md, Passing answers on)", () => {
  const section = skill.slice(skill.indexOf('## Passing answers on'), skill.indexOf('### Approval belongs'));
  /** The asks its calls, as the text writes them, show as open. */
  const open = async () => {
    const found: string[] = [];
    for (const [, tool, args] of section.matchAll(/`(list_\w+)\(\{status: (\[.*?\])\}\)`/g)) {
      const answer = JSON.parse((await callTool(tool!, { status: JSON.parse(args!) })).content[0].text);
      found.push(...(answer.asks ?? []).map((ask: any) => ask.key));
      found.push(...(answer.dispatches ?? []).filter((each: any) => each.status !== 'cancelled' || each.lost).map((each: any) => each.ask ?? each.summary));
    }
    return [...new Set(found)];
  };
  const at = (hours: number) => new Date(Date.parse(NOW) + hours * 3_600_000).toISOString();
  const session = { key: 'lasso/mvp/session', plan: 'lasso/mvp', title: 'A session', session: 's1' };
  const taken = () => {
    store.putPlan({ ...plan, stage: 'building' }, at(0));
    store.putUnit({ ...session, state: 'working' }, at(0));
    store.fileAsk(decision as never, at(0));
    store.answerAsk(decision.key, 0, at(1));
    store.claimDispatch(store.dispatches({ status: ['pending'] })[0]!.id, 's1', at(2));
  };
  const hidden = () => expect(store.dispatches({ status: ['pending', 'claimed', 'cancelled'] })).toEqual([]);

  it('has one whose session took it and ended, until the ask is closed', async () => {
    taken();
    store.putUnit({ ...session, state: 'done' }, at(3));
    store.settle(at(3));
    hidden();
    expect(await open()).toEqual([decision.key]);
    store.closeAsk(decision.key, 'done', 'Carried out', at(4));
    expect(await open()).toEqual([]);
  });
  it('has one whose session took it and fell silent for a day', async () => {
    taken();
    store.settle(at(27));
    hidden();
    expect(await open()).toEqual([decision.key]);
  });
  it('has one nobody took, and closing the ask closes its dispatch', async () => {
    store.putPlan({ ...plan, stage: 'building' }, at(0));
    store.fileAsk(decision as never, at(0));
    store.answerAsk(decision.key, 0, at(1));
    expect(await open()).toEqual([decision.key]);
    store.closeAsk(decision.key, 'done', 'Carried out', at(2));
    expect(await open()).toEqual([]);
  });
  it.each(['kickoff', 'nudge'])("has the owner's %s whose session took it and ended or fell silent, until it is closed", async (kind) => {
    const note = 'Use the old file name';
    for (const ends of [true, false]) {
      store = new FakeStore();
      ctx = { ...ctx, store };
      store.putPlan({ ...plan, stage: 'building' }, at(0));
      store.putUnit({ ...session, state: 'working' }, at(0));
      const { dispatch } = kind === 'kickoff' ? store.kickoffPlan(plan.key, 'building', at(1), note) : store.nudgePlan(plan.key, at(1), note);
      store.claimDispatch(dispatch.id, 's1', at(2));
      if (ends) store.putUnit({ ...session, state: 'done' }, at(3));
      store.settle(at(27));
      expect(await open()).toEqual([expect.stringContaining(note)]);
      await callTool('close_dispatches', { ids: [dispatch.id], status: 'done' });
      expect(await open()).toEqual([]);
    }
  });
});
