import QRCode from 'qrcode';

/** Escapes every character that is special in HTML text and attribute values. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

/**
 * The Ghost art from docs/design/ghost/ghost.svg, inline. It is decorative, so assistive technology skips it.
 * Its gradients use fixed ids, so each page holds one Ghost.
 */
const GHOST_SVG = `<svg class="ghost-art" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" aria-hidden="true" focusable="false"><defs><linearGradient id="gBody" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".6" stop-color="#EFEAF9"/><stop offset="1" stop-color="#CBBFE6"/></linearGradient><radialGradient id="gShade" cx=".36" cy=".28" r=".9"><stop offset=".5" stop-color="#7E6CA8" stop-opacity="0"/><stop offset="1" stop-color="#7E6CA8" stop-opacity=".38"/></radialGradient><radialGradient id="gShine" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#FFFFFF" stop-opacity=".95"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient></defs><path fill="url(#gBody)" d="M14 44A34 34 0 0 1 82 44V76Q82 86 74 84Q68 82 64 86Q58 92 52 86Q48 82 44 86Q38 92 32 86Q28 82 22 84Q14 86 14 76Z"/><path fill="url(#gShade)" d="M14 44A34 34 0 0 1 82 44V76Q82 86 74 84Q68 82 64 86Q58 92 52 86Q48 82 44 86Q38 92 32 86Q28 82 22 84Q14 86 14 76Z"/><ellipse fill="url(#gShine)" cx="33" cy="25" rx="12" ry="7" transform="rotate(-32 33 25)"/><ellipse fill="#FF9A4D" opacity=".22" cx="29" cy="55" rx="5.5" ry="3.2"/><ellipse fill="#FF9A4D" opacity=".22" cx="67" cy="55" rx="5.5" ry="3.2"/><ellipse fill="#1B1026" cx="38" cy="45" rx="4.6" ry="5.8"/><circle fill="#FFFFFF" cx="36.4" cy="42.6" r="1.7"/><ellipse fill="#1B1026" cx="58" cy="45" rx="4.6" ry="5.8"/><circle fill="#FFFFFF" cx="56.4" cy="42.6" r="1.7"/><path d="M43 57q5 5 10 0" fill="none" stroke="#1B1026" stroke-width="2.6" stroke-linecap="round"/></svg>`;

/** The GitHub mark (Octicons mark-github, 16 px grid), inline. Decorative, so assistive technology skips it. */
const GITHUB_MARK_SVG = `<svg class="gh-mark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>`;

/** Shared frame for every Registry page: the REGISTRY pill, the page body, then the footer. */
function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/static/theme.css">
</head>
<body>
<div class="screen">
<main class="page">
<p class="pill">REGISTRY</p>
${body}
</main>
<footer class="foot">Trick or Trust &middot; Registry</footer>
</div>
</body>
</html>
`;
}

/** The Ghost, centered above the page text. */
function ghost(): string {
  return `<div class="ghost">${GHOST_SVG}</div>`;
}

export function renderSignIn(): string {
  return layout(
    'Trick or Trust: Sign in',
    `${ghost()}
<p class="wordmark">Trick <span class="wordmark-or">or</span> Trust</p>
<h1>Get your person credential</h1>
<p class="lede">Put on your mask. Prove who you are, so shops can trust your agent.</p>
<section class="card sign-card">
<a class="button" href="/auth/github">${GITHUB_MARK_SVG}<span>Sign in with GitHub</span></a>
<p class="note">You come back to your Wallet with the credential.</p>
</section>`,
  );
}

export interface OfferView {
  /** Verified_Name shown on the page. */
  name: string;
  /** Offer_Link, encoded in the QR code and shown as a link. */
  link: string;
  /** Remaining validity in milliseconds (expiresAt - now). */
  remainingMs: number;
}

export function formatRemaining(remainingMs: number): string {
  const total = Math.max(0, Math.floor(remainingMs / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes} min ${seconds} s`;
}

export async function renderOffer(view: OfferView): Promise<string> {
  const svg = await QRCode.toString(view.link, { type: 'svg', margin: 2 });
  const link = escapeHtml(view.link);
  return layout(
    'Trick or Trust: Your offer',
    `${ghost()}
<section class="card">
<h1>Welcome, ${escapeHtml(view.name)}!</h1>
<p>Scan this code with your Wallet.</p>
<div class="qr" role="img" aria-label="QR code with your credential offer">${svg}</div>
<p>On this phone? <a href="${link}">Open the offer in your Wallet</a></p>
<p class="small">Offer link: <a class="raw" href="${link}">${link}</a></p>
<p class="timer">This offer ends in ${escapeHtml(formatRemaining(view.remainingMs))}.</p>
<form method="post" action="/offer/refresh"><button class="button" type="submit">Get a new offer</button></form>
</section>`,
  );
}

export function renderError(title: string, message: string): string {
  return layout(
    'Trick or Trust: Oops',
    `${ghost()}
<section class="card">
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
<p><a class="button" href="/">Back to sign in</a></p>
</section>`,
  );
}
