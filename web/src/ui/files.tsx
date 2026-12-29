import { useEffect, useRef, useState } from 'preact/hooks';
import type { Attachment } from '../../../src/shared/records';
import { client } from '../client';
import { AttachmentViewer, isFilm, isMarkdown, isPicture } from './viewer';

/** How many files to look at, and how many others, show at first: the rest wait behind a tap, so the answers stay near the question. */
const SHOWN = 2;

/** A film that plays where it stands, muted, once it comes into view; nothing of it is read before. */
export function Film({ file }: { file: Attachment }) {
  const video = useRef<HTMLVideoElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const watch = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      watch.disconnect();
      setSeen(true);
    });
    watch.observe(video.current!);
    return () => watch.disconnect();
  }, []);
  return (
    <video
      ref={video}
      muted
      playsInline
      controls
      autoplay={!matchMedia('(prefers-reduced-motion: reduce)').matches}
      preload="metadata"
      src={seen ? client.fileUrl(file) : undefined}
      aria-label={file.name}
    />
  );
}

/** A picture, opened full size on a tap, or a film, in a box whose height is set before it loads so the answers below never move. */
function Look({ file, open }: { file: Attachment; open: () => void }) {
  return (
    <figure class="look" data-name={file.name}>
      {isFilm(file) ? (
        <Film file={file} />
      ) : (
        <button type="button" aria-label={`Open ${file.name}`} onClick={open}>
          <img src={client.fileUrl(file)} alt={file.name} loading="lazy" draggable={false} />
        </button>
      )}
      <figcaption>{file.name}</figcaption>
    </figure>
  );
}

function Row({ file, open }: { file: Attachment; open: () => void }) {
  return isMarkdown(file) ? (
    <button type="button" class="go" data-name={file.name} onClick={open}>
      <span>{file.name}</span>
      <span class="ar">›</span>
    </button>
  ) : (
    <a class="go" data-name={file.name} href={client.fileUrl(file)} target="_blank" rel="noreferrer">
      <span>{file.name}</span>
      <span class="ar">↗</span>
    </a>
  );
}

/** The files of an ask, on its card and its review: pictures and films first, then a named row for each other file. */
export function Files({ files }: { files: Attachment[] }) {
  const [all, setAll] = useState(false);
  const [opened, setOpened] = useState<Attachment>();
  if (files.length === 0) return null;
  const some = (list: Attachment[]) => (all ? list : list.slice(0, SHOWN));
  const looks = some(files.filter((file) => isPicture(file) || isFilm(file)));
  const rows = some(files.filter((file) => !isPicture(file) && !isFilm(file)));
  const more = files.length - looks.length - rows.length;
  return (
    <div class="files">
      {looks.length > 0 && (
        <div class="looks">
          {looks.map((file) => (
            <Look key={file.key ?? file.url} file={file} open={() => setOpened(file)} />
          ))}
        </div>
      )}
      {rows.length > 0 && (
        <div class="rows">
          {rows.map((file) => (
            <Row key={file.key ?? file.url} file={file} open={() => setOpened(file)} />
          ))}
        </div>
      )}
      {more > 0 && (
        <button type="button" class="more" onClick={() => setAll(true)}>
          Show {more} more {more === 1 ? 'file' : 'files'}
        </button>
      )}
      {opened && <AttachmentViewer file={opened} onClose={() => setOpened(undefined)} />}
    </div>
  );
}
