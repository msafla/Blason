import { NavLink, useParams } from 'react-router-dom';
import { Empty, PageHeader } from '../components/kit';
import { useSession } from '../lib/session';
import { Access } from './settings/Access';
import { Approvals } from './settings/Approvals';
import { Assistant } from './settings/Assistant';
import { Backups } from './settings/Backups';
import { Connectors } from './settings/Connectors';
import { SelfCheck } from './settings/SelfCheck';
import { Thresholds } from './settings/Thresholds';

const SECTIONS = [
  ['approbations', 'Approbations IA', Approvals, false],
  ['connecteurs', 'Connecteurs Slack', Connectors, true],
  ['seuils', 'Seuils d’alerte', Thresholds, false],
  ['ia', 'Permissions de l’IA', Assistant, true],
  ['sauvegardes', 'Sauvegardes', Backups, true],
  ['acces', 'Accès et jetons', Access, false],
  ['verification', 'Vérification', SelfCheck, true],
] as const;

export function Settings() {
  const { section = 'approbations' } = useParams();
  const { isAdmin, summary } = useSession();
  const shown = SECTIONS.filter(([, , , admin]) => isAdmin || !admin);
  const Current = shown.find(([slug]) => slug === section)?.[2];
  return (
    <>
      <PageHeader title="Paramètres" />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <nav aria-label="Rubriques" className="flex gap-1 overflow-x-auto lg:flex-col">
          {shown.map(([slug, label]) => (
            <NavLink
              key={slug}
              to={`/settings/${slug}`}
              className={`rounded-full px-4 py-2 whitespace-nowrap ${slug === section ? 'bg-hover text-brand' : 'text-quiet hover:text-brand'}`}
              aria-current={slug === section ? 'page' : undefined}
            >
              {label}
              {slug === 'approbations' && summary?.pending_proposals ? (
                <span className="ml-2 font-semibold">{summary.pending_proposals}</span>
              ) : null}
            </NavLink>
          ))}
        </nav>
        <div className="space-y-6">
          {Current ? <Current /> : <Empty title="Cette rubrique n’existe pas." />}
        </div>
      </div>
    </>
  );
}
