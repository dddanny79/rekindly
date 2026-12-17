import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TodayResponse } from '@app/shared';
import i18n from '@/i18n';
import { App } from '@/app';
import { toDateOnly } from '@/lib/dates';
import { mockApi, SIGNED_IN } from '@/test/fetch-mock';

const today = (backup: TodayResponse['backup']): TodayResponse => ({
  date: toDateOnly(new Date()),
  reminders: [],
  birthdays: [],
  dates: [],
  overdueContacts: [],
  recent: [],
  backup,
  syncDeletions: null,
});

describe('the backup notice on Today', () => {
  beforeEach(() => i18n.changeLanguage('en'));
  afterEach(() => vi.unstubAllGlobals());

  it('says that rotation is paused after a much smaller backup, and lets the user confirm', async () => {
    let paused = true;
    let resumed = 0;
    mockApi(SIGNED_IN, {
      [`GET /api/v1/today?date=${toDateOnly(new Date())}`]: () =>
        Response.json(today(paused ? { state: 'paused', at: '2026-12-16T03:00:00.000Z' } : null)),
      'POST /api/v1/backup/rotation/resume': () => {
        resumed += 1;
        paused = false;
        return Response.json({
          lastRunAt: null,
          lastSuccessAt: null,
          lastError: null,
          lastErrorAt: null,
          lastFile: null,
          lastSize: null,
          rotationPausedAt: null,
          rotationPausedFile: null,
          rotationReferenceSize: null,
        });
      },
    });
    render(<App history={createMemoryHistory({ initialEntries: ['/'] })} />);
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent(/much smaller than the one before/);
    await userEvent.click(screen.getByRole('button', { name: 'The smaller size is right' }));
    await waitFor(() => expect(resumed).toBe(1));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('shows an error when confirming fails', async () => {
    mockApi(SIGNED_IN, {
      [`GET /api/v1/today?date=${toDateOnly(new Date())}`]: () =>
        Response.json(today({ state: 'paused', at: '2026-12-16T03:00:00.000Z' })),
      'POST /api/v1/backup/rotation/resume': () =>
        Response.json({ error: 'internal_error' }, { status: 500 }),
    });
    render(<App history={createMemoryHistory({ initialEntries: ['/'] })} />);
    await userEvent.click(await screen.findByRole('button', { name: 'The smaller size is right' }));
    expect(await screen.findByText(/something went wrong/i)).toBeInTheDocument();
  });
});
