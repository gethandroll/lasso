import { useEffect, useRef, useState } from 'preact/hooks';
import { NO_PROJECT, PROJECT_NAMES } from '../../src/shared/projects';
import { client } from './client';
import { DetailScreen } from './detail/index';
import { InboxScreen, ReviewScreen, type List } from './inbox/index';
import { subscribe } from './live';
import { NowScreen } from './now/index';
import { depthOf, keepDepth, keepPlace, returnTo, type Place } from './place';
import { SearchScreen } from './search/index';
import { clearNotices } from './ui/notify';
import { Toast } from './ui/toast';
import { UpdatePrompt } from './update';

/**
 * Where the app is, read from the URL hash: `#/` Now and `#/inbox`, either with `?project=<name>` for one project,
 * `#/search?q=<words>`, `#/ask/<key>` (optionally `?from=plan:<key>`), `#/plan/<key>` a plan's page.
 */
export type Route =
  | { screen: 'now'; project?: string }
  | { screen: 'inbox'; project?: string; list?: List }
  | { screen: 'search'; text?: string }
  | { screen: 'review'; key: string; from?: string }
  | { screen: 'detail'; key: string };

export function parse(hash: string): Route {
  const clean = hash.replace(/^#\/?/, '');
  const [path = '', qs = ''] = clean.split('?');
  const params = new URLSearchParams(qs);
  const named = PROJECT_NAMES.find((name) => name === params.get('project'));
  const project = named ? { project: named } : {};
  if (path === 'inbox') {
    const list = params.get('list');
    return { screen: 'inbox', ...project, ...(list === 'decisions' || list === 'tasks' ? { list } : {}) };
  }
  if (path === 'search') return { screen: 'search', ...(params.get('q') ? { text: params.get('q')! } : {}) };
  if (path.startsWith('ask/')) {
    const from = params.get('from');
    return { screen: 'review', key: decodeURIComponent(path.slice(4)), ...(from ? { from } : {}) };
  }
  if (path.startsWith('plan/')) return { screen: 'detail', key: decodeURIComponent(path.slice(5)) };
  return { screen: 'now', ...project };
}

const at = (path: string, params: Record<string, string | undefined>) => {
  const query = Object.entries(params)
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}=${encodeURIComponent(value!)}`)
    .join('&');
  return `#/${path}${query && `?${query}`}`;
};
export const href = {
  now: (project?: string) => at('', { project }),
  inbox: (project?: string, list?: List) => at('inbox', { project, list }),
  search: (text?: string) => at('search', { q: text }),
  review: (key: string, from?: string) => at(`ask/${encodeURIComponent(key)}`, { from }),
  detail: (key: string) => at(`plan/${encodeURIComponent(key)}`, {}),
};

/** The list a route shows, or none for a page about one thing. */
function listOf(route: Route): Place | undefined {
  if (route.screen === 'now') return { href: href.now(route.project), label: 'Now' };
  if (route.screen === 'inbox') return { href: href.inbox(route.project, route.list), label: 'Inbox' };
  if (route.screen === 'search') return { href: href.search(route.text), label: 'Search' };
  return undefined;
}

/** Every screen takes `changed`, a number that goes up when the store changes: refetch when it does. */
export type ScreenProps = { changed: number };

/** A plan turns quiet, and an answer late, with time alone: a page left open is read again this often. */
const REREAD = 5 * 60_000;
const TITLES: Record<Route['screen'], string> = { now: 'Now', inbox: 'Inbox', search: 'Search', review: 'Ask', detail: 'Plan' };

export function App() {
  const [route, setRoute] = useState(() => parse(location.hash));
  const [changed, setChanged] = useState(0);
  const [openCount, setOpenCount] = useState(0);
  const opened = useRef(false);
  /** How far down the list being gone back to was; nothing when it is not gone back to from a page opened from it. */
  const depth = useRef(0);

  useEffect(() => {
    // The browser would put the page where it was before the list is there to be scrolled.
    history.scrollRestoration = 'manual';
    const onHash = (event: HashChangeEvent) => {
      const [from, to] = [parse(new URL(event.oldURL).hash), parse(location.hash)];
      const [left, list] = [listOf(from), listOf(to)];
      if (left) {
        // The search writes its words in the address as they are typed, so only the address left behind has them.
        keepPlace(left);
        if (!list) keepDepth(left);
      }
      depth.current = list && !left ? depthOf(list) : 0;
      setRoute(to);
    };
    addEventListener('hashchange', onHash);
    const again = () => setChanged((n) => n + 1);
    const stop = subscribe(again);
    const timer = setInterval(() => document.visibilityState === 'visible' && again(), REREAD);
    return () => {
      removeEventListener('hashchange', onHash);
      clearInterval(timer);
      stop();
    };
  }, []);

  const list = listOf(route);
  if (list) keepPlace(list);

  // Another screen starts at its top, or a list where it was left for one of its pages, with the focus in it, so that a keyboard and a screen reader follow.
  const page = 'key' in route ? `${route.screen} ${route.key}` : route.screen;
  useEffect(() => {
    document.title = `${TITLES[route.screen]} · Lasso`;
    if (!opened.current) return void (opened.current = true);
    const stop = returnTo(depth.current);
    const main = document.querySelector('main');
    if (main && !main.contains(document.activeElement)) {
      main.tabIndex = -1;
      main.focus({ preventScroll: true });
    }
    return stop;
  }, [page]);

  useEffect(() => {
    let active = true;
    client.inbox().then(
      (inbox) => {
        if (!active) return;
        setOpenCount(inbox.open_count);
        void clearNotices(inbox.decisions.map((ask) => ask.project ?? NO_PROJECT));
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [changed, route.screen]);

  const project = 'project' in route ? route.project : undefined;
  return (
    <>
      <nav class="tabs" aria-label="Screens">
        <a href={href.now(project)} aria-current={route.screen === 'inbox' || route.screen === 'review' ? undefined : 'page'}>
          Now
        </a>
        <a href={href.inbox(project)} aria-current={route.screen === 'inbox' || route.screen === 'review' ? 'page' : undefined}>
          Inbox
          {openCount > 0 && (
            <span class="cnt" aria-label={`${openCount} open`}>
              {openCount}
            </span>
          )}
        </a>
      </nav>
      {route.screen === 'now' && <NowScreen changed={changed} project={route.project} />}
      {route.screen === 'inbox' && <InboxScreen changed={changed} project={route.project} show={route.list} />}
      {route.screen === 'search' && <SearchScreen changed={changed} text={route.text} />}
      {route.screen === 'review' && <ReviewScreen changed={changed} ask={route.key} from={route.from} />}
      {route.screen === 'detail' && <DetailScreen changed={changed} plan={route.key} />}
      <Toast />
      <UpdatePrompt />
    </>
  );
}
