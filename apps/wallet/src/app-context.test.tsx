import { act, cleanup, render, screen } from '@testing-library/react';
import type { JSX } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, createServices } from './app-context.js';
import { generateTestKey } from './testing/keys.js';
import { IdbKeyStore } from './store/idb-store.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AppProvider builds its services once', () => {
  it('does not rebuild the services when the parent re-renders without an env prop', async () => {
    const open = vi.spyOn(IdbKeyStore, 'open');
    const Parent = (): JSX.Element => (
      <AppProvider>
        <p>child</p>
      </AppProvider>
    );
    const { rerender } = render(<Parent />);
    await screen.findByText('child');
    for (let i = 0; i < 5; i += 1) rerender(<Parent />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('does not rebuild the services when the parent passes a new env object on every render', async () => {
    const open = vi.spyOn(IdbKeyStore, 'open');
    const Parent = (): JSX.Element => (
      <AppProvider env={{ MODE: 'test' }}>
        <p>child</p>
      </AppProvider>
    );
    const { rerender } = render(<Parent />);
    await screen.findByText('child');
    for (let i = 0; i < 5; i += 1) rerender(<Parent />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('createServices: built-in hosts', () => {
  it('allows the Registry and the demo hosts of this deployment from the first run, and stores nothing', async () => {
    const did = (await generateTestKey()).did;
    const services = await createServices({
      VITE_REGISTRY_ORIGIN: 'https://registry.example',
      VITE_REGISTRY_DID: did,
      VITE_DEMO_HOSTS: 'https://relay.example',
    });
    expect([...(services.hostList?.() ?? [])].sort()).toEqual([
      'https://base-sepolia.blockscout.com',
      'https://registry.example',
      'https://relay.example',
    ]);
    expect(await services.store.getHosts()).toEqual([]);
  });
});
