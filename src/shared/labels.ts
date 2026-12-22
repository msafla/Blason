import type { WriteName } from '../server/mcp/operations';
import type { CredentialStatus, Severity } from './schemas';

// Words of the interface that the terminal and the assistant's form show too.

const DAY = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export const formatDay = (date: string): string => DAY.format(new Date(`${date}T00:00:00Z`));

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

export const OPERATION_LABELS: Record<WriteName, string> = {
  create_team: 'Créer une équipe',
  update_team: 'Modifier une équipe',
  create_person: 'Ajouter une personne',
  update_person: 'Modifier une personne',
  create_project: 'Créer un projet',
  update_project: 'Modifier un projet',
  create_app: 'Ajouter une application',
  update_app: 'Modifier une application',
  create_credential: 'Enregistrer une clé',
  update_credential: 'Modifier une fiche',
  set_permissions: 'Remplacer les permissions',
  update_version: 'Corriger une version',
  close_credential: 'Clore une fiche',
  delete_credential: 'Supprimer une fiche',
  restore_credential: 'Restaurer une fiche',
  rotate_credential: 'Renouveler une clé',
  revoke_version: 'Confirmer une révocation',
  acknowledge_alert: 'Prendre une alerte en charge',
  create_alert_policy: 'Créer une politique d’alerte',
  update_alert_policy: 'Modifier des seuils',
  update_alert_settings: 'Modifier l’heure des alertes',
};
