import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { DiagnosticsDto } from '../../../shared/schemas';
import { Badge, Check, ErrorLine, OFF_ICON, OK_ICON, Section } from '../../components/kit';
import { api } from '../../lib/api';
import { formatMoment } from '../../lib/format';
import { useAction, useResource } from '../../lib/hooks';
import { useSession } from '../../lib/session';

const VERDICTS = {
  ok: ['valid', OK_ICON, 'Correct'],
  warning: ['warning', OFF_ICON, 'À voir'],
  failed: ['danger', OFF_ICON, 'En échec'],
} as const;

export function SelfCheck() {
  const { refresh } = useSession();
  const latest = useResource<DiagnosticsDto | null>('/diagnostics/latest');
  const [fresh, setFresh] = useState<DiagnosticsDto | null>(null);
  const [sendTest, setSendTest] = useState(false);
  const action = useAction();
  const result = fresh ?? latest.data;
  const run = () =>
    void action.run(async () => {
      setFresh(await api.post<DiagnosticsDto>('/diagnostics/run', { send_test: sendTest }));
      refresh();
    });
  return (
    <Section
      title="Vérifier BLASON"
      lead="Huit contrôles, sans modifier aucune fiche. Ils tournent aussi à chaque démarrage."
    >
      <div className="flex flex-wrap items-center gap-6">
        <Button disabled={action.busy} onClick={run}>
          {action.busy ? 'Vérification en cours' : 'Vérifier BLASON'}
        </Button>
        <Check checked={sendTest} onChange={setSendTest}>
          Envoyer aussi un message d’essai dans Slack
        </Check>
      </div>
      <ErrorLine>{latest.error ?? action.error}</ErrorLine>
      {result ? (
        <>
          <p className="text-sm text-quiet">
            Dernière vérification : {formatMoment(result.ran_at)}
          </p>
          <ul className="divide-y" aria-label="Résultats de la vérification">
            {result.checks.map((check) => {
              const [tone, icon, label] = VERDICTS[check.status];
              return (
                <li
                  key={check.id}
                  className="grid gap-2 py-3 sm:grid-cols-[8rem_12rem_minmax(0,1fr)]"
                >
                  <span>
                    <Badge tone={tone} icon={icon}>
                      {label}
                    </Badge>
                  </span>
                  <span className="font-semibold">{check.label}</span>
                  <span>
                    {check.detail}
                    {check.action ? <span className="block text-quiet">{check.action}</span> : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </Section>
  );
}
