import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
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
});
