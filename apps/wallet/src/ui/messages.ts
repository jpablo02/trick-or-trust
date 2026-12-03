/**
 * Every user-facing string of the Wallet, in one module (Requirements 14.4, 14.5, 14.6).
 *
 * Rules enforced by `messages.test.ts`:
 * - `labels` and `text`: at most 20 words per element.
 * - `errors` and `explanations`: at most 30 words per element.
 * - No banned word (see `BANNED_WORDS`).
 * - Every string that refers to the agent step uses the word "binding"
 *   (everything under `binding`, plus every string that mentions it).
 */

export const MAX_WORDS_TEXT = 20;
export const MAX_WORDS_LONG = 30;
export const BANNED_WORDS = [
  'demon',
  'devil',
  'satan',
  'summon',
  'pact',
  'possession',
  'summoning',
  'witchcraft',
  'ritual',
  'curse',
  'spell',
] as const;

/** Buttons and short labels. "Bind" is the required primary label of the binding decision (14.10). */
export const labels = {
  approve: 'Approve',
  deny: 'Deny',
  cancel: 'Cancel',
  bind: 'Bind',
  revoke: 'Take back access',
  retry: 'Try again',
  continue: 'Continue',
  back: 'Back',
  close: 'Close',
  reset: 'Reset',
  confirmReset: 'Yes, delete everything',
  getCredential: 'Get my credential',
  scanQr: 'Scan a QR code',
  /** Home, when no person credential is stored. Separate from `scanQr`, which Credentials and Scan use. */
  scanTheQr: 'Scan the QR',
  pasteLink: 'Paste a link',
  signMandate: 'Sign the mandate',
  addHost: 'Add another place',
  removeHost: 'Remove',
  hostField: 'Host address',
  startSetup: 'Create my key',
  testUnlock: 'Test my fingerprint',
  linkField: 'Link from your PC',
  openOffer: 'Use this link',
  openRequest: 'Open',
  deleteCredential: 'Delete',
  confirmDelete: 'Yes, delete it',
  replaceCredential: 'Replace it',
  keepCredential: 'Keep the old one',
  bindNewAgent: '+ Connect',
  copy: 'Copy',
  copyList: 'Copy the list',
  exportList: 'Export the list',
  resetList: 'Reset the list',
  retryPublish: 'Send the list again',
  confirmResetList: 'Yes, reset the list',
  nav: {
    home: 'Home',
    scan: 'Scan',
    approvals: 'Requests',
    agents: 'Agents',
    activity: 'Activity',
    settings: 'Settings',
  },
  unlockMode: {
    prf: 'Passkey encryption',
    policy: 'Device check only',
  },
} as const;

