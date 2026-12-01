import { Fragment, type JSX, type MouseEvent, type ReactNode } from 'react';
import { text } from '../messages.js';
import { Ghost } from '../Ghost.js';
import { routeHash } from '../router.js';

/** Splits copy on "**" and puts every odd part in <strong>, so "git push" and "x402" are bold. */
function withEmphasis(copy: string): ReactNode {
  return copy
    .split('**')
    .map((part, index) =>
      index % 2 === 1 ? <strong key={index}>{part}</strong> : <Fragment key={index}>{part}</Fragment>,
    );
}

/** Small outline icons. Their stroke color comes from the `.explain-icon` class in theme.css. */
function ShieldIcon(): JSX.Element {
  return (
    <svg className="explain-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6z" />
    </svg>
  );
}

function CoinIcon(): JSX.Element {
  return (
    <svg className="explain-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" />
      <path d="M14.5 9.2c-.4-.8-1.3-1.2-2.5-1.2-1.4 0-2.5.7-2.5 1.8 0 2.6 5 1.2 5 3.9 0 1.1-1.1 1.8-2.5 1.8-1.2 0-2.1-.5-2.5-1.3M12 6.5v1.3M12 16.2v1.3" />
    </svg>
  );
}

function IdCardIcon(): JSX.Element {
  return (
    <svg className="explain-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="3" y="5" width="18" height="14" rx="3" />
      <path d="M8 12l2.5 2.5L16 9.5" />
    </svg>
  );
}

function UndoIcon(): JSX.Element {
  return (
    <svg className="explain-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
}

function LockIcon(): JSX.Element {
  return (
    <svg className="explain-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

const STEPS = [
  { title: text.explain.step1Title, body: text.explain.step1Body },
  { title: text.explain.step2Title, body: text.explain.step2Body },
  { title: text.explain.step3Title, body: text.explain.step3Body },
] as const;

const CARDS = [
  { title: text.explain.card1Title, body: text.explain.card1Body, Icon: ShieldIcon },
  { title: text.explain.card2Title, body: text.explain.card2Body, Icon: CoinIcon },
  { title: text.explain.card3Title, body: text.explain.card3Body, Icon: IdCardIcon },
  { title: text.explain.card4Title, body: text.explain.card4Body, Icon: UndoIcon },
  { title: text.explain.card5Title, body: text.explain.card5Body, Icon: LockIcon },
] as const;

/** The "← Home" link returns to the Home screen (the identity route). */
function openHome(event: MouseEvent<HTMLAnchorElement>): void {
  event.preventDefault();
  window.location.hash = routeHash('identity');
}

/**
 * "What I do" page, opened from the Home bubble. Static copy only: it reads no store and makes no network
 * call. The bottom nav comes from the app shell, like on the other screens.
 */
export function Explain(): JSX.Element {
  return (
    <section data-testid="screen-explain" aria-label={text.explain.title} className="explain-page">
      <a className="explain-back" href={routeHash('identity')} onClick={openHome}>
        {text.explain.back}
      </a>

      <header className="explain-header">
        <Ghost state="idle" />
        <div>
          <h1 id="screen-explain-title" className="explain-title">
            {text.explain.headline}
          </h1>
          <p className="explain-intro">{text.explain.intro}</p>
        </div>
      </header>

      <section className="card-v2 explain-how" aria-labelledby="explain-how-title">
        <h2 id="explain-how-title" className="explain-label">
          {text.explain.howTitle}
        </h2>
        <ol className="explain-steps">
          {STEPS.map((step, index) => (
            <li key={step.title} className="explain-step">
              <span className="explain-step-number" aria-hidden="true">
                {index + 1}
              </span>
              <div>
                <p className="explain-step-title">{step.title}</p>
                <p className="explain-step-body">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {CARDS.map(({ title, body, Icon }) => (
        <section key={title} className="card-v2 explain-card">
          <span className="explain-card-icon">
            <Icon />
          </span>
          <h2 className="explain-card-title">{title}</h2>
          <p className="explain-card-body">{withEmphasis(body)}</p>
        </section>
      ))}

      <p className="explain-footer">{text.explain.footer}</p>
    </section>
  );
}
