/**
 * Message lifecycle (see docs/design.md):
 *
 *   queued ──claim──▶ sending ──▶ sent ──▶ delivered
 *     ▲                  │  └────▶ failed
 *     └── lease expired / temporary error
 */
export const MESSAGE_STATUSES = ['queued', 'sending', 'sent', 'delivered', 'failed'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/** States a worker must never move a message out of. */
export const TERMINAL_STATUSES: ReadonlySet<MessageStatus> = new Set(['sent', 'delivered', 'failed']);

export function isTerminal(status: MessageStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}
