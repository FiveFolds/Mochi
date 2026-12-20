import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';

// Command Code's Provider API requires one CommandCode-Session-Id header per conversation
// (starting December 23, 2026), reused on every request in that conversation.
const conversation = new AsyncLocalStorage<string>();
const processFallback = `kamakura-${randomUUID()}`;

export function withProviderSession<T>(key: string | undefined, fn: () => T): T {
  return key ? conversation.run(key, fn) : fn();
}

export function commandcodeSessionId(): string {
  const key = conversation.getStore();
  if (!key) return processFallback;
  return `kamakura-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}
