/** One change to answer: what it does, then every value that it writes. */
export type FormChange = { title: string; rows: { label: string; text: string }[] };

/** More than that is not read; a longer list goes to the approval command. */
const MAX_FORM_ROWS = 80;
/** Fits beside its label in a terminal of 80 columns. */
const ROW_CHARS = 40;
const LABEL_CHARS = 28;

export const lineKey = (no: number): string => `ligne_${no}`;

/** Values keep their own quotes apart, so that a text cannot imitate another one. */
function chunks(text: string): string[] {
  const all = [...`« ${text.replace(/[«»]/g, '"')} »`];
  const parts: string[] = [];
  for (let at = 0; at < all.length; at += ROW_CHARS) {
    parts.push(all.slice(at, at + ROW_CHARS).join(''));
  }
  return parts;
}

/**
 * The form that asks a person, or null when it would be too long to read.
 *
 * A terminal client shows one row per element and cuts what is wider, message
 * included; its list of fields scrolls. So each value has its own row, a long one
 * has several, and the decision comes last: nobody reaches it without passing
 * every value, and nothing is approved that the screen left out.
 */
export function approvalForm(product: string, changes: FormChange[]) {
  const properties: Record<string, unknown> = {};
  const show = (key: string, label: string, text: string) => {
    properties[key] = {
      type: 'string',
      title: label.length > LABEL_CHARS ? `${label.slice(0, LABEL_CHARS - 1)}…` : label,
      oneOf: [{ const: 'lu', title: text }],
      default: 'lu',
    };
  };
  changes.forEach(({ title, rows }, index) => {
    const no = index + 1;
    if (changes.length === 1) show('demande', 'Demande', title);
    else properties[lineKey(no)] = { type: 'boolean', title: `${no}. ${title}`, default: true };
    rows.forEach(({ label, text }, row) => {
      chunks(text).forEach((part, piece) => {
        show(`valeur_${no}_${row + 1}_${piece + 1}`, piece === 0 ? label : '(suite)', part);
      });
    });
  });
  if (Object.keys(properties).length > MAX_FORM_ROWS) return null;
  properties.decision = {
    type: 'string',
    title: 'Votre décision',
    oneOf: [
      { const: 'approve', title: 'Approuver' },
      { const: 'reject', title: 'Refuser' },
    ],
  };
  const asked = changes.length === 1 ? 'un changement' : `${changes.length} changements`;
  return {
    message: [
      `${product} : l’IA demande ${asked}.`,
      'Lisez tout : un texte peut être trompeur.',
      'Une valeur finit par ». Sinon, élargissez la fenêtre.',
    ].join('\n'),
    requestedSchema: { type: 'object' as const, properties, required: ['decision'] },
  };
}
