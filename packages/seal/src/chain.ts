import { didToJwk, isPublicJwk } from './did.js';
import { guard } from './guard.js';
import { authorize } from './limits.js';
import { verifyBinding } from './binding.js';
import { verifyMandate } from './mandate.js';
import { verifyPersonPresentation } from './person.js';
import { verifyPresentation } from './presentation.js';
import { fail } from './reasons.js';
import type {
  AnyActionRequest,
  ChainResult,
  NonceStore,
  PublicJwk,
  RevocationList,
  SealContext,
} from './types.js';
import { isBoundedString } from './validate.js';

export interface VerifyChainArgs {
  personPresentation: string;
  binding: string;
  agentPresentation: string;
  registryKey: PublicJwk;
  registryIssuer: string;
  action: AnyActionRequest;
  revocations: RevocationList | undefined;
  expectedAudience: string;
  expectedNonce: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** JWK equality over the public members `kty, crv, x, y` only. */
function sameKey(a: PublicJwk, b: PublicJwk): boolean {
  return a.kty === b.kty && a.crv === b.crv && a.x === b.x && a.y === b.y;
}

/** The issuer part of a presentation: everything up to and including the last `~`, minus any KB-JWT. */
function withoutKeyBinding(presentation: string): string {
  return presentation.slice(0, presentation.lastIndexOf('~') + 1);
}

/** Nonce store that accepts every nonce without recording it. The real store is consumed last. */
const passThroughStore: NonceStore = { consume: () => Promise.resolve('consumed') };

async function verifyChainImpl(args: VerifyChainArgs, ctx: SealContext): Promise<ChainResult> {
  const argsOk =
    isRecord(args) &&
    isNonEmptyString(args.personPresentation) &&
    isNonEmptyString(args.binding) &&
    isNonEmptyString(args.agentPresentation) &&
    isPublicJwk(args.registryKey) &&
    isBoundedString(args.registryIssuer) &&
    isBoundedString(args.expectedAudience, 1, 256) &&
    isBoundedString(args.expectedNonce, 1, 256) &&
    isRecord(ctx) &&
    typeof ctx.clock === 'function' &&
    isRecord(ctx.nonceStore) &&
    typeof ctx.nonceStore.consume === 'function' &&
    args.agentPresentation.includes('~');
  if (!argsOk) return fail('invalid_input');
  const { revocations } = args;
  const clockCtx = { clock: ctx.clock };

  // 1. Person presentation.
  const person = await verifyPersonPresentation(
    {
      presentation: args.personPresentation,
      registryKey: args.registryKey,
      registryIssuer: args.registryIssuer,
      revocations,
    },
    clockCtx,
  );
  if (!person.ok) return fail(person.reason);

  // 2. Binding. Checked before the mandate so that a revoked binding fails with `revoked`.
  const binding = await verifyBinding({ credential: args.binding, revocations }, clockCtx);
  if (!binding.ok) return fail(binding.reason);

  // 3. Mandate (issuer part of the agent presentation).
  const mandate = await verifyMandate(
    { credential: withoutKeyBinding(args.agentPresentation), revocations },
    clockCtx,
  );
  if (!mandate.ok) return fail(mandate.reason);

  // 4. Links.
  const bindingSubjectKey = didToJwk(binding.value.sub);
  const mandateSubjectKey = didToJwk(mandate.value.sub);
  const bindingCnf = binding.value.cnf.jwk;
  const mandateCnf = mandate.value.cnf?.jwk;
  const linked =
    person.value.claims.sub === binding.value.iss &&
    binding.value.sub === mandate.value.sub &&
    mandate.value.iss === binding.value.iss &&
    mandateCnf !== undefined &&
    bindingSubjectKey.ok &&
    mandateSubjectKey.ok &&
    sameKey(bindingCnf, mandateCnf) &&
    sameKey(bindingCnf, bindingSubjectKey.value) &&
    sameKey(mandateCnf, mandateSubjectKey.value);
  if (!linked) return fail('chain_broken');

  // 5. Agent presentation: the KB-JWT must be signed by the mandate's cnf key. The nonce is not consumed yet.
  const presented = await verifyPresentation(
    {
      presentation: args.agentPresentation,
      expectedAudience: args.expectedAudience,
      expectedNonce: args.expectedNonce,
      revocations,
    },
    { clock: ctx.clock, nonceStore: passThroughStore },
  );
  if (!presented.ok) return fail(presented.reason);

  // 6. The action's counterparty must be the audience this presentation was made to (exact comparison).
  if (!isRecord(args.action) || args.action.counterparty !== args.expectedAudience) {
    return fail('counterparty_not_allowed');
  }

  // 6b. Authorization against the mandate limits.
  const authorized = authorize(args.action, mandate.value.limits);
  if (!authorized.ok) return fail(authorized.reason);

  // 7. Consume the nonce, always last.
  let consumed: 'consumed' | 'already_used';
  try {
    consumed = await ctx.nonceStore.consume(args.expectedNonce);
  } catch {
    return fail('store_unavailable');
  }
  if (consumed !== 'consumed') return fail('nonce_reused');

  return {
    ok: true,
    value: { ownerClaims: { ...person.value.disclosed }, limits: authorized.value },
  };
}

export const verifyChain = guard(verifyChainImpl);
