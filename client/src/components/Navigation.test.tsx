import { render, screen, within, act } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Board, groups, link, Rail, usePage } from './Navigation';
import { routeFromHash } from '../App';

afterEach(() => history.replaceState(null, '', '/'));

it('exposes six workspaces even with optional shortcuts hidden', () => {
  render(<Board hidden={['Training', 'Projects']} />);
  const cards = within(screen.getByRole('navigation'));
  expect(cards.getAllByRole('article')).toHaveLength(6);
  expect(cards.queryByText('Training')).toBeNull();
  for (const g of groups) {
    expect(cards.getByText(g.title).closest('a')).toHaveAttribute('href', link(g.tools[0]));
    for (const t of g.tools) {
      expect(routeFromHash(link(t)).tab).toBe(t.startsWith('#') ? t.slice(1) : 'missions');
    }
  }
});

it('pins a board link and keeps the full feed available outside HQ', () => {
  render(<Rail tab="setup" enabled={1} />);
  expect(screen.getByRole('link', { name: 'Mission Control board' })).toHaveAttribute('href', '#missions');
  expect(screen.getByRole('link', { name: 'Watercooler' })).toHaveAttribute('href', '#watercooler');
});
it('keeps nested tools in sync with deep links and history changes', () => {
  function Desk() {
    const [page] = usePage('Desk', ['Sessions', 'Brain', 'Company'], 'Sessions');
    return <h2>{page}</h2>;
  }
  history.replaceState(null, '', link('Desk/Brain'));
  render(<Desk />);
  expect(screen.getByRole('heading')).toHaveTextContent('Brain');
  for (const [target, page] of [
    ['Desk/Company', 'Company'],
    ['Desk', 'Sessions'],
    ['Desk/unknown', 'Sessions'],
  ]) {
    act(() => {
      history.replaceState(null, '', link(target));
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByRole('heading')).toHaveTextContent(page);
  }
});

it('opens the assistant by default and preserves explicit conversations', () => {
  expect(routeFromHash('').tab).toBe('missions');
  expect(routeFromHash('#messages/abc').conversation).toBe('abc');
});
