import { Switch } from '@/components/ui/switch';
import type { McpPermission, McpPolicyDto } from '../../../shared/schemas';
import { Banner, ErrorLine, Section } from '../../components/kit';
import { api } from '../../lib/api';
import { useAction, useResource } from '../../lib/hooks';
import { useSession } from '../../lib/session';

const PERMISSIONS: [McpPermission, string, string][] = [
  ['read_enabled', 'Lire le registre', 'Clés, annuaire, alertes, historique.'],
  ['exports_enabled', 'Exporter', 'Tableau CSV et calendrier.'],
  [
    'directory_enabled',
    'Proposer des changements d’annuaire',
    'Équipes, personnes, projets, applications.',
  ],
  [
    'credentials_enabled',
    'Proposer des changements de fiches',
    'Créer, modifier, clore, supprimer, restaurer.',
  ],
  [
    'rotation_enabled',
    'Proposer des renouvellements',
    'Renouveler une clé, confirmer une révocation.',
  ],
  [
    'alerts_enabled',
    'Proposer des changements d’alertes',
    'Prise en charge, seuils, heure d’envoi.',
  ],
  [
    'assistant_approval',
    'Approuver là où l’IA est lancée',
    'La demande s’affiche dans le terminal de l’assistant. Désactivé, ou en mode équipe : la commande approve redemande le code ou le compte.',
  ],
];

export function Assistant() {
  const { me } = useSession();
  const { data, error, reload } = useResource<McpPolicyDto>('/mcp-policy');
  const action = useAction();
  const change = (name: McpPermission, value: boolean) =>
    void action.run(() => api.put('/mcp-policy', { [name]: value })).then(() => reload());
  return (
    <Section
      title="Permissions de l’IA"
      lead="Chaque écriture reste une proposition que vous approuvez. Relancez l’assistant après un changement."
    >
      <ErrorLine>{error ?? action.error}</ErrorLine>
      {me.mode === 'open' ? (
        <Banner tone="warning">
          Le mode sans connexion désactive toutes les écritures de l’IA.
        </Banner>
      ) : null}
      <ul className="divide-y">
        {PERMISSIONS.map(([name, label, detail]) => (
          <li key={name} className="flex items-center justify-between gap-4 py-3">
            <div>
              <p id={`permission-${name}`}>{label}</p>
              <p className="text-sm text-quiet">{detail}</p>
            </div>
            <Switch
              aria-labelledby={`permission-${name}`}
              checked={data?.[name] ?? false}
              disabled={!data || action.busy}
              onCheckedChange={(value) => change(name, value)}
            />
          </li>
        ))}
      </ul>
      <details>
        <summary className="cursor-pointer">Brancher un assistant</summary>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-soft p-4 text-sm">
          {
            'claude mcp add --transport stdio blason -- \\\n  docker exec -i blason /nodejs/bin/node dist/mcp/server.js'
          }
        </pre>
      </details>
    </Section>
  );
}
