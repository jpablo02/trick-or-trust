import type { JSX } from 'react';

export type IllustrationKind = 'ghost' | 'pumpkin' | 'mask';

export interface IllustrationProps {
  kind: IllustrationKind;
  /**
   * Accessible name. When omitted the illustration is decorative and hidden from
   * assistive technology (Requirement 14.8).
   */
  title?: string;
  className?: string;
}

function Art({ kind }: { kind: IllustrationKind }): JSX.Element {
  switch (kind) {
    case 'ghost':
      return (
        <>
          <path
            d="M16 84V44a32 32 0 0 1 64 0v40l-10.7-8-10.7 8-10.6-8-10.7 8-10.6-8z"
            fill="#ece7f7"
          />
          <circle cx="38" cy="46" r="5" fill="#1b1026" />
          <circle cx="58" cy="46" r="5" fill="#1b1026" />
          <path d="M40 60q8 8 16 0" fill="none" stroke="#1b1026" strokeWidth="3" strokeLinecap="round" />
        </>
      );
    case 'pumpkin':
      return (
        <>
          <path d="M46 20q2-10 10-12" fill="none" stroke="#8fe388" strokeWidth="5" strokeLinecap="round" />
          <ellipse cx="30" cy="54" rx="20" ry="28" fill="#e57f1f" />
          <ellipse cx="66" cy="54" rx="20" ry="28" fill="#e57f1f" />
          <ellipse cx="48" cy="54" rx="22" ry="30" fill="#ff9a3c" />
          <path d="M34 46l8 8h-16zM62 46l8 8h-16z" fill="#1b1026" />
          <path d="M32 64q16 14 32 0" fill="none" stroke="#1b1026" strokeWidth="4" strokeLinecap="round" />
        </>
      );
    case 'mask':
      return (
        <>
          <path
            d="M12 34q36-14 72 0v12q0 26-36 34Q12 72 12 46z"
            fill="#ff9a3c"
            stroke="#1b1026"
            strokeWidth="3"
          />
          <ellipse cx="32" cy="46" rx="9" ry="6" fill="#1b1026" />
          <ellipse cx="64" cy="46" rx="9" ry="6" fill="#1b1026" />
          <path d="M36 66q12 8 24 0" fill="none" stroke="#1b1026" strokeWidth="3" strokeLinecap="round" />
        </>
      );
  }
}

/** Friendly ghost, pumpkin or mask drawn inline (no external assets). */
export function Illustration({ kind, title, className }: IllustrationProps): JSX.Element {
  const classes = className === undefined ? 'illustration' : `illustration ${className}`;
  const common = { className: classes, viewBox: '0 0 96 96', width: 96, height: 96, 'data-illustration': kind } as const;
  if (title === undefined || title.trim() === '') {
    return (
      <svg {...common} aria-hidden="true" focusable="false">
        <Art kind={kind} />
      </svg>
    );
  }
  return (
    <svg {...common} role="img" aria-label={title}>
      <Art kind={kind} />
    </svg>
  );
}
