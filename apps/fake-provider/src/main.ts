import { createFakeProvider } from './server.js';

const port = Number(process.env.FAKE_PROVIDER_PORT ?? 4410);
const app = createFakeProvider({
  logger: true,
  behavior: {
    latencyMs: Number(process.env.FAKE_PROVIDER_LATENCY_MS ?? 20),
    jitterMs: Number(process.env.FAKE_PROVIDER_JITTER_MS ?? 30),
  },
});
await app.listen({ port, host: '0.0.0.0' });
