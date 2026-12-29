import type { Rule } from '../../../src/shared/standing';

/** The standing rules of the plan's repo, each in the words the owner ticked, with a delete: how they end one. */
export function Rules({ rules, busy, onDelete }: { rules: Rule[]; busy: boolean; onDelete: (rule: Rule) => void }) {
  if (rules.length === 0) return null;
  return (
    <section>
      <h2>
        <span>Standing rules</span>
        <span>{rules.length}</span>
      </h2>
      <ul class="dt-rules">
        {rules.map((rule) => (
          <li key={rule.key}>
            <span>{rule.words}</span>
            <button type="button" disabled={busy} aria-label={`Delete rule ${rule.key}`} onClick={() => onDelete(rule)}>
              Delete
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
