import { PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';

/** The only network the Library accepts: Base Sepolia (testnet). */
export const ALLOWED_NETWORK = PAYMENT_NETWORK;
/** The only asset the Library accepts: test USDC on Base Sepolia (6 decimals). */
export const ALLOWED_ASSET = PAYMENT_ASSET;
/** The only x402 scheme the Library accepts. */
export const ALLOWED_SCHEME = 'exact';

export const DEFAULT_PORT = 8790;
export const DEFAULT_FACILITATOR_URL = 'https://x402.org/facilitator';
export const DEFAULT_DATA_DIR = './data';

export const MAX_ORIGIN_LENGTH = 80;

export const DEFAULT_NONCE_SECONDS = 180;
export const MIN_NONCE_SECONDS = 30;
export const MAX_NONCE_SECONDS = 300;

export const DEFAULT_LOG_SIZE = 50;
export const MIN_LOG_SIZE = 1;
export const MAX_LOG_SIZE = 500;
