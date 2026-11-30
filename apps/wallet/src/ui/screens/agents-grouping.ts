// Groups active bindings by agent and picks each agent's newest one. Pure.
import type { Did } from '@trick-or-trust/seal';

export interface BindingLike {
  id: string;
  agentDid: Did;
  createdAt: number;
}

export interface GroupedBindings<T extends BindingLike> {
  newest: T;
  older: T[];
}

/** Total order: createdAt descending, then id ascending. */
function compareBindings(a: BindingLike, b: BindingLike): number {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function groupBindingsByAgent<T extends BindingLike>(
  bindings: readonly T[],
): Map<Did, GroupedBindings<T>> {
  const byAgent = new Map<Did, T[]>();
  for (const binding of bindings) {
    const list = byAgent.get(binding.agentDid);
    if (list) list.push(binding);
    else byAgent.set(binding.agentDid, [binding]);
  }
  const result = new Map<Did, GroupedBindings<T>>();
  for (const [agentDid, list] of byAgent) {
    const [newest, ...older] = [...list].sort(compareBindings);
    if (newest === undefined) continue;
    result.set(agentDid, { newest, older });
  }
  return result;
}
