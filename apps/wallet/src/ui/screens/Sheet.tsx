import type { JSX, ReactNode } from 'react';

export interface SheetProps {
  children?: ReactNode;
  /** Decorative nodes (the Ghost, the Shield). They sit in the frame, outside the scrolling sheet. */
  adornments?: ReactNode;
  /** Extra class names for the `.sheet` element, for example `sheet--thud`. */
  sheetClassName?: string;
}

/**
 * Bottom sheet over a dimmed backdrop. The fixed frame holds the optional adornments and the
 * scrolling sheet. Place it inside a ScreenFrame so the landmark stays the same.
 */
export function Sheet({ children, adornments, sheetClassName }: SheetProps): JSX.Element {
  const sheetClass =
    sheetClassName === undefined || sheetClassName === '' ? 'sheet sheet-stack' : `sheet sheet-stack ${sheetClassName}`;
  return (
    <>
      <div className="sheet-backdrop" aria-hidden="true" />
      <div className="sheet-frame">
        {adornments === undefined || adornments === null ? null : (
          <div className="sheet-adornments" aria-hidden="true">
            {adornments}
          </div>
        )}
        <div className={sheetClass}>
          <div className="sheet-handle" aria-hidden="true" />
          {children}
        </div>
      </div>
    </>
  );
}
