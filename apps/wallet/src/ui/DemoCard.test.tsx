import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_STEP_MS, DemoCard } from './DemoCard.js';
import { demoCard } from './messages.js';

/** jsdom has no matchMedia, so each test adds it through this optional view of window. */
const matchMediaHost = window as unknown as { matchMedia?: (query: string) => { matches: boolean } };

function setReduceMotion(reduce: boolean): void {
  matchMediaHost.matchMedia = vi.fn().mockReturnValue({ matches: reduce });
}

/** Moves the fake clock forward and lets React apply the timer's state update. */
function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** The title on screen. Each case has its own title, so the title tells which case is showing. */
function shownTitle(): string | null {
  return document.querySelector('.demo-title')?.textContent ?? null;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  delete matchMediaHost.matchMedia;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('DemoCard cases (wallet-ghost-polish 12.2)', () => {
  it('shows case 1 with its title, the bold command, the fingerprint, the seal and the green line', () => {
    setReduceMotion(false);
    const { container } = render(<DemoCard />);
    expect(screen.getByText('Your agent wants to run').classList.contains('demo-title')).toBe(true);
    expect(screen.getByText('git push origin main').tagName).toBe('STRONG');
    expect(container.querySelector('.demo-fingerprint--pulse')).not.toBeNull();
    expect(container.querySelector('.demo-seal--drop')).not.toBeNull();
    expect(screen.getByText('Approved with your fingerprint').closest('.demo-approved')).not.toBeNull();
    expect(container.querySelector('.demo-warning')).toBeNull();
  });

  it('shows case 2 with its title, the bold line and the green line, and no accent line, fingerprint or seal', () => {
    const { container } = render(<DemoCard />);
    advance(DEMO_STEP_MS);
    expect(screen.getByText('Your agent paid').classList.contains('demo-title')).toBe(true);
    expect(screen.getByText('0.01 USDC \u00B7 Lab Library').tagName).toBe('STRONG');
    expect(container.querySelector('.demo-warning')).toBeNull();
    expect(screen.getByText('Within your limit. No need to ask you.').closest('.demo-approved')).not.toBeNull();
    expect(container.querySelector('.demo-check')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.demo-fingerprint')).toBeNull();
    expect(container.querySelector('.demo-seal')).toBeNull();
  });

  it('shows case 3 with the accent line, the fingerprint, the seal and "Paid with your OK"', () => {
    const { container } = render(<DemoCard />);
    advance(DEMO_STEP_MS * 2);
    expect(screen.getByText('Your agent wants to pay').classList.contains('demo-title')).toBe(true);
    expect(screen.getByText('0.001 USDC \u00B7 FX rates API').tagName).toBe('STRONG');
    const accent = screen.getByText('A new shop, so it asks you first');
    expect(accent.classList.contains('demo-warning')).toBe(true);
    expect(container.querySelector('.demo-fingerprint--pulse')).not.toBeNull();
    expect(container.querySelector('.demo-seal--drop')).not.toBeNull();
    expect(screen.getByText('Paid with your OK').closest('.demo-approved')).not.toBeNull();
    expect(container.querySelector('.demo-check')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('keeps an empty, hidden seal slot in case 2, so the green line stays in the same place', () => {
    const { container } = render(<DemoCard />);
    advance(DEMO_STEP_MS);
    const slot = container.querySelector('.demo-visual');
    expect(slot).not.toBeNull();
    expect(slot?.classList.contains('demo-visual--empty')).toBe(true);
    expect(slot?.children.length).toBe(0);
  });

  it('keeps a filled seal slot in cases 1 and 3, an empty one in case 2, and one card layout', () => {
    const { container } = render(<DemoCard />);
    const slotIsEmpty = (): boolean | undefined =>
      container.querySelector('.demo-visual')?.classList.contains('demo-visual--empty');
    const layoutOk = (): void => {
      const kase = container.querySelector('.demo-case');
      expect(kase?.lastElementChild?.classList.contains('demo-approved')).toBe(true);
    };
    expect(slotIsEmpty()).toBe(false);
    layoutOk();
    advance(DEMO_STEP_MS);
    expect(slotIsEmpty()).toBe(true);
    layoutOk();
    advance(DEMO_STEP_MS);
    expect(slotIsEmpty()).toBe(false);
    layoutOk();
  });

  it('hides the seal slot in case 2 and shows the seal in case 3', () => {
    const { container } = render(<DemoCard />);
    advance(DEMO_STEP_MS);
    expect(container.querySelector('.demo-visual--empty')).not.toBeNull();
    expect(container.querySelector('.demo-visual--empty .demo-seal')).toBeNull();
    advance(DEMO_STEP_MS);
    expect(container.querySelector('.demo-visual--empty')).toBeNull();
    expect(container.querySelector('.demo-visual .demo-seal')).not.toBeNull();
  });

  it('keeps the case texts in messages.ts with the expected parts, in the order 1, 2, 3', () => {
    expect(demoCard.cases.map((c) => c.title)).toEqual([
      'Your agent wants to run',
      'Your agent paid',
      'Your agent wants to pay',
    ]);
    expect(demoCard.cases.map((c) => c.fingerprint)).toEqual([true, false, true]);
    expect(demoCard.cases.map((c) => c.approved)).toEqual([
      'Approved with your fingerprint',
      'Within your limit. No need to ask you.',
      'Paid with your OK',
    ]);
  });

  it('sets the case 2 copy: the Lab Library line and the green line, with no accent line', () => {
    const second = demoCard.cases[1];
    expect(second?.title).toBe('Your agent paid');
    expect(second?.line).toBe('0.01 USDC \u00B7 Lab Library');
    expect(second).not.toHaveProperty('warning');
    expect(second?.approved).toBe('Within your limit. No need to ask you.');
  });

  it('sets the case 3 copy: the FX rates line, the accent line and the green line', () => {
    const third = demoCard.cases[2];
    expect(third?.title).toBe('Your agent wants to pay');
    expect(third?.line).toBe('0.001 USDC \u00B7 FX rates API');
    expect(third?.warning).toBe('A new shop, so it asks you first');
    expect(third?.approved).toBe('Paid with your OK');
  });
});

describe('DemoCard cycle (wallet-ghost-polish 12.2)', () => {
  it('moves to the next case after about 4.6 s and loops back to case 1', () => {
    render(<DemoCard />);
    expect(DEMO_STEP_MS).toBe(4600);
    advance(DEMO_STEP_MS - 1);
    expect(shownTitle()).toBe('Your agent wants to run');
    advance(1);
    expect(shownTitle()).toBe('Your agent paid');
    advance(DEMO_STEP_MS);
    expect(shownTitle()).toBe('Your agent wants to pay');
    advance(DEMO_STEP_MS);
    expect(shownTitle()).toBe('Your agent wants to run');
  });

  it('changes the case only with the timer, not when the component re-renders', () => {
    const { rerender } = render(<DemoCard />);
    advance(DEMO_STEP_MS - 1);
    rerender(<DemoCard />);
    rerender(<DemoCard />);
    expect(shownTitle()).toBe('Your agent wants to run');
  });
});

describe('DemoCard look (wallet-ghost-polish 12.2)', () => {
  it('is aria-hidden and shows the "HOW IT FEELS" label', () => {
    const { container } = render(<DemoCard />);
    expect(container.querySelector('.demo-card')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByText('HOW IT FEELS').classList.contains('demo-label')).toBe(true);
  });

  it('keeps the check mark in its own aria-hidden span outside the translated text', () => {
    const { container } = render(<DemoCard />);
    const check = container.querySelector('.demo-check');
    expect(check?.textContent).toBe('\u2713');
    expect(check?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByText('Approved with your fingerprint').textContent).toBe('Approved with your fingerprint');
  });

  it('shows three dots and lights only the dot of the case on screen', () => {
    const { container } = render(<DemoCard />);
    const activeIndex = (): number[] =>
      Array.from(container.querySelectorAll('.demo-dot')).flatMap((dot, i) =>
        dot.classList.contains('demo-dot--on') ? [i] : [],
      );
    expect(container.querySelectorAll('.demo-dot').length).toBe(3);
    expect(activeIndex()).toEqual([0]);
    advance(DEMO_STEP_MS);
    expect(activeIndex()).toEqual([1]);
    advance(DEMO_STEP_MS);
    expect(activeIndex()).toEqual([2]);
  });
});

describe('DemoCard with reduce motion (wallet-ghost-polish 12.2)', () => {
  it('shows case 1 in its final state, with the seal and the green line and no fingerprint', () => {
    setReduceMotion(true);
    const { container } = render(<DemoCard />);
    expect(screen.getByText('Your agent wants to run')).not.toBeNull();
    expect(screen.getByText('git push origin main')).not.toBeNull();
    expect(container.querySelector('.demo-fingerprint')).toBeNull();
    expect(container.querySelector('.demo-seal')?.getAttribute('class')).toBe('demo-seal');
    expect(container.querySelector('.demo-approved')?.getAttribute('class')).toBe('demo-approved');
    expect(screen.getByText('Approved with your fingerprint')).not.toBeNull();
  });

  it('adds no animation classes', () => {
    setReduceMotion(true);
    const { container } = render(<DemoCard />);
    expect(container.querySelector('[class*="--pulse"], [class*="--drop"], [class*="--fade"]')).toBeNull();
  });

  it('starts no cycle timer and stays on case 1', () => {
    setReduceMotion(true);
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    render(<DemoCard />);
    expect(setIntervalSpy).not.toHaveBeenCalled();
    advance(DEMO_STEP_MS * 3);
    expect(shownTitle()).toBe('Your agent wants to run');
  });
});
