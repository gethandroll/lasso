// Checks the built app is installable and safe to update (acceptance item 17).
// Usage: node scripts/check-pwa.mjs [dir]   (dir defaults to dist; run after `pnpm build`)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? 'dist';
const problems = [];
const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name)) : null);

// The manifest: a name, a start URL, standalone, and a 192 and a 512 icon whose files are PNGs of the size they claim.
const manifestFile = read('manifest.json');
if (!manifestFile) problems.push('manifest.json is missing');
else {
  let manifest = {};
  try {
    manifest = JSON.parse(manifestFile.toString('utf8'));
  } catch {
    problems.push('manifest.json is not JSON');
  }
  if (!manifest.name) problems.push('manifest.json has no name');
  if (!manifest.start_url) problems.push('manifest.json has no start_url');
  if (manifest.display !== 'standalone') problems.push('manifest.json display is not standalone');
  const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
  for (const size of ['192x192', '512x512']) if (!icons.some((icon) => icon.sizes === size)) problems.push(`manifest.json has no ${size} icon`);
  for (const icon of icons) {
    const file = read(String(icon.src ?? '').replace(/^\//, ''));
    if (!file) {
      problems.push(`icon ${icon.src} is missing from ${dir}`);
      continue;
    }
    const isPng = file.length >= 24 && file.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    // The IHDR chunk follows the 8-byte signature: width at byte 16, height at byte 20.
    const actual = isPng ? `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}` : 'not a PNG';
    if (actual !== icon.sizes) problems.push(`icon ${icon.src} claims ${icon.sizes} but is ${actual}`);
  }
}

// The page links the manifest.
const index = read('index.html')?.toString('utf8');
if (index === undefined) problems.push('index.html is missing');
else if (!(index.match(/<link\b[^>]*>/g) ?? []).some((tag) => /rel=["']?manifest/.test(tag) && /href=["']?\/manifest\.json/.test(tag)))
  problems.push('index.html does not link the manifest');

// The service worker.
const sw = read('sw.js')?.toString('utf8');
if (sw === undefined) problems.push('sw.js is missing');
else {
  if (!/["']?url["']?\s*:\s*["']index\.html["']/.test(sw)) problems.push('sw.js has no precache entry for index.html');

  // /api and /mcp are never cached or routed. The navigation route may name them in its `denylist: [...]`, which keeps them
  // out of the route, so those arrays are cut out before looking for /api.
  const withoutDenylists = sw.replace(/denylist:\s*\[[^\]]*\]/g, '');
  if (/\\?\/api\b/.test(withoutDenylists)) problems.push('sw.js has a route or cache for /api');

  // skipWaiting may only be called inside the function given to addEventListener("message", ...). To decide, take each
  // `addEventListener("message"` call (any quote style) and find its closing parenthesis by counting brackets (skipping strings, template
  // literals and comments); each `skipWaiting(` must fall inside one of those spans. Code that cannot be scanned fails.
  const spans = [];
  for (const m of sw.matchAll(/addEventListener\(\s*["'`]message["'`]/g)) {
    const end = closingParen(sw, m.index + 'addEventListener'.length);
    if (end < 0) problems.push('sw.js: could not find the end of a message handler');
    else spans.push([m.index, end]);
  }
  for (const m of sw.matchAll(/skipWaiting\s*\(/g))
    if (!spans.some(([from, to]) => m.index > from && m.index < to)) problems.push('sw.js calls skipWaiting outside a message handler');
}

// The headers keep the service worker fresh.
const headers = read('_headers')?.toString('utf8');
if (headers === undefined) problems.push('_headers is missing');
else {
  const block = headers.split(/\n\s*\n/).find((b) => b.split('\n')[0].trim() === '/sw.js');
  if (!block || !/^\s+cache-control:\s*no-cache\s*$/im.test(block)) problems.push('_headers has no no-cache rule for /sw.js');
}

/** The index of the `)` closing the `(` at `open`, or -1. */
function closingParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    } else if (c === '/' && text[i + 1] === '/') i = text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i);
    else if (c === '/' && text[i + 1] === '*') i = text.indexOf('*/', i + 2) < 0 ? text.length : text.indexOf('*/', i + 2) + 1;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('installable');
