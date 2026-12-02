import { z } from 'zod';

/** How a fake provider misbehaves. Every rate is a probability between 0 and 1. */
export const behaviorSchema = z
  .object({
    /** Base latency of a send, in milliseconds. */
    latencyMs: z.number().int().min(0).max(60_000),
    /** Random extra latency, uniform in [0, jitterMs]. */
    jitterMs: z.number().int().min(0).max(60_000),
    /** Answers 503 without sending: a temporary error the caller should retry. */
    errorRate: z.number().min(0).max(1),
    /** Answers 400 without sending: a permanent error, retrying will not help. */
    permanentErrorRate: z.number().min(0).max(1),
    /** Sends the message, then answers 503 as if the response was lost on the way back. */
    responseLossRate: z.number().min(0).max(1),
    /** Answers 503 to every request, as during an outage. */
    down: z.boolean(),
  })
  .strict();

export type Behavior = z.infer<typeof behaviorSchema>;

export const HEALTHY: Behavior = {
  latencyMs: 0,
  jitterMs: 0,
  errorRate: 0,
  permanentErrorRate: 0,
  responseLossRate: 0,
  down: false,
};

export type Outcome = 'down' | 'temporary-error' | 'permanent-error' | 'send' | 'send-and-lose-response';

/** Decides what happens to one request. `random` is injectable so the decision can be tested. */
export function decideOutcome(behavior: Behavior, random: () => number = Math.random): Outcome {
  if (behavior.down) return 'down';
  const roll = random();
  if (roll < behavior.errorRate) return 'temporary-error';
  if (roll < behavior.errorRate + behavior.permanentErrorRate) return 'permanent-error';
  if (random() < behavior.responseLossRate) return 'send-and-lose-response';
  return 'send';
}
