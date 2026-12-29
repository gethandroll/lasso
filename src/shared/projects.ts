import { env } from 'cloudflare:workers';

/**
 * The owner's projects, in the order the screens list them, and the repositories whose plans belong to each: `PROJECTS`
 * in wrangler.jsonc. The page has it too, written in when it is built (vite.config.ts). A project with no repository of
 * its own sends its name as `repo`.
 */
const LIST = env.PROJECTS as { name: string; repos: string[] }[];

export const PROJECTS: string[] = LIST.map((project) => project.name);
/** What a plan in none of them is listed under, so that it is still seen. */
export const NO_PROJECT = 'No project';
/** Every name a list can be narrowed to. */
export const PROJECT_NAMES: string[] = [...PROJECTS, NO_PROJECT];

/** The project a plan is in: the one it names, or the one its repository belongs to, or none. */
export function projectOf(plan: { project?: string; repo: string }): string | undefined {
  if (plan.project) return plan.project;
  const repo = plan.repo.toLowerCase();
  return LIST.find((project) => project.name.toLowerCase() === repo || project.repos.some((own) => own.toLowerCase() === repo))?.name;
}

/** The tag of a project's notice of open decisions: the next one with it takes its place. */
export const noticeTag = (project: string) => `decisions:${project}`;

/** The projects with no repository, whose names stand in for one. */
export const WITHOUT_REPO: string[] = LIST.filter((project) => project.repos.length === 0).map((project) => project.name);
