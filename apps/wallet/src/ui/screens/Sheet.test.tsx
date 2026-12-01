import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Ghost } from '../Ghost.js';
import { Sheet } from './Sheet.js';

afterEach(cleanup);

describe('Sheet frame (Requirements 2.13, 2.14)', () => {
  it('wraps the sheet in a .sheet-frame next to the backdrop', () => {
    const { container } = render(<Sheet>content</Sheet>);
    const frame = container.querySelector('.sheet-frame');
    expect(frame).not.toBeNull();
    expect(frame?.querySelector('.sheet')).not.toBeNull();
    expect(container.querySelector('.sheet-backdrop')).not.toBeNull();
  });

  it('renders no adornments and no extra class when both props are absent', () => {
    const { container } = render(<Sheet>content</Sheet>);
    expect(container.querySelector('.sheet-adornments')).toBeNull();
    expect(container.querySelector('.sheet')?.className).toBe('sheet sheet-stack');
  });

  it('renders adornments inside .sheet-frame and outside .sheet', () => {
    const { container } = render(
      <Sheet adornments={<Ghost state="waiting" size="small" />}>content</Sheet>,
    );
    const adornments = container.querySelector('.sheet-adornments');
    const sheet = container.querySelector('.sheet');
    expect(adornments).not.toBeNull();
    expect(container.querySelector('.sheet-frame')?.contains(adornments)).toBe(true);
    expect(sheet?.contains(adornments ?? null)).toBe(false);
    expect(adornments?.querySelector('.ghost--waiting')).not.toBeNull();
    expect(adornments?.getAttribute('aria-hidden')).toBe('true');
  });

  it('keeps the children inside .sheet, not in the adornments', () => {
    const { container } = render(
      <Sheet adornments={<Ghost state="idle" />}>
        <p data-testid="body">content</p>
      </Sheet>,
    );
    const body = container.querySelector('[data-testid="body"]');
    expect(container.querySelector('.sheet')?.contains(body ?? null)).toBe(true);
    expect(container.querySelector('.sheet-adornments')?.contains(body ?? null)).toBe(false);
  });

  it('adds sheetClassName to .sheet and keeps the base classes', () => {
    const { container } = render(<Sheet sheetClassName="sheet--thud">content</Sheet>);
    expect(container.querySelector('.sheet')?.className).toBe('sheet sheet-stack sheet--thud');
  });
});
