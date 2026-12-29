import { NO_PROJECT, PROJECT_NAMES } from '../../../src/shared/projects';

/** Whether something is in the chosen project; none chosen is every project. */
export const inProject = (project: string | undefined) => (item: { project?: string }) => project === undefined || (item.project ?? NO_PROJECT) === project;

/** One row of projects. What is in none shows as a project of its own while there is any, so that it is never hidden. */
export function ProjectRow(props: { value?: string; stray: boolean; href: (project?: string) => string; count?: (project: string) => number }) {
  const names = PROJECT_NAMES.filter((name) => name !== NO_PROJECT || props.stray || props.value === NO_PROJECT);
  return (
    <nav class="projects" aria-label="Projects">
      <a href={props.href()} aria-current={props.value === undefined ? 'true' : undefined}>
        All
      </a>
      {names.map((name) => {
        const count = props.count?.(name) ?? 0;
        return (
          <a key={name} href={props.href(name)} aria-current={props.value === name ? 'true' : undefined}>
            {name}
            {count > 0 && ` ${count}`}
          </a>
        );
      })}
    </nav>
  );
}
