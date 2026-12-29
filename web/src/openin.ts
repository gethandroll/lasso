/** What a link is opened for: a starter prompt, and where known the repository, the session and its folder. */
export type OpenTarget = { prompt: string; repo?: string; session?: { id: string; host: 'cloud' | 'local' }; folder?: string };
/** A way into a Claude session: a link to follow (`href`) or text to copy (`copy`). */
export type OpenLink = { label: string; href?: string; copy?: string };

const enc = encodeURIComponent;

/** The ways into a Claude session for a target, best first, only those the target allows. */
export function openLinks({ prompt, repo, session, folder }: OpenTarget): OpenLink[] {
  const links: OpenLink[] = [];
  if (session?.host === 'cloud') {
    const id = session.id.startsWith('session_') ? session.id : `session_${session.id}`;
    links.push({ label: 'Open session', href: `https://claude.ai/code/${enc(id)}` });
  }
  if (session?.host === 'local') links.push({ label: 'Copy resume command', copy: `claude --resume ${session.id}` });
  // A project with no repository has its own name there, which no session can check out.
  if (repo)
    links.push({ label: 'New cloud session', href: `https://claude.ai/code?prompt=${enc(prompt)}${repo.includes('/') ? `&repositories=${enc(repo)}` : ''}` });
  if (folder) links.push({ label: 'New desktop session', href: `claude://code/new?q=${enc(prompt)}&folder=${enc(folder)}` });
  links.push({ label: 'Copy prompt', copy: prompt });
  return links;
}
