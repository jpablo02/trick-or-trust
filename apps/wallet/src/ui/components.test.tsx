import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Illustration } from './Illustration.js';
import { OfflineBanner } from './OfflineBanner.js';
import { PolicyNotice } from './PolicyNotice.js';
import { PrfLossNotice } from './PrfLossNotice.js';
import { ProgressButton } from './ProgressButton.js';
import { BANNED_WORDS, explanations, text } from './messages.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Illustration', () => {
  it.each(['ghost', 'pumpkin', 'mask'] as const)('%s is decorative by default', (kind) => {
    const { container } = render(<Illustration kind={kind} />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('data-illustration')).toBe(kind);
    expect(svg?.hasAttribute('role')).toBe(false);
  });

  it('gets an accessible name when a title is given', () => {
    render(<Illustration kind="ghost" title="Friendly ghost" />);
    expect(screen.getByRole('img', { name: 'Friendly ghost' })).toBeTruthy();
  });

  it('references no external resource', () => {
    const { container } = render(<Illustration kind="pumpkin" />);
    expect(container.innerHTML).not.toMatch(/https?:|<image|href=/i);
  });
});

describe('notices', () => {
  it('PolicyNotice shows the Policy_Mode message', () => {
    render(<PolicyNotice />);
    expect(screen.getByTestId('policy-notice').textContent).toBe(explanations.policyModeNotice);
  });

  it('PrfLossNotice shows the key-loss message', () => {
    render(<PrfLossNotice />);
    expect(screen.getByTestId('prf-loss-notice').textContent).toBe(explanations.prfLossNotice);
  });

  it('uses no banned word', () => {
    const { container } = render(
      <>
        <PolicyNotice />
        <PrfLossNotice />
      </>,
    );
    const lower = (container.textContent ?? '').toLowerCase();
    for (const w of BANNED_WORDS) expect(lower).not.toContain(w);
  });
});

describe('ProgressButton', () => {
  it('is enabled and clickable when idle', () => {
    const onClick = vi.fn();
    render(<ProgressButton label="Approve" onClick={onClick} />);
    const btn = screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('shows progress and is disabled while busy, then recovers', () => {
    const onClick = vi.fn();
    const { rerender } = render(<ProgressButton label="Approve" busy onClick={onClick} />);
    const btn = screen.getByRole('button') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('progressbar', { name: text.progress.working })).toBeTruthy();
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();

    rerender(<ProgressButton label="Approve" busy={false} onClick={onClick} />);
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('has the btn class that carries the 48px target', () => {
    render(<ProgressButton label="Cancel" variant="secondary" />);
    expect(screen.getByRole('button', { name: 'Cancel' }).className).toContain('btn');
  });
});

describe('OfflineBanner', () => {
  it('renders nothing while online from the start', () => {
    const { container } = render(<OfflineBanner online />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the offline message', () => {
    render(<OfflineBanner online={false} />);
    expect(screen.getByRole('status').textContent).toBe(text.offline.banner);
  });

  it('shows the back-online message briefly after reconnecting', () => {
    vi.useFakeTimers();
    const { rerender, container } = render(<OfflineBanner online={false} backVisibleMs={1000} />);
    rerender(<OfflineBanner online backVisibleMs={1000} />);
    expect(screen.getByRole('status').textContent).toBe(text.offline.back);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(container.firstChild).toBeNull();
  });
});
