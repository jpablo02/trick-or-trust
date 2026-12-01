import type { JSX, ReactNode } from 'react';

/**
 * Common wrapper for a screen. Tasks 18.x replace each screen body.
 * `lead` renders above the title, for a decorative element such as the Ghost. It is empty when omitted.
 */
export function ScreenFrame({
  id,
  title,
  lead,
  className,
  children,
}: {
  id: string;
  title: string;
  lead?: ReactNode;
  /** Extra class names for the screen wrapper. Omitted by default. */
  className?: string;
  children?: ReactNode;
}): JSX.Element {
  return (
    <section data-testid={`screen-${id}`} aria-labelledby={`screen-${id}-title`} className={className}>
      {lead}
      <h1 id={`screen-${id}-title`}>{title}</h1>
      {children}
    </section>
  );
}
