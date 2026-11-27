/** Every Check, in the order of the design table. */
import type { Check } from '../types.js';
import { agentChecks } from './agent.js';
import { decisionChecks } from './decisions.js';
import { guardEnvChecks } from './guard-env.js';
import { hooksChecks } from './hooks.js';
import { onlineChecks } from './online.js';
import { payChecks } from './pay.js';
import { registryChecks } from './registry.js';
import { relayChecks } from './relay.js';
import { secretsChecks } from './secrets.js';
import { toolsChecks } from './tools.js';
import { walletChecks } from './wallet.js';

export const allChecks: readonly Check[] = [
  ...toolsChecks,
  ...registryChecks,
  ...walletChecks,
  ...relayChecks,
  ...secretsChecks,
  ...guardEnvChecks,
  ...agentChecks,
  ...hooksChecks,
  ...payChecks,
  ...onlineChecks,
  ...decisionChecks,
];
