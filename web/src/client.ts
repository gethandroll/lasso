import type { Ask, Attachment, Dispatch, Landing, ParkInput, Plan, PushSubscriptionInput, Stage } from '../../src/shared/records';
import { githubBlob } from '../../src/shared/github';
import type { Rule } from '../../src/shared/standing';
import type { InboxAnswer, NowAnswer, PlanDetail, Reopened, SearchAnswer } from '../../src/shared/views';

/** Thrown when the Worker refuses a call; `status` is the HTTP status and `message` its `error`. */
export class Failed extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Failed(response.status, ((await response.json().catch(() => ({}))) as { error?: string }).error ?? response.statusText);
  return (response.status === 204 ? undefined : response.json()) as Promise<T>;
}
const seg = encodeURIComponent;

/** One typed call per route of the Worker. Screens call these and nothing else, and tests replace them. */
export const client = {
  now: () => call<NowAnswer>('GET', '/api/now'),
  /** Every plan at any stage that has each word of `text`. */
  search: (text: string) => call<SearchAnswer>('GET', `/api/search?q=${seg(text)}`),
  repos: async () => (await call<{ repos: string[] }>('GET', '/api/repos')).repos,
  plan: (key: string) => call<PlanDetail>('GET', `/api/plans/${seg(key)}`),
  inbox: () => call<InboxAnswer>('GET', '/api/inbox'),
  addIdea: (repo: string, title: string, kickoff?: boolean) => call<Plan>('POST', '/api/ideas', kickoff ? { repo, title, kickoff } : { repo, title }),
  /** Answers a decision with an option index, a custom reply note, or both. */
  answer: (key: string, answerOrPayload: number | { answer?: number; note?: string }) =>
    call<Ask>('POST', `/api/asks/${seg(key)}/answer`, typeof answerOrPayload === 'number' ? { answer: answerOrPayload } : answerOrPayload),
  /** Takes an answer back: the ask is open again, its dispatch cancelled and its plan's stage as it was. Says whether an agent had taken it up. */
  reopen: (key: string) => call<Reopened>('POST', `/api/asks/${seg(key)}/reopen`),
  /** Sets an ask aside until `until`, an ISO time. */
  snooze: (key: string, until: string) => call<Ask>('POST', `/api/asks/${seg(key)}/status`, { status: 'snoozed', until }),
  /** Brings a snoozed ask back now. */
  open: (key: string) => call<Ask>('POST', `/api/asks/${seg(key)}/status`, { status: 'open' }),
  /** Marks a task done. */
  done: (key: string) => call<Ask>('POST', `/api/asks/${seg(key)}/status`, { status: 'done' }),
  moveStage: (key: string, stage: Stage) => call<Plan>('POST', `/api/plans/${seg(key)}/stage`, { stage }),
  /** Parks a plan with a reason and, optionally, a return time or trigger. */
  park: (key: string, park: ParkInput) => call<Plan>('POST', `/api/plans/${seg(key)}/park`, park),
  /** Puts a parked plan back at the stage it was parked from. */
  unpark: (key: string) => call<Plan>('POST', `/api/plans/${seg(key)}/unpark`),
  /** Moves a plan to `stage` and enqueues a kickoff dispatch for an agent to pick up. */
  kickoff: (key: string, stage: Stage, note?: string) => call<{ plan: Plan; dispatch: Dispatch }>('POST', `/api/plans/${seg(key)}/kickoff`, { stage, note }),
  /** Nudges a stuck or quiet plan to resume. */
  nudge: (key: string, note?: string) => call<{ plan: Plan; dispatch: Dispatch }>('POST', `/api/plans/${seg(key)}/nudge`, { note }),
  /** Deletes a standing rule. */
  dropRule: (key: string) => call<Rule>('DELETE', `/api/rules/${seg(key)}`),
  recordLanding: (key: string, landing: Landing) => call<Plan>('POST', `/api/plans/${seg(key)}/landing`, landing),
  /** Reads a markdown file for inline rendering: Lasso's own copy, or a GitHub file link through the Worker. */
  fileText: async (url: string): Promise<string> => {
    const response = await fetch(githubBlob(url) ? `/api/source?url=${seg(url)}` : url);
    if (!response.ok) throw new Failed(response.status, ((await response.json().catch(() => ({}))) as { error?: string }).error ?? response.statusText);
    return response.text();
  },
  /** The key a browser subscribes to push with, or null while the Worker has none. */
  vapidKey: async () => (await call<{ vapid_public_key: string | null }>('GET', '/api/health')).vapid_public_key,
  subscribePush: (subscription: PushSubscriptionInput) => call<void>('POST', '/api/push/subscribe', subscription),
  unsubscribePush: (endpoint: string) => call<void>('DELETE', '/api/push/subscribe', { endpoint }),
  /** Where an attachment is read from: its own URL, or the Worker's copy. */
  fileUrl: (file: Attachment) => file.url ?? `/api/files/${seg(file.key!)}`,
};
export type Client = typeof client;
