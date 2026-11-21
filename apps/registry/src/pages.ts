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
<main class="card">
${body}
</main>
<footer class="foot">&#127875; Trick or Trust &middot; Registry &#128123;</footer>
</body>
</html>
`;
}

export function renderSignIn(): string {
  return layout(
    'Trick or Trust: Sign in',
    `<div class="mascots" aria-hidden="true">&#128123; &#127875; &#127917;</div>
<h1>Trick or Trust</h1>
<p>Put on your mask. Prove who you are.</p>
<p>Sign in with GitHub to get your person credential.</p>
<p><a class="button" href="/auth/github">Sign in with GitHub</a></p>`,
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
    `<div class="mascots" aria-hidden="true">&#127875; &#128123; &#127917;</div>
<h1>Welcome, ${escapeHtml(view.name)}!</h1>
<p>Scan this code with your Wallet.</p>
<div class="qr" role="img" aria-label="QR code with your credential offer">${svg}</div>
<p>On this phone? <a href="${link}">Open the offer in your Wallet</a></p>
<p class="small">Offer link: <a class="raw" href="${link}">${link}</a></p>
<p class="timer">This offer ends in ${escapeHtml(formatRemaining(view.remainingMs))}.</p>
<form method="post" action="/offer/refresh"><button class="button" type="submit">Get a new offer</button></form>`,
  );
}

export function renderError(title: string, message: string): string {
  return layout(
    'Trick or Trust: Oops',
    `<div class="mascots" aria-hidden="true">&#128123;</div>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
<p><a class="button" href="/">Back to sign in</a></p>`,
  );
}
