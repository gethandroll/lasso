/** The one thing the page has of the Worker's variables, written in by vite.config.ts. */
declare module 'cloudflare:workers' {
  export const env: { PROJECTS: { name: string; repos: string[] }[] };
}
