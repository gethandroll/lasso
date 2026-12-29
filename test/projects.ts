/** The projects every test runs with, in place of the owner's in wrangler.jsonc: a change there breaks no test. */
export const PROJECTS = [
  { name: 'Kite', repos: ['acme/Kite'] },
  { name: 'Marketing', repos: [] },
  { name: 'Operations', repos: [] },
  { name: 'Dev', repos: ['acme/lasso', 'acme/tools'] },
];
