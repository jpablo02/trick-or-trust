import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TabIcon, type TabIconName } from './TabIcons.js';

const NAMES: TabIconName[] = ['home', 'scan', 'requests', 'agents', 'settings'];

afterEach(() => {
  cleanup();
});

describe('TabIcon (wallet-ghost-polish 9.6)', () => {
  it.each(NAMES)('renders the %s icon as a hidden, focus-free line svg with presentation attributes', (name) => {
    const { container } = render(<TabIcon name={name} />);
    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg?.getAttribute('stroke')).toBe('currentColor');
    expect(svg?.getAttribute('fill')).toBe('none');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('focusable')).toBe('false');
    expect(svg?.getAttribute('style')).toBeNull();
    expect(svg?.querySelectorAll('*').length).toBeGreaterThan(0);
  });

  it('draws five different icons, one per tab', () => {
    const drawings = NAMES.map((name) => {
      const { container, unmount } = render(<TabIcon name={name} />);
      const html = container.querySelector('svg')?.innerHTML ?? '';
      unmount();
      return html;
    });
    expect(new Set(drawings).size).toBe(5);
    for (const html of drawings) expect(html).not.toBe('');
  });

  it('contains no text nodes, so the tab label stays the only accessible name', () => {
    const { container } = render(<TabIcon name="home" />);
    expect(container.querySelector('svg')?.textContent).toBe('');
    expect(container.querySelector('svg title')).toBeNull();
  });
});
