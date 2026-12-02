import { type ProviderSendRequest, providerSendResponseSchema } from '@dispatch/domain';

export type SendResult =
  | { kind: 'sent'; providerMessageId: string }
  /** Retrying may succeed: 5xx, 408, 429, timeouts and network errors. */
  | { kind: 'temporary-error'; error: string }
  /** Retrying will not help: the provider rejected the request. */
  | { kind: 'permanent-error'; error: string };

export interface ProviderClient {
  send(provider: string, idempotencyKey: string, request: ProviderSendRequest): Promise<SendResult>;
}

/** HTTP client for providers that follow the contract in docs/design.md. */
export class HttpProviderClient implements ProviderClient {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
  ) {}

  async send(provider: string, idempotencyKey: string, request: ProviderSendRequest): Promise<SendResult> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/providers/${encodeURIComponent(provider)}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      return { kind: 'temporary-error', error: `request failed: ${(error as Error).message}` };
    }
    return classify(response.status, await response.text());
  }
}

export function classify(status: number, body: string): SendResult {
  if (status >= 200 && status < 300) {
    const parsed = providerSendResponseSchema.safeParse(safeJson(body));
    return parsed.success
      ? { kind: 'sent', providerMessageId: parsed.data.providerMessageId }
      : { kind: 'temporary-error', error: `unexpected provider response: ${body.slice(0, 200)}` };
  }
  const error = `HTTP ${status}: ${body.slice(0, 200)}`;
  if (status === 408 || status === 429 || status >= 500) return { kind: 'temporary-error', error };
  return { kind: 'permanent-error', error };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
