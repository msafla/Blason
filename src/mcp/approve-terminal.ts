import { proposalText } from '../shared/proposal-text';
import type { ProposalDto } from '../shared/schemas';
import { sanitizeValue } from './sanitize';

export type Terminal = {
  ask: (question: string) => Promise<string>;
  askHidden: (question: string) => Promise<string>;
  say: (text: string) => void;
};
type Provider = { id: string; kind: 'password' | 'redirect'; label: string };

const REASONS: Record<string, string> = {
  invalid_credentials: 'Identifiant ou code incorrect.',
  login_rate_limited: 'Trop de tentatives. Réessayez dans 15 minutes.',
  insufficient_role: 'Votre rôle ne permet pas d’approuver.',
  proposal_expired: 'Cette proposition a expiré.',
  proposal_settled: 'Cette proposition a déjà été traitée.',
};

class Refused extends Error {}

/** Signs in, shows each pending proposal, asks, applies. Returns the exit code. */
export async function approveInTerminal(origin: string, terminal: Terminal): Promise<number> {
  let cookie = '';
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${origin}/api/v1${path}`, {
        method,
        headers: {
          origin,
          'x-blason-request': '1',
          ...(cookie ? { cookie } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new Refused('BLASON ne répond pas.');
    }
    const [issued] = response.headers.getSetCookie();
    if (issued) cookie = issued.split(';')[0] as string;
    const data = (await response.json()) as T & { error?: { code: string } };
    if (!response.ok) {
      const code = data.error?.code ?? 'inconnue';
      throw new Refused(REASONS[code] ?? `Action refusée (${code}).`);
    }
    return data;
  }

  async function signIn(): Promise<void> {
    const config = await call<{ mode: string; setup_required: boolean; providers: Provider[] }>(
      'GET',
      '/auth/config',
    );
    if (config.mode === 'open') {
      throw new Refused('Le mode sans connexion désactive les écritures de l’IA.');
    }
    if (config.setup_required) throw new Refused('Ouvrez BLASON pour choisir votre code.');
    if (config.mode === 'code') {
      const code = await terminal.askHidden('Code : ');
      await call('POST', '/auth/code/login', { code });
      return;
    }
    if (!config.providers.some((provider) => provider.id === 'ldap')) {
      throw new Refused(
        'Votre connexion passe par le navigateur : approuvez dans Paramètres, Approbations IA.',
      );
    }
    const username = await terminal.ask('Identifiant : ');
    const password = await terminal.askHidden('Mot de passe : ');
    await call('POST', '/auth/ldap/login', { username, password });
  }

  try {
    await signIn();
    try {
      const { items } = await call<{ items: ProposalDto[] }>(
        'GET',
        '/mcp-proposals?state=pending&page_size=50',
      );
      if (items.length === 0) terminal.say('Aucune proposition en attente.');
      // Oldest first: a later proposal may need an earlier one.
      for (const proposal of items.reverse()) {
        // No control sequence of a stored text may reach the terminal.
        const clean = sanitizeValue(proposal).value as ProposalDto;
        terminal.say(`\n${proposalText(clean)}\n`);
        await decide(proposal);
      }
    } finally {
      await call('POST', '/auth/logout', {});
    }
    return 0;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    terminal.say(error.message);
    return 1;
  }

  async function decide(proposal: ProposalDto): Promise<void> {
    const count = proposal.items.length;
    const hint = count > 1 ? 'oui, non, ou les lignes à garder (1, 3)' : 'oui ou non';
    const answer = (await terminal.ask(`Approuver ? ${hint}, Entrée pour plus tard : `))
      .trim()
      .toLowerCase();
    const numbers = answer
      .split(/[\s,;]+/)
      .filter(Boolean)
      .map(Number);
    const lines =
      numbers.length > 0 && numbers.every((no) => Number.isInteger(no) && no >= 1 && no <= count);
    try {
      if (['o', 'oui'].includes(answer) || lines) {
        const body = lines ? { items: [...new Set(numbers)] } : {};
        const done = await call<ProposalDto>('POST', `/mcp-proposals/${proposal.id}/approve`, body);
        const applied = done.items.filter((item) => item.state === 'applied').length;
        const stale = done.items.filter((item) => item.state === 'stale').length;
        terminal.say(
          `Lignes appliquées : ${applied} sur ${count}.${stale > 0 ? ' Les autres sont dépassées ou écartées.' : ''}`,
        );
      } else if (['n', 'non'].includes(answer)) {
        await call('POST', `/mcp-proposals/${proposal.id}/reject`, {});
        terminal.say('Refusée.');
      } else {
        terminal.say('Laissée en attente.');
      }
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      terminal.say(error.message);
    }
  }
}
