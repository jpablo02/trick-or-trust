import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState, type JSX } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { issuanceGate } from './gating.js';
import { errors } from './messages.js';
import { ProgressButton } from './ProgressButton.js';
import { useFlow, type FlowContext, type FlowOutcome } from './useFlow.js';
import { useOnline } from './useOnline.js';
import { loadWalletConfig } from '../config.js';
import { parseRoute } from './router.js';

afterEach(cleanup);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function Harness({ run }: { run: (ctx: FlowContext, value: string) => Promise<FlowOutcome> }): JSX.Element {
  const [value, setValue] = useState('');
  const flow = useFlow((ctx) => run(ctx, value));
  return (
    <div>
      <input aria-label="field" value={value} onChange={(e) => setValue(e.target.value)} />
      <ProgressButton label="Go" busy={flow.running} onClick={flow.start} />
      <button onClick={flow.cancel}>stop</button>
      {flow.status.state === 'failed' ? <p role="alert">{flow.status.reason}</p> : null}
      {flow.status.state === 'running' && flow.status.progress ? <p>{flow.status.progress}</p> : null}
      {flow.status.state === 'done' ? <p>finished</p> : null}
    </div>
  );
}

const go = (): HTMLButtonElement => screen.getByRole('button', { name: /Go/ }) as HTMLButtonElement;

describe('useFlow', () => {
  it('disables the button and shows progress while running, then finishes', async () => {
    const d = deferred<FlowOutcome>();
    render(<Harness run={(ctx) => (ctx.progress('step one'), d.promise)} />);
    fireEvent.click(go());
    expect(go().disabled).toBe(true);
    expect(screen.getByText('step one')).toBeTruthy();
    await act(async () => d.resolve({ ok: true }));
    expect(screen.getByText('finished')).toBeTruthy();
    expect(go().disabled).toBe(false);
  });

  it('re-enables on failure, keeps entered data and shows the reason', async () => {
    render(<Harness run={async () => ({ ok: false, reason: 'nope' })} />);
    fireEvent.change(screen.getByLabelText('field'), { target: { value: 'typed' } });
    const t0 = performance.now();
    fireEvent.click(go());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('nope'));
    expect(performance.now() - t0).toBeLessThan(500);
    expect(go().disabled).toBe(false);
    expect((screen.getByLabelText('field') as HTMLInputElement).value).toBe('typed');
  });

  it('turns a thrown error into a generic failure and re-enables', async () => {
    render(<Harness run={async () => Promise.reject(new Error('boom'))} />);
    fireEvent.click(go());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(errors.network.generic));
    expect(go().disabled).toBe(false);
  });

  it('cancel re-enables at once, aborts the signal and ignores a late result', async () => {
    const d = deferred<FlowOutcome>();
    let signal!: AbortSignal;
    render(
      <Harness
        run={(ctx) => {
          signal = ctx.signal;
          return d.promise;
        }}
      />,
    );
    fireEvent.change(screen.getByLabelText('field'), { target: { value: 'keep' } });
    fireEvent.click(go());
    expect(go().disabled).toBe(true);
    fireEvent.click(screen.getByText('stop'));
    expect(go().disabled).toBe(false);
    expect(signal.aborted).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe(errors.unlock.notApproved);
    await act(async () => d.resolve({ ok: true }));
    expect(screen.queryByText('finished')).toBeNull();
    expect((screen.getByLabelText('field') as HTMLInputElement).value).toBe('keep');
  });

  it('ignores a second start while running', () => {
    let calls = 0;
    const d = deferred<FlowOutcome>();
    render(<Harness run={() => (calls++, d.promise)} />);
    const button = go();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(calls).toBe(1);
  });
});

describe('config and connectivity gating', () => {
  const goodDid = 'did:jwk:' + 'x';

  it('names the bad value and disables only issuance', () => {
    const bad = loadWalletConfig({ VITE_REGISTRY_ORIGIN: 'ftp://nope', VITE_REGISTRY_DID: goodDid });
    const gate = issuanceGate(bad, true);
    expect(gate.enabled).toBe(false);
    if (!gate.enabled) expect(gate.reason).toContain('VITE_REGISTRY_ORIGIN');
    const missingDid = issuanceGate(loadWalletConfig({ VITE_REGISTRY_ORIGIN: 'https://r.example' }), true);
    expect(missingDid.enabled).toBe(false);
    if (!missingDid.enabled) expect(missingDid.reason).toContain('VITE_REGISTRY_DID');
  });

  it('disables issuance offline and enables it when online with a good config', () => {
    const good = { ok: true, value: { registryOrigin: 'https://r.example', registryDid: 'did:jwk:x' } } as never;
    expect(issuanceGate(good, false).enabled).toBe(false);
    expect(issuanceGate(good, true).enabled).toBe(true);
  });

  it('useOnline follows offline and online events immediately', () => {
    function Probe(): JSX.Element {
      return <p>{useOnline() ? 'on' : 'off'}</p>;
    }
    render(<Probe />);
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(screen.getByText('off')).toBeTruthy();
    act(() => void window.dispatchEvent(new Event('online')));
    expect(screen.getByText('on')).toBeTruthy();
  });
});

describe('router', () => {
  it('parses known routes and falls back to identity', () => {
    expect(parseRoute('#/settings')).toBe('settings');
    expect(parseRoute('#/nope')).toBe('identity');
    expect(parseRoute('')).toBe('identity');
  });
});
