import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { labels, text } from '../messages.js';
import { Scan } from './Scan.js';

afterEach(cleanup);

describe('Scan screen header (wallet-ghost-polish 10.3, wallet polish 2)', () => {
  it('shows "Scan" as the screen title', () => {
    render(<Scan />);
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).toBe('Scan');
    expect(text.scan.title).toBe('Scan');
    expect(labels.scanQr).toBe('Scan a QR code');
  });

  it('shows one instruction line directly below the title, then the viewfinder', () => {
    render(<Scan />);
    const heading = screen.getByRole('heading', { level: 1 });
    const line = heading.nextElementSibling;
    expect(line?.tagName).toBe('P');
    expect(line?.textContent).toBe('Point your camera at the QR your agent shows in the terminal.');
    expect(text.scan.intro).toBe('Point your camera at the QR your agent shows in the terminal.');
    const viewfinder = line?.nextElementSibling;
    expect(viewfinder?.classList.contains('viewfinder')).toBe(true);
    expect(viewfinder?.querySelector('[data-testid="scan-video"]')).not.toBeNull();
  });

  it('draws the viewfinder with four corner brackets and one scan line, all hidden from assistive tech', () => {
    const { container } = render(<Scan />);
    const frame = container.querySelector('.viewfinder-frame');
    expect(frame).not.toBeNull();
    expect(frame?.querySelectorAll('.vf-corner').length).toBe(4);
    expect(frame?.querySelectorAll('.vf-scanline').length).toBe(1);
    for (const span of frame?.querySelectorAll('span') ?? []) {
      expect(span.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('shows a waiting Ghost of small size peeking over the top edge of the viewfinder', () => {
    const { container } = render(<Scan />);
    const peek = container.querySelector('.viewfinder .viewfinder-peek');
    expect(peek).not.toBeNull();
    expect(peek?.classList.contains('ghost--waiting')).toBe(true);
    expect(peek?.classList.contains('ghost--small')).toBe(true);
    expect(peek?.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows the "Looking for a QR code" line with an orange dot while the camera is on the way', () => {
    const { container } = render(<Scan />);
    const status = screen.getByText('Looking for a QR code');
    expect(status.tagName).toBe('P');
    expect(status.querySelector('.scan-dot')).not.toBeNull();
    expect(container.querySelectorAll('.scan-dot').length).toBe(1);
  });

  it('shows the "Where is the QR?" card with the ttt-pay connect command in mono', () => {
    render(<Scan />);
    const card = screen.getByRole('heading', { name: 'Where is the QR?' }).closest('.card-v2');
    expect(card?.textContent).toContain('On your PC, run this in a terminal. The QR appears there.');
    const command = card?.querySelector('code');
    expect(command?.textContent).toBe('ttt-pay connect');
    expect(command?.classList.contains('mono')).toBe(true);
  });

  it('keeps the status line, the where card, the paste button and the link form in one stack with the card gap', () => {
    const { container } = render(<Scan />);
    const stack = container.querySelector('.scan-stack');
    expect(stack).not.toBeNull();
    expect([...(stack?.children ?? [])].map((el) => el.className)).toEqual([
      'scan-status',
      'card-v2 scan-where',
      'btn btn-secondary card-button',
      'card-v2 scan-form',
    ]);
  });
  it('moves the focus to the paste field from "Paste the link instead"', () => {
    render(<Scan />);
    fireEvent.click(screen.getByRole('button', { name: 'Paste the link instead' }));
    expect(document.activeElement).toBe(screen.getByLabelText(labels.linkField));
  });
});

describe('Scan screen without a camera (wallet polish 2)', () => {
  it('shows the denied Ghost with its bubble, the blocked card and the try-again button', async () => {
    const { container } = render(<Scan />);
    const blocked = await screen.findByTestId('camera-denied');
    expect(blocked.querySelector('h2')?.textContent).toBe('The camera is blocked');
    expect(blocked.textContent).toContain('Or skip it: copy the link your terminal prints and paste it below.');
    const bubble = screen.getByText('I cannot use the camera, boss.');
    expect(bubble.classList.contains('speech-bubble--denied')).toBe(true);
    expect(container.querySelector('.ghost--denied')).not.toBeNull();
    expect(container.querySelector('.viewfinder')?.hasAttribute('hidden')).toBe(true);
    expect(screen.getByRole('button', { name: text.scan.tryAgain })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Paste the link instead' })).toBeNull();
  });

  it('shows the labelled paste field and the "Use this link" button', async () => {
    render(<Scan />);
    await screen.findByTestId('camera-denied');
    const field = screen.getByLabelText('Link from your PC');
    expect(field.tagName).toBe('TEXTAREA');
    expect(screen.getByRole('button', { name: 'Use this link' })).toBeTruthy();
  });

  it('starts the camera again when "Try the camera again" is pressed, and the blocked card comes back without a camera', async () => {
    render(<Scan />);
    await screen.findByTestId('camera-denied');
    fireEvent.click(screen.getByRole('button', { name: text.scan.tryAgain }));
    await waitFor(() => expect(screen.getByTestId('camera-denied')).toBeTruthy());
  });
});

describe('Scan screen fallback field (wallet-ghost-polish 10.3)', () => {
  it('keeps the field label above its input, with the field class', () => {
    render(<Scan />);
    const input = screen.getByLabelText(labels.linkField);
    const label = input.closest('label');
    expect(label?.classList.contains('field')).toBe(true);
    expect(label?.textContent).toBe(labels.linkField);
    expect(label?.lastElementChild).toBe(input);
  });

  it('labels the submit button "Use this link" and places it full width inside the card that holds the field', () => {
    render(<Scan />);
    expect(labels.openOffer).toBe('Use this link');
    const button = screen.getByRole('button', { name: 'Use this link' });
    expect(button.textContent).toBe('Use this link');
    expect(button.classList.contains('card-button')).toBe(true);
    const card = button.closest('.card-v2');
    expect(card?.tagName).toBe('FORM');
    expect(card?.contains(screen.getByLabelText(labels.linkField))).toBe(true);
  });
});
