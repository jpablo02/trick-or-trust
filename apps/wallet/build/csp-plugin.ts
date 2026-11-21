import type { Plugin } from 'vite';
import { buildCsp, parseDemoHosts, parseRegistryOrigin } from './csp.js';

export interface CspPluginEnv {
  readonly VITE_REGISTRY_ORIGIN?: string;
  readonly VITE_DEMO_HOSTS?: string;
}

/** Writes the CSP `<meta>` tag into index.html (Requirements 3.4, 3.5). Fails the build on a bad value. */
export function cspPlugin(env: CspPluginEnv, opts: { dev: boolean }): Plugin {
  return {
    name: 'trick-or-trust-csp',
    transformIndexHtml: {
      order: 'post',
      handler() {
        const csp = buildCsp({
          registryOrigin: parseRegistryOrigin(env.VITE_REGISTRY_ORIGIN, opts.dev),
          demoHosts: parseDemoHosts(env.VITE_DEMO_HOSTS, opts.dev),
          dev: opts.dev,
        });
        return [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: csp },
            injectTo: 'head-prepend',
          },
        ];
      },
    },
  };
}
