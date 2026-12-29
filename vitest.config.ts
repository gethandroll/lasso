import { cloudflareTest } from '@cloudflare/vitest-plugin';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vitest/config';
import { PROJECTS } from './test/projects';
import { CONFIG } from './scripts/config.mjs';
import { projects } from './vite.config';

// Two suites: the Worker's run in workerd against the configuration in use; the screens' run in happy-dom.
export default defineConfig({
  test: {
    projects: [
      {
        plugins: [cloudflareTest({ main: './src/worker/index.ts', wrangler: { configPath: CONFIG }, miniflare: { bindings: { PROJECTS } } })],
        test: { name: 'worker', include: ['test/**/*.test.ts'] },
      },
      {
        plugins: [projects(PROJECTS), preact()],
        test: { name: 'web', include: ['web/test/**/*.test.{ts,tsx}'], environment: 'happy-dom', css: true },
      },
    ],
  },
});