/** Short, playful screen text. */
export const text = {
  appName: 'Trick or Trust',
  tagline: 'Know who is behind the mask.',
  setup: {
    title: 'Welcome, friendly ghost!',
    intro: 'Let us make your key and protect it with your fingerprint or face.',
    /** Speech cloud above the Ghost on the first-run screen (wallet-ghost-polish 12.1). */
    bubble: "Hi boss! I'm your agent's bodyguard.",
    /** Speech cloud while the setup runs (wallet-ghost-polish 12.3). */
    bubbleWaiting: 'Touch the sensor, boss.',
    /** Speech cloud once the key is ready (wallet-ghost-polish 12.3). */
    bubbleDone: "Key's safe. Let's get to work.",
    /** Muted line under "Create my key". The install part shows only when the browser can install the app. */
    keyNote: 'Your key never leaves this phone',
    noteSeparator: ' \u00B7 ',
    installAction: 'Install the app',
    checking: 'Checking your device...',
    registering: 'Waiting for your passkey...',
    saving: 'Tucking your key away safely...',
    done: 'All set! Your key is ready.',
  },
  /** Home screen header (wallet-ghost-polish 8.1). The wordmark is split so "or" can take the accent color. */
  home: {
    bubble: 'Want to know more?',
    bubbleAction: 'Tap me',
    /** The speech bubble while a request waits (POCKET.md, request announcement). */
    requestBubble: 'New request, boss.',
    wordmarkStart: 'Trick',
    wordmarkAccent: 'or',
    wordmarkEnd: 'Trust',
    slogan: 'Give your Kiro agent superpowers.',
    /** Status card (wallet-ghost-polish 8.2). "N" is replaced by the real count. */
    quietTitle: 'All quiet',
    quietLine: 'Nothing is waiting for your signature.',
    waitingOne: '1 request waiting',
    waitingMany: 'N requests waiting',
    waitingLine: 'Your agent needs your OK.',
    review: 'Review',
    connectAgent: 'Connect an agent',
    noPayments: 'No payments yet',
    checkAgents: 'Open Agents to check.',
    /** Owner row and install strip (wallet-ghost-polish 8.4). */
    ownerLabel: 'Your fingerprint',
    credentialPill: 'Person credential',
    installStrip: 'Get alerts on this phone',
    installAction: 'Install',
  },
  /**
   * "What I do" page (wallet-ghost-polish 8.5). Copied from docs/design/home/HOME.md. Text inside `**` is
   * emphasis. The card bodies are longer than the usual 20-word limit, so messages.test.ts allows them more.
   */
  explain: {
    title: 'What I do',
    back: '\u2190 Home',
    headline: 'Superpowers for your Kiro agent',
    intro: 'An identity, x402 payments and your fingerprint on every risky move.',
    howTitle: 'How it works',
    step1Title: 'You sign a permission slip.',
    step1Body: '"This agent is mine. It may spend up to 0.50 USDC a day."',
    step2Title: 'Your agent shows it to the shop.',
    step2Body: 'Like an ID card, every time it buys.',
    step3Title: 'The shop checks your signature.',
    step3Body: 'Valid slip: it serves the agent. Fake or taken back: it says no.',
    card1Title: 'I stop risky commands.',
    card1Body:
      'When your Kiro agent wants to run something sensitive, like **git push**, I alert this phone. Nothing runs until you approve with your fingerprint.',
    card2Title: 'I let it pay for you, within your limits.',
    card2Body:
      'Your agent buys from shops that speak **x402**, the web\'s "payment required" protocol, in USDC. You set the limits once: per payment, per day and which shops. Anything above that comes to you first.',
    card3Title: "I prove it's really your agent.",
    card3Body: "Shops don't take its word for it. They verify that **you** signed for this agent and its limits.",
    card4Title: 'You can take it all back.',
    card4Body: 'One tap in Agents and the access is gone. Shops see it on their next check.',
    card5Title: 'Even if they steal your chat.',
    card5Body:
      "Someone with your Telegram can talk to your agent, but they don't have your fingerprint. I still ask you.",
    footer: 'Demo uses test USDC on Base Sepolia.',
  },
  identity: {
    title: 'Your identity',
    didLabel: 'Your DID (owner)',
    fingerprintLabel: 'Owner fingerprint',
    copied: 'Copied to the clipboard.',
    noCredential: 'No credential yet. On a computer, open registry.pablodrum.xyz, sign in with GitHub and scan its QR.',
  },
  offer: {
    title: 'A credential is waiting',
    intro: 'It proves you are a real person, so shops can trust your agent.',
    /** Speech bubble on the ready state, above the Ghost. */
    readyBubble: 'Got something with your name on it, boss.',
    issuer: 'Issuer',
    /** Label of the issuer row on the ready state card. */
    from: 'From',
    /** Label of the claims row on the ready state card, when the issuer is the configured Registry. */
    itSays: 'It says',
    claimName: 'Your name, from GitHub',
    /** Muted line under the "Get my credential" button. */
    fingerprintHint: 'Your fingerprint confirms it.',
    fetching: 'Opening the offer...',
    issuing: 'Getting your credential...',
    done: 'You are verified',
    verifiedBubble: 'Now you are on the list.',
    cardTitle: 'Person credential',
    verifiedMark: '\u2713 Verified',
    issuedBy: 'Issued by',
    registryName: 'Trick or Trust Registry',
    nextStep: 'Next step: connect your agent. Run ttt-pay connect on your PC and scan the QR.',
    connectAgent: 'Connect my agent',
  },
  binding: {
    title: 'New agent binding',
    intro: 'This agent asks for a binding to you.',
    agentKey: 'Agent key for this binding',
    expires: 'The binding ends in 30 days.',
    scanning: 'Reading the agent binding request...',
    signing: 'Signing the binding with your passkey...',
    done: 'Binding done! The agent now works for you.',
    list: 'Your agents',
    listEmpty: 'No binding yet. Scan an agent QR code to start.',
  },
  /** Requests screen header (wallet-ghost-polish 10.4). */
  requests: {
    title: 'Requests',
    subtitle: 'Approvals your agent is waiting for.',
    bubbleOne: 'One for you, boss.',
    newBubble: 'New request, boss',
    allClear: 'All clear, boss.',
    emptyTitle: 'Nothing to approve',
    emptyBody: 'When your agent needs a yes, it lands here and buzzes this phone.',
    whatTitle: 'WHAT LANDS HERE',
    whatPayments: 'Payments above your limit',
    whatCommands: 'Risky commands, like git push',
    whatShops: 'Shops you have not approved yet',
    recentTitle: 'RECENTLY',
    recentApproved: 'Approved',
    recentDenied: 'Denied',
    recentExpired: 'Expired',
    paymentTag: 'x402 PAYMENT',
    commandTag: 'COMMAND',
    perPayment: 'per payment',
  },
  challenge: {
    title: 'Is this really you?',
    intro: 'Someone asks to confirm that you are the owner.',
    action: 'Requested action',
    expires: 'This request expires soon.',
    signing: 'Waiting for your passkey...',
    approved: 'Approved. The agent may go ahead.',
    denied: 'Denied. This request can no longer be approved.',
    denying: 'Telling the agent no...',
    denyDelivered: 'The agent knows you said no.',
  },
  mandate: {
    title: 'Set the limits',
    intro: 'A mandate lets the agent act, but only within these limits.',
    counterparty: 'Who the agent may meet',
    maxDuration: 'Longest meeting',
    validUntil: 'Valid until',
    signing: 'Signing the mandate with your passkey...',
    done: 'Mandate signed. The agent stays within these limits.',
    list: 'Your mandates',
    listEmpty: 'No mandates yet.',
  },
  revocation: {
    title: 'Revoke access',
    intro: 'Pick a binding or a mandate to stop.',
    confirmBinding: 'Revoke this binding?',
    confirmMandate: 'Revoke this mandate?',
    signing: 'Signing the revocation with your passkey...',
    done: 'Revoked. The Gatekeeper will refuse it from now on.',
    listEmpty: 'Nothing to revoke.',
    loading: 'Opening your bindings...',
    kindBinding: 'Binding',
    kindMandate: 'Mandate',
    idLabel: 'Id',
    agentLabel: 'Agent',
    expiresLabel: 'Ends',
    statusActive: 'active',
    statusExpired: 'expired',
    statusRevoked: 'revoked',
    alsoMandates: 'Also revoke every mandate of this agent',
    listTitle: 'Revocation list',
    listCopied: 'List copied.',
    listExported: 'List exported.',
    resetTitle: 'Reset the revocation list?',
    resetBody: 'The list is damaged. Resetting makes it empty, so earlier revocations are forgotten.',
    resetDone: 'The list was reset.',
    /** Published list status (gatekeeper Requirement 13.11). */
    versionLabel: 'Published list version',
    versionNone: 'none yet',
    publishPublished: 'Published! Shops can see your list.',
    publishPending: 'Revoked here, not published yet. The little ghosts are still carrying it over.',
    publishNone: 'Nothing published yet. All quiet.',
    publishSending: 'Sending the list...',
  },
  /** The agent pocket: the Home card, the Agents tiles and the PURCHASES card (docs/design/pocket/POCKET.md). */
  pocket: {
    title: "YOUR AGENT'S POCKET",
    tag: 'x402 \u00b7 TEST USDC',
    usdc: 'USDC',
    budgetToday: 'Budget today',
    of: 'of',
    upTo: 'Up to',
    perPayment: 'per payment',
    pocketLabel: 'Pocket',
    spentToday: 'Spent today',
    /** Shown in place of a figure that no successful read has produced yet. */
    unknown: '\u2014',
    purchasesTitle: 'PURCHASES',
    purchasesTag: 'from the public chain',
    viewTx: 'view tx \u2197',
    today: 'today',
    yesterday: 'yesterday',
    noPurchases: 'No purchases yet.',
  },
  /** Agents screen cards (video design, Requirement 5). */
  agents: {
    agentWord: 'Agent',
    agentName: 'Kiro agent',
    itCanSpend: 'IT CAN SPEND',
    aDay: 'a day',
    usdc: 'USDC',
    validUntil: 'Valid until',
    nothingTitle: 'Nothing taken back',
    nothingBody: 'Shops see it right away when you take access back.',
    advanced: 'Advanced',
    connectedUntil: 'Connected until',
    pillConnected: 'connected',
    pillTakenBack: 'access taken back',
    pillEnded: 'connection ended',
    takenBackNote: 'Shops refuse this agent now.',
    endedNote: 'This connection has ended.',
    replaceNote: 'Connecting this agent again replaces this connection.',
    limitsTitle: 'Spending limits',
    noLimits: 'No spending limits yet.',
    perPayment: 'Per payment',
    perDay: 'Per day',
    olderTitle: 'Earlier connections',
    technicalDetails: 'Technical details',
    listHeading: 'Taken-back list',
    unknownFingerprint: 'unknown fingerprint',
  },
  settings: {
    title: 'Settings',
    subtitle: 'Everything stays on this phone.',
    groupSecurity: 'SECURITY',
    groupPlaces: 'PLACES I TALK TO',
    groupDanger: 'DANGER ZONE',
    lockedTitle: 'Your key is locked',
    lockedBody: 'Only your fingerprint or face opens it.',
    lossWarning: 'If you lose this phone, the key is gone. You will need to reset the Wallet and connect your agents again.',
    placesHelp: 'The Wallet only talks to places on this list. Anything else is blocked.',
    builtIn: 'built in',
    registryName: 'Registry',
    relayName: 'Relay',
    explorerName: 'Explorer',
    security: 'Security',
    unlockMode: 'Unlock mode',
    hosts: 'Allowed hosts',
    hostsEmpty: 'No hosts yet. Add the Registry to begin.',
    resetTitle: 'Start from zero',
    resetBody: 'Deletes your key, credentials and agents from this phone.',
    resetConfirm: 'This deletes your key, credentials and bindings from this device.',
    deleted: 'All Wallet data was deleted.',
    unlockWorks: 'Unlock works.',
  },
  activity: {
    title: 'Activity',
    empty: 'Nothing here yet. It is quiet, like a haunted house.',
  },
  offline: {
    banner: 'You are offline. You can still look at your credentials.',
    back: 'Back online. Everything works again.',
  },
  scan: {
    title: 'Scan',
    intro: 'Point your camera at the QR your agent shows in the terminal.',
    hint: 'Point the camera at the QR code.',
    cameraDenied: 'No camera here. Paste the link below instead.',
    pasteHelp: 'Paste the offer link or the agent binding text.',
    looking: 'Looking for a QR code',
    pasteInstead: 'Paste the link instead',
    whereTitle: 'Where is the QR?',
    whereBody: 'On your PC, run this in a terminal. The QR appears there.',
    whereCommand: 'ttt-pay connect',
    noCameraBubble: 'I cannot use the camera, boss.',
    blockedTitle: 'The camera is blocked',
    blockedBody:
      'Allow the camera in your phone settings and try again. Or skip it: copy the link your terminal prints and paste it below.',
    tryAgain: 'Try the camera again',
  },
  credentials: {
    title: 'Your credentials',
    name: 'Name',
    issuer: 'Issuer',
    expires: 'Expires',
    expired: 'expired',
    empty: 'No credential yet. Scan the Registry QR code to get one.',
    loading: 'Opening your credentials...',
    deleted: 'Credential deleted.',
    issuedByRegistry: 'Issued by: Trick or Trust Registry',
    issuedByUnknown: 'Issued by: Unknown issuer',
  },
  offerReview: {
    replaceTitle: 'Replace your credential?',
    replaceBody: 'You already have a credential from this issuer. The new one will replace it.',
    deleteTitle: 'Delete this credential?',
  },
  progress: {
    working: 'Working on it...',
  },
} as const;

