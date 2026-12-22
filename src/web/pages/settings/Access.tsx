import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Banner, ErrorLine, Field, FormEnd, Section } from '../../components/kit';
import { api } from '../../lib/api';
import { formatMoment } from '../../lib/format';
import { useAction, useForm, useResource } from '../../lib/hooks';
import { ROLE_LABELS, type Role, useSession } from '../../lib/session';

type Token = {
  id: string;
  name: string;
  prefix: string;
  scope: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};
type User = {
  id: string;
  display_name: string;
  email: string | null;
  role: Role;
  disabled: boolean;
  last_login_at: string | null;
};
const SCOPES: Record<string, string> = {
  read: 'Lecture',
  notify: 'Lecture et prise en charge des alertes',
  write: 'Écriture',
  admin: 'Administration',
};

export function Access() {
  const { me, isAdmin } = useSession();
  if (me.mode === 'open') {
    return (
      <Section title="Accès et jetons">
        <Banner tone="warning">
          Aucune connexion n’est demandée. Pour protéger le registre, retirez BLASON_AUTH_MODE=open
          du déploiement, puis redémarrez.
        </Banner>
      </Section>
    );
  }
  return (
    <>
      <Tokens />
      {me.mode === 'code' ? <ChangeCode /> : null}
      {me.mode === 'team' && isAdmin ? <Users /> : null}
    </>
  );
}

function Tokens() {
  const { me } = useSession();
  const { data, error, reload } = useResource<{ items: Token[] }>('/auth/tokens');
  const [created, setCreated] = useState<string | null>(null);
  const action = useAction();
  const form = useForm({ name: '', scope: 'read', expires_in_days: '90' });
  const scopes = Object.entries(SCOPES).filter(
    ([scope]) =>
      me.role === 'admin' || (scope !== 'admin' && (me.role === 'editor' || scope === 'read')),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form.submit(async (extra) => {
      const { token } = await api.post<{ token: string }>('/auth/tokens', {
        ...form.values,
        expires_in_days: Number(form.values.expires_in_days),
        ...extra,
      });
      setCreated(token);
      form.setValues({ name: '', scope: 'read', expires_in_days: '90' });
      await reload();
    });
  };
  const live = data?.items.filter((token) => !token.revoked_at) ?? [];
  return (
    <Section
      title="Jetons d’API"
      lead="Pour un script ou une supervision. Un jeton n’approuve jamais une proposition de l’IA. Ne donnez pas de jeton d’écriture à un assistant."
    >
      <ErrorLine>{error ?? action.error}</ErrorLine>
      {created ? (
        <Banner
          tone="valid"
          action={
            <Button size="sm" variant="outline" onClick={() => setCreated(null)}>
              C’est copié
            </Button>
          }
        >
          Copiez ce jeton maintenant, il ne sera plus affiché :{' '}
          <code className="break-all">{created}</code>
        </Banner>
      ) : null}
      {live.length > 0 ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nom</TableHead>
              <TableHead>Portée</TableHead>
              <TableHead>Expire le</TableHead>
              <TableHead>Dernier usage</TableHead>
              <TableHead>
                <span className="sr-only">Action</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {live.map((token) => (
              <TableRow key={token.id}>
                <TableCell>
                  {token.name} <code className="text-quiet">{token.prefix}…</code>
                </TableCell>
                <TableCell>{SCOPES[token.scope]}</TableCell>
                <TableCell>{formatMoment(token.expires_at)}</TableCell>
                <TableCell>
                  {token.last_used_at ? formatMoment(token.last_used_at) : 'Jamais'}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={action.busy}
                    aria-label={`Révoquer ${token.name}`}
                    onClick={() =>
                      void action
                        .run(() => api.delete(`/auth/tokens/${token.id}`))
                        .then(() => reload())
                    }
                  >
                    Révoquer
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <form className="space-y-4" onSubmit={submit}>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field form={form} name="name" label="Nom du jeton" required placeholder="Supervision" />
          <Field form={form} name="scope" label="Portée" required options={scopes} />
          <Field
            form={form}
            name="expires_in_days"
            label="Durée"
            required
            options={[
              ['30', '30 jours'],
              ['90', '90 jours'],
              ['365', '1 an'],
            ]}
          />
        </div>
        <FormEnd form={form} submit="Créer un jeton" />
      </form>
    </Section>
  );
}

function ChangeCode() {
  const form = useForm({ code: '', new_code: '' });
  const [done, setDone] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setDone(false);
    void form
      .submit(() => api.post('/auth/code/change', form.values))
      .then((ok) => {
        form.setValues({ code: '', new_code: '' });
        setDone(ok);
      });
  };
  return (
    <Section title="Code local" lead="Le changer ferme toutes les autres sessions.">
      {done ? <Banner tone="valid">Code changé.</Banner> : null}
      <form className="space-y-4" onSubmit={submit}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            form={form}
            name="code"
            label="Code actuel"
            type="password"
            required
            autoComplete="current-password"
          />
          <Field
            form={form}
            name="new_code"
            label="Nouveau code"
            type="password"
            required
            autoComplete="new-password"
            hint="10 caractères au moins."
          />
        </div>
        <FormEnd form={form} submit="Changer le code" />
      </form>
    </Section>
  );
}

function Users() {
  const { me } = useSession();
  const { data, error, reload } = useResource<{ items: User[] }>('/auth/users');
  const action = useAction();
  return (
    <Section
      title="Comptes"
      lead="Les rôles viennent de votre annuaire. Désactiver un compte ferme ses sessions et ses jetons."
    >
      <ErrorLine>{error ?? action.error}</ErrorLine>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Personne</TableHead>
            <TableHead>Rôle</TableHead>
            <TableHead>Dernière connexion</TableHead>
            <TableHead>
              <span className="sr-only">Action</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data?.items.map((user) => (
            <TableRow key={user.id}>
              <TableCell>
                {user.display_name}
                <span className="block text-quiet">{user.email}</span>
              </TableCell>
              <TableCell>{ROLE_LABELS[user.role]}</TableCell>
              <TableCell>
                {user.last_login_at ? formatMoment(user.last_login_at) : 'Jamais'}
              </TableCell>
              <TableCell className="text-right">
                {user.id === me.user?.id ? null : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={action.busy}
                    onClick={() =>
                      void action
                        .run(() =>
                          api.patch(`/auth/users/${user.id}`, { disabled: !user.disabled }),
                        )
                        .then(() => reload())
                    }
                  >
                    {user.disabled ? 'Réactiver' : 'Désactiver'}
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  );
}
