/**
 * Detects API keys pasted by mistake. Shared by the server (authority) and the
 * UI (early warning). It is a safety net, not a guarantee: a finding carries
 * only the name of the format, never the matched text.
 */

export type SecretLevel = 'known' | 'suspected';
export type SecretFinding = { level: SecretLevel; kind: string };

const KNOWN: { kind: string; pattern: RegExp }[] = [
  { kind: 'github', pattern: /(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { kind: 'gitlab', pattern: /gl(?:pat|dt|rt|cbt|ptt|ft|soat|agent)-[A-Za-z0-9_.-]{16,}/ },
  { kind: 'slack', pattern: /xox[abeoprs]-[A-Za-z0-9-]{10,}|xapp-\d-[A-Za-z0-9-]{10,}/ },
  {
    kind: 'slack_webhook',
    pattern: /hooks\.slack\.com\/(?:services|workflows)\/[A-Za-z0-9/_-]{16,}/,
  },
  { kind: 'aws', pattern: /(?<![A-Z0-9])(?:AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}(?![A-Z0-9])/ },
  {
    kind: 'stripe',
    pattern: /(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9+/=]{16,}/,
  },
  { kind: 'anthropic', pattern: /sk-ant-[A-Za-z0-9_-]{16,}/ },
  { kind: 'openai', pattern: /(?<![A-Za-z0-9])sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/ },
  {
    kind: 'google',
    pattern: /AIza[A-Za-z0-9_-]{35}|GOCSPX-[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{20,}/,
  },
  { kind: 'npm', pattern: /npm_[A-Za-z0-9]{36}/ },
  { kind: 'jwt', pattern: /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/ },
  { kind: 'private_key', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/ },
  { kind: 'blason', pattern: /blas_[A-Za-z0-9_-]{20,}/ },
];

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SEGMENT = /[A-Za-z0-9]{20,}/g;
const MIN_DISTINCT = 9;

/** Zero-width and other format characters must not split a key into harmless pieces. */
function canonical(text: string): string {
  return text.normalize('NFKC').replace(/\p{Cf}/gu, '');
}

function looksRandom(segment: string): boolean {
  if (!/[0-9]/.test(segment) || !/[A-Za-z]/.test(segment)) return false;
  return new Set(segment).size >= MIN_DISTINCT;
}

export function detectKnownSecret(value: string): SecretFinding | null {
  const text = canonical(value);
  for (const { kind, pattern } of KNOWN) {
    if (pattern.test(text)) return { level: 'known', kind };
  }
  return null;
}

export function detectSecret(value: string): SecretFinding | null {
  const known = detectKnownSecret(value);
  if (known) return known;
  const text = canonical(value).replace(UUID, ' ');
  for (const [segment] of text.matchAll(SEGMENT)) {
    if (looksRandom(segment)) return { level: 'suspected', kind: 'unknown' };
  }
  return null;
}

/** Links to a vault or a console carry long identifiers: only known formats count. */
const KNOWN_ONLY_FIELDS = new Set(['vault_url', 'console_url']);

export type FieldFinding = SecretFinding & { field: string };

/**
 * Walks every string of a JSON value, object keys included. The reported field
 * is built from safe keys only, so a key pasted as a property name is not
 * echoed either.
 */
export function scanForSecrets(value: unknown, path = ''): FieldFinding[] {
  if (typeof value === 'string') {
    const leaf = path.slice(path.lastIndexOf('.') + 1);
    const found = KNOWN_ONLY_FIELDS.has(leaf) ? detectKnownSecret(value) : detectSecret(value);
    return found ? [{ ...found, field: path || '_' }] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      scanForSecrets(item, path ? `${path}.${index}` : `${index}`),
    );
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => {
      const inKey = detectSecret(key);
      if (inKey) return [{ ...inKey, field: path || '_' }];
      return scanForSecrets(item, path ? `${path}.${key}` : key);
    });
  }
  return [];
}
