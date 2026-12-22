import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import { operationText, targetOf } from '../../../shared/proposal-text';
import type { Page, ProposalDto } from '../../../shared/schemas';
import { Diff } from '../../components/Diff';
import { Check, Empty, ErrorLine, Field, FormEnd, Modal, Section } from '../../components/kit';
import { ApiClientError, api } from '../../lib/api';
import { formatMoment, plural } from '../../lib/format';
import { useAction, useForm, useResource } from '../../lib/hooks';
import { useSession } from '../../lib/session';

const LINE_STATES: Record<string, string> = {
  applied: 'Appliquée',
  rejected: 'Écartée',
  stale: 'Dépassée : la fiche a changé entre-temps',
};
const STATES: Record<string, string> = {
  applied: 'Appliquée',
  rejected: 'Refusée',
  expired: 'Expirée',
};

export function Approvals() {
  const { refresh } = useSession();
  const pending = useResource<Page<ProposalDto>>('/mcp-proposals', {
    state: 'pending',
    page_size: 50,
  });
  const settled = useResource<Page<ProposalDto>>('/mcp-proposals', { page_size: 20 });
  const done = () => {
    refresh();
    void pending.reload();
    void settled.reload();
  };
  const past = settled.data?.items.filter((item) => item.state !== 'pending') ?? [];
  return (
    <>
      <Section
        title="À approuver"
        lead="L’IA vous demande votre accord là où vous l’avez lancée. Cette liste garde ce qui attend encore. Lisez chaque ligne : son texte vient peut-être d’un document trompeur."
      >
        <ErrorLine>{pending.error}</ErrorLine>
        {pending.data?.items.length === 0 ? <Empty title="Aucune proposition en attente" /> : null}
      </Section>
      {pending.data?.items.map((proposal) => (
        <Proposal key={proposal.id} proposal={proposal} onDone={done} />
      ))}
      {past.length > 0 ? (
        <Section title="Traitées">
          <ul className="divide-y">
            {past.map((proposal) => (
              <li key={proposal.id} className="py-3">
                <details>
                  <summary className="cursor-pointer">
                    <span className="font-semibold">{STATES[proposal.state]}</span>{' '}
                    {title(proposal)}{' '}
                    <span className="text-sm text-quiet">{formatMoment(proposal.created_at)}</span>
                  </summary>
                  <ul className="mt-2 space-y-1 pl-4 text-sm">
                    {proposal.items.map((item) => (
                      <li key={item.item_no}>
                        {item.item_no}. {operationText(item.operation)} :{' '}
                        {LINE_STATES[item.state] ?? 'Sans suite'}
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}

const title = (proposal: ProposalDto): string =>
  proposal.items.length === 1
    ? operationText(proposal.items[0]?.operation ?? '')
    : proposal.summary;

function Proposal({ proposal, onDone }: { proposal: ProposalDto; onDone: () => void }) {
  const { canWrite, me } = useSession();
  const [chosen, setChosen] = useState(() => new Set(proposal.items.map((item) => item.item_no)));
  const [asking, setAsking] = useState(false);
  const action = useAction();
  const many = proposal.items.length > 1;

  const toggle = (no: number, on: boolean) => {
    const next = new Set(chosen);
    if (on) {
      // A line keeps the ones it needs, and leaves with them.
      const add = (line: number) => {
        next.add(line);
        for (const need of proposal.items[line - 1]?.depends_on ?? []) add(need);
      };
      add(no);
    } else {
      next.delete(no);
      for (const item of proposal.items) {
        if (item.depends_on.some((need) => !next.has(need))) next.delete(item.item_no);
      }
    }
    setChosen(next);
  };
  const approve = () =>
    void action.run(async () => {
      try {
        await api.post(
          `/mcp-proposals/${proposal.id}/approve`,
          many ? { items: [...chosen].sort((a, b) => a - b) } : {},
        );
        onDone();
      } catch (cause) {
        if (cause instanceof ApiClientError && cause.code === 'code_required') setAsking(true);
        else throw cause;
      }
    });
  const reject = () =>
    void action
      .run(() => api.post(`/mcp-proposals/${proposal.id}/reject`))
      .then((ok) => ok && onDone());

  return (
    <Section
      title={title(proposal)}
      lead={`${plural(proposal.items.length, 'ligne')}, expire le ${formatMoment(proposal.expires_at)}`}
    >
      <ol className="space-y-4">
        {proposal.items.map((item) => (
          <li key={item.item_no} className="rounded-lg border p-4">
            {many ? (
              <Check
                checked={chosen.has(item.item_no)}
                disabled={!canWrite}
                onChange={(on) => toggle(item.item_no, on)}
              >
                <span className="font-semibold">
                  {item.item_no}. {operationText(item.operation)}
                  {targetOf(item.before) ? ` : ${targetOf(item.before)}` : null}
                </span>
                {item.depends_on.length > 0 ? (
                  <span className="text-sm text-quiet">
                    {' '}
                    (dépend de {item.depends_on.join(', ')})
                  </span>
                ) : null}
              </Check>
            ) : targetOf(item.before) ? (
              <p className="font-semibold">{targetOf(item.before)}</p>
            ) : null}
            <Diff before={item.before} after={item.after} />
          </li>
        ))}
      </ol>
      <ErrorLine>{action.error}</ErrorLine>
      {canWrite && me.mode !== 'open' ? (
        <div className="flex flex-wrap gap-2">
          <Button disabled={action.busy || chosen.size === 0} onClick={approve}>
            {many ? `Approuver ${plural(chosen.size, 'ligne')}` : 'Approuver'}
          </Button>
          <Button variant="outline" disabled={action.busy} onClick={reject}>
            Refuser
          </Button>
        </div>
      ) : null}
      {asking ? (
        <CodeDialog
          onClose={() => setAsking(false)}
          onConfirmed={() => {
            setAsking(false);
            approve();
          }}
        />
      ) : null}
    </Section>
  );
}

function CodeDialog({ onClose, onConfirmed }: { onClose: () => void; onConfirmed: () => void }) {
  const form = useForm({ code: '' });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit(() => api.post('/auth/code/confirm', { code: form.values.code }))
      .then((ok) => {
        if (ok) onConfirmed();
        else form.set('code', '');
      });
  };
  return (
    <Modal
      title="Confirmez votre code"
      lead="Il est redemandé avant d’appliquer une proposition de l’IA."
      onClose={onClose}
    >
      <form className="space-y-4" onSubmit={submit}>
        <Field
          form={form}
          name="code"
          label="Code"
          type="password"
          required
          autoComplete="current-password"
        />
        <FormEnd form={form} submit="Confirmer et appliquer" onCancel={onClose} />
      </form>
    </Modal>
  );
}