/** Explanations and notices. Limit: 30 words each. */
export const explanations = {
  /** Requirement 2.14. At most 30 words. */
  prfLossNotice:
    'Your passkey locks this key. If you lose it, change phones or your phone stops supporting it, the key cannot be opened. Reset the Wallet and connect your agents again.',
  /** Requirement 2.11. At most 30 words. */
  policyModeNotice:
    'This device protects your key with a device check only, not with passkey encryption. Approve only things you recognize.',
  unlockModePrf: 'Your fingerprint or face is needed to open the key.',
  unlockModePolicy: 'This device asks for your fingerprint or face before each use.',
  whyBinding: 'A binding tells others which agent works for you. Revoke it any time.',
  whyMandate: 'A mandate limits what an agent may do: who, how long and until when.',
  whyChallenge: 'Only you can approve with your passkey. A stolen chat account cannot.',
  hostsHelp: 'The Wallet talks only to hosts you list here. Anything else is blocked.',
  offlineHelp: 'Getting a credential needs a connection. Your saved credentials stay available.',
} as const;

/** Error messages. Limit: 30 words each. */
export const errors = {
  setup: {
    platformMissing: 'This device is missing a feature the Wallet needs, so setup cannot start.',
    passkeyNotRegistered: 'The passkey was not registered. No key was created. You can try again.',
    setupFailed: 'Setup failed, and nothing was saved. Please try again.',
    alreadySetUp: 'This Wallet already has a key. Reset it first to start over.',
  },
  unlock: {
    notApproved: 'Not approved. The action was cancelled and nothing was signed.',
    noPasskey: 'No passkey is registered, so signing is switched off.',
    timeout: 'The passkey prompt timed out. Nothing was signed. Please try again.',
    cannotUnlock:
      'The key cannot be unlocked and the Wallet must be reset. Nothing is deleted until you confirm.',
    keyMissing: 'No owner key was found on this device. Set up the Wallet first.',
    signFailed: 'Signing failed, so nothing was approved. Please try again.',
  },
  offer: {
    invalidOffer: 'This credential offer is not valid. Ask the Registry for a new one.',
    unknownIssuer: 'This issuer is not in your allowed hosts, so the offer was refused.',
    badConfig: 'The Registry address in settings looks wrong, so credentials are switched off.',
    offline: 'You are offline, so a credential cannot be requested right now.',
  },
  issuance: {
    nonceFailed: 'The Registry did not give a fresh nonce. Please try again.',
    denied: 'The Registry refused the request. Check your sign-in and try again.',
    invalidCredential: 'The credential did not pass checks, so it was not saved.',
    network: 'Could not reach the Registry. Check your connection and try again.',
    storeFailed: 'The credential could not be saved on this device. Please try again.',
  },
  binding: {
    invalidRequest: 'This binding request is not valid, so no binding was made.',
    expired: 'This binding request has expired. Ask the agent for a new QR code.',
    noPerson: 'You need a valid person credential before you can create a binding. If yours expired, get a new one.',
    failed: 'The binding failed and nothing was saved. Please try again.',
  },
  challenge: {
    invalid: 'This request is not valid, so it was not approved.',
    expired: 'This request has expired. Ask for a new one.',
    reused: 'This request was already used, so it was refused.',
    failed: 'Approval failed and nothing was sent. Please try again.',
  },
  mandate: {
    invalidLimits: 'These limits are not valid. Check the counterparty, duration and dates.',
    failed: 'The mandate was not signed. Please try again.',
  },
  revocation: {
    failed: 'The revocation failed, so nothing changed. Please try again.',
    listDamaged:
      'The revocation list is damaged. Revoking is switched off until you reset it and confirm.',
    unknownTarget: 'That binding or mandate was not found, so nothing was revoked.',
    loadFailed: 'Your bindings could not be loaded. Please try again.',
    copyFailed: 'The list could not be copied. Select the text and copy it by hand.',
    resetFailed: 'The list was not reset. It is unchanged.',
    publishFailed: 'The list was not published. Your revocations are kept on this device. Try again soon.',
  },
  config: {
    registry_origin_missing: 'VITE_REGISTRY_ORIGIN is missing, so credentials are switched off. Set it to the Registry address.',
    registry_origin_invalid: 'VITE_REGISTRY_ORIGIN is not a valid https address, so credentials are switched off.',
    registry_did_missing: 'VITE_REGISTRY_DID is missing, so credentials are switched off. Set it to the Registry identifier.',
    registry_did_invalid: 'VITE_REGISTRY_DID is not a valid identifier, so credentials are switched off.',
  },
  host: {
    notAllowed: 'That host is not allowed, so the request was blocked.',
    invalid: 'That host address is not valid. Use an https address with no path.',
    empty: 'Enter a host address first.',
    tooLong: 'That host address is too long.',
    schemeNotAllowed: 'Only https addresses are allowed.',
    hasCredentials: 'Host addresses cannot contain a user name or password.',
    hasPath: 'Host addresses cannot have a path. Use only the address.',
    hasQuery: 'Host addresses cannot have a query.',
    hasFragment: 'Host addresses cannot have a fragment.',
  },
  reset: {
    nothingDeleted: 'No data was deleted. Everything is still on this device.',
  },
  network: {
    timeout: 'The request took too long. Please try again.',
    generic: 'Something went wrong. Nothing was changed. Please try again.',
  },
  identity: {
    copyFailed: 'Could not copy. Select the DID and copy it by hand.',
  },
  credentials: {
    loadFailed: 'Your credentials could not be loaded. Please try again.',
    deleteFailed: 'The credential was not deleted. It is still on this device.',
  },
  offerFlow: {
    issuerMismatch: 'The issuer does not match the offer, so nothing was saved.',
    endpointNotAllowed: 'The Registry pointed to a host that is not allowed, so the request was stopped.',
    retryLimit: 'Too many tries for this offer. Ask the Registry for a new one.',
    codeSpent: 'This offer was already used. Ask the Registry for a new one.',
    replaceDeclined: 'The old credential was kept and the new one was discarded.',
    unlockFailed: 'The key was not unlocked, so nothing was signed or saved.',
  },
  storage: {
    unavailable: 'This device cannot store data right now, so the Wallet cannot continue.',
  },
} as const;

