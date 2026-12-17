import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { App } from '@/app';
import { mockApi, SIGNED_IN } from '@/test/fetch-mock';

const saved = {
  provider: 'openai',
  baseUrl: 'http://127.0.0.1:1234/v1',
  model: 'qwen3-8b',
  hasApiKey: true,
  cloud: false,
  target: '127.0.0.1',
};

describe('AI settings: the stored key', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    mockApi(SIGNED_IN, {
      'GET /api/v1/ai': () => Response.json(saved),
      'GET /api/v1/spaces': () => Response.json({ spaces: [] }),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('says a new key is needed when the server or provider changes', async () => {
    render(<App history={createMemoryHistory({ initialEntries: ['/settings/ai'] })} />);
    const key = await screen.findByLabelText('API key (not needed for LM Studio and Ollama)');
    const hint = /Enter the key again for this provider and server/;
    expect(key).toHaveAttribute('placeholder', 'stored');
    expect(screen.queryByText(hint)).not.toBeInTheDocument();

    // Same server, another path: the key stays.
    const address = screen.getByLabelText('Server address');
    await userEvent.clear(address);
    await userEvent.type(address, 'http://127.0.0.1:1234/other/v1');
    expect(screen.queryByText(hint)).not.toBeInTheDocument();

    // Another server: it does not get the stored key, and the page says so.
    await userEvent.clear(address);
    await userEvent.type(address, 'https://api.openai.com/v1');
    expect(screen.getByText(hint)).toBeInTheDocument();
    expect(key).toHaveAttribute('placeholder', '');

    // Typing the key for it is the answer.
    await userEvent.type(key, 'sk-new');
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
  });

  it('with AI off, a saved key is only kept for the same provider and server', async () => {
    mockApi(SIGNED_IN, {
      'GET /api/v1/ai': () =>
        Response.json({ ...saved, provider: 'off', baseUrl: null, model: null, target: null }),
      'GET /api/v1/spaces': () => Response.json({ spaces: [] }),
    });
    render(<App history={createMemoryHistory({ initialEntries: ['/settings/ai'] })} />);
    await userEvent.click(await screen.findByRole('radio', { name: 'OpenAI-compatible' }));
    expect(screen.getByText(/same provider and server as before/)).toBeInTheDocument();
    expect(
      screen.queryByText(/Enter the key again for this provider and server/),
    ).not.toBeInTheDocument();
  });
});
