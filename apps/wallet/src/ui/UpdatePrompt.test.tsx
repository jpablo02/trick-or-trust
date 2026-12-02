import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdatePrompt } from './UpdatePrompt.js';
import { pwaUi } from './messages.js';

afterEach(cleanup);

describe('UpdatePrompt', () => {
  it('renders nothing while no new version waits', () => {
    render(<UpdatePrompt visible={false} onAccept={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.queryByTestId('update-prompt')).toBeNull();
  });

  it('shows the notice as a fixed banner above the tab bar, with Update now and Not now', () => {
    render(<UpdatePrompt visible onAccept={vi.fn()} onDismiss={vi.fn()} />);
    const banner = screen.getByTestId('update-prompt');
    expect(banner.classList.contains('update-banner')).toBe(true);
    expect(banner.textContent).toContain(pwaUi.updateAvailable);
    expect(screen.getByRole('button', { name: pwaUi.updateNow })).toBeTruthy();
    expect(screen.getByRole('button', { name: pwaUi.updateLater })).toBeTruthy();
  });

  it('calls onAccept for Update now and onDismiss for Not now', () => {
    const onAccept = vi.fn();
    const onDismiss = vi.fn();
    render(<UpdatePrompt visible onAccept={onAccept} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole('button', { name: pwaUi.updateNow }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: pwaUi.updateLater }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
