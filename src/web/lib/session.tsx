import { createContext, useContext } from 'react';
import type { SummaryDto } from '../../shared/schemas';

export type Mode = 'code' | 'team' | 'open';
export type Role = 'viewer' | 'editor' | 'admin';
export type Me = {
  mode: Mode;
  user: { id: string; display_name: string; email: string | null } | null;
  role: Role;
};
export type AuthConfig = {
  mode: Mode;
  setup_required: boolean;
  providers: { id: string; label: string; kind: 'password' | 'redirect'; start?: string }[];
};

type Session = {
  me: Me;
  canWrite: boolean;
  isAdmin: boolean;
  /** Read again after each change: counters, and the date of the instance. */
  summary: SummaryDto | null;
  today: string;
  refresh: () => void;
  signOut: () => Promise<void>;
};

const Context = createContext<Session | null>(null);
export const SessionProvider = Context.Provider;

export function useSession(): Session {
  const session = useContext(Context);
  if (!session) throw new Error('no session');
  return session;
}

export const ROLE_LABELS: Record<Role, string> = {
  viewer: 'Lecteur',
  editor: 'Éditeur',
  admin: 'Administrateur',
};
