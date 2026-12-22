/**
 * The only place of BLASON that may open an outgoing connection for alerts
 * (sign-in providers have their own configured hosts). One destination:
 * slack.com over HTTPS, no redirect, 10 seconds, 64 KiB.
 */

const ALLOWED_HOST = 'slack.com';
const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;

export type Transport = (url: string, init: RequestInit) => Promise<Response>;
export const networkTransport: Transport = (url, init) => fetch(url, init);

export class EgressError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'EgressError';
  }
}

export type EgressResponse = { status: number; retryAfter: number | null; json: unknown };

function assertAllowed(raw: string): void {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (
    url?.protocol !== 'https:' ||
    url.hostname !== ALLOWED_HOST ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== ''
  ) {
    throw new EgressError('egress_host_refused');
  }
}

async function readBounded(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new EgressError('response_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function postJson(
  transport: Transport,
  url: string,
  token: string,
  body: unknown,
): Promise<EgressResponse> {
  assertAllowed(url);
  try {
    const response = await transport(url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(body),
    });
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel();
      throw new EgressError('redirect_refused');
    }
    const text = await readBounded(response);
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // A proxy page or an empty answer: the caller treats it as a failure.
    }
    const header = Number(response.headers.get('retry-after') ?? Number.NaN);
    return {
      status: response.status,
      retryAfter: Number.isFinite(header) && header >= 0 ? header : null,
      json,
    };
  } catch (error) {
    if (error instanceof EgressError) throw error;
    throw new EgressError((error as Error).name === 'TimeoutError' ? 'timeout' : 'network_error');
  }
}
