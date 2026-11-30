import type { JSX, ReactNode } from 'react';

/** Bottom sheet over a dimmed backdrop. Place it inside a ScreenFrame so the landmark stays the same. */
export function Sheet({ children }: { children?: ReactNode }): JSX.Element {
  return (
    <>
      <div className="sheet-backdrop" aria-hidden="true" />
      <div className="sheet sheet-stack">
        <div className="sheet-handle" aria-hidden="true" />
        {children}
      </div>
    </>
  );
}
