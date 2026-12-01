import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { bubbleToneFor, GhostSpeech, SpeechBubble } from './SpeechBubble.js';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'theme.css'), 'utf8');

afterEach(cleanup);

/** The declarations of one exact selector in theme.css (the first match). */
function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css);
  if (match === null) throw new Error(`no rule for ${selector}`);
  return match[1] ?? '';
}

describe('speech bubble tone', () => {
  it('maps idle and waiting to orange, approved to green and denied to red', () => {
    expect(bubbleToneFor('idle')).toBe('waiting');
    expect(bubbleToneFor('waiting')).toBe('waiting');
    expect(bubbleToneFor('approved')).toBe('approved');
    expect(bubbleToneFor('denied')).toBe('denied');
    expect(bubbleToneFor('expired')).toBe('denied');
  });

  it('gives the bubble its tone class and the text it was given', () => {
    render(<SpeechBubble tone="approved">Now you are on the list.</SpeechBubble>);
    const bubble = screen.getByText('Now you are on the list.');
    expect(bubble.tagName).toBe('P');
    expect(bubble.classList.contains('speech-bubble')).toBe(true);
    expect(bubble.classList.contains('speech-bubble--approved')).toBe(true);
  });

  it('defaults to the orange waiting tone', () => {
    render(<SpeechBubble>All clear, boss.</SpeechBubble>);
    expect(screen.getByText('All clear, boss.').classList.contains('speech-bubble--waiting')).toBe(true);
  });
});

describe('GhostSpeech', () => {
  it('puts the bubble above the Ghost in the document order', () => {
    const { container } = render(<GhostSpeech state="denied" bubble="I cannot use the camera, boss." />);
    const bubble = screen.getByText('I cannot use the camera, boss.');
    const ghost = container.querySelector('.ghost');
    expect(ghost).not.toBeNull();
    expect(bubble.compareDocumentPosition(ghost as Element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bubble.classList.contains('speech-bubble--denied')).toBe(true);
    expect(ghost?.classList.contains('ghost--denied')).toBe(true);
  });

  it('does not write any inline style', () => {
    const { container } = render(<GhostSpeech state="approved" bubble="Express service." />);
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });
});

describe('speech bubble CSS', () => {
  it('colors the border and the tail by tone with theme tokens', () => {
    expect(ruleBody('.speech-bubble--waiting')).toContain('var(--color-accent)');
    expect(ruleBody('.speech-bubble--approved')).toContain('var(--color-positive)');
    expect(ruleBody('.speech-bubble--denied')).toContain('var(--color-error)');
    expect(ruleBody('.speech-bubble--approved::after')).toContain('var(--color-positive)');
  });

  it('centers the bubble and points its tail down, not to the right', () => {
    const tail = ruleBody('.speech-bubble::after');
    expect(tail).toContain('top: 100%');
    expect(tail).toContain('left: 50%');
    expect(ruleBody('.ghost-speech')).toContain('align-items: center');
  });

  it('turns the bubble fade off under reduced motion', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.speech-bubble \{\s*animation: none;/);
  });
});
