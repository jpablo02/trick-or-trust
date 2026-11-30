// Production wiring of the optional Web Push dependency (wallet-push design, section 5b). Edge code.
import { joinPath, resolveStoreDir } from './keystore.js';
import type { Fs, PushDepsFactory } from './deps.js';
import { PUSH_SUBSCRIPTION_FILE, readPushConfig } from './push-config.js';
import type { PushDeps } from './push-alert.js';
import { createWebPushSender } from './web-push-sender.js';

/** Factory for `GuardDeps.push`: resolves the store directory from the merged config's `agentStore`. */
export function createPushDepsFactory(fs: Fs): PushDepsFactory {
  return (agentStore) => createPushDeps(fs, resolveStoreDir(fs, agentStore));
}

/** Builds the `push` dependency for `askOwner`. `forget` removes only `push-subscription.json`. */
export function createPushDeps(fs: Fs, storeDir: string): PushDeps {
  return {
    sender: createWebPushSender(),
    config: () => readPushConfig(fs, storeDir),
    forget: () => fs.remove(joinPath(fs, storeDir, PUSH_SUBSCRIPTION_FILE)),
  };
}
