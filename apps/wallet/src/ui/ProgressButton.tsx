import type { JSX, MouseEventHandler, ReactNode } from 'react';
import { text } from './messages.js';

export interface ProgressButtonProps {
  /** Visible label and accessible name. */
  label: string;
  /** True while the request or Passkey prompt that this button started is in progress. */
  busy?: boolean;
  variant?: 'primary' | 'secondary';
  disabled?: boolean;
  type?: 'button' | 'submit';
  onClick?: MouseEventHandler<HTMLButtonElement>;
  /** Id of the element that describes this button. */
  describedBy?: string | undefined;
  /** Extra class names added after the button's own classes. */
  className?: string;
  /** Decorative icon drawn before the label. It must be hidden from assistive technology (aria-hidden). */
  icon?: ReactNode;
}

/**
 * Button that shows a progress indicator and is disabled while `busy` (Requirement 14.9).
 * The parent clears `busy` on success, failure or cancel, which re-enables it (14.11).
 */
export function ProgressButton({
  label,
  busy = false,
  variant = 'primary',
  disabled = false,
  type = 'button',
  onClick,
  describedBy,
  className,
  icon,
}: ProgressButtonProps): JSX.Element {
  return (
    <button
      type={type}
      className={className === undefined ? `btn btn-${variant}` : `btn btn-${variant} ${className}`}
      disabled={busy || disabled}
      aria-busy={busy}
      aria-describedby={describedBy}
      onClick={onClick}
    >
      {icon ?? null}
      {busy ? <span className="spinner" role="progressbar" aria-label={text.progress.working} /> : null}
      <span>{label}</span>
    </button>
  );
}
