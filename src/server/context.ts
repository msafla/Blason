import { AsyncLocalStorage } from 'node:async_hooks';

export type PrivateContext = {
  source: 'mcp' | 'import';
};

/**
 * Private, unforgeable request context. It can only be created by
 * `runWithPrivateContext` inside the backend process; no header or body can
 * set it. Guards and audit writers read the source from here.
 */
export const privateContext = new AsyncLocalStorage<PrivateContext>();

export function runWithPrivateContext<T>(context: PrivateContext, fn: () => T): T {
  return privateContext.run(context, fn);
}

export type Actor = {
  /** Stable label written to the audit log (user display name and subject, or `local`). */
  label: string;
};

/** Identity of the HTTP caller, set once per request by the auth hook. */
export const actorContext = new AsyncLocalStorage<Actor>();

/** Audit label for the current operation. An AI write names the person who approved it. */
export function currentActor(source: string): string {
  const who = actorContext.getStore()?.label;
  if (source === 'mcp') return who ? `mcp, approuvé par ${who}` : 'mcp';
  return who ?? 'system';
}

export function currentSource(): 'api' | 'mcp' | 'import' | 'system' {
  return privateContext.getStore()?.source ?? (actorContext.getStore() ? 'api' : 'system');
}
