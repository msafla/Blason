import { detectKnownSecret, scanForSecrets } from '../../shared/secret-guard';

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: Record<string, string[]> = {},
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Params = Record<string, string | number | boolean | null | undefined>;

/** Looks for a pasted key before anything leaves the browser. Sign-in secrets are exempt. */
function refuseSecrets(path: string, body: unknown): void {
  if (path.startsWith('/auth/') && path !== '/auth/tokens') return;
  const confirmed =
    (body as { acknowledge_not_secret?: boolean } | undefined)?.acknowledge_not_secret === true;
  const found = scanForSecrets(body);
  const known = found.filter((item) => item.level === 'known');
  const refused = known.length > 0 ? known : confirmed ? [] : found;
  if (refused.length === 0) return;
  const code = known.length > 0 ? 'secret_detected' : 'secret_suspected';
  throw new ApiClientError(
    422,
    code,
    code,
    Object.fromEntries(refused.map((item) => [item.field, [code]])),
  );
}

async function send<T>(method: Method, path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (method !== 'GET') headers.set('X-Blason-Request', '1');
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, { ...init, method, headers });
  } catch {
    throw new ApiClientError(0, 'unreachable', 'unreachable');
  }
  const text = await response.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!response.ok) {
    const error = (
      data as { error?: { code?: string; message?: string; fields?: Record<string, string[]> } }
    )?.error;
    // The session ended: let the shell show the sign-in page.
    if (error?.code === 'authentication_required') {
      window.dispatchEvent(new Event('blason:signed-out'));
    }
    throw new ApiClientError(
      response.status,
      error?.code ?? 'request_error',
      error?.message ?? 'Request failed',
      error?.fields,
    );
  }
  return data as T;
}

function json<T>(method: Method, path: string, body: unknown): Promise<T> {
  refuseSecrets(path, body);
  return send<T>(method, path, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function queryString(params: Params): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const api = {
  get: <T>(path: string, params: Params = {}) => {
    refuseSecrets(path, params);
    return send<T>('GET', `${path}${queryString(params)}`);
  },
  post: async <T>(path: string, body: unknown = {}) => json<T>('POST', path, body),
  put: async <T>(path: string, body: unknown) => json<T>('PUT', path, body),
  patch: async <T>(path: string, body: unknown) => json<T>('PATCH', path, body),
  delete: <T>(path: string, params: Params = {}) =>
    send<T>('DELETE', `${path}${queryString(params)}`),
  upload: async <T>(path: string, file: File, acknowledged: boolean): Promise<T> => {
    // A spreadsheet is a zip: only the server can read it before storing anything.
    if (/\.csv$/i.test(file.name)) {
      const text = await file.text();
      if (detectKnownSecret(text)) {
        const lines = text
          .split('\n')
          .flatMap((line, index) => (detectKnownSecret(line) ? [`ligne ${index + 1}`] : []));
        throw new ApiClientError(
          422,
          'secret_detected',
          'secret_detected',
          Object.fromEntries(lines.map((line) => [line, ['secret_detected']])),
        );
      }
    }
    const form = new FormData();
    form.append('acknowledge_not_secret', String(acknowledged));
    form.append('file', file);
    return send<T>('POST', path, { body: form });
  },
};
