import type { InputRequiredResult } from '@modelcontextprotocol/server';
import { McpBackendError } from './backend-client';

export const MAX_RESULT_BYTES = 512 * 1024;

export function envelope(
  status: string,
  data: unknown,
  sanitizedFields: string[],
  extra: Record<string, unknown> = {},
) {
  const body = {
    status,
    data_origin: 'blason_data',
    trust: 'untrusted_data',
    data,
    ...(sanitizedFields.length > 0 ? { sanitized_fields: sanitizedFields } : {}),
    ...extra,
  };
  const text = JSON.stringify(body);
  if (Buffer.byteLength(text, 'utf8') > MAX_RESULT_BYTES) {
    throw new Error('result_too_large');
  }
  return { content: [{ type: 'text' as const, text }] };
}

export function errorCode(error: unknown): string {
  if (error instanceof McpBackendError) {
    // The assistant needs the reason to correct its call; no value is echoed.
    const fields = Object.entries(error.fields)
      .slice(0, 20)
      .map(([field, reasons]) => `${field}: ${reasons.join(', ')}`);
    return `${error.code}: ${error.message}${fields.length > 0 ? ` (${fields.join('; ')})` : ''}`;
  }
  if (error instanceof Error) return error.message;
  return 'error';
}

export function errorResult(code: string, message = 'Request failed') {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ status: 'error', error: { code, message } }),
      },
    ],
    isError: true,
  };
}

type Result = ReturnType<typeof envelope> | InputRequiredResult;

export async function guard<T extends Result>(handler: () => Promise<T>) {
  try {
    return await handler();
  } catch (error) {
    return errorResult(errorCode(error));
  }
}