type Tree = string | { readonly [key: string]: Tree };

/** Flattens a message tree into `[path, string]` pairs (used by the tests). */
export function flatten(tree: Tree, prefix = ''): Array<readonly [string, string]> {
  if (typeof tree === 'string') return [[prefix, tree]];
  return Object.entries(tree).flatMap(([k, v]) => flatten(v, prefix === '' ? k : `${prefix}.${k}`));
}

/** Maps a Key-protection / host parse error code to its message. */
export function hostErrorMessage(code: string): string {
  switch (code) {
    case 'empty':
      return errors.host.empty;
    case 'too_long':
      return errors.host.tooLong;
    case 'scheme_not_allowed':
      return errors.host.schemeNotAllowed;
    case 'has_credentials':
      return errors.host.hasCredentials;
    case 'has_path':
      return errors.host.hasPath;
    case 'has_query':
      return errors.host.hasQuery;
    case 'has_fragment':
      return errors.host.hasFragment;
    default:
      return errors.host.invalid;
  }
}

/** Binding screen strings (task 18.3). Same limits as `text`, `labels` and `errors`; every one mentions "binding" or is a plain label. */
export const bindScreen = {
  agentField: 'Agent binding QR text',
  pasteHelp: 'Scan the binding QR code from your agent, or paste its text here.',
  fingerprint: 'Owner fingerprint',
  agentFingerprint: 'Agent fingerprint',
  checkAgentFingerprint: 'Check that the agent fingerprint matches the one in your terminal.',
  fingerprintHint: 'Check that your agent shows the same fingerprint for this binding.',
  next: 'Review the binding',
  confirmTitle: 'Bind this agent?',
  agent: 'Agent',
  owner: 'Owner',
  validity: 'Binding lasts',
  validityOption: { 1: '1 day', 7: '7 days', 30: '30 days' },
  copy: 'Copy',
  share: 'Share',
  copied: 'Copied to the clipboard.',
  copyFailed: 'Could not copy. Select the binding text and copy it by hand.',
  issuedHint: 'Give this binding to your agent.',
  bindingField: 'Binding credential',
  ownKey: 'That is your own key, so no binding was made.',
} as const;

