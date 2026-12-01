import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { cspPlugin } from './build/csp-plugin.js';

/**
 * PWA setup (Requirements 5.3, 15.1, 15.2, 15.6, 15.7, 15.8).
 * - `registerType: 'prompt'`: a new service worker waits until the Owner accepts the update.
 * - `injectRegister: false`: registration happens in `src/pwa/PwaHost.tsx` (`useRegisterSW`).
 * - Only the app shell is precached. `runtimeCaching` is empty, so responses from the
 *   Registry and the Counterparty_Hosts are never cached.
 */
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
  // No data: URIs for assets, so img-src 'self' holds (Requirements 3.4, 3.5).
  build: { assetsInlineLimit: 0 },
  plugins: [
    react(),
    cspPlugin(env, { dev: command === 'serve' }),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'Trick or Trust Wallet',
        short_name: 'TrickOrTrust',
        description: 'Prove who your agent works for.',
        id: '/',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        theme_color: '#17141C',
        background_color: '#17141C',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        protocol_handlers: [{ protocol: 'openid-credential-offer', url: '/?offer=%s' }],
      },
      // Dev worker (Requirements 7.6, 7.7): classic, because importScripts does not work in a module worker.
      devOptions: { enabled: true, type: 'classic' },
      workbox: {
        // Push and notification handlers live in public/push-sw.js (Requirements 7.1, 7.6).
        importScripts: ['push-sw.js'],
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        runtimeCaching: [],
      },
    }),
  ],
  };
});
