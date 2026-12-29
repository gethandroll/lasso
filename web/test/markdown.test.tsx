import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../src/client';
import { Markdown } from '../src/ui/markdown';
import { PlanDocCard } from '../src/ui/viewer';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Markdown and Mermaid renderer', () => {
  it('renders headings, lists, tables, and safe links without raw HTML injection', () => {
    render(
      <Markdown
        text={`# Plan Goal\n\nShip **fast** with [docs](https://example.com) and [bad](javascript:alert(1)).\n\n| Col | Val |\n|---|---|\n| A | 1 |\n`}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Plan Goal' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'docs' }).getAttribute('href')).toBe('https://example.com');
    expect(screen.queryByRole('link', { name: 'bad' })).toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('renders a mermaid flowchart code block as an SVG diagram', () => {
    render(<Markdown text={'```mermaid\nflowchart LR\n  A["Idea"] -->|"propose"| B["Plan"]\n  B --> C["Ship"]\n```'} />);
    const svg = screen.getByRole('img', { name: /Diagram: Idea to Plan to Ship/ });
    expect(svg.querySelectorAll('rect').length).toBe(3);
    expect(svg.querySelectorAll('line').length).toBe(2);
  });

  it('PlanDocCard loads R2 markdown inline and opens full reader sheet', async () => {
    vi.spyOn(client, 'fileText').mockResolvedValue('# Full Spec\n\nDetails inside Lasso.');
    render(<PlanDocCard doc={{ key: 'acme/app/p/plan.md', path: 'docs/plans/PLAN-p.md' }} />);
    await screen.findByText('Details inside Lasso.');
    fireEvent.click(screen.getByRole('button', { name: 'Read full plan' }));
    const reader = screen.getByRole('dialog', { name: 'docs/plans/PLAN-p.md' });
    expect(reader.querySelector('.md.reader')).toBeTruthy();
  });
});
