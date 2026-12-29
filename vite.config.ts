import preact from '@preact/preset-vite';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { unstable_readConfig as readConfig } from 'wrangler';
import { z } from 'zod';
import { CONFIG } from './scripts/config.mjs';

/** Gives the page `PROJECTS`, and nothing else, of what the Worker reads from `cloudflare:workers` (src/shared/projects.ts). */
export const projects = (list: unknown): Plugin => ({
  name: 'projects',
  enforce: 'pre',
  resolveId: (id) => (id === 'cloudflare:workers' ? '\0projects' : undefined),
  load: (id) => (id === '\0projects' ? `export const env = ${JSON.stringify({ PROJECTS: list })};` : undefined),
});

/** What `PROJECTS` in the configuration must be: the build stops at a mistake, which the Worker would only meet once deployed. */
const Projects = z.array(
  z.strictObject({ name: z.string().trim().min(1), repos: z.array(z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'a repository is <owner>/<name>')) }),
);

// The web app builds to dist/, which the Worker serves as static assets (wrangler.jsonc).
export default defineConfig({
  root: 'web',
  build: { outDir: '../dist', emptyOutDir: true },
  plugins: [
    projects(Projects.parse(readConfig({ config: CONFIG }).vars.PROJECTS)),
    preact(),
    // The service worker is web/src/sw.ts, with the precache list written in. The manifest is web/public/manifest.json.
    VitePWA({ strategies: 'injectManifest', srcDir: 'src', filename: 'sw.ts', manifest: false, injectRegister: false }),
  ],
  server: { proxy: { '/api': 'http://localhost:8787', '/mcp': 'http://localhost:8787' } },
});
