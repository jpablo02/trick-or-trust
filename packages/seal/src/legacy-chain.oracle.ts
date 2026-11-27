// TEST-ONLY ORACLE. Verbatim copy of `verifyChain` as it was before the gatekeeper spec split it
// (task 1.1). It exists so a differential property test can show that the refactor changes nothing.
// Never import this file from production code and never edit its logic.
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
  ChainSuccess,
  NonceStore,
  PublicJwk,
  Result,
  RevocationList,
  SealContext,
} from './types.js';

// Type-only adjustment: the oracle predates the additive fields `mandateId`, `ownerDid` and `agentDid`.
type LegacyChainResult = Result<Omit<ChainSuccess, 'mandateId' | 'ownerDid' | 'agentDid'>>;
import { isBoundedString } from './validate.js';

export interface LegacyVerifyChainArgs {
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

function sameKey(a: PublicJwk, b: PublicJwk): boolean {
  return a.kty === b.kty && a.crv === b.crv && a.x === b.x && a.y === b.y;
}

function withoutKeyBinding(presentation: string): string {
  return presentation.slice(0, presentation.lastIndexOf('~') + 1);
}

const passThroughStore: NonceStore = { consume: () => Promise.resolve('consumed') };

async function legacyVerifyChainImpl(args: LegacyVerifyChainArgs, ctx: SealContext): Promise<LegacyChainResult> {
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

  const binding = await verifyBinding({ credential: args.binding, revocations }, clockCtx);
  if (!binding.ok) return fail(binding.reason);

  const mandate = await verifyMandate(
    { credential: withoutKeyBinding(args.agentPresentation), revocations },
    clockCtx,
  );
  if (!mandate.ok) return fail(mandate.reason);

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

  if (!isRecord(args.action) || args.action.counterparty !== args.expectedAudience) {
    return fail('counterparty_not_allowed');
  }

  const authorized = authorize(args.action, mandate.value.limits);
  if (!authorized.ok) return fail(authorized.reason);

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

export const legacyVerifyChain = guard(legacyVerifyChainImpl);
