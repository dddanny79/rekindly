import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Organization, Person } from '@app/shared';
import i18n from '@/i18n';
import { App } from '@/app';
import { mockApi, SIGNED_IN } from '@/test/fetch-mock';

const jana: Person = {
  id: 'p1',
  spaceId: 's1',
  displayName: 'Jana Berger',
  initials: 'JB',
  prefix: null,
  firstName: 'Jana',
  middleName: null,
  lastName: 'Berger',
  suffix: null,
  nickname: null,
  maidenName: null,
  pronouns: null,
  birthday: null,
  summary: null,
  metWhere: null,
  metWhen: null,
  metThrough: null,
  photoUrl: null,
  favorite: false,
  listed: true,
  contactRhythmSince: null,
  relatedTo: null,
  contactEveryDays: null,
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  contactPoints: [],
  addresses: [],
  affiliations: [],
  relationships: [],
  tags: [],
  fields: [],
  facts: [],
  questions: [],
  dates: [],
  reminders: [],
  lastContact: null,
};

const acme: Organization = {
  id: 'o1',
  spaceId: 's1',
  parentId: null,
  name: 'Acme GmbH',
  kind: null,
  website: null,
  notes: null,
  path: [{ id: 'o1', name: 'Acme GmbH' }],
  children: [],
  currentMembers: [],
  formerMembers: [],
  addresses: [],
  fields: [],
};

const renderAt = (path: string) =>
  render(<App history={createMemoryHistory({ initialEntries: [path] })} />);

/** The tab comes back to the front: the browser asks for fresh data. */
const tabComesBack = () => document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));

describe('a person page', () => {
  beforeEach(() => i18n.changeLanguage('en'));
  afterEach(() => vi.unstubAllGlobals());

  it('stays on screen when a background refresh fails (offline, server restarting)', async () => {
    let calls = 0;
    mockApi(SIGNED_IN, {
      'GET /api/v1/people/p1': () =>
        ++calls === 1
          ? Response.json(jana)
          : Response.json({ error: 'internal_error' }, { status: 500 }),
    });
    renderAt('/people/p1');
    expect(await screen.findByRole('heading', { level: 1, name: /Jana Berger/ })).toBeVisible();

    tabComesBack();
    await waitFor(() => expect(calls).toBeGreaterThan(1));
    // Give the failed request time to settle into the cache, then look again.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: /Jana Berger/ })).toBeVisible();
  });

  it('a first load that fails says so and offers to try again', async () => {
    let failing = true;
    mockApi(SIGNED_IN, {
      'GET /api/v1/people/p1': () =>
        failing ? Response.json({ error: 'internal_error' }, { status: 500 }) : Response.json(jana),
    });
    renderAt('/people/p1');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/something went wrong/i);
    expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
    failing = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1, name: /Jana Berger/ })).toBeVisible();
  });

  it('says "not found" for a person who does not exist', async () => {
    mockApi(SIGNED_IN, {
      'GET /api/v1/people/p1': () => Response.json({ error: 'not_found' }, { status: 404 }),
    });
    renderAt('/people/p1');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
  });

  it('says "not found" when the person is deleted while the page is open', async () => {
    let calls = 0;
    mockApi(SIGNED_IN, {
      'GET /api/v1/people/p1': () =>
        ++calls === 1
          ? Response.json(jana)
          : Response.json({ error: 'not_found' }, { status: 404 }),
    });
    renderAt('/people/p1');
    expect(await screen.findByRole('heading', { level: 1, name: /Jana Berger/ })).toBeVisible();
    tabComesBack();
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
  });
});

describe('an organization page', () => {
  beforeEach(() => i18n.changeLanguage('en'));
  afterEach(() => vi.unstubAllGlobals());
  const orgHeading = { level: 1, name: /Acme GmbH/ } as const;

  it('stays on screen when a background refresh fails', async () => {
    let calls = 0;
    mockApi(SIGNED_IN, {
      'GET /api/v1/organizations/o1': () =>
        ++calls === 1
          ? Response.json(acme)
          : Response.json({ error: 'internal_error' }, { status: 500 }),
    });
    renderAt('/organizations/o1');
    expect(await screen.findByRole('heading', orgHeading)).toBeVisible();
    tabComesBack();
    await waitFor(() => expect(calls).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', orgHeading)).toBeVisible();
  });

  it('says "not found" for an organization that does not exist', async () => {
    mockApi(SIGNED_IN, {
      'GET /api/v1/organizations/o1': () => Response.json({ error: 'not_found' }, { status: 404 }),
    });
    renderAt('/organizations/o1');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
  });

  it('a first load that fails says so and offers to try again', async () => {
    let failing = true;
    mockApi(SIGNED_IN, {
      'GET /api/v1/organizations/o1': () =>
        failing ? Response.json({ error: 'internal_error' }, { status: 500 }) : Response.json(acme),
    });
    renderAt('/organizations/o1');
    expect(await screen.findByRole('alert')).toHaveTextContent(/something went wrong/i);
    expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
    failing = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', orgHeading)).toBeVisible();
  });
});
