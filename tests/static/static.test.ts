import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROUTES } from '../../src/server/api/table';
import { OPERATION_NAMES } from '../../src/server/mcp/operations';

const WEB = 'src/web';
const files = (readdirSync(WEB, { recursive: true }) as string[])
  .filter((name) => /\.(tsx?|css)$/.test(name))
  .map((name) => name.replaceAll('\\', '/'));
const theme = readFileSync(join(WEB, 'theme.css'), 'utf8');

const NAMED =
  'aqua|black|blue|brown|coral|crimson|cyan|fuchsia|gold|gray|green|grey|indigo|lime|magenta|maroon|navy|olive|orange|pink|purple|red|salmon|silver|teal|tomato|turquoise|violet|white|yellow';
const PALETTE = `${NAMED}|amber|emerald|neutral|rose|sky|slate|stone|zinc`;
const FORBIDDEN: [string, RegExp][] = [
  ['hexadecimal', /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/i],
  ['function', /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i],
  ['CSS name', new RegExp(`:\\s*(?:${NAMED})\\s*[;}"']`, 'i')],
  [
    'Tailwind palette',
    new RegExp(
      `\\b(?:bg|text|border|ring|fill|stroke|from|via|to|outline|shadow|accent|decoration|divide|caret|placeholder)-(?:(?:${PALETTE})-\\d{2,3}|black|white)\\b`,
    ),
  ],
];
const offences = (source: string) =>
  source
    .split('\n')
    .flatMap((line, index) =>
      FORBIDDEN.filter(([, pattern]) => pattern.test(line)).map(([kind]) => `${index + 1} ${kind}`),
    );

describe('A15: colours live in theme.css only', () => {
  it('recognises each way of writing a colour', () => {
    for (const line of [
      'color: #451dc7;',
      'color: #fff;',
      'background: rgb(0 0 0 / 0.5);',
      'color: oklch(0.5 0.1 20);',
      'color: red;',
      '<p className="bg-red-500">',
      '<p className="text-white">',
    ]) {
      expect(offences(line), line).not.toEqual([]);
    }
    expect(offences('<a href="#contenu" className="bg-neutral-bg text-danger">')).toEqual([]);
  });

  it.each(files.filter((name) => name !== 'theme.css'))('%s contains no colour', (name) => {
    expect(offences(readFileSync(join(WEB, name), 'utf8'))).toEqual([]);
  });
});

type Rgb = [number, number, number];
function token(name: string): Rgb {
  const hex = theme.match(new RegExp(`--${name}: #([0-9a-f]{6});`))?.[1];
  if (!hex) throw new Error(`--${name} is not a six-digit colour`);
  return [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as Rgb;
}
/** Colour of a translucent layer once painted on an opaque one. */
function over(name: string, base: Rgb): Rgb {
  const parts = theme.match(new RegExp(`--${name}: rgb\\((\\d+) (\\d+) (\\d+) / ([\\d.]+)\\)`));
  if (!parts) throw new Error(`--${name} is not a translucent layer`);
  const alpha = Number(parts[4]);
  return base.map((value, at) => Number(parts[at + 1]) * alpha + value * (1 - alpha)) as Rgb;
}
function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

describe('A15: contrasts', () => {
  const surface = token('surface');
  const soft = token('surface-soft');
  const primary = token('brand-primary');
  const deep = token('brand-deep');
  const pairs: [string, Rgb, Rgb][] = [
    ['ink on surface', token('ink'), surface],
    ['ink on soft', token('ink'), soft],
    ['secondary text on surface', token('text-secondary'), surface],
    ['secondary text on soft', token('text-secondary'), soft],
    ['secondary text on hover', token('text-secondary'), over('hover', soft)],
    ['brand on surface', primary, surface],
    ['brand on soft', primary, soft],
    ['brand on hover', primary, over('hover', soft)],
    ['white on brand', token('on-brand'), primary],
    ['white on deep brand', token('on-brand'), deep],
    ['white on a card of the band, light end', token('on-brand'), over('glass-on-brand', primary)],
    ['white on a card of the band, dark end', token('on-brand'), over('glass-on-brand', deep)],
    ['accent on brand', token('brand-accent'), primary],
    ['accent on deep brand', token('brand-accent'), deep],
    ...['danger', 'warning', 'valid', 'neutral'].flatMap((name): [string, Rgb, Rgb][] => [
      [`${name} on its background`, token(`status-${name}-fg`), token(`status-${name}-bg`)],
      [`${name} on surface`, token(`status-${name}-fg`), surface],
    ]),
  ];
  it.each(pairs)('%s reaches 4.5', (_name, text, background) => {
    expect(contrast(text, background)).toBeGreaterThanOrEqual(4.5);
  });
  it('the border of a field reaches 3', () => {
    expect(contrast(token('border-field'), surface)).toBeGreaterThanOrEqual(3);
  });
});

describe('dependencies', () => {
  it('have exact versions', () => {
    const { dependencies, devDependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
    for (const [name, version] of Object.entries({ ...dependencies, ...devDependencies })) {
      expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });
});

describe('documentation', () => {
  it('names every route and every MCP operation', () => {
    const api = readFileSync('docs/API.md', 'utf8');
    const mcp = readFileSync('docs/MCP.md', 'utf8');
    for (const { method, path } of Object.values(ROUTES)) {
      expect(api).toContain(`| \`${method}\` | \`${path}\` |`);
    }
    for (const name of OPERATION_NAMES) expect(mcp, name).toContain(`\`${name}\``);
  });
  it('links to files that exist', () => {
    for (const page of ['README.md', 'AGENTS.md', 'SECURITY.md', 'CONTRIBUTING.md'].concat(
      readdirSync('docs')
        .filter((name) => name.endsWith('.md'))
        .map((name) => `docs/${name}`),
    )) {
      const links = readFileSync(page, 'utf8').matchAll(/\]\((?!https?:|#)([^)#]+)[^)]*\)/g);
      for (const [, link] of links) {
        expect(existsSync(join(dirname(page), link as string)), `${page}: ${link}`).toBe(true);
      }
    }
  });
});
