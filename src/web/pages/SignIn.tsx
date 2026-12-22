import { type FormEvent, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { LOCAL_CODE_MIN_LENGTH } from '../../shared/limits';
import { BrandMark } from '../components/BrandMark';
import { Banner, Field, FormEnd } from '../components/kit';
import { api } from '../lib/api';
import { errorText } from '../lib/format';
import { useForm } from '../lib/hooks';
import type { AuthConfig } from '../lib/session';

export function SignIn({ config, onSignedIn }: { config: AuthConfig; onSignedIn: () => void }) {
  const [failure] = useState(() => new URLSearchParams(window.location.search).get('login_error'));
  useEffect(() => {
    document.title = 'Connexion · BLASON';
    if (failure) window.history.replaceState(null, '', window.location.pathname);
  }, [failure]);
  return (
    <main id="contenu" className="grid min-h-screen place-items-center p-6">
      <div className="panel w-full max-w-md space-y-6 p-8">
        <div className="flex items-center gap-2 text-brand">
          <BrandMark className="size-8" />
          <span className="text-xl font-semibold">BLASON</span>
        </div>
        {failure ? (
          <Banner tone="danger">{errorText(failure) ?? 'La connexion a échoué. Réessayez.'}</Banner>
        ) : null}
        {config.mode === 'code' ? (
          config.setup_required ? (
            <Setup onSignedIn={onSignedIn} />
          ) : (
            <Code onSignedIn={onSignedIn} />
          )
        ) : (
          <Team config={config} onSignedIn={onSignedIn} />
        )}
      </div>
    </main>
  );
}

function Setup({ onSignedIn }: { onSignedIn: () => void }) {
  const form = useForm({ code: '', again: '' });
  const [mismatch, setMismatch] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const different = form.values.code !== form.values.again;
    setMismatch(different);
    if (different) return;
    void form
      .submit(() => api.post('/auth/code/setup', { code: form.values.code }))
      .then((done) => done && onSignedIn());
  };
  return (
    <form className="space-y-4" onSubmit={submit}>
      <h1 className="text-2xl">Choisissez votre code</h1>
      <p className="text-quiet">
        Il protège le registre sur cette machine. BLASON le redemande avant d’appliquer une
        proposition de l’IA : ne le donnez jamais à un assistant.
      </p>
      <Field
        form={form}
        name="code"
        label="Code"
        type="password"
        required
        autoComplete="new-password"
        hint={`${LOCAL_CODE_MIN_LENGTH} caractères au moins.`}
      />
      <Field
        form={form}
        name="again"
        label="Code, une seconde fois"
        type="password"
        required
        autoComplete="new-password"
      />
      {mismatch ? <Banner tone="danger">Les deux codes diffèrent.</Banner> : null}
      <FormEnd form={form} submit="Ouvrir BLASON" />
    </form>
  );
}

function Code({ onSignedIn }: { onSignedIn: () => void }) {
  const form = useForm({ code: '' });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit(() => api.post('/auth/code/login', { code: form.values.code }))
      .then((done) => {
        if (done) onSignedIn();
        else form.set('code', '');
      });
  };
  return (
    <form className="space-y-4" onSubmit={submit}>
      <h1 className="text-2xl">Quelle clé traiter aujourd’hui ?</h1>
      <Field
        form={form}
        name="code"
        label="Code"
        type="password"
        required
        autoComplete="current-password"
      />
      <FormEnd form={form} submit="Se connecter" />
      <details className="text-sm text-quiet">
        <summary>Code oublié</summary>
        <p className="mt-2">
          Sur la machine qui héberge BLASON, lancez <code>npm run reset-code</code>, ou dans Docker
          :
          <code className="mt-1 block break-all">
            docker exec -it blason /nodejs/bin/node dist/server/reset-code.js
          </code>
        </p>
      </details>
    </form>
  );
}

function Team({ config, onSignedIn }: { config: AuthConfig; onSignedIn: () => void }) {
  const form = useForm({ username: '', password: '' });
  const directory = config.providers.find((provider) => provider.kind === 'password');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit(() => api.post('/auth/ldap/login', form.values))
      .then((done) => {
        if (done) onSignedIn();
        else form.set('password', '');
      });
  };
  return (
    <div className="space-y-4">
      <h1 className="text-2xl">Quelle clé traiter aujourd’hui ?</h1>
      {directory ? (
        <form className="space-y-4" onSubmit={submit}>
          <Field form={form} name="username" label="Identifiant" required autoComplete="username" />
          <Field
            form={form}
            name="password"
            label="Mot de passe"
            type="password"
            required
            autoComplete="current-password"
          />
          <FormEnd form={form} submit="Se connecter" />
        </form>
      ) : null}
      {config.providers
        .filter((provider) => provider.kind === 'redirect')
        .map((provider) => (
          <Button key={provider.id} asChild variant="outline" className="w-full">
            <a href={provider.start}>Se connecter avec {provider.label}</a>
          </Button>
        ))}
    </div>
  );
}
