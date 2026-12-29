// Holds what is published to naming no one: anybody can read it, and the plugin is installed by people who are not its author.
// What is a person's own is in their settings (plugin/scripts/lasso_settings.py, the lab's settings.env), and examples use a
// made-up repository, acme/….
//
// The rules here find what names somebody by its form. A name has none, and a list of names in this file would itself name
// them, so the words that must not appear are in private/words: one a line, found in any case. A copy without that file is
// held to the rules alone.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The owner's own, which scripts/publish.mjs never publishes.
const NEVER_PUBLISHED = /^(private|\.claude)\//;
// Other people's packages, whose names and hashes are theirs.
const NOT_OURS = /(^|\/)pnpm-lock\.yaml$/;
// The rules and what they refuse: held to the private words alone.
const RULES_THEMSELVES = /^scripts\/check-names(\.test)?\.mjs$/;

// Who publishes this and holds its copyright, the address it is published at, and the readme's word on who makes it.
const OURS = new RegExp(
  '^Built by the makers of \\[\\w+\\]\\(https://[\\w.]+\\)\\. |"(name|owner)": "Coflounder"|"name": "@coflounder/lab"|^Copyright \\(c\\) \\d{4} Coflounder, LLC$|(?<![\\w-])gethandroll/lasso(\\.git)?(?![\\w-]|\\.\\w)',
  'g',
);
// The public sites a file may link to, besides hosts that are no one's (example.com, *.example, *.test, *.invalid, 127.0.0.1).
const SITES =
  'github.com api.github.com cli.github.com claude.ai code.claude.com docs.astral.sh git-scm.com nodejs.org pnpm.io developers.cloudflare.com dash.cloudflare.com developer.1password.com storage.googleapis.com www.w3.org'.split(
    ' ',
  );
// Asked by the lab's tests, and by its trials by hand.
const ASKED = ['registry.npmjs.org', 'api.anthropic.com', '1.1.1.1', '168.63.129.16'];
const SOURCES = ['arxiv.org', 'agent-sciences.org', 'cursor.com', 'frontier.replit.com', 'www.anthropic.com'];
const NO_ONES = /^(127\.0\.0\.1|localhost|(.+\.)?example(\.(com|org|net))?|.+\.(invalid|test)|(.+\.)?acme\.(pages\.dev|cloudflareaccess\.com))$/;
// An address of a network's own, which leads nowhere from outside it.
const PRIVATE_NETWORK = /^(0|10|127|0x7f|169\.254|172\.(1[6-9]|2\d|3[01])|192\.168|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.[\d.]+$/;

const RULES = [
  ['an account of the publisher', /coflounder/i],
  ['an email address', /[\w.+-]+@(?!example\.|github\.com\b)([\w-]+\.)+(?!(?:invalid|test|example|md)\b)[a-z]{2,}\b/i],
  ['the address of an account', /\b(?!(?:acme|example)\.)[\w-]+\.(workers\.dev|pages\.dev|cloudflareaccess\.com)/i],
  ['an account id', /\b(?!(?:0123456789abcdef){2}\b)[0-9a-f]{32}\b/],
  // The same form is a file's checksum, which says so on its line.
  ['the audience of an Access app', /^(?!.*sum\b).*\b([0-9a-f]{64})\b/i],
  // Made-up ones, as a test's, repeat or count.
  ['the id of a resource', /\b(?!abcdef12-3456-)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
  ['a push key', /\bB[\w-]{86}\b/],
  ['a 1Password item', /op:\/\/(?!vault\/)\w/],
  ["a home folder's path", /(?<![\w.~])\/(Users|home)\/(?!(?:someone|you)\b)\w/],
];
// The plugin and its reader share no machine, so no path of root's either. In the lab, /root is the container's own.
const PLUGIN_RULES = [...RULES, ["a home folder's path", /(?<![\w.~])\/root\b/]];

/** The words of a private list, one a line. */
export const wordsIn = (list) =>
  list
    .split('\n')
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean);

/** What names someone in one file, its path included: a line for each, `<file>:<line>: <what> (<found>)`. */
export function problemsIn(file, text, words = []) {
  const problems = [];
  for (const [i, line] of [file, ...text.split('\n')].entries()) {
    const rest = line.replace(OURS, '');
    if (words.some((word) => rest.toLowerCase().includes(word))) problems.push(`${file}:${i}: a word of private/words`);
    if (RULES_THEMSELVES.test(file)) continue;
    for (const [what, rule] of file.startsWith('plugin/') ? PLUGIN_RULES : RULES) {
      const found = rest.match(rule);
      if (found) problems.push(`${file}:${i}: ${what} (${found[1]?.length === 64 ? found[1] : found[0]})`);
    }
    for (const [, host] of rest.toLowerCase().matchAll(/https?:\/\/([a-z0-9][a-z0-9.-]*[a-z0-9])/gi))
      if (host.includes('.') && ![...SITES, ...ASKED, ...SOURCES].includes(host) && !NO_ONES.test(host) && !PRIVATE_NETWORK.test(host))
        problems.push(`${file}:${i}: a host that is no public site a file may name (${host})`);
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const words = existsSync('private/words') ? wordsIn(readFileSync('private/words', 'utf8')) : [];
  // Without private/ this is somebody's own copy, whose wrangler.jsonc they fill in (docs/inbox.md).
  const filledIn = existsSync('private') ? null : 'wrangler.jsonc';
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
    .split('\0')
    .filter((file) => file && existsSync(file) && !NEVER_PUBLISHED.test(file) && file !== filledIn && !NOT_OURS.test(file));
  // Of a picture, only its name is read: look at each by eye.
  const problems = files.flatMap((file) => problemsIn(file, file.endsWith('.png') ? '' : readFileSync(file, 'utf8'), words));
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`No one is named in ${files.length} files, by the rules and ${words.length ? `${words.length} private words` : 'no list of words'}.`);
}