/** Agents screen copy that takes a value. Kept apart from `text`, which holds plain strings only. */
export const agentsUi = {
  onlyAt: (shop: string): string => `Only at ${shop}. Anything else asks you.`,
};

/** Approvals screen and mandate limits form (task 18.4). Same word limits as `text`. */
export const approvalsUi = {
  audience: 'From',
  purpose: 'Purpose',
  noAction: 'Not stated',
  timeLeft: 'Time left',
  seconds: 'seconds',
  /** Short time left on a request card, for example "4 min left" (wallet-ghost-polish 10.4). */
  timeLeftMinutes: (n: string): string => `${n} min left`,
  timeLeftSeconds: (n: string): string => `${n} sec left`,
  expiredNote: 'Expired. This request can no longer be approved.',
  /** Header pill on the Requests screen, for example "3 waiting". */
  pillCount: (n: string): string => `${n} waiting`,
  /** Bubble line when two or more requests wait, for example "Two for you, boss. Nothing moves until you say so." */
  bubbleFor: (word: string): string => `${word} for you, boss. Nothing moves until you say so.`,
  /** Relative time on a recent decision, for example "5 min ago". */
  agoJustNow: 'just now',
  agoMinutes: (n: string): string => `${n} min ago`,
  agoHours: (n: string): string => `${n} h ago`,
  agoDays: (n: string): string => `${n} d ago`,
  /** One friendly line for a payment request, for example "Denied 0.03 USDC · library.pablodrum.xyz". */
  recentLine: (label: string, amount: string, shop: string): string => `${label} ${amount} USDC \u00B7 ${shop}`,
  confirmField: 'I checked this value',
  fieldInvalid: 'Check this field.',
  mandateAction: 'Action',
  mandateDuration: 'Longest duration, in minutes',
  mandateNotBefore: 'Not before',
  mandateNotAfter: 'Not after',
  unboundWarning: 'This agent has no binding with you. Only continue if you trust it.',
  unboundConfirm: 'I trust this agent even without a binding',
  loadingBindings: 'Checking the agent binding...',
  responseLabel: 'Response to give to the requester',
  mandateListLabel: 'Mandate',
  mandateValidUntil: 'valid until',
} as const;

