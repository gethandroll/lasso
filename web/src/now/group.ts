import type { PlanLine } from '../../../src/shared/views';

export type StuckGroup = { key: string; plans: PlanLine[] };

/** A cause without what differs from one failure to the next: links, numbers, times and marks. */
const bare = (text: string) =>
  text
    .toLowerCase()
    .replace(/https?:\S+/g, ' ')
    .replace(/\S*\d\S*/g, ' ')
    .replace(/[^\p{L}]+/gu, ' ')
    .trim() || text;

/** Stuck plans gathered by their cause. They come longest first, so a group stands where its longest one does. */
export function byCause(stuck: PlanLine[]): StuckGroup[] {
  const groups = new Map<string, PlanLine[]>();
  for (const plan of stuck) {
    const cause = plan.cause!;
    const key = cause.kind === 'failed' ? `failed ${bare(cause.text!)}` : cause.kind;
    groups.set(key, [...(groups.get(key) ?? []), plan]);
  }
  return [...groups].map(([key, plans]) => ({ key, plans }));
}
