import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TokenPanel } from './TokenPanel';
import type { TokenScope, TokenSummary, TokensView } from '../types';

vi.mock('../api', () => ({
  api: { tokens: vi.fn(), createToken: vi.fn(), revokeToken: vi.fn() },
}));

// eslint-disable-next-line import/first
import { api } from '../api';

const tokens = vi.mocked(api.tokens);
const createToken = vi.mocked(api.createToken);
const revokeToken = vi.mocked(api.revokeToken);

const SCOPES: TokenScope[] = ['bus:read', 'bus:write', 'mcp', 'inbox', 'chat'];

function token(name: string, over: Partial<TokenSummary> = {}): TokenSummary {
  return {
    id: name,
    name,
    scopes: ['bus:read', 'mcp'],
    agent: null,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    revokedAt: null,
    uses: 0,
    ...over,
  };
}

function view(over: Partial<TokensView> = {}): TokensView {
  return {
    scopes: SCOPES,
    tokens: [],
    audit: [],
    files: {
      tokens: '/home/someone/.connecture/tokens.json',
      legacy: '/home/someone/.connecture/mcp-token',
      audit: '/home/someone/.connecture/audit.jsonl',
    },
    ...over,
  };
}

let user: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  user = userEvent.setup();
});

async function open(): Promise<void> {
  render(<TokenPanel />);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Fill the mint form and press the button. */
async function mint(name: string): Promise<void> {
  await user.type(screen.getByPlaceholderText('name, e.g. hosted-agent'), name);
  await user.click(screen.getByRole('button', { name: 'Mint token' }));
}

describe('TokenPanel', () => {
  it('lists what exists, including the tokens it cannot revoke here', async () => {
    tokens.mockResolvedValue(
      view({
        tokens: [
          token('hosted-agent', { agent: 'hermes', uses: 12, lastUsedAt: new Date().toISOString() }),
          token('decommissioned', { revokedAt: new Date().toISOString() }),
          token('legacy', { legacy: true }),
        ],
      }),
    );

    await open();

    const live = screen.getByText('hosted-agent').closest('li') as HTMLElement;
    expect(within(live).getByText(/bound to/)).toBeInTheDocument();
    expect(within(live).getByText(/hermes/)).toBeInTheDocument();
    // The row also appends "last used", so match the count rather than the line.
    expect(within(live).getByText(/12 uses/)).toBeInTheDocument();
    expect(within(live).getByRole('button', { name: 'Revoke' })).toBeEnabled();

    const revoked = screen.getByText('decommissioned').closest('li') as HTMLElement;
    expect(within(revoked).getByText('revoked')).toBeInTheDocument();
    expect(within(revoked).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();

    // The legacy token is a file this API does not own, so no no-op button.
    const legacy = screen.getByText('legacy').closest('li') as HTMLElement;
    expect(within(legacy).getByText('not revocable here')).toBeInTheDocument();
    expect(within(legacy).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
  });

  it('refuses to mint an unnamed token, since the audit log would say nothing', async () => {
    tokens.mockResolvedValue(view());

    await open();
    await user.click(screen.getByRole('button', { name: 'Mint token' }));

    expect(createToken).not.toHaveBeenCalled();
    expect(screen.getByText(/a name is required/)).toBeInTheDocument();
  });

  it('mints with the defaults the server would have used, and shows the secret once', async () => {
    tokens.mockResolvedValue(view());
    createToken.mockResolvedValue({
      token: 'secret-shown-once',
      record: token('hosted-agent'),
      note: 'Stored hashed — this is the only time it is shown.',
    });

    await open();
    await mint('hosted-agent');

    expect(createToken).toHaveBeenCalledWith({ name: 'hosted-agent', scopes: ['bus:read', 'mcp'] });
    expect(screen.getByText('secret-shown-once')).toBeInTheDocument();
    expect(screen.getByText('hosted-agent — this is the only time this secret is shown.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('secret-shown-once')).not.toBeInTheDocument();
  });

  it('copies the secret it just showed, which is the point of showing it', async () => {
    tokens.mockResolvedValue(view());
    createToken.mockResolvedValue({
      token: 'secret-shown-once',
      record: token('hosted-agent'),
      note: 'note',
    });

    await open();
    await mint('hosted-agent');
    await user.click(screen.getByRole('button', { name: 'Copy token' }));

    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('sends the scopes that were actually ticked', async () => {
    tokens.mockResolvedValue(view());
    createToken.mockResolvedValue({ token: 's', record: token('t'), note: 'n' });

    await open();
    // `bus:write` on, `bus:read` off — the reverse of the default.
    await user.click(screen.getByLabelText(/bus:write/));
    await user.click(screen.getByLabelText(/bus:read/));
    await mint('narrow');

    expect(createToken).toHaveBeenCalledWith({ name: 'narrow', scopes: ['mcp', 'bus:write'] });
  });

  it('sets up a chat client with just its own identity, mcp and chat', async () => {
    tokens.mockResolvedValue(view({ agents: [
      { address: 'webmuse', name: 'Muse.ai web' },
      { address: 'hermes-bot', name: 'Hermes' },
      { address: 'studio/iris', name: 'Iris' },
    ] }));
    createToken.mockResolvedValue({ token: 's', record: token('t'), note: 'n' });
    await open();
    await user.click(screen.getByRole('button', { name: 'Use only MCP and chat' }));
    expect(screen.getByText(/Chat tools need an agent name/)).toBeVisible();
    const field = screen.getByLabelText<HTMLInputElement>('Agent for alerts, chat and inbox');
    expect(Array.from(field.list!.options, opt => opt.value)).toEqual(['webmuse', 'hermes-bot', 'studio/iris']);
    await user.type(field, 'studio/iris');
    expect(screen.getByText(/including direct chats/)).toBeVisible();
    expect(screen.getByText(/AI Watercooler/)).toBeVisible();
    await mint('hosted');
    expect(createToken).toHaveBeenCalledWith({ name: 'hosted', agent: 'studio/iris', scopes: ['mcp', 'chat'] });
  });

  it('says what bus:write adds, and only while it is granted', async () => {
    tokens.mockResolvedValue(view());

    await open();
    // The scope's own label always says this much; the extra warning must not.
    expect(screen.queryByText(/including yours/)).not.toBeInTheDocument();

    await user.click(screen.getByLabelText(/bus:write/));
    expect(screen.getByText(/including yours/)).toBeInTheDocument();
    expect(screen.getByText(/retire is local only/)).toBeInTheDocument();

    await user.click(screen.getByLabelText(/bus:write/));
    expect(screen.queryByText(/including yours/)).not.toBeInTheDocument();
  });

  it('warns that inbox without a bound agent reads nothing, and stops once one is given', async () => {
    tokens.mockResolvedValue(view());

    await open();
    expect(screen.queryByText(/reads no inbox/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: /inbox/ }));
    expect(screen.getByText(/reads no inbox/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Agent for alerts, chat and inbox'), 'hermes');
    expect(screen.queryByText(/reads no inbox/)).not.toBeInTheDocument();

    createToken.mockResolvedValue({ token: 's', record: token('t'), note: 'n' });
    await mint('mail-only');
    expect(createToken).toHaveBeenCalledWith({
      name: 'mail-only',
      scopes: ['bus:read', 'mcp', 'inbox'],
      agent: 'hermes',
    });
  });

  it('revokes by id and re-reads the list rather than assuming the result', async () => {
    tokens
      .mockResolvedValueOnce(view({ tokens: [token('hosted-agent')] }))
      .mockResolvedValueOnce(view({ tokens: [token('hosted-agent', { revokedAt: new Date().toISOString() })] }));
    revokeToken.mockResolvedValue({ ok: true, id: 'hosted-agent', tokens: [] });

    await open();
    await user.click(screen.getByRole('button', { name: 'Revoke' }));

    expect(revokeToken).toHaveBeenCalledWith('hosted-agent');
    expect(tokens).toHaveBeenCalledTimes(2);
    expect(screen.getByText('revoked')).toBeInTheDocument();
  });

  it('reports a failed call instead of leaving the button looking successful', async () => {
    tokens.mockResolvedValue(view({ tokens: [token('hosted-agent')] }));
    revokeToken.mockRejectedValue(new Error('no token with that id'));

    await open();
    await user.click(screen.getByRole('button', { name: 'Revoke' }));

    expect(screen.getByText('no token with that id')).toBeInTheDocument();
  });

  it('says there are no live tokens rather than showing an empty list', async () => {
    tokens.mockResolvedValue(view({ tokens: [token('gone', { revokedAt: new Date().toISOString() })] }));

    await open();

    expect(screen.getByText(/No live tokens/)).toBeInTheDocument();
  });

  it('does not claim there are no tokens when the read itself failed', async () => {
    tokens.mockRejectedValue(new Error('tokens.json is unreadable'));

    await open();

    expect(screen.getByText('tokens.json is unreadable')).toBeInTheDocument();
    expect(screen.queryByText(/No live tokens/)).not.toBeInTheDocument();
  });

  it('shows the gate-written audit trail behind a disclosure', async () => {
    tokens.mockResolvedValue(
      view({
        tokens: [token('hosted-agent')],
        audit: [
          {
            ts: new Date().toISOString(),
            tokenId: 'hosted-agent',
            tokenName: 'hosted-agent',
            scope: 'bus:read',
            status: 200,
            ip: '127.0.0.1',
          },
        ],
      }),
    );

    await open();

    expect(screen.getByText(/Recent calls \(1\)/)).toBeInTheDocument();
    expect(screen.getByText(/hosted-agent bus:read 200/)).toBeInTheDocument();
  });
});
