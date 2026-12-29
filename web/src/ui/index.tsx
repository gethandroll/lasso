import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import type { Ask, Attachment, Landing } from '../../../src/shared/records';
import { AttachmentViewer, isFilm, isMarkdown, isPicture } from './viewer';
import './ui.css';

export type TagTone = 'leaf' | 'sun' | 'clay' | 'sky' | 'plum' | 'ink' | 'plain';

/** A state, stage, landing or score as a word in a square tag. */
export function Tag(props: { tone?: TagTone; children: ComponentChildren }) {
  return <span class={`tag ${props.tone ?? 'plain'}`}>{props.children}</span>;
}

/** Shows where a feature has landed (Preview with clickable link, Main, PR, or Branch). */
export function LandingBadge({ landing }: { landing: Landing }) {
  if (landing.where === 'main') return <Tag tone="leaf">On main</Tag>;
  if (landing.where === 'preview') {
    return landing.url ? (
      <a class="tag sky" href={landing.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
        Preview ↗
      </a>
    ) : (
      <Tag tone="sky">On preview</Tag>
    );
  }
  if (landing.where === 'pr') {
    return landing.pr ? (
      <a class="tag plum" href={landing.pr} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
        PR open ↗
      </a>
    ) : (
      <Tag tone="plum">PR open</Tag>
    );
  }
  return <Tag tone="plain">On branch</Tag>;
}

/** Consistent Decision vs Task badge shared across Inbox, Later, and Plan Detail. */
export function AskTypeBadge({ ask }: { ask: Pick<Ask, 'type' | 'kind' | 'where' | 'surface'> }) {
  if (ask.type === 'sitting') {
    const place = ask.surface ?? ask.where;
    return <Tag tone="sky">{`Task · ${place}`}</Tag>;
  }
  const tone: TagTone = ask.kind === 'gate' || ask.kind === 'release' ? 'clay' : ask.kind === 'plan' || ask.kind === 'proposal' ? 'plum' : 'sun';
  return <Tag tone={tone}>{`Decision · ${ask.kind}`}</Tag>;
}

/** One compact ruled row: a title, a line under it, optional bottom track, and what sits at its right edge. */
export function Row(props: {
  href?: string;
  rail?: 'sun' | 'leaf' | 'sky' | 'plum' | 'clay' | 'ink' | 'soft';
  title: ComponentChildren;
  sub?: ComponentChildren;
  bottom?: ComponentChildren;
  right?: ComponentChildren;
}) {
  const cls = props.rail ? `row rail-${props.rail}` : 'row';
  const inside = (
    <>
      <span class="title">{props.title}</span>
      {props.sub && <span class="sub">{props.sub}</span>}
      {props.right && <span class="right">{props.right}</span>}
      {props.bottom}
    </>
  );
  return props.href ? (
    <a class={cls} href={props.href}>
      {inside}
    </a>
  ) : (
    <div class={cls}>{inside}</div>
  );
}

/** A sheet that rises over the screen with a title and a Done button, or Cancel on a `form`, whose closing keeps nothing; Escape or a tap on the dimmed screen closes it too. It sits above the on-screen keyboard. It is drawn on the body: a swiped card is a layer of its own, which would clip it and take its drags for swipes. */
export function Sheet(props: { title: string; form?: boolean; onClose: () => void; children: ComponentChildren }) {
  const { onClose } = props;
  const sheet = useRef<HTMLDivElement>(null);
  const [bottom, setBottom] = useState<number>();
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const follow = () => {
      setBottom(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop));
      const focused = document.activeElement;
      if (focused && sheet.current?.contains(focused)) focused.scrollIntoView?.({ block: 'nearest' });
    };
    follow();
    viewport.addEventListener('resize', follow);
    viewport.addEventListener('scroll', follow);
    return () => {
      viewport.removeEventListener('resize', follow);
      viewport.removeEventListener('scroll', follow);
    };
  }, []);
  // The focus moves into the sheet and stays there, the page behind it being inert, and goes back to where it was.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const page = document.getElementById('app');
    page?.setAttribute('inert', '');
    (sheet.current?.querySelector<HTMLElement>('input, textarea') ?? sheet.current)?.focus();
    return () => {
      if (document.querySelectorAll('.dim').length <= 1) page?.removeAttribute('inert');
      if (before !== document.body) before?.focus?.();
    };
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div
      class="dim"
      style={bottom === undefined ? undefined : { bottom: `${bottom}px` }}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={sheet}
        class="sheet"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        onFocusIn={(event) => (event.target as HTMLElement).scrollIntoView?.({ block: 'nearest' })}
      >
        <header>
          <h2>{props.title}</h2>
          <button type="button" class={props.form ? undefined : 'primary'} onClick={onClose}>
            {props.form ? 'Cancel' : 'Done'}
          </button>
        </header>
        {props.children}
      </div>
    </div>,
    document.body,
  );
}

/** A small square picture or document tile that opens full-size inline in the in-app AttachmentViewer. */
export function Thumb(props: { file: Attachment; href: string }) {
  const { file, href } = props;
  const [open, setOpen] = useState(false);
  const inline = isPicture(file) || isFilm(file) || isMarkdown(file);
  if (!inline) {
    return (
      <a class="thumb" href={href} target="_blank" rel="noreferrer">
        <span>{file.name}</span>
      </a>
    );
  }
  return (
    <>
      <button type="button" class="thumb" aria-label={`Open ${file.name}`} onClick={() => setOpen(true)}>
        {isPicture(file) ? <img src={href} alt={file.name} loading="lazy" /> : <span>{file.name}</span>}
      </button>
      {open && <AttachmentViewer file={file} onClose={() => setOpen(false)} />}
    </>
  );
}
