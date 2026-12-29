// Holds the web app to the agreed look: the mockups' colours by day, a colour of its own for each at night that can be read, every
// colour from a token, square corners, no shadows.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
const problems = [];

/** The variables of every `:root` in `css`. A later declaration wins, as in a browser. */
const tokens = (css) => {
  const found = {};
  for (const [, body] of css.matchAll(/:root\s*{([^}]*)}/g))
    for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) found[name] = value.trim().toLowerCase();
  return found;
};

const agreed = tokens(readFileSync('docs/design/mockups.html', 'utf8'));
const css = readFileSync('web/src/styles.css', 'utf8');
// The night's tokens: one `:root` alone in a media query.
const NIGHT = /@media \(prefers-color-scheme: dark\)\s*{\s*(:root\s*{[^}]*})\s*}/;
const day = tokens(css.replace(NIGHT, ''));
const night = tokens(css.match(NIGHT)?.[1] ?? '');
for (const [name, value] of Object.entries(agreed))
  if (day[name] !== value) problems.push(`web/src/styles.css: ${name} is ${day[name] ?? 'missing'}, the agreed look has ${value}`);

// A colour written out: a hex, a function, or a name CSS knows, where a value stands.
const HEX = /#[0-9a-f]{3,8}\b/i;
const COLOUR = new RegExp(
  `${HEX.source}|\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\\(|(?<![\\w-])(?:white|black|gr[ae]y|silver|red|orange|yellow|green|blue|navy|teal|purple|pink|brown|beige|ivory|cream|gold|tan|canvas|canvastext)(?![\\w-])`,
  'i',
);

const coloured = Object.keys(day).filter((name) => COLOUR.test(day[name]) || day[name] === 'transparent');
for (const name of coloured) if (!night[name]) problems.push(`web/src/styles.css: ${name} has no colour for the dark theme`);
for (const name of Object.keys(night)) if (!(name in day)) problems.push(`web/src/styles.css: ${name} is only in the dark theme`);

/** The contrast of two hex colours, by WCAG. */
const light = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [more, less] = [light(a), light(b)].sort((x, y) => y - x);
  return (more + 0.05) / (less + 0.05);
};
// What is read on what at night: words at 4.5, the edges of controls and the marks of a state at 3.
const WORDS = {
  '--ink': ['--paper', '--card', '--sunbg', '--leafbg', '--claybg', '--skybg', '--plumbg', '--soft'],
  '--mute': ['--paper', '--card', '--sunbg', '--leafbg', '--claybg', '--skybg'],
  '--sky': ['--paper', '--card'],
  '--clay': ['--paper', '--card'],
  '--on-fill': ['--fill', '--ink', '--leaf', '--clay', '--sky', '--plum'],
  '--on-sun': ['--sun'],
  '--on-sun-mute': ['--sun'],
  '--on-leafbg': ['--leafbg'],
  '--on-skybg': ['--skybg'],
  '--on-plumbg': ['--plumbg'],
  '--on-bar': ['--bar'],
};
const EDGES = {
  '--line': ['--paper', '--card'],
  '--soft': ['--paper'],
  '--sun': ['--paper', '--card', '--bar'],
  '--leaf': ['--card'],
  '--plum': ['--card'],
  '--ink': ['--bar'],
};
for (const [least, pairs] of [
  [4.5, WORDS],
  [3, EDGES],
])
  for (const [front, backs] of Object.entries(pairs))
    for (const back of backs) {
      if (!night[front] || !night[back]) continue;
      const got = contrast(night[front], night[back]);
      if (got < least) problems.push(`web/src/styles.css: in the dark theme ${front} on ${back} has a contrast of ${got.toFixed(2)}, under ${least}`);
    }

// Before the stylesheet is read, the page and the phone's bars have the paper of each theme, written out.
const page = readFileSync('web/index.html', 'utf8');
const manifest = JSON.parse(readFileSync('web/public/manifest.json', 'utf8'));
const bar = (scheme) => page.match(new RegExp(`<meta name="theme-color" content="([^"]*)" media="\\(prefers-color-scheme: ${scheme}\\)"`))?.[1];
const grounds = [...page.matchAll(/html\s*{\s*background:\s*([^;}]+)/g)].map(([, value]) => value.trim());
for (const [what, value, wanted] of [
  ['index.html: theme-color by day', bar('light'), day['--paper']],
  ['index.html: theme-color at night', bar('dark'), night['--paper']],
  ['index.html: the ground by day', grounds[0], day['--paper']],
  ['index.html: the ground at night', grounds[1], night['--paper']],
  ['public/manifest.json: background_color', manifest.background_color, day['--paper']],
  ['public/manifest.json: theme_color', manifest.theme_color, day['--paper']],
])
  if (value !== wanted) problems.push(`web/${what} is ${value ?? 'missing'}, the paper is ${wanted}`);

for (const file of files('web/src').filter((f) => /\.(css|tsx?)$/.test(f))) {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // In code only what styles counts: `style={{ borderRadius: 4 }}`, `style="border-radius: 4px"`, `fill="#fff"`.
  const styles = file.endsWith('.css')
    ? [text.replace(NIGHT, '')]
    : [...text.matchAll(/(?:style|fill|stroke|color)=(\{\{[^}]*\}\}|\{[^}]*\}|"[^"]*")/g)].map((m) => m[1]);
  for (const style of styles) {
    for (const [, value] of style.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;}"]+)|[bB]order\w*Radius\s*:\s*([^,}]+)/g).map((m) => [0, m[1] ?? m[2]]))
      if (!/^['"\s]*0(px|%)?['"\s]*$/.test(value)) problems.push(`${file}: a rounded corner (${value.trim()})`);
    if (/box-shadow\s*:\s*(?!none)|boxShadow\s*:\s*(?!['"]none)/.test(style)) problems.push(`${file}: a shadow`);
    const values = file.endsWith('.css') ? [...style.replace(/:root\s*{[^}]*}/g, '').matchAll(/[\w-]+\s*:\s*([^;{}]+)[;}]/g)].map((m) => m[1]) : [style];
    for (const value of values) {
      const colour = value.replace(/var\([^)]*\)/g, '').match(COLOUR);
      if (colour) problems.push(`${file}: a colour outside the tokens (${value.trim()})`);
    }
  }
  if (!file.endsWith('.css') && /['"`]#[0-9a-f]{3}(?:[0-9a-f]{3})?['"`]/i.test(text)) problems.push(`${file}: a colour outside the tokens`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('the look holds');