/**
 * Payment mandate form, payment approval and "Copy mandate" strings (agent-payments, Requirements 14, 15, 8.10).
 * Test network only: no mainnet name appears here. Same word rules as the other strings.
 */
export const paymentUi = {
  testOnly: 'Test network only. No real money moves.',
  networkLabel: 'Network',
  networkValue: 'Base Sepolia test network',
  assetLabel: 'Asset',
  assetValue: 'Test USDC',
  originLabel: 'Shop origin',
  originHelp: 'Type the shop address. Only its origin is used, shown below.',
  originInvalid: 'This is not a shop address the Wallet accepts.',
  maxPerPayment: 'Most per payment, in test USDC',
  maxPerDay: 'Most per day, in test USDC',
  amountHelp: 'Type test USDC like 0.05. Up to 6 decimals.',
  baseUnits: 'base units',
  payerLabel: 'Agent payment address',
  payerHelp: 'Only this address may pay. It comes from your agent.',
  offerTitle: 'Payment mandate',
  offerIntro: 'Your agent asks for a mandate to pay one shop on the test network.',
  offerAgent: 'Agent',
  offerNext: 'Review the mandate',
  offerField: 'Mandate QR text',
  offerPasteHelp: 'Scan the mandate QR code from your agent, or paste its text here.',
  sign: 'Sign and send the mandate',
  signing: 'Signing the mandate with your passkey...',
  delivered: 'Mandate delivered. The agent can pay inside these limits.',
  notBound: 'This agent has no binding with you. Bind it first. Nothing was sent.',
  hostNotAllowed: 'Host not allowed. Nothing was sent.',
  notConfirmed: 'Check every value first. Nothing was signed.',
  invalidLimits: 'These limits are not valid. Check the fields marked above. Nothing was signed.',
  rejected: 'The Relay refused the mandate. It was removed from this Wallet.',
  unreachable: 'The Relay could not be reached. The mandate was removed from this Wallet.',
  notSigned: 'The mandate was not signed. Nothing was sent.',
  notSaved: 'The mandate could not be saved. Nothing was sent.',
  shareLead: 'This agent will be able to show your name,',
  shareTail: ', to shops that ask.',
  shareConfirm: 'I agree to share my name with this agent',
  noticeNoPerson: 'No valid person credential. The mandate goes alone, so Gatekeeper shops will refuse this agent until your name is delivered.',
  noticeTooLarge: 'The name proof is too large to send with the mandate. The mandate goes alone, so Gatekeeper shops will refuse this agent for now.',
  noticeNotShared: 'Your name was not shared. The mandate goes alone, so Gatekeeper shops will refuse this agent until your name is delivered.',
  copyMandate: 'Copy mandate',
  mandateCopied: 'Mandate copied. Import it with ttt-pay mandate import.',
  copyFailed: 'Could not copy the mandate. Nothing changed.',
  approvalHeading: 'Your agent wants to pay',
  store: 'Store',
  amount: 'Amount',
  asset: 'Asset',
  network: 'Network',
  payTo: 'Pay to',
  reason: 'Why you are asked',
  reasons: {
    no_mandate: 'No mandate covers this store.',
    over_payment_limit: 'This is over the per-payment limit.',
    over_daily_limit: 'This is over the daily limit.',
  },
  oneOnly: 'This approves this one payment. It does not raise any limit.',
  oneOnlyShop: 'This approval is for one purchase at this shop and works once.',
  notTestNetwork: 'Not on the test network. This payment cannot be approved.',
} as const;
/** Max characters of a Guard approval and binding message (Requirement 19.1). */
export const MAX_CHARS_GUARD = 120;

