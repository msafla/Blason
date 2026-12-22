const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const text = (next: () => number, length: number, alphabet = ALNUM) =>
  Array.from({ length }, () => alphabet[Math.floor(next() * alphabet.length)]).join('');

/** Synthetic keys, built at run time: none is real, none is in this file. */
export const FORMATS: Record<string, (next: () => number) => string> = {
  github: (n) => `ghp_${text(n, 36)}`,
  github_fine: (n) => `github_pat_${text(n, 22)}_${text(n, 59)}`,
  gitlab: (n) => `glpat-${text(n, 20)}`,
  slack: (n) => `xoxb-${text(n, 12, '0123456789')}-${text(n, 12, '0123456789')}-${text(n, 24)}`,
  aws: (n) => `AKIA${text(n, 16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')}`,
  stripe: (n) => `sk_live_${text(n, 24)}`,
  openai: (n) => `sk-proj-${text(n, 48)}`,
  anthropic: (n) => `sk-ant-api03-${text(n, 93)}AA`,
  google: (n) => `AIza${text(n, 35)}`,
  npm: (n) => `npm_${text(n, 36)}`,
  jwt: (n) => `eyJ${text(n, 30)}.eyJ${text(n, 40)}.${text(n, 43)}`,
  pem: (n) => `-----BEGIN ${'PRIVATE'} KEY-----\n${text(n, 64)}`,
  /** No known prefix: only its randomness gives it away. */
  unknown: (n) => `${text(n, 3)}7${text(n, 28)}`,
  blason: (n) => `blas_${text(n, 43)}`,
};
