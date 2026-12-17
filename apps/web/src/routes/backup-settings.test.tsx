import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackupSettings } from '@app/shared';
import i18n from '@/i18n';
import { App } from '@/app';
import { mockApi, SIGNED_IN } from '@/test/fetch-mock';

const settings = (
  patch: Partial<BackupSettings['status']> = {},
  legacyKeep: number | null = null,
) =>
  ({
    configured: true,
    enabled: true,
    kind: 'webdav',
    hour: 3,
    webdav: { url: 'https://x.example/dav/', username: 'u', hasPassword: true },
    s3: null,
    hasPassphrase: true,
    legacyKeep,
    status: {
      lastRunAt: '2026-12-16T03:00:00.000Z',
      lastSuccessAt: '2026-12-16T03:00:00.000Z',
      lastError: null,
      lastErrorAt: null,
      lastFile: 'rekindly-2026-12-16T03-00-00Z.backup',
      lastSize: 4096,
      rotationPausedAt: null,
      rotationPausedFile: null,
      rotationReferenceSize: null,
      rotationError: null,
      rotationUnverified: false,
      ...patch,
    },
  }) satisfies BackupSettings;

describe('backup settings', () => {
  beforeEach(() => i18n.changeLanguage('en'));
  afterEach(() => vi.unstubAllGlobals());
  const open = () =>
    render(<App history={createMemoryHistory({ initialEntries: ['/settings/data'] })} />);

  it('shows a paused rotation and a rotation problem next to the last backup', async () => {
    mockApi(SIGNED_IN, {
      'GET /api/v1/backup': () =>
        Response.json(
          settings({
            rotationPausedAt: '2026-12-16T03:00:00.000Z',
            rotationError: 'HTTP 403',
          }),
        ),
    });
    open();
    expect(await screen.findByText(/much smaller than the one before/)).toBeInTheDocument();
    expect(screen.getByText(/could not be removed from the target/)).toBeInTheDocument();
    expect(screen.getByText(/HTTP 403/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'The smaller size is right' })).toBeVisible();
  });

  it('says that an earlier "keep N" still applies until the settings are saved', async () => {
    mockApi(SIGNED_IN, {
      'GET /api/v1/backup': () => Response.json(settings({}, 30)),
    });
    open();
    expect(await screen.findByText(/newest 30 backups still applies/)).toBeInTheDocument();
  });

  it('does not mention either when there is nothing to say', async () => {
    mockApi(SIGNED_IN, { 'GET /api/v1/backup': () => Response.json(settings()) });
    open();
    expect(await screen.findByText(/The newest backup of each of the last 7 days/)).toBeVisible();
    expect(screen.queryByText(/still applies/)).not.toBeInTheDocument();
    expect(screen.queryByText(/much smaller/)).not.toBeInTheDocument();
  });

  it('marks which backups are from this server when several servers share the folder', async () => {
    mockApi(SIGNED_IN, {
      'GET /api/v1/backup': () => Response.json(settings()),
      'GET /api/v1/backup/files': () =>
        Response.json({
          files: [
            {
              name: 'rekindly-a.backup',
              size: 4096,
              modified: '2026-12-16T03:00:00.000Z',
              thisServer: true,
            },
            {
              name: 'rekindly-b.backup',
              size: 4096,
              modified: '2026-12-15T03:00:00.000Z',
              thisServer: false,
            },
            {
              name: 'rekindly-c.backup',
              size: 4096,
              modified: '2026-12-14T03:00:00.000Z',
              thisServer: null,
            },
          ],
        }),
    });
    open();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Show backups at the target' }),
    );
    expect(await screen.findByText(/From this server/)).toBeInTheDocument();
    expect(screen.getAllByText(/From another server/)).toHaveLength(1);
  });

  it('says when the size of the new backup could not be checked, apart from failed deletes', async () => {
    mockApi(SIGNED_IN, {
      'GET /api/v1/backup': () => Response.json(settings({ rotationUnverified: true })),
    });
    open();
    expect(await screen.findByText(/its size could not be checked/)).toBeInTheDocument();
    expect(screen.queryByText(/could not be removed/)).not.toBeInTheDocument();
  });
});