/**
 * Approval and binding delivery messages (task 15.4, Requirements 17-19).
 * Each is at most 120 characters, states its outcome in plain words and calls the step "binding".
 */
export const guardUi = {
  host_not_allowed: 'Host not allowed. This ghost is not on your list, so nothing was sent.',
  unreachable: 'The Relay is out haunting elsewhere. Nothing was delivered. Try again.',
  rejected: 'The Relay turned this away. Nothing was delivered.',
  expired: 'Too slow, ghost! This request expired and was not approved.',
  unlock_denied: 'Passkey unlock failed. Nothing was signed. You can try again.',
  approvalDelivered: 'Treat delivered! Your approval reached the Relay and the agent can go on.',
  approvalNotDelivered: 'Approval not delivered. The agent is still waiting. Try again before it expires.',
  bindingDelivered: 'Treat delivered! The binding reached the Relay.',
  bindingNotSigned: 'The binding was not signed. Nothing was sent.',
  bindingRejected: 'The Relay rejected this binding. It was not recorded as delivered.',
  bindingUnreachable: 'The Relay could not be reached. The binding was not delivered.',
  qrNotValid: 'This QR code is not valid. Nothing was sent. Ask the agent for a new one.',
  noOwnerKey: 'No owner key yet. Create your key first. Nothing was signed.',
  notApproved: 'Not approved. Nothing was signed or sent.',
  notFound: '⏰ This request expired or was already answered. If it was you, ask your agent to try again.',
} as const;

/** Approval screen strings (Requirement 13). Each is at most 120 characters. */
export const guardApproval = {
  heading: 'Your agent wants to run:',
  from: 'From',
  yourAgent: 'Your agent',
  unknownFingerprint: 'unknown fingerprint',
  details: 'Details',
  technicalDetails: 'Technical details',
  denyPasskeyLine: 'Confirm with your passkey so nobody else can say no for you.',
  warnLong: '⚠️ Long command: part of it is hidden. Only approve if you expected this.',
  warnHidden: '⚠️ Hidden characters were made visible in this command. Only approve if you expected this.',
  warnRedacted:
    '⚠️ Part of this command was replaced by [redacted] because it matches a secret. Only approve if you expected this.',
  ackLabel: 'I understand part of this command is hidden or changed, and I still want to approve it.',
  ackHint: 'Tick the box above to enable Approve.',
  sending: 'Sending your answer...',
  approvedFinal: '✅ Approved. Your agent can go on.',
  declinedFinal: '🚫 Declined. Your agent was told not to retry.',
  declinedNotTold: 'Declined on this device, but your agent was not told. It may keep waiting.',
} as const;

