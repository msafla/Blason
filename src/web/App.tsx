import { LogOut, Plus, Search } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  BrowserRouter,
  Link,
  NavLink,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { Button } from '@/components/ui/button';
import type { SummaryDto } from '../shared/schemas';
import { BrandMark } from './components/BrandMark';
import { Banner, Empty } from './components/kit';
import { api } from './lib/api';
import { messageOf, plural } from './lib/format';
import { useResource } from './lib/hooks';
import { type AuthConfig, type Me, SessionProvider, useSession } from './lib/session';
import { Alerts } from './pages/Alerts';
import { Archives } from './pages/Archives';
import { Credential } from './pages/Credential';
import { Credentials } from './pages/Credentials';
import { ProjectsPage, TeamsPage } from './pages/Directory';
import { Import } from './pages/Import';
import { NewCredential } from './pages/NewCredential';
import { Rotate } from './pages/Rotate';
import { Settings } from './pages/Settings';
import { SignIn } from './pages/SignIn';
import { Watch } from './pages/Watch';

const NAV = [
  ['/', 'Veille'],
  ['/credentials', 'Clés'],
  ['/alerts', 'Alertes'],
  ['/projects', 'Projets'],
  ['/teams', 'Équipes'],
  ['/archives', 'Archives'],
  ['/import', 'Import'],
  ['/settings', 'Paramètres'],
] as const;

export function App() {
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await api.get<AuthConfig>('/auth/config');
      setConfig(next);
      setMe(next.setup_required ? null : await api.get<Me>('/auth/me').catch(() => null));
      setError(null);
    } catch (cause) {
      setError(messageOf(cause));
    }
  }, []);
  useEffect(() => {
    void load();
    const signedOut = () => setMe(null);
    window.addEventListener('blason:signed-out', signedOut);
    return () => window.removeEventListener('blason:signed-out', signedOut);
  }, [load]);

  if (error) {
    return (
      <main className="mx-auto max-w-xl p-6">
        <Banner
          tone="danger"
          action={
            <Button size="sm" variant="outline" onClick={() => void load()}>
              Réessayer
            </Button>
          }
        >
          {error}
        </Banner>
      </main>
    );
  }
  if (!config) return null;
  if (!me) return <SignIn config={config} onSignedIn={() => void load()} />;
  return (
    <BrowserRouter useTransitions={false}>
      <Shell me={me} onSignedOut={() => void load()} />
    </BrowserRouter>
  );
}

function Shell({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const { data: summary, error, reload } = useResource<SummaryDto>('/summary');
  const { pathname } = useLocation();

  // Counters follow the person from screen to screen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new address is the signal
  useEffect(() => {
    void reload();
  }, [pathname, reload]);

  const session = useMemo(
    () => ({
      me,
      canWrite: me.role !== 'viewer',
      isAdmin: me.role === 'admin',
      summary,
      today: summary?.today ?? new Date().toISOString().slice(0, 10),
      refresh: () => void reload(),
      signOut: async () => {
        await api.post('/auth/logout').catch(() => undefined);
        onSignedOut();
      },
    }),
    [me, summary, reload, onSignedOut],
  );
  return (
    <SessionProvider value={session}>
      <a href="#contenu" className="skip-link">
        Aller au contenu
      </a>
      <Header />
      <main
        id="contenu"
        tabIndex={-1}
        className="mx-auto max-w-7xl space-y-6 px-4 py-6 outline-none sm:px-6"
      >
        <Banners />
        {/* Forms take the day of the instance once, when they open: wait for it. */}
        {summary || error ? (
          <Routes>
            <Route path="/" element={<Watch />} />
            <Route path="/credentials" element={<Credentials />} />
            <Route path="/credentials/new" element={<NewCredential />} />
            <Route path="/credentials/:id" element={<Credential />} />
            <Route path="/credentials/:id/rotate" element={<Rotate />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/teams" element={<TeamsPage />} />
            <Route path="/alerts" element={<Alerts />} />
            <Route path="/archives" element={<Archives />} />
            <Route path="/import" element={<Import />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/settings/:section" element={<Settings />} />
            <Route path="*" element={<Empty title="Cette page n’existe pas." />} />
          </Routes>
        ) : null}
      </main>
    </SessionProvider>
  );
}

function Header() {
  const { me, canWrite, summary, signOut } = useSession();
  const navigate = useNavigate();
  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = String(new FormData(event.currentTarget).get('search') ?? '').trim();
    navigate(text ? `/credentials?search=${encodeURIComponent(text)}` : '/credentials');
  };
  const counts: Record<string, number> = {
    '/alerts': summary?.open_alerts ?? 0,
    '/settings': summary?.pending_proposals ?? 0,
  };
  return (
    <header className="glass sticky top-0 z-40 border-b">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:px-6">
        <Link to="/" className="flex items-center gap-2 text-brand">
          <BrandMark className="size-7" />
          <span className="text-lg font-semibold">BLASON</span>
        </Link>
        <nav
          aria-label="Navigation principale"
          className="flex min-w-0 gap-1 overflow-x-auto py-1 max-xl:order-last max-xl:w-full"
        >
          {NAV.map(([to, label]) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `rounded-full px-3 py-1.5 text-sm whitespace-nowrap ${
                  isActive ? 'bg-brand text-on-brand' : 'text-quiet hover:bg-hover hover:text-brand'
                }`
              }
            >
              {label}
              {counts[to] ? <span className="ml-1.5 font-semibold">{counts[to]}</span> : null}
            </NavLink>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <form onSubmit={search} className="relative">
            <Search className="absolute top-2.5 left-3 size-4 text-quiet" aria-hidden="true" />
            <input
              name="search"
              type="search"
              aria-label="Chercher une clé"
              placeholder="Chercher"
              className="h-9 w-36 rounded-full border border-input bg-surface pr-3 pl-9 text-sm sm:w-44"
            />
          </form>
          {canWrite ? (
            <Button asChild>
              <Link to="/credentials/new">
                <Plus aria-hidden="true" />
                Nouvelle clé
              </Link>
            </Button>
          ) : null}
          {me.mode === 'open' ? null : (
            <Button
              variant="ghost"
              size="icon"
              title={`Se déconnecter (${me.user?.display_name ?? ''})`}
              aria-label="Se déconnecter"
              onClick={() => void signOut()}
            >
              <LogOut aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}

function Banners() {
  const { me, summary, isAdmin } = useSession();
  const { data: latest } = useResource<{ status?: string } | null>(
    isAdmin ? '/diagnostics/latest' : null,
  );
  const dead = summary?.dead_deliveries ?? 0;
  return (
    <div className="space-y-2 empty:hidden">
      {me.mode === 'open' ? (
        <Banner tone="warning">
          Mode sans connexion : tout programme de cette machine peut modifier le registre. Les
          écritures de l’IA sont désactivées.
        </Banner>
      ) : null}
      {dead > 0 ? (
        <Banner
          tone="danger"
          action={
            <Link className="font-semibold underline" to="/alerts?vue=envois">
              Voir les envois
            </Link>
          }
        >
          {plural(dead, 'alerte n’est pas partie', 'alertes ne sont pas parties')} vers Slack.
        </Banner>
      ) : null}
      {latest?.status === 'failed' ? (
        <Banner
          tone="danger"
          action={
            <Link className="font-semibold underline" to="/settings/verification">
              Voir le détail
            </Link>
          }
        >
          L’autocontrôle a trouvé un problème.
        </Banner>
      ) : null}
      {me.role === 'viewer' ? <Banner tone="neutral">Accès en lecture seule.</Banner> : null}
    </div>
  );
}
