import type { CredentialDto, CredentialStatus, Severity } from '../../shared/schemas';
import { ApiClientError } from './api';

const DAY = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const MOMENT = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });

export const formatDay = (date: string): string => DAY.format(new Date(`${date}T00:00:00Z`));
export const formatMoment = (iso: string): string => MOMENT.format(new Date(iso));

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count < 2 ? one : many}`;

export function daysText(days: number): string {
  if (days === 0) return 'aujourd’hui';
  return days > 0 ? `dans ${plural(days, 'jour')}` : `depuis ${plural(-days, 'jour')}`;
}

/** "Expire dans 3 jours", "À revoir dans 12 jours", "Aucune clé en service". */
export function dueText(key: Pick<CredentialDto, 'current_version' | 'days_left'>): string {
  const version = key.current_version;
  if (!version || key.days_left === null) return 'Aucune clé en service';
  const late = key.days_left < 0;
  if (!version.expires_on)
    return `${late ? 'Revue en retard' : 'À revoir'} ${daysText(key.days_left)}`;
  return `${late ? 'Expirée' : 'Expire'} ${daysText(key.days_left)}`;
}

export const STATUS_LABELS: Record<CredentialStatus, string> = {
  needs_version: 'Clé à saisir',
  expired: 'Expirée',
  critical: 'Critique',
  expiring: 'Bientôt',
  no_expiry: 'Sans expiration',
  valid: 'Valide',
  closed: 'Close',
  deleted: 'Supprimée',
};
export const ENVIRONMENT_LABELS: Record<string, string> = {
  production: 'Production',
  staging: 'Préproduction',
  development: 'Développement',
  shared: 'Partagé',
};
export const KIND_LABELS: Record<string, string> = {
  api_key: 'Clé API',
  access_token: 'Jeton d’accès',
  oauth_client: 'Client OAuth',
  webhook_secret: 'Secret de webhook',
  service_account: 'Compte de service',
  other: 'Autre',
};
export const LEVEL_LABELS: Record<string, string> = {
  read: 'Lecture',
  write: 'Écriture',
  admin: 'Administration',
};
export const SEVERITY_LABELS: Record<Severity, string> = {
  info: 'Information',
  warning: 'Attention',
  critical: 'Critique',
};
export const RECIPIENT_LABELS: Record<string, string> = {
  channel: 'Canal',
  owner: 'Responsable',
  backup: 'Remplaçant',
};
export const VERSION_STATE_LABELS: Record<string, string> = {
  current: 'En service',
  superseded: 'À révoquer',
  revoked: 'Révoquée',
};
export const SOURCE_LABELS: Record<string, string> = {
  api: 'Personne ou script',
  mcp: 'IA, approuvée',
  import: 'Import',
  system: 'BLASON',
};
export const ACTION_LABELS: Record<string, string> = {
  created: 'Création',
  updated: 'Modification',
  permissions_replaced: 'Permissions remplacées',
  version_updated: 'Dates corrigées',
  rotated: 'Renouvellement',
  version_revoked: 'Version révoquée',
  closed: 'Clôture',
  deleted: 'Suppression',
  restored: 'Restauration',
  acknowledged: 'Alerte prise en charge',
};
export const FIELD_LABELS: Record<string, string> = {
  name: 'Nom',
  slug: 'Nom court',
  label: 'Nom',
  display_name: 'Nom',
  description: 'Description',
  project: 'Projet',
  app: 'Application',
  team: 'Équipe',
  owner: 'Responsable',
  backup_owner: 'Remplaçant',
  kind: 'Type',
  environment: 'Environnement',
  usage_note: 'Usage',
  permissions: 'Permissions',
  issued_on: 'Émise le',
  expires_on: 'Expire le',
  review_on: 'À revoir le',
  no_expiry_reason: 'Motif sans expiration',
  vault_url: 'Lien du coffre',
  key_hint: 'Derniers caractères',
  revoke_by: 'À révoquer avant le',
  revoked_on: 'Révoquée le',
  status: 'Statut',
  days_left: 'Jours restants',
  due_on: 'Échéance',
  current_version: 'Version en service',
  version: 'Version',
  version_no: 'Version n°',
  state: 'État',
  slack_channel_id: 'Canal Slack',
  slack_user_id: 'Identifiant Slack',
  email: 'E-mail',
  console_url: 'Console',
  default_lifetime_days: 'Durée par défaut (jours)',
  thresholds: 'Seuils',
  repeat_expired_days: 'Relance après expiration (jours)',
  is_default: 'Politique par défaut',
  alert_policy: 'Politique d’alerte',
  alert_policy_id: 'Politique d’alerte',
  alert_time: 'Heure d’envoi',
  timezone: 'Fuseau horaire',
  digest_weekday: 'Jour du résumé',
  revoke_pending: 'Ancienne clé à révoquer',
  unowned: 'Sans responsable',
  acknowledged_by: 'Prise en charge par',
};

const ERRORS: Record<string, string> = {
  unreachable: 'BLASON ne répond pas. Vérifiez qu’il tourne, puis réessayez.',
  secret_detected:
    'Ce texte est une clé. Rien n’a été envoyé ni enregistré, et le champ a été vidé. Si la clé a été partagée, révoquez-la.',
  secret_suspected:
    'Ce texte ressemble à une clé. Le champ a été vidé. Si ce n’en est pas une, cochez la case, puis saisissez-le de nouveau.',
  file_secret_detected:
    'Ce fichier contient une clé. Rien n’a été enregistré. Retirez-la, puis envoyez de nouveau le fichier.',
  file_secret_suspected:
    'Un texte de ce fichier ressemble à une clé. Rien n’a été enregistré. Si ce n’en est pas une, cochez la case, puis envoyez de nouveau le fichier.',
  revision_conflict: 'Quelqu’un a modifié cette fiche entre-temps. Rechargez la page.',
  name_taken:
    'Une fiche active porte déjà ce nom pour ce projet, cette application et cet environnement.',
  slug_taken: 'Ce nom court est déjà pris.',
  email_taken: 'Cette adresse est déjà utilisée.',
  in_use: 'Des clés actives y sont encore rattachées.',
  unknown_reference: 'Cette valeur n’existe pas dans l’annuaire.',
  expiry_required: 'Indiquez une date d’expiration, ou une date de revue avec son motif.',
  version_not_revoked: 'Une version fonctionne encore : indiquez sa date de révocation.',
  credential_closed: 'Cette fiche est close. Restaurez-la avant de la modifier.',
  validation_error: 'Vérifiez les champs indiqués.',
  insufficient_role: 'Votre rôle ne permet pas cette action.',
  invalid_credentials: 'Identifiant ou code incorrect.',
  login_rate_limited: 'Trop de tentatives. Réessayez dans 15 minutes.',
  no_role: 'Ce compte n’a pas de rôle dans BLASON. Demandez l’accès à un administrateur.',
  account_disabled: 'Ce compte est désactivé.',
  directory_unavailable: 'L’annuaire est injoignable. Prévenez l’administrateur.',
  code_required: 'Saisissez de nouveau votre code.',
  mcp_writes_disabled: 'Le mode sans connexion désactive les écritures de l’IA.',
  proposal_expired: 'Cette proposition a expiré. Demandez-en une nouvelle à l’IA.',
  proposal_settled: 'Cette proposition a déjà été traitée.',
  preview_stale: 'Le registre a changé depuis l’aperçu. Refaites l’aperçu.',
  preview_expired: 'L’aperçu a expiré. Refaites-le.',
  backup_corrupt: 'Cette sauvegarde est abîmée.',
  import_expired: 'Cet import a expiré. Envoyez de nouveau le fichier.',
  missing_columns: 'Choisissez une colonne pour chaque champ obligatoire.',
  unsupported_file: 'Envoyez un fichier .csv ou .xlsx.',
  unreadable_file: 'Ce fichier ne se lit pas. Enregistrez-le en CSV UTF-8.',
  empty_file: 'Ce fichier ne contient aucune ligne.',
  too_many_rows: 'Ce fichier dépasse 2 000 lignes.',
  payload_too_large: 'Ce fichier dépasse 5 Mo.',
  scope_exceeds_role: 'Cette portée dépasse votre rôle.',
  not_found: 'Cette page n’existe pas, ou plus.',
  code_too_weak: 'Choisissez un code d’au moins 10 caractères.',
  no_target: 'Aucun canal : indiquez-en un pour ce connecteur ou pour une équipe.',
  connector_disabled: 'Activez d’abord ce connecteur.',
  alert_resolved: 'Cette alerte est déjà fermée.',
  import_settled: 'Cet import est déjà terminé.',
  nothing_to_import: 'Aucune ligne valide à importer.',
  version_revoked: 'Une version révoquée ne change plus.',
  cannot_disable_self: 'Vous ne pouvez pas désactiver votre propre compte.',
  // Field codes.
  date_in_future: 'Cette date est dans le futur.',
  before_issued_on: 'Cette date précède l’émission de la clé.',
  only_without_expiry: 'Réservé aux clés sans date d’expiration.',
  invalid_time: 'Heure attendue, par exemple 09:00.',
  required: 'Champ obligatoire.',
  invalid_length: 'Texte vide ou trop long.',
  empty_patch: 'Rien n’a changé.',
  nonexistent_date: 'Cette date n’existe pas.',
  invalid_date_format: 'Date attendue.',
  invalid_slug: 'Minuscules, chiffres et tirets seulement.',
  invalid_url_scheme: 'Lien attendu : https:// ou op://.',
  url_with_credentials: 'Ce lien contient un mot de passe. Retirez-le.',
  key_hint_2_to_4_characters: 'De 2 à 4 caractères.',
  duplicate_permission: 'Cette permission figure deux fois.',
  duplicate_threshold: 'Ce seuil figure deux fois.',
  invalid_slack_channel_id: 'Identifiant attendu, par exemple C0123ABCDEF.',
  invalid_slack_user_id: 'Identifiant attendu, par exemple U0123ABCDEF.',
  invalid_email: 'Adresse e-mail incomplète.',
  secret_env_must_name_a_BLASON_SECRET_variable_without_FILE:
    'Nom attendu : BLASON_SECRET_ suivi de majuscules, sans _FILE.',
  unknown_timezone: 'Fuseau inconnu, par exemple Europe/Paris.',
  forbidden_control_characters: 'Caractère invisible interdit.',
};

export const errorText = (code: string): string | undefined => ERRORS[code.split(':')[0] as string];

export function messageOf(cause: unknown): string {
  if (!(cause instanceof ApiClientError)) return 'Une erreur est survenue. Rechargez la page.';
  return errorText(cause.code) ?? `Action refusée (${cause.code}).`;
}

const ACTORS: Record<string, string> = { local: 'Utilisateur local', system: 'BLASON' };
/** Who acted: a name in team mode, a fixed word otherwise. */
export const actorText = (actor: string | null): string => (actor ? (ACTORS[actor] ?? actor) : '');
