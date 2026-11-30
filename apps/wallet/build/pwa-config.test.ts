/**
 * Config test for the PWA plugin (Requirements 7.6, 7.7).
 * Evaluates the real vite.config.ts with VitePWA replaced by a recorder, so the options
 * the config passes to the plugin can be read. (The plugin does not expose them.)
 */
import { describe, expect, it, vi } from 'vitest';

const recorded = vi.hoisted(() => ({ options: undefined as Record<string, any> | undefined }));

vi.mock('vite-plugin-pwa', () => ({
  VitePWA: (options: Record<string, any>) => {
    recorded.options = options;
    return [];
  },
}));

async function pwaOptions(): Promise<Record<string, any>> {
  const { default: define } = await import('../vite.config.js');
  (define as (env: { command: string; mode: string }) => unknown)({ command: 'serve', mode: 'development' });
  return recorded.options!;
}

describe('VitePWA options', () => {
  it('enables the classic dev service worker and imports push-sw.js', async () => {
    const options = await pwaOptions();
    expect(options.devOptions.enabled).toBe(true);
    expect(options.devOptions.type).toBe('classic');
    expect(options.workbox.importScripts).toContain('push-sw.js');
  });

  it('keeps runtime caching empty and suppressWarnings off', async () => {
    const options = await pwaOptions();
    expect(options.workbox.runtimeCaching).toEqual([]);
    expect(options.devOptions.suppressWarnings ?? false).toBe(false);
  });
});
