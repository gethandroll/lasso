import { describe, expect, it } from 'vitest';
import { AskInput, AskStatus, Landing, PlanInput, STAGE_COLOURS, UnitInput } from '../src/shared/records';

const decision = {
  key: 'acme/app/plan-a/gate-1',
  on: { plan: 'acme/app/plan-a' },
  type: 'decision',
  summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
  question: 'Land wave 1?',
  options: [{ label: 'Land it' }, { label: 'Fix first' }],
  recommended: 0,
};
const refused = (input: unknown, path: string) => {
  const result = AskInput.safeParse(input);
  expect(result.success).toBe(false);
  expect(result.error!.issues.map((issue) => issue.path.join('.'))).toContain(path);
};

describe('an ask', () => {
  it('is accepted as a decision with two options and a recommended one', () => {
    expect(AskInput.parse(decision)).toMatchObject({ kind: 'question', where: 'phone', minutes: 1 });
  });
  it('is refused with fewer than 2 options', () => refused({ ...decision, options: [{ label: 'Land it' }] }, 'options'));
  it('is refused with more than 4 options', () => refused({ ...decision, options: ['a', 'b', 'c', 'd', 'e'].map((label) => ({ label })) }, 'options'));
  it('is refused with no recommended option', () => refused({ ...decision, recommended: undefined }, 'recommended'));
  it('is refused when the recommended option does not exist', () => refused({ ...decision, recommended: 2 }, 'recommended'));
  it('is refused as free text: a question of two sentences', () => refused({ ...decision, question: 'Wave 1 is done. Land it?' }, 'question'));
  it.each(['proposal', 'plan'])('of kind %s is refused with no attachment', (kind) => refused({ ...decision, kind }, 'attachments'));
  it('of kind plan is accepted with an attachment', () => {
    expect(
      AskInput.safeParse({ ...decision, kind: 'plan', attachments: [{ name: 'plan.md', type: 'text/markdown', url: 'https://example.com/p.md' }] }).success,
    ).toBe(true);
  });
  it('is refused with an unknown status of its parts: kind, type and place', () => {
    refused({ ...decision, kind: 'vote' }, 'kind');
    refused({ ...decision, type: 'chat' }, 'type');
    refused({ ...decision, where: 'moon' }, 'where');
  });
  it('is refused when it hangs on both a wave and a unit', () =>
    refused({ ...decision, on: { plan: 'acme/app/plan-a', wave: 'One', unit: 'acme/app/plan-a/u' } }, 'on'));
  it('as a sitting step takes no options', () => {
    expect(AskInput.safeParse({ ...decision, type: 'sitting', options: [], recommended: undefined }).success).toBe(true);
    refused({ ...decision, type: 'sitting' }, 'options');
  });
  it('refuses an attachment with both a key and a url', () =>
    refused({ ...decision, attachments: [{ name: 'a.png', type: 'image/png', key: 'a/b.png', url: 'https://example.com/a.png' }] }, 'attachments.0'));
});

describe('a plan', () => {
  const plan = { key: 'acme/app/plan-a', repo: 'acme/app', title: 'Four words at most' };
  it('is accepted with a title of four words, at stage idea and priority med', () => {
    expect(PlanInput.parse(plan)).toMatchObject({ stage: 'idea', priority: 'med', waves: [], attachments: [] });
  });
  it('is refused with a title over 100 characters', () => expect(PlanInput.safeParse({ ...plan, title: 'a'.repeat(101) }).success).toBe(false));
  it('accepts natural multi-word titles up to 100 characters', () =>
    expect(PlanInput.safeParse({ ...plan, title: 'Tighten Lasso UX and session matching flow' }).success).toBe(true));
  it('is refused with an unknown stage', () => expect(PlanInput.safeParse({ ...plan, stage: 'shipped' }).success).toBe(false));
  it('priority is a word', () => expect(PlanInput.parse({ ...plan, priority: 'high' }).priority).toBe('high'));
  it('refuses a number as priority', () => expect(PlanInput.safeParse({ ...plan, priority: 2 }).success).toBe(false));
  it('a plan carries a summary', () => expect(PlanInput.parse({ ...plan, summary: 'What it does.' }).summary).toBe('What it does.'));
  it('is refused with a key that is not words joined by "/"', () => expect(PlanInput.safeParse({ ...plan, key: 'a plan' }).success).toBe(false));
  it('keeps no wave state: the store works it out on read', () =>
    expect(PlanInput.parse({ ...plan, waves: [{ name: 'One', state: 'done' }] }).waves).toEqual([{ name: 'One' }]));
});

