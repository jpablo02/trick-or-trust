#!/usr/bin/env node
// Generates the Registry signing key for local runs.
//
// stdout: two lines that are valid in a .env file.
//   REGISTRY_KEY='<private P-256 JWK as one line of JSON>'   -> apps/registry/.env
//   VITE_REGISTRY_DID=did:jwk:<...>                          -> apps/wallet/.env.local
// stderr: a short reminder. Nothing is ever written to disk by this script.
//
// Plain Node, no dependencies. The did:jwk uses the same canonical form as the Seal
// (`jwkToDid`): base64url of {"crv","kty","x","y"} in that order.
import { generateKeyPairSync } from 'node:crypto';

/** Returns a fresh P-256 private JWK and its did:jwk. */
function generateRegistryKey() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { kty, crv, x, y, d } = privateKey.export({ format: 'jwk' });
  const canonical = JSON.stringify({ crv, kty, x, y });
  const did = `did:jwk:${Buffer.from(canonical, 'utf8').toString('base64url')}`;
  return { privateJwk: { kty, crv, x, y, d }, did };
}

function main() {
  const { privateJwk, did } = generateRegistryKey();
  process.stdout.write(`REGISTRY_KEY='${JSON.stringify(privateJwk)}'\n`);
  process.stdout.write(`VITE_REGISTRY_DID=${did}\n`);
  process.stderr.write(
    'Paste REGISTRY_KEY into apps/registry/.env and VITE_REGISTRY_DID into apps/wallet/.env.local.\n' +
      'REGISTRY_KEY is a private key: never commit it or share it.\n',
  );
}

main();
