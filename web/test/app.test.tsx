import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, href, parse } from '../src/app';
import { client } from '../src/client';
import { detail, inbox, iosApp, line, quiet } from '../src/fixtures';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the app shell', () => {
  it('reads the screen from the hash, keys with slashes included', () => {
    expect(parse('')).toEqual({ screen: 'now' });
    expect(parse(href.now('Dev'))).toEqual({ screen: 'now', project: 'Dev' });
    expect(parse(href.now('No project'))).toEqual({ screen: 'now', project: 'No project' });
    expect(parse('#/?project=Gardening')).toEqual({ screen: 'now' });
    expect(parse(href.inbox())).toEqual({ screen: 'inbox' });
    expect(parse(href.inbox('Kite', 'tasks'))).toEqual({ screen: 'inbox', project: 'Kite', list: 'tasks' });
    expect(parse(href.search('faster sync'))).toEqual({ screen: 'search', text: 'faster sync' });
    expect(parse(href.detail('acme/app/alpha'))).toEqual({ screen: 'detail', key: 'acme/app/alpha' });
    expect(parse(href.review('acme/app/alpha/gate'))).toEqual({ screen: 'review', key: 'acme/app/alpha/gate' });
    expect(parse(href.review('acme/app/alpha/gate', 'plan:acme/app/alpha'))).toEqual({
      screen: 'review',
      key: 'acme/app/alpha/gate',
      from: 'plan:acme/app/alpha',
    });
  });
  it('draws the two tabs, marks the one it is on, and keeps the project between them', () => {
    location.hash = href.inbox('Dev');
    render(<App />);
    expect(screen.getByRole('link', { name: 'Inbox' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Now' }).getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('link', { name: 'Now' }).getAttribute('href')).toBe('#/?project=Dev');
    expect(screen.queryByText('Plans')).toBeNull();
  });
  it('opens a plan with the focus in its page, and goes back to the project it came from', async () => {
    vi.spyOn(client, 'inbox').mockResolvedValue(inbox);
    vi.spyOn(client, 'plan').mockResolvedValue(detail);
    vi.spyOn(client, 'now').mockResolvedValue({ ...quiet, moving: [{ ...line({ title: 'iOS app', state: 'moving' }), key: iosApp.key }] });
    location.hash = href.now('Kite');
    render(<App />);
    fireEvent.click(await screen.findByRole('link', { name: /iOS app/ }));
    location.hash = href.detail(iosApp.key);
    await screen.findByRole('heading', { level: 1, name: 'iOS app' });
    expect(document.activeElement).toBe(document.querySelector('main'));
    expect(document.title).toBe('Plan · Lasso');
    expect(screen.getByRole('link', { name: '‹ Now' }).getAttribute('href')).toBe('#/?project=Kite');
    await waitFor(() => expect(screen.getByLabelText('4 open')).toBeTruthy());
  });
});