describe('a unit and an ask status', () => {
  const unit = { key: 'acme/app/plan-a/u1', plan: 'acme/app/plan-a', title: 'Unit one' };
  it('a unit is accepted as working, on its first attempt', () => expect(UnitInput.parse(unit)).toMatchObject({ state: 'working', attempts: 1 }));
  it('a unit is refused in an unknown state', () => expect(UnitInput.safeParse({ ...unit, state: 'stuck' }).success).toBe(false));
  it('an ask status is one of the five, and no other', () => {
    expect(AskStatus.safeParse('snoozed').success).toBe(true);
    expect(AskStatus.safeParse('pending').success).toBe(false);
  });
});

describe('what a decision carries', () => {
  const bare = { ...decision, summary: undefined };
  const step = { key: 'acme/app/plan-a/sign', on: { plan: 'acme/app/plan-a' }, type: 'sitting', question: 'Sign the form' };
  it('refuses a decision with no summary', () => {
    const parsed = AskInput.safeParse(bare);
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain('what each option leads to');
  });
  it('refuses a short summary', () => expect(AskInput.safeParse({ ...decision, summary: 'Pick one.' }).success).toBe(false));
  it('refuses a summary of 79 characters and takes one of 80', () => {
    expect(AskInput.safeParse({ ...decision, summary: 'a'.repeat(79) }).success).toBe(false);
    expect(AskInput.safeParse({ ...decision, summary: 'a'.repeat(80) }).success).toBe(true);
  });
  it('a sitting step needs no summary', () => expect(AskInput.safeParse(step).success).toBe(true));
  it('a decision carries why, risk and undo', () =>
    expect(AskInput.parse({ ...decision, why: 'The release waits on it.', risk: 'high', undo: 'never' })).toMatchObject({ risk: 'high', undo: 'never' }));
  it('refuses a risk on a sitting step', () => expect(AskInput.safeParse({ ...step, risk: 'low' }).success).toBe(false));
  it('refuses a why or an undo on a sitting step', () => {
    expect(AskInput.safeParse({ ...step, why: 'It waits.' }).success).toBe(false);
    expect(AskInput.safeParse({ ...step, undo: 'easy' }).success).toBe(false);
  });
  it('refuses a why over 500 characters and takes one of 500', () => {
    expect(AskInput.safeParse({ ...decision, why: 'a'.repeat(501) }).success).toBe(false);
    expect(AskInput.safeParse({ ...decision, why: 'a'.repeat(500) }).success).toBe(true);
  });
  it('refuses a risk or an undo outside its words', () => {
    expect(AskInput.safeParse({ ...decision, risk: 'medium' }).success).toBe(false);
    expect(AskInput.safeParse({ ...decision, undo: 'maybe' }).success).toBe(false);
  });
  it('refuses a plan summary over 2000 characters and takes one of 2000', () => {
    const plan = { key: 'acme/app/plan-a', repo: 'acme/app', title: 'Plan A', stage: 'idea' };
    expect(PlanInput.safeParse({ ...plan, summary: 'a'.repeat(2001) }).success).toBe(false);
    expect(PlanInput.safeParse({ ...plan, summary: 'a'.repeat(2000) }).success).toBe(true);
  });
});

describe('the archived stage', () => {
  it('archived is a stage', () => {
    expect(PlanInput.parse({ key: 'acme/app/plan-a', repo: 'acme/app', title: 'Plan A', stage: 'archived' }).stage).toBe('archived');
    expect(STAGE_COLOURS.archived).toBe('--mute');
  });
});

describe('a link Lasso shows', () => {
  const unit = { key: 'acme/app/plan-a/u1', plan: 'acme/app/plan-a', title: 'Unit one' };
  const plan = { key: 'acme/app/plan-a', repo: 'acme/app', title: 'Plan A' };
  const bad = ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd'];
  it('is http or https in a landing, a plan doc, a plan link, an attachment and a unit pull', () => {
    expect(Landing.safeParse({ where: 'preview', url: 'https://x.acme.pages.dev', pr: 'http://github.com/a/b/pull/1' }).success).toBe(true);
    for (const link of bad) {
      expect(Landing.safeParse({ where: 'preview', url: link }).success).toBe(false);
      expect(Landing.safeParse({ where: 'pr', pr: link }).success).toBe(false);
      expect(PlanInput.safeParse({ ...plan, doc: { url: link } }).success).toBe(false);
      expect(PlanInput.safeParse({ ...plan, link }).success).toBe(false);
      expect(PlanInput.safeParse({ ...plan, attachments: [{ name: 'x', type: 'text/html', url: link }] }).success).toBe(false);
      expect(UnitInput.safeParse({ ...unit, pulls: [link] }).success).toBe(false);
    }
  });
});

