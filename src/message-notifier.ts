/**
 * Event-driven message notification.
 *
 * Channels call notifyNewMessage() after storing a message, which wakes the
 * polling loop in index.ts immediately instead of waiting up to POLL_INTERVAL.
 *
 * Separated into its own module to avoid circular imports
 * (index.ts ← channels/index.ts ← telegram.ts).
 */
import { EventEmitter } from 'events';

const emitter = new EventEmitter();

/** Wake the message polling loop immediately. */
export function notifyNewMessage(): void {
  emitter.emit('message');
}

/**
 * Returns a promise that resolves when either a message notification
 * arrives or the timeout expires — whichever comes first.
 */
export function waitForMessageOrTimeout(timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const handler = () => {
      clearTimeout(timer);
      resolve();
    };
    // Clear the listener if the timeout fires first, preventing accumulation.
    const timer = setTimeout(() => {
      emitter.removeListener('message', handler);
      resolve();
    }, timeoutMs);
    emitter.once('message', handler);
  });
}
