import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import Fastify, { type FastifyInstance } from 'fastify';
import { PROVIDERS, providerSendRequestSchema, type ProviderSendResponse } from '@dispatch/domain';
import { type Behavior, behaviorSchema, decideOutcome, HEALTHY } from './behavior.js';

const PROVIDER_NAMES: readonly string[] = Object.values(PROVIDERS).flat();

interface ProviderState {
  behavior: Behavior;
  /** Idempotency key → provider message id. A key is stored only once the message is really sent. */
  sent: Map<string, string>;
  stats: { requests: number; sent: number; duplicates: number; temporaryErrors: number; permanentErrors: number };
}

function freshState(behavior: Behavior = HEALTHY): ProviderState {
  return {
    behavior,
    sent: new Map(),
    stats: { requests: 0, sent: 0, duplicates: 0, temporaryErrors: 0, permanentErrors: 0 },
  };
}

export interface FakeProviderOptions {
  /** Behavior every provider starts with; change it at runtime with PUT /admin/providers/:provider. */
  behavior?: Partial<Behavior>;
  logger?: boolean;
}

/**
 * Stand-in for real SMS, e-mail and WhatsApp providers. It honours `Idempotency-Key` like the
 * real ones do: a repeated key returns the first answer and is not sent again, which is the last
 * line of defence against duplicates (docs/design.md).
 */
export function createFakeProvider(options: FakeProviderOptions = {}): FastifyInstance {
  const initial = behaviorSchema.parse({ ...HEALTHY, ...options.behavior });
  const states = new Map(PROVIDER_NAMES.map((name) => [name, freshState(initial)]));
  const app = Fastify({ logger: options.logger ?? false });

  const stateOf = (provider: string): ProviderState | undefined => states.get(provider);

  app.post<{ Params: { provider: string } }>('/providers/:provider/messages', async (request, reply) => {
    const state = stateOf(request.params.provider);
    if (!state) return reply.status(404).send({ error: 'unknown provider' });

    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length === 0) {
      return reply.status(400).send({ error: 'Idempotency-Key header is required' });
    }
    const body = providerSendRequestSchema.safeParse(request.body);
    if (!body.success) return reply.status(400).send({ error: 'invalid body', issues: body.error.issues });

    state.stats.requests += 1;
    const { behavior } = state;
    await sleep(behavior.latencyMs + Math.random() * behavior.jitterMs);

    const previous = state.sent.get(key);
    if (previous && !behavior.down) {
      state.stats.duplicates += 1;
      return { providerMessageId: previous } satisfies ProviderSendResponse;
    }

    switch (decideOutcome(behavior)) {
      case 'down':
      case 'temporary-error':
        state.stats.temporaryErrors += 1;
        return reply.status(503).send({ error: 'temporarily unavailable' });
      case 'permanent-error':
        state.stats.permanentErrors += 1;
        return reply.status(400).send({ error: 'recipient rejected' });
      case 'send-and-lose-response':
        record(state, key);
        return reply.status(503).send({ error: 'gateway timeout' });
      case 'send':
        return { providerMessageId: record(state, key) } satisfies ProviderSendResponse;
    }
  });

  app.put<{ Params: { provider: string } }>('/admin/providers/:provider', async (request, reply) => {
    const state = stateOf(request.params.provider);
    if (!state) return reply.status(404).send({ error: 'unknown provider' });
    const patch = behaviorSchema.partial().safeParse(request.body);
    if (!patch.success) return reply.status(400).send({ error: 'invalid behavior', issues: patch.error.issues });
    state.behavior = { ...state.behavior, ...patch.data };
    return state.behavior;
  });

  // Liveness and readiness for Kubernetes: the fake provider has no dependencies.
  app.get('/health', async () => ({ status: 'ok' }));

  app.get('/admin/stats', async () =>
    Object.fromEntries([...states].map(([name, s]) => [name, { ...s.stats, uniqueSent: s.sent.size }])),
  );

  app.get<{ Params: { provider: string } }>('/admin/providers/:provider/sent', async (request, reply) => {
    const state = stateOf(request.params.provider);
    if (!state) return reply.status(404).send({ error: 'unknown provider' });
    return { keys: [...state.sent.keys()] };
  });

  app.post('/admin/reset', async () => {
    for (const name of PROVIDER_NAMES) states.set(name, freshState(initial));
    return { ok: true };
  });

  return app;
}

function record(state: ProviderState, key: string): string {
  const id = `fp_${randomUUID()}`;
  state.sent.set(key, id);
  state.stats.sent += 1;
  return id;
}