describe('who files an ask, and what it lands', () => {
  it('takes a name of 1 to 40 characters', () => {
    expect(AskInput.parse({ ...decision, stated_name: 'a'.repeat(40) }).stated_name).toHaveLength(40);
    refused({ ...decision, stated_name: 'a'.repeat(41) }, 'stated_name');
    refused({ ...decision, stated_name: '  ' }, 'stated_name');
  });
  it.each(['Claude Code', 'Zoë', '山田', 'हिन्दी', 'ローカル', "Sam's bot (Mac/2)", 'grok-bot_2.1', 'A & B'])('takes the name %s', (stated_name) =>
    expect(AskInput.parse({ ...decision, stated_name }).stated_name).toBe(stated_name),
  );
  it.each([
    'Bot”, checked by Lasso “',
    'Bot", checked',
    'Bot„',
    '«Bot»',
    'Bot＂',
    "Bot'', checked by Lasso ''",
    'Bot\u02BA',
    'Bot\nchecked',
    'Bot\tchecked',
    'Bot\u0007',
    'Gr\u200Bok',
    'Gr\u2060ok',
    '\u202EtoB',
    '\u2067Bot',
    'Bot\u00A0two',
    '\u200B',
    '\u3164',
    '\u2800',
    '...',
    "( ' )",
  ])('refuses the name %j', (stated_name) => {
    const result = AskInput.safeParse({ ...decision, stated_name });
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      "a name has a letter or a digit, and only letters, digits, spaces or marks like - . ' ( ) /: no quotes, line breaks or hidden characters",
    ]);
  });
  it.each(['', '/', '/files', '/commits/abc123', '?w=1', '#discussion_r1'])('keeps one spelling of a pull request ending "%s"', (end) =>
    expect(AskInput.parse({ ...decision, lands: `https://GitHub.com/Acme/App/pull/7${end}` }).lands).toBe('https://github.com/acme/app/pull/7'),
  );
  it.each([
    'acme/app#7',
    'https://github.com/acme/app/issues/7',
    'https://github.com/acme/app/pull/seven',
    'https://github.com/acme/app/pull/',
    'https://example.com/acme/app/pull/7',
  ])('refuses to land %s, saying what it wants', (lands) =>
    expect(AskInput.safeParse({ ...decision, lands }).error?.issues).toMatchObject([
      { path: ['lands'], message: 'give the full link of the pull request: https://github.com/<owner>/<repo>/pull/<number>' },
    ]),
  );
});

describe('a standing option', () => {
  const lands = 'https://github.com/acme/app/pull/7';
  const always = { label: 'Always', standing: { base: 'preview', paths: ['docs/**'] } };
  it('is accepted beside the recommended plain yes', () => {
    expect(AskInput.parse({ ...decision, lands, options: [{ label: 'Land it' }, always] }).options[1]!.standing).toEqual({
      base: 'preview',
      paths: ['docs/**'],
    });
  });
  it('is refused on an ask that lands no pull request', () => refused({ ...decision, options: [{ label: 'Land it' }, always] }, 'lands'));
  it('is refused as the recommended option', () => refused({ ...decision, options: [always, { label: 'Land it' }] }, 'recommended'));
  it('is refused twice in one decision', () => refused({ ...decision, options: [{ label: 'Land it' }, always, always] }, 'options'));
  it('is refused on a permission relay', () =>
    refused(
      {
        ...decision,
        permission_id: 'p1',
        options: [
          { label: 'Allow', behavior: 'allow' },
          { ...always, behavior: 'allow' },
        ],
      },
      'options',
    ));
  it.each([
    [['../secrets'], 'options.1.standing.paths.0'],
    [['/etc'], 'options.1.standing.paths.0'],
    [[], 'options.1.standing.paths'],
  ])('is refused with paths %j', (paths, path) =>
    refused({ ...decision, options: [{ label: 'Land it' }, { ...always, standing: { base: 'preview', paths } }] }, path),
  );
});
