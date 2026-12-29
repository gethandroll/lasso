import { marked, type Token, type Tokens } from 'marked';
import type { ComponentChildren } from 'preact';
import { Fragment } from 'preact';

/** Lightweight, square-cornered SVG renderer for Mermaid flowcharts (no 2.5MB runtime bundle). */
function MermaidBlock({ source }: { source: string }) {
  const lines = source
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'));
  const header = lines[0] ?? '';
  const isFlow = /^(flowchart|graph)\s+(LR|RL|TD|TB|BT)/i.test(header);
  if (!isFlow) {
    return (
      <pre>
        <code>{source}</code>
      </pre>
    );
  }
  const horizontal = /\b(LR|RL)\b/i.test(header);
  const labels = new Map<string, string>();
  const edges: { from: string; to: string; label?: string }[] = [];

  const parseNode = (raw: string): string => {
    const m = /^([\w-]+)\s*(?:\["([^"]+)"\]|\[([^\]]+)\]|\("([^"]+)"\)|\(([^)]+)\)|\{"([^"]+)"\}|\{([^}]+)\})?/.exec(raw.trim());
    if (!m) return raw.trim();
    const id = m[1]!;
    const text = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? m[7];
    if (text) labels.set(id, text);
    else if (!labels.has(id)) labels.set(id, id);
    return id;
  };

  for (const line of lines.slice(1)) {
    const edgeMatch = /^(.+?)\s*(?:--+>\s*\|([^|]+)\||--+\s*"?([^"|]+?)"?\s*--+>|--+>)\s*(.+)$/.exec(line);
    if (!edgeMatch) continue;
    const from = parseNode(edgeMatch[1]!);
    const to = parseNode(edgeMatch[4]!);
    const edgeLabel = (edgeMatch[2] ?? edgeMatch[3])?.replace(/^"|"$/g, '').trim();
    edges.push({ from, to, label: edgeLabel });
  }

  const ids = [...labels.keys()];
  if (ids.length === 0) {
    return (
      <pre>
        <code>{source}</code>
      </pre>
    );
  }

  const BOX_W = 132;
  const BOX_H = 42;
  const GAP = horizontal ? 56 : 36;
  const PAD = 12;
  const pos = new Map<string, { x: number; y: number }>();
  ids.forEach((id, i) => {
    pos.set(id, horizontal ? { x: PAD + i * (BOX_W + GAP), y: PAD + 14 } : { x: PAD, y: PAD + i * (BOX_H + GAP) });
  });
  const width = horizontal ? PAD * 2 + ids.length * BOX_W + Math.max(0, ids.length - 1) * GAP : PAD * 2 + BOX_W + 140;
  const height = horizontal ? PAD * 2 + BOX_H + 28 : PAD * 2 + ids.length * BOX_H + Math.max(0, ids.length - 1) * GAP;
  const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

  return (
    <div class="mermaid-box">
      <svg role="img" aria-label={`Diagram: ${ids.map((id) => labels.get(id)).join(' to ')}`} width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        <defs>
          <marker id="lasso-arr" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M0,1 L7,4 L0,7 Z" fill="var(--line)" />
          </marker>
        </defs>
        {edges.map((e, idx) => {
          const a = pos.get(e.from);
          const b = pos.get(e.to);
          if (!a || !b) return null;
          const x1 = horizontal ? a.x + BOX_W : a.x + BOX_W / 2;
          const y1 = horizontal ? a.y + BOX_H / 2 : a.y + BOX_H;
          const x2 = horizontal ? b.x : b.x + BOX_W / 2;
          const y2 = horizontal ? b.y + BOX_H / 2 : b.y;
          const mx = (x1 + x2) / 2;
          const my = (y1 + y2) / 2;
          return (
            <g key={idx}>
              <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--line)" stroke-width="1.5" marker-end="url(#lasso-arr)" />
              {e.label && (
                <text
                  x={horizontal ? mx : x1 + 8}
                  y={horizontal ? my - 6 : my + 4}
                  text-anchor={horizontal ? 'middle' : 'start'}
                  font-size="10"
                  fill="var(--mute)"
                >
                  {cut(e.label, 18)}
                </text>
              )}
            </g>
          );
        })}
        {ids.map((id, idx) => {
          const p = pos.get(id)!;
          const fill = idx === 0 ? 'var(--sunbg)' : idx === ids.length - 1 ? 'var(--leafbg)' : 'var(--card)';
          return (
            <g key={id}>
              <rect x={p.x} y={p.y} width={BOX_W} height={BOX_H} fill={fill} stroke="var(--line)" stroke-width="1.5" />
              <text x={p.x + BOX_W / 2} y={p.y + BOX_H / 2 + 4} text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--ink)">
                {cut(labels.get(id) ?? id, 19)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function renderInline(tokens: Token[] | undefined): ComponentChildren {
  if (!tokens) return null;
  return tokens.map((token, idx) => {
    switch (token.type) {
      case 'text': {
        const t = token as Tokens.Text;
        return t.tokens ? <Fragment key={idx}>{renderInline(t.tokens)}</Fragment> : <Fragment key={idx}>{t.text}</Fragment>;
      }
      case 'strong':
        return <strong key={idx}>{renderInline((token as Tokens.Strong).tokens)}</strong>;
      case 'em':
        return <em key={idx}>{renderInline((token as Tokens.Em).tokens)}</em>;
      case 'del':
        return <del key={idx}>{renderInline((token as Tokens.Del).tokens)}</del>;
      case 'codespan':
        return <code key={idx}>{(token as Tokens.Codespan).text}</code>;
      case 'br':
        return <br key={idx} />;
      case 'link': {
        const link = token as Tokens.Link;
        const safe = /^(https?:\/\/|mailto:|#\/)/i.test(link.href) ? link.href : undefined;
        return safe ? (
          <a key={idx} href={safe} target={safe.startsWith('#') ? undefined : '_blank'} rel={safe.startsWith('#') ? undefined : 'noreferrer'}>
            {renderInline(link.tokens)}
          </a>
        ) : (
          <Fragment key={idx}>{renderInline(link.tokens)}</Fragment>
        );
      }
      default:
        return <Fragment key={idx}>{'text' in token ? String(token.text) : ''}</Fragment>;
    }
  });
}

function renderBlocks(tokens: Token[]): ComponentChildren {
  return tokens.map((token, idx) => {
    switch (token.type) {
      case 'heading': {
        const h = token as Tokens.Heading;
        const body = renderInline(h.tokens);
        if (h.depth === 1) return <h1 key={idx}>{body}</h1>;
        if (h.depth === 2) return <h2 key={idx}>{body}</h2>;
        if (h.depth === 3) return <h3 key={idx}>{body}</h3>;
        return <h4 key={idx}>{body}</h4>;
      }
      case 'paragraph':
        return <p key={idx}>{renderInline((token as Tokens.Paragraph).tokens)}</p>;
      case 'blockquote':
        return <blockquote key={idx}>{renderBlocks((token as Tokens.Blockquote).tokens)}</blockquote>;
      case 'list': {
        const list = token as Tokens.List;
        const Tag = list.ordered ? 'ol' : 'ul';
        return (
          <Tag key={idx}>
            {list.items.map((item, i) => (
              <li key={i}>
                {item.task && <input type="checkbox" checked={item.checked} disabled style={{ minHeight: 'auto', marginRight: '6px' }} />}
                {renderBlocks(item.tokens)}
              </li>
            ))}
          </Tag>
        );
      }
      case 'code': {
        const code = token as Tokens.Code;
        if (code.lang?.toLowerCase() === 'mermaid') return <MermaidBlock key={idx} source={code.text} />;
        return (
          <pre key={idx}>
            <code>{code.text}</code>
          </pre>
        );
      }
      case 'table': {
        const tbl = token as Tokens.Table;
        return (
          <table key={idx}>
            <thead>
              <tr>
                {tbl.header.map((cell, c) => (
                  <th key={c}>{renderInline(cell.tokens)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tbl.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c}>{renderInline(cell.tokens)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      }
      case 'hr':
        return <hr key={idx} />;
      case 'space':
        return null;
      case 'text':
        return <Fragment key={idx}>{renderInline((token as Tokens.Text).tokens ?? [token])}</Fragment>;
      default:
        return null;
    }
  });
}

/** Safe, zero-dangerouslySetInnerHTML Markdown + Mermaid renderer using marked's GFM lexer. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const tokens = marked.lexer(text, { gfm: true, breaks: false });
  return <div class={className ? `md ${className}` : 'md'}>{renderBlocks(tokens)}</div>;
}