/**
 * Connect screen strings (one-qr-connect, Requirement 12.1). The host-not-allowed text is
 * `paymentUi.hostNotAllowed` and the own-key text is `bindScreen.ownKey`; both are reused, not copied.
 */
export const connectUi = {
  whosKnocking: "Who's knocking at your door?",
  connectButton: (maxPerDay: string): string => `Connect · up to ${maxPerDay} a day`,
  needPerson: 'Get your verified name first. Then this agent can connect. Nothing was signed.',
  connectedLimitsMissing: "Connection sent, but your limits didn't arrive.",
  tryAgain: 'Try again',
  spendingLimits: 'Spending limits',
  edit: 'Edit',
  saveLimits: 'Save limits',
  shareName: 'Share my name',
  validity: 'Validity',
  validityChoices: 'Valid for',
  days: (n: string): string => `${n} days`,
  invalidFields: (names: string): string => `These limits are not valid: ${names}. Nothing was signed.`,
  offerGone: 'This request expired or was already used. Run ttt-pay mandate receive on the agent machine.',
  connecting: 'Connecting with your passkey...',
  turnOnAlerts: 'Turn on alerts',
  alertsHelp: 'Get a ping on this phone when your agent needs your signature.',
  lastCheckTitle: 'Last check, on your PC',
  lastCheckBubble: 'Almost there, boss. One last look at your PC.',
  stepSent: 'Sent to your agent',
  stepCompare: 'Compare fingerprints',
  compareHelp: 'Your terminal shows a fingerprint. It must match this one. Then type y and press Enter.',
  ownerFingerprint: 'Owner fingerprint',
  stepConnected: 'Agent connected',
  stepConnectedHelp: 'Tap All set when your PC says Connected.',
  whyStep: 'Why this step? So nobody can slip in between you and your agent. You only do it once per agent.',
  allSet: 'All set',
  confirmedLine: 'I confirmed on my PC',
  connectedTitle: 'Connected!',
  connectedBubble: 'Express service.',
  summaryAgent: 'Agent',
  summaryPerPayment: 'Per payment',
  summaryPerDay: 'Per day',
  summaryShop: 'Shop',
  summaryUntil: 'Valid until',
  summaryLimitsNote: 'Above these limits, or at any other shop, I will ask you first.',
  goHome: 'Go to Home',
  seeAgents: 'See my agents',
  qrExpired:
    'This QR code expired. Run ttt-pay connect again on your PC and scan the new one. Nothing reached the agent.',
} as const;

/** PWA strings (task 19.1). Same word limits as `text` and `labels`. */
export const pwaUi = {
  updateAvailable: 'A new version of the Wallet is ready.',
  updateNow: 'Update now',
  updateLater: 'Not now',
  install: 'Install the Wallet',
} as const;

/**
 * Speech bubble above the Ghost on the approval sheet (wallet-ghost-polish 7.4). One line is picked per
 * decision: a denied line after a denial, a delivered line once the approved response is Delivered.
 * Each line stays well within MAX_CHARS_GUARD.
 */
export const ghostBubble = {
  denied: [
    "Blocked. That's what you pay me for, boss.",
    "Blocked. Didn't even ruffle my hair… oh wait, I'm bald.",
  ],
  delivered: ["Express service. I'm a machine.", 'Approved in style. As always, boss.', 'Approved. About that raise, boss…'],
} as const;

/**
 * "How it feels" demo card on the first-run screen (wallet-ghost-polish 12.2). Decorative and cycled in order.
 * `fingerprint` is true when the case shows the fingerprint circle and the wax seal. The check mark (U+2713) is
 * drawn as its own decorative span in the component, not in these strings. The middle dot is U+00B7.
 */
export const demoCard = {
  label: 'HOW IT FEELS',
  cases: [
    {
      title: 'Your agent wants to run',
      line: 'git push origin main',
      fingerprint: true,
      approved: 'Approved with your fingerprint',
    },
    {
      title: 'Your agent paid',
      line: '0.01 USDC \u00B7 Lab Library',
      fingerprint: false,
      approved: 'Within your limit. No need to ask you.',
    },
    {
      title: 'Your agent wants to pay',
      line: '0.001 USDC \u00B7 FX rates API',
      warning: 'A new shop, so it asks you first',
      fingerprint: true,
      approved: 'Paid with your OK',
    },
  ],
} as const;
