import { useEffect, useState } from 'preact/hooks';
import { WITHOUT_REPO } from '../../../src/shared/projects';
import { href } from '../app';
import { client } from '../client';
import { reason } from '../plan/answer';
import { Sheet } from '../ui/index';
import { say } from '../ui/toast';

/** "+ Idea": one line and where it belongs, a repository or a project that has none, with a proposal asked for at once if wanted. */
export function IdeaSheet(props: { onAdded: () => void; onClose: () => void }) {
  const [repos, setRepos] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [repo, setRepo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ready = title.trim() !== '' && repo.trim() !== '' && !busy;

  useEffect(() => {
    let current = true;
    client.repos().then(
      (read) => current && setRepos(read),
      () => {}, // The repository can still be typed.
    );
    return () => void (current = false);
  }, []);
  const places = [...repos.filter((name) => !WITHOUT_REPO.includes(name)), ...WITHOUT_REPO];

  const submit = async (kickoff: boolean) => {
    if (!ready) return;
    setBusy(true);
    setError(undefined);
    try {
      const plan = await client.addIdea(repo.trim(), title.trim(), kickoff);
      say({
        text: kickoff ? `Asked for a proposal of ${plan.title}. No agent has it yet.` : `Kept ${plan.title}. Ideas are found by search.`,
        link: { href: href.detail(plan.key), label: 'See it' },
      });
      props.onAdded();
    } catch (failure) {
      setError(reason(failure));
      setBusy(false);
    }
  };

  return (
    <Sheet title="New idea" form onClose={props.onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit(false);
        }}
      >
        <label>
          Idea
          <input value={title} maxLength={100} placeholder="What should we build?" onInput={(event) => setTitle(event.currentTarget.value)} autoFocus />
        </label>
        <div class="pick" role="group" aria-label="Where it belongs">
          {places.map((name) => (
            <button type="button" key={name} aria-pressed={repo === name} onClick={() => setRepo(name)}>
              {name}
            </button>
          ))}
        </div>
        <label>
          Repository, or a project without one
          <input value={repo} autoCapitalize="off" autoCorrect="off" onInput={(event) => setRepo(event.currentTarget.value)} />
        </label>
        {error && (
          <p class="error" role="alert">
            Could not add the idea: {error}
          </p>
        )}
        <div class="foot">
          <button type="submit" class="primary" disabled={!ready}>
            Add idea
          </button>
          <button type="button" disabled={!ready} onClick={() => void submit(true)}>
            Add & draft proposal
          </button>
        </div>
      </form>
    </Sheet>
  );
}
