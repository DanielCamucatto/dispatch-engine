import { describe, expect, it } from 'vitest';
import { isTerminal, MESSAGE_STATUSES } from './message-status.js';

describe('isTerminal', () => {
  it('marks only sent, delivered and failed as terminal', () => {
    expect(MESSAGE_STATUSES.filter(isTerminal)).toEqual(['sent', 'delivered', 'failed']);
  });
});
