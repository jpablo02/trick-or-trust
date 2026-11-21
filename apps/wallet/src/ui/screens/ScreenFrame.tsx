import type { JSX, ReactNode } from 'react';

/** Common wrapper for a screen. Tasks 18.x replace each screen body. */
export function ScreenFrame({ id, title, children }: { id: string; title: string; children?: ReactNode }): JSX.Element {
  return (
    <section data-testid={`screen-${id}`} aria-labelledby={`screen-${id}-title`}>
      <h1 id={`screen-${id}-title`}>{title}</h1>
      {children}
    </section>
  );
}
