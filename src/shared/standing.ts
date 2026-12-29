import { z } from 'zod';

/**
 * Standing rules: what the owner allows once for every pull request in one repo, so agents stop asking. One kind so far:
 * `merge`, a pull request into `base` whose every changed file matches one of `paths`, once CI is green.
 * Lasso writes the words the owner ticks (`standingWords`), never the agent: the tick is the consent.
 */

/** A path pattern: `*` is any characters but `/`, `**` any characters at all. Relative to the repo's root, never above it. */
const glob = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((path) => !path.startsWith('/') && !path.split('/').includes('..'), 'a path is relative to the repo, never above it');

/** What an option of a land ask offers to allow from then on, beside landing the one pull request it is about. */
export const Standing = z.object({
  /** The branch merged into, such as `preview`. */
  base: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[\w./-]+$/, 'a branch name'),
  paths: z.array(glob).min(1).max(10),
  /** Merging into `base` deploys production. The words say so, and an agent sets it for every base that does. */
  deploys: z.literal(true).optional(),
});
export type Standing = z.infer<typeof Standing>;

/** A standing rule as Lasso keeps it: set by the owner's answer to `ask`, in the words they ticked, until they delete it. */
export type Rule = Standing & { key: string; repo: string; kind: 'merge'; words: string; ask: string; set_at: string };

/** The sentence the owner ticks, from the standing itself. */
export function standingWords(repo: string, standing: Standing): string {
  const paths = standing.paths.map((path) => `\`${path}\``).join(', ');
  const deploys = standing.deploys ? ` This deploys production.` : '';
  return `Always for ${repo}: merge a pull request into \`${standing.base}\` when every changed file matches ${paths}, once CI is green.${deploys}`;
}

/** What Lasso shows for an option that sets a standing rule, whatever label and detail the agent gave it. */
export const STANDING_LABEL = 'Land, and always';

/** The label a person sees for an option: Lasso's own for one that sets a standing rule. */
export const optionLabel = (option: { label: string; standing?: Standing }) => (option.standing ? STANDING_LABEL : option.label);
/** The detail a person sees under an option: the rule's words for one that sets a standing rule. */
export const optionDetail = (option: { detail?: string; standing?: Standing }, repo: string) =>
  option.standing ? standingWords(repo, option.standing) : option.detail;

/** The same rule, whatever order its paths came in. */
export const sameRule = (a: Pick<Rule, 'repo' | 'base' | 'paths' | 'deploys'>, b: Pick<Rule, 'repo' | 'base' | 'paths' | 'deploys'>) =>
  a.repo === b.repo && a.base === b.base && Boolean(a.deploys) === Boolean(b.deploys) && [...a.paths].sort().join('\n') === [...b.paths].sort().join('\n');
