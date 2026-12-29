import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../src/client';
import { line } from '../src/fixtures';
import { SearchScreen } from '../src/search/index';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const type = (value: string) => fireEvent.input(screen.getByLabelText('Search every plan'), { target: { value } });

describe('search', () => {
  it('starts with the focus in its field and asks nothing until something is typed', () => {
    const search = vi.spyOn(client, 'search');
    render(<SearchScreen changed={0} />);
    expect(document.activeElement).toBe(screen.getByLabelText('Search every plan'));
    expect(screen.getByRole('status').textContent).toContain('Finished, parked and dropped plans are here');
    expect(search).not.toHaveBeenCalled();
  });
  it('lists what it found, each with its state as a word: a parked plan says parked', async () => {
    vi.spyOn(client, 'search').mockResolvedValue({
      plans: [line({ title: 'Rain cover', state: 'idle', stage: 'parked' }), line({ title: 'Rain map', state: 'finished', stage: 'done' })],
      total: 40,
    });
    render(<SearchScreen changed={0} />);
    type('rain');
    await screen.findByText('Rain cover');
    expect([...document.querySelectorAll('.tag')].map((tag) => tag.textContent)).toEqual(['parked', 'finished']);
    expect(screen.getByRole('status').textContent).toBe('40 plans found');
    expect(screen.getByText('38 more: add a word to narrow it.')).toBeTruthy();
    expect(location.hash).toBe('#/search?q=rain');
  });
  it('asks once the typing rests, for the last words only', async () => {
    const search = vi.spyOn(client, 'search').mockResolvedValue({ plans: [], total: 0 });
    render(<SearchScreen changed={0} />);
    type('ra');
    type('rain');
    await screen.findByText('No plan has “rain”');
    expect(search.mock.calls).toEqual([['rain']]);
  });
  it('comes back to the words in the address, and says what failed', async () => {
    const search = vi.spyOn(client, 'search').mockRejectedValue(new Error('the store is asleep'));
    render(<SearchScreen changed={0} text="rain" />);
    await waitFor(() => expect(search).toHaveBeenCalledWith('rain'));
    await screen.findByText(/Could not search: the store is asleep/);
  });
});
