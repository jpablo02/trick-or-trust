import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { labels, text } from '../messages.js';
import { Scan } from './Scan.js';

afterEach(cleanup);

describe('Scan screen header (wallet-ghost-polish 10.3)', () => {
  it('shows "Scan a QR code" as the screen title', () => {
    render(<Scan />);
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).toBe('Scan a QR code');
    expect(labels.scanQr).toBe('Scan a QR code');
  });

  it('shows one instruction line directly below the title', () => {
    render(<Scan />);
    const heading = screen.getByRole('heading', { level: 1 });
    const line = heading.nextElementSibling;
    expect(line?.tagName).toBe('P');
    expect(line?.textContent).toBe('Point your camera at the QR your agent shows in the terminal.');
    expect(text.scan.intro).toBe('Point your camera at the QR your agent shows in the terminal.');
    expect(line?.nextElementSibling?.getAttribute('data-testid')).toBe('scan-video');
  });

  it('shows a decorative idle Ghost at normal size above the title', () => {
    render(<Scan />);
    const section = screen.getByTestId('screen-scan');
    const block = section.firstElementChild as HTMLElement;
    expect(block.classList.contains('scan-ghost')).toBe(true);
    expect(block.nextElementSibling?.tagName).toBe('H1');
    const ghost = block.querySelector('.ghost');
    expect(ghost?.classList.contains('ghost--idle')).toBe(true);
    expect(ghost?.classList.contains('ghost--small')).toBe(false);
    expect(ghost?.getAttribute('aria-hidden')).toBe('true');
    expect(ghost?.hasAttribute('role')).toBe(false);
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

  it('labels the submit button "Open" and places it full width inside the card that holds the field', () => {
    render(<Scan />);
    expect(labels.openOffer).toBe('Open');
    const button = screen.getByRole('button', { name: 'Open' });
    expect(button.textContent).toBe('Open');
    expect(button.classList.contains('card-button')).toBe(true);
    const card = button.closest('.card-v2');
    expect(card?.tagName).toBe('FORM');
    expect(card?.contains(screen.getByLabelText(labels.linkField))).toBe(true);
  });
});
