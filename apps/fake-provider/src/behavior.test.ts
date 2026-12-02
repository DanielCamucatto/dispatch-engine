import { describe, expect, it } from 'vitest';
import { decideOutcome, HEALTHY } from './behavior.js';

const fixed = (...values: number[]) => {
  let i = 0;
  return () => values[i++] ?? 0;
};

describe('decideOutcome', () => {
  it('always sends when healthy', () => {
    expect(decideOutcome(HEALTHY, fixed(0, 0))).toBe('send');
  });

  it('splits the first roll between temporary and permanent errors', () => {
    const behavior = { ...HEALTHY, errorRate: 0.2, permanentErrorRate: 0.1 };
    expect(decideOutcome(behavior, fixed(0.1))).toBe('temporary-error');
    expect(decideOutcome(behavior, fixed(0.25))).toBe('permanent-error');
    expect(decideOutcome(behavior, fixed(0.5, 0.9))).toBe('send');
  });

  it('can send and then lose the response', () => {
    expect(decideOutcome({ ...HEALTHY, responseLossRate: 0.5 }, fixed(0.9, 0.1))).toBe('send-and-lose-response');
  });

  it('refuses everything while down', () => {
    expect(decideOutcome({ ...HEALTHY, down: true }, fixed(0.99))).toBe('down');
  });
});
