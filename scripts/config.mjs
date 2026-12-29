// Which configuration this Lasso is built, checked and deployed with: `private/wrangler.jsonc` where there is one, as in the
// repository the first owner deploys from, else `wrangler.jsonc`, which everybody else fills in (docs/inbox.md). Run, it
// prints the path, for the commands in package.json.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PUBLIC = 'wrangler.jsonc';
export const PRIVATE = 'private/wrangler.jsonc';
export const CONFIG = existsSync(new URL(`../${PRIVATE}`, import.meta.url)) ? PRIVATE : PUBLIC;

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(CONFIG);
