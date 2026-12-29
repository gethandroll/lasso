import { useEffect, useState } from 'preact/hooks';
import { githubBlob } from '../../../src/shared/github';
import type { Attachment, PlanDoc } from '../../../src/shared/records';
import { client } from '../client';
import { Film } from './files';
import { Sheet } from './index';
import { Markdown } from './markdown';

export const isPicture = (file: Attachment) => file.type.startsWith('image/');
export const isFilm = (file: Attachment) => file.type.startsWith('video/');
export const isMarkdown = (file: Attachment) => file.type === 'text/markdown' || file.name.toLowerCase().endsWith('.md');

/** In-app modal lightbox for images, SVGs, films, and Markdown files — stays inside the installed PWA. */
export function AttachmentViewer({ file, onClose }: { file: Attachment; onClose: () => void }) {
  const url = client.fileUrl(file);
  const markdown = isMarkdown(file);
  const [text, setText] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!markdown) return;
    let active = true;
    client.fileText(url).then(
      (body) => {
        if (active) setText(body);
      },
      (err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      active = false;
    };
  }, [url, markdown]);

  return (
    <Sheet title={file.name} onClose={onClose}>
      {isPicture(file) && <img class="lightbox-img" src={url} alt={file.name} />}
      {isFilm(file) && (
        <div class="lightbox-film">
          <Film file={file} />
        </div>
      )}
      {markdown && text !== undefined && <Markdown text={text} className="reader" />}
      {markdown && text === undefined && !error && <p class="note">Reading {file.name}…</p>}
      {error && <p class="error">Could not load file: {error}</p>}
      {!isPicture(file) && !isFilm(file) && !markdown && (
        <p class="note">
          Preview is not inline for {file.type}.{' '}
          <a class="btn" href={url} target="_blank" rel="noreferrer">
            Open file ↗
          </a>
        </p>
      )}
      <div class="foot">
        <a class="btn" href={url} target="_blank" rel="noreferrer">
          Open raw ↗
        </a>
        <button type="button" class="primary" onClick={onClose}>
          Close
        </button>
      </div>
    </Sheet>
  );
}

/**
 * Living Plan Document reader embedded directly in Plan Detail & Ask Review:
 * reads the plan's markdown doc (Lasso's copy, or a GitHub file link through the Worker), shows a readable rendered preview inline unless told not to, and opens a full reader sheet on tap.
 */
export function PlanDocCard({ doc, label = 'Plan document', preview = true }: { doc: PlanDoc; label?: string; preview?: boolean }) {
  const url = doc.key ? `/api/files/${encodeURIComponent(doc.key)}` : doc.url;
  const readable = Boolean(doc.key || (doc.url && githubBlob(doc.url)));
  const [text, setText] = useState<string>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!url || !readable) return;
    let active = true;
    client.fileText(url).then(
      (body) => {
        if (active) setText(body);
      },
      (err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      active = false;
    };
  }, [url, readable]);

  return (
    <>
      <div class="doc-card">
        <div class="doc-card-hd">
          <span>
            {label}
            {doc.path ? ` · ${doc.path}` : ''}
          </span>
          {text !== undefined ? (
            <button type="button" onClick={() => setOpen(true)}>
              Read full plan
            </button>
          ) : (
            url && (
              <a class="btn" style={{ minHeight: '32px', padding: '0 10px', fontSize: '12px' }} href={url} target="_blank" rel="noreferrer">
                Open ↗
              </a>
            )
          )}
        </div>
        {preview && text !== undefined && (
          <div class="doc-card-body">
            <Markdown text={text} />
          </div>
        )}
        {error && <p class="error">Could not read plan doc: {error}</p>}
      </div>
      {open && text !== undefined && (
        <Sheet title={doc.path ?? label} onClose={() => setOpen(false)}>
          <Markdown text={text} className="reader" />
        </Sheet>
      )}
    </>
  );
}
