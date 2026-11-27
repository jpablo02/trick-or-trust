import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublishOutcome } from '../flows/publish-revocations.js';
import { retryPublish } from '../flows/revocation-triggers.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { errors, labels, text } from './messages.js';
import { PublishStatus, stateFromOutcome, stateFromSync, type PublishState } from './PublishStatus.js';

afterEach(cleanup);

const failedWithVersion: PublishOutcome = { ok: false, status: 'not_published', stage: 'send', code: 'network', version: 3 };
const failedUnsigned: PublishOutcome = { ok: false, status: 'not_published', stage: 'unlock', code: 'not_approved' };

function show(state: PublishState, over: Partial<{ version: number; busy: boolean; failed: boolean }> = {}) {
  const onRetry = vi.fn();
  render(
    <PublishStatus
      state={state}
      version={over.version}
      busy={over.busy ?? false}
      failed={over.failed ?? false}
      onRetry={onRetry}
    />,
  );
  return onRetry;
}

describe('PublishStatus state mapping', () => {
  it('maps publish outcomes to a status and a retry mode', () => {
    expect(stateFromOutcome({ ok: true, status: 'published', version: 2 })).toEqual({ status: 'published' });
    expect(stateFromOutcome(failedWithVersion)).toEqual({ status: 'not_published', retry: 'stored' });
    expect(stateFromOutcome(failedUnsigned)).toEqual({ status: 'not_published', retry: 'sign' });
  });

  it('maps open-time sync outcomes', () => {
    expect(stateFromSync({ status: 'current', hostVersion: 1 }, true)).toEqual({ status: 'published' });
    expect(stateFromSync({ status: 'unreachable' }, false)).toEqual({ status: 'not_published', retry: 'stored' });
    expect(stateFromSync({ status: 'nothing_stored' }, false)).toEqual({ status: 'none' });
    expect(stateFromSync({ status: 'nothing_stored' }, true)).toEqual({ status: 'not_published', retry: 'sign' });
    expect(stateFromSync({ status: 'republished', outcome: failedWithVersion }, true)).toEqual({
      status: 'not_published',
      retry: 'stored',
    });
  });
});

describe('PublishStatus component', () => {
  it('shows the version and the published line, with no retry button', () => {
    show({ status: 'published' }, { version: 4 });
    expect(screen.getByTestId('publish-version').textContent).toContain('4');
    expect(screen.getByText(text.revocation.publishPublished)).toBeTruthy();
    expect(screen.queryByRole('button', { name: labels.retryPublish })).toBeNull();
  });

  it('shows "not yet published" with a retry button that calls onRetry', () => {
    const onRetry = show({ status: 'not_published', retry: 'stored' });
    expect(screen.getByTestId('publish-version').textContent).toContain(text.revocation.versionNone);
    expect(screen.getByText(text.revocation.publishPending)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: labels.retryPublish }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows the calm line when nothing is published and the failure alert after a failed retry', () => {
    show({ status: 'none' });
    expect(screen.getByText(text.revocation.publishNone)).toBeTruthy();
    cleanup();
    show({ status: 'not_published', retry: 'sign' }, { failed: true });
    expect(screen.getByRole('alert').textContent).toBe(errors.revocation.publishFailed);
  });

  it('shows the sending line while busy', () => {
    show({ status: 'not_published', retry: 'sign' }, { busy: true });
    expect(screen.getByText(text.revocation.publishSending)).toBeTruthy();
    expect(screen.queryByText(text.revocation.publishPending)).toBeNull();
  });
});

describe('retryPublish', () => {
  it('falls back to signing when "stored" is asked but no signed list exists', async () => {
    const request = vi.fn(async () => ({ ok: false as const, reason: 'cancelled' as const }));
    const outcome = await retryPublish(
      {
        config: { registryOrigin: 'https://registry.example' },
        fetch: globalThis.fetch,
        hosts: () => new Set(['https://registry.example']),
        gate: { request },
        ledger: new GrantLedger(),
        store: new MemoryKeyStore(),
        clock: () => 1_000,
      },
      'stored',
    );
    // No owner in this store, so signing stops at load; the point is that it was not a plain "no_signed_list".
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe('no_owner');
  });
});
