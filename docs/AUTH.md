# BLASON — authentification, rôles et jetons d'API

Par défaut, BLASON fonctionne **sans connexion** : un seul utilisateur, sur
sa machine, à l'adresse `http://127.0.0.1:4327`. Rien ne change pour vous si
c'est votre cas.

Pour partager l'outil avec une équipe, activez l'authentification. BLASON
accepte deux sources d'identité, seules ou ensemble :

- un **annuaire LDAP** (OpenLDAP, 389-DS, Active Directory) : identifiant et mot
  de passe, rôle déduit des groupes ;
- un **fournisseur OpenID Connect** : Google, ou Keycloak, Entra ID, Authentik,
  Okta… Le rôle est déduit de l'adresse e-mail vérifiée.

![Page de connexion](auth/connexion.png)

## Sommaire

1. [Rôles et jetons](#1-rôles-et-jetons)
2. [Exposer BLASON en HTTPS](#2-exposer-blason-en-https)
3. [Tutoriel OpenLDAP](#3-tutoriel-openldap)
4. [Tutoriel Google](#4-tutoriel-google)
5. [Autres fournisseurs OIDC](#5-autres-fournisseurs-oidc)
6. [Jetons d'API pour les scripts](#6-jetons-dapi-pour-les-scripts)
7. [Référence des variables](#7-référence-des-variables)
8. [Sécurité : ce que fait BLASON](#8-sécurité--ce-que-fait-blason)
9. [Dépannage](#9-dépannage)

## 1. Rôles et jetons

| Rôle | Peut |
| --- | --- |
| **Lecteur** (`viewer`) | tout consulter, exporter, télécharger les justificatifs, créer des jetons en lecture |
| **Éditeur** (`editor`) | en plus : créer et modifier contrôles, réalisations, clauses, plans, imports, justificatifs ; approuver les propositions MCP |
| **Administrateur** (`admin`) | en plus : sauvegardes et restaurations, permissions MCP, désactivation de comptes, vue de tous les jetons |

- Le rôle est **recalculé à chaque connexion** à partir de l'annuaire ou de la
  liste OIDC. Retirer quelqu'un d'un groupe suffit : sa prochaine connexion
  prend le nouveau rôle. Pour couper un accès tout de suite, désactivez le
  compte dans **Paramètres → Utilisateurs**.
- Une personne qui n'a **aucun rôle** ne peut pas se connecter.
- Le **journal d'audit** de chaque contrôle indique qui a agi :
  `Alice Martin <alice@example.org>`, suivi de `[jeton]` pour un script. En mode
  local, l'auteur est `local`.

Les jetons d'API ont une **portée** :

| Portée | Rôle maximal |
| --- | --- |
| `read` | Lecteur |
| `write` | Éditeur |
| `admin` | Administrateur |

Un jeton n'agit jamais au-delà du rôle **actuel** de son propriétaire, ni de sa
portée. Un éditeur ne peut pas créer de jeton `admin`.

## 2. Exposer BLASON en HTTPS

BLASON **refuse de démarrer** si l'adresse publique n'est pas une adresse de
bouclage et que :

- l'authentification n'est pas activée ;
- ou l'adresse n'est pas en `https://`.

La méthode recommandée : `deploy/compose.public.yaml`. Il lance BLASON
derrière [Caddy](https://caddyserver.com), qui obtient et renouvelle
automatiquement le certificat TLS.

```bash
mkdir blason && cd blason
curl -fsSLO https://github.com/msafla/blason/releases/latest/download/compose.public.yaml
curl -fsSL -o blason.env https://github.com/msafla/blason/releases/latest/download/blason.env.example
chmod 600 blason.env
# Éditez blason.env (sections 3 et 4), puis :
export BLASON_DOMAIN=grc.example.com   # l'enregistrement DNS pointe vers ce serveur
docker compose -f compose.public.yaml up -d
```

Ports 80 et 443 ouverts vers ce serveur ; BLASON lui-même n'est pas publié,
seul Caddy lui parle.

Vous avez déjà un reverse proxy (nginx, Traefik, HAProxy) ? Il doit :

- terminer TLS et transmettre l'en-tête `Host` d'origine ;
- ajouter `X-Forwarded-For` (avec `BLASON_TRUST_PROXY=1`) ;
- relayer vers le port 4327 du conteneur.

Exemple nginx :

```nginx
location / {
  proxy_pass http://blason:4327;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  client_max_body_size 6m;
}
```

Ne publiez jamais le port 4327 directement sur Internet.

## 3. Tutoriel OpenLDAP

BLASON procède en *search-then-bind* :

1. il se connecte avec un **compte de service** en lecture seule ;
2. il cherche l'entrée de l'utilisateur ;
3. il vérifie le mot de passe en se connectant **en tant que cet utilisateur** ;
4. il lit ses groupes et en déduit le rôle.

### 3.1 Préparer l'annuaire

Il vous faut des groupes pour les rôles, et un compte de service.

Exemple de groupes (`groupOfNames`) :

```ldif
dn: cn=blason-admins,ou=groups,dc=example,dc=org
objectClass: groupOfNames
cn: blason-admins
member: uid=alice,ou=people,dc=example,dc=org

dn: cn=blason-editors,ou=groups,dc=example,dc=org
objectClass: groupOfNames
cn: blason-editors
member: uid=eve,ou=people,dc=example,dc=org

dn: cn=blason-viewers,ou=groups,dc=example,dc=org
objectClass: groupOfNames
cn: blason-viewers
member: uid=vic,ou=people,dc=example,dc=org
```

```bash
ldapadd -x -H ldaps://ldap.example.org -D cn=admin,dc=example,dc=org -W -f groupes.ldif
```

Le compte de service (par exemple `cn=blason,ou=services,dc=example,dc=org`)
doit pouvoir **lire** `ou=people` et `ou=groups`. Il ne doit rien pouvoir
écrire. Exemple d'ACL OpenLDAP (`olcAccess`) :

```
to dn.subtree="dc=example,dc=org" attrs=userPassword
  by self write by anonymous auth by * none
to dn.subtree="dc=example,dc=org"
  by dn.exact="cn=blason,ou=services,dc=example,dc=org" read by * break
```

Vérifiez depuis le serveur BLASON :

```bash
# Le compte de service trouve l'utilisateur :
ldapsearch -x -H ldaps://ldap.example.org \
  -D cn=blason,ou=services,dc=example,dc=org -W \
  -b ou=people,dc=example,dc=org '(uid=alice)' cn mail
# Le mot de passe de l'utilisateur est accepté :
ldapwhoami -x -H ldaps://ldap.example.org -D uid=alice,ou=people,dc=example,dc=org -W
```

### 3.2 Configurer BLASON

Dans `blason.env` :

```bash
BLASON_PUBLIC_URL=https://grc.example.com
BLASON_TRUST_PROXY=1
BLASON_AUTH_PROVIDERS=ldap

BLASON_LDAP_URL=ldaps://ldap.example.org
BLASON_LDAP_BIND_DN=cn=blason,ou=services,dc=example,dc=org
BLASON_LDAP_BIND_PASSWORD=mot-de-passe-du-compte-de-service
BLASON_LDAP_USER_BASE_DN=ou=people,dc=example,dc=org
BLASON_LDAP_GROUP_BASE_DN=ou=groups,dc=example,dc=org
BLASON_LDAP_ADMIN_GROUPS=cn=blason-admins,ou=groups,dc=example,dc=org
BLASON_LDAP_EDITOR_GROUPS=cn=blason-editors,ou=groups,dc=example,dc=org
BLASON_LDAP_VIEWER_GROUPS=cn=blason-viewers,ou=groups,dc=example,dc=org
```

Points à connaître :

- **Chiffrement obligatoire.** Utilisez `ldaps://` (port 636), ou `ldap://`
  avec `BLASON_LDAP_STARTTLS=1`. BLASON refuse `ldap://` en clair, sauf
  `BLASON_LDAP_ALLOW_PLAINTEXT=1`, réservé aux tests.
- **Certificat interne.** Si l'annuaire utilise une autorité de certification
  interne, montez-la dans le conteneur et indiquez-la :
  `BLASON_LDAP_CA_FILE=/certs/ldap-ca.crt`. Le nom du serveur dans l'URL doit
  correspondre au certificat. Un certificat expiré ou inconnu est refusé.
- **Groupes.** BLASON lit l'attribut `memberOf` de l'utilisateur s'il
  existe (overlay `memberof`). Il cherche aussi, sous
  `BLASON_LDAP_GROUP_BASE_DN`, les groupes où l'utilisateur figure en
  `member`, `uniqueMember` ou `memberUid`. Plusieurs groupes par rôle :
  séparez-les par `;`.
- **Plusieurs rôles.** Si l'utilisateur est dans plusieurs groupes, le rôle le
  plus élevé l'emporte.
- **Secret dans un fichier.** Plutôt que `BLASON_LDAP_BIND_PASSWORD`,
  utilisez `BLASON_LDAP_BIND_PASSWORD_FILE=/run/secrets/ldap_bind`
  (secret Docker).

Pour monter la CA dans `compose.public.yaml`, ajoutez au service `blason` :

```yaml
    volumes:
      - blason-data:/data
      - ./ldap-ca.crt:/certs/ldap-ca.crt:ro
```

### 3.3 Active Directory

Mêmes variables, avec :

```bash
BLASON_LDAP_URL=ldaps://dc01.corp.example.com
BLASON_LDAP_USER_BASE_DN=OU=Utilisateurs,DC=corp,DC=example,DC=com
BLASON_LDAP_USER_FILTER=(&(objectClass=user)(sAMAccountName={username}))
BLASON_LDAP_NAME_ATTRIBUTE=displayName
BLASON_LDAP_ADMIN_GROUPS=CN=GRC-Admins,OU=Groupes,DC=corp,DC=example,DC=com
```

Active Directory renseigne `memberOf` : `BLASON_LDAP_GROUP_BASE_DN` est
facultatif. Les groupes imbriqués ne sont pas résolus ; placez les personnes
directement dans les groupes BLASON.

### 3.4 Essayer avec un OpenLDAP de test

Le dépôt contient le jeu de données utilisé par les tests :
`docs/auth/openldap-seed.ldif`.

```bash
docker network create blason-ldap
docker run -d --name ldap --hostname ldap --network blason-ldap \
  -e LDAP_DOMAIN=example.org -e LDAP_ADMIN_PASSWORD=admin-secret \
  -e LDAP_READONLY_USER=true -e LDAP_READONLY_USER_USERNAME=blason \
  -e LDAP_READONLY_USER_PASSWORD=bind-secret -e LDAP_TLS_VERIFY_CLIENT=never \
  osixia/openldap:1.5.0
# Attendez ~30 s que slapd ait fini de configurer TLS, puis :
docker cp docs/auth/openldap-seed.ldif ldap:/tmp/seed.ldif
docker exec ldap ldapadd -x -H ldap://localhost -D cn=admin,dc=example,dc=org \
  -w admin-secret -f /tmp/seed.ldif
```

Comptes : `alice` / `alice-secret` (admin), `vic` / `vic-secret` (lecteur),
`bob` / `bob-secret` (sans groupe, donc refusé).

L'image osixia livre une CA de démonstration **expirée** : BLASON refuse
alors la connexion TLS, comme il doit le faire. Pour un essai en TLS, générez
votre propre CA. Pour un essai rapide, utilisez `ldap://ldap` avec
`BLASON_LDAP_ALLOW_PLAINTEXT=1`.

Le test d'intégration `tests/integration/ldap-live.test.ts` s'exécute contre cet
annuaire quand `BLASON_TEST_LDAP_URL` est défini.

## 4. Tutoriel Google

### 4.1 Créer le client OAuth

Dans la [console Google Cloud](https://console.cloud.google.com/) :

1. Créez un projet (ou choisissez-en un), par exemple « BLASON ».
2. Ouvrez **API et services → Google Auth Platform**.
3. **Branding** : nom de l'application, e-mail d'assistance, logo (facultatif).
4. **Audience** :
   - **Interne** si vous avez Google Workspace : seuls les comptes de votre
     organisation peuvent se connecter ;
   - sinon **Externe**, puis ajoutez les adresses autorisées en
     « utilisateurs de test » ou publiez l'application.
5. **Accès aux données** : les champs d'application `openid`, `email` et
   `profile` suffisent. Ils ne demandent pas de validation par Google.
6. **Clients → Créer un client** :
   - type : **Application Web** ;
   - **URI de redirection autorisés** :
     `https://grc.example.com/api/v1/auth/oidc/callback`.
     Remplacez le domaine ; l'URI doit être identique, caractère pour
     caractère, à `BLASON_PUBLIC_URL` suivi de `/api/v1/auth/oidc/callback`.
7. Copiez l'**ID client** et le **code secret du client**.

### 4.2 Configurer BLASON

```bash
BLASON_PUBLIC_URL=https://grc.example.com
BLASON_TRUST_PROXY=1
BLASON_AUTH_PROVIDERS=oidc      # ou ldap,oidc pour les deux

BLASON_OIDC_ISSUER=https://accounts.google.com
BLASON_OIDC_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
BLASON_OIDC_CLIENT_SECRET=GOCSPX-...
```

Puis choisissez **qui reçoit quel rôle**. Deux façons, combinables :

- **Par adresse** : `BLASON_OIDC_ADMIN_EMAILS`, `BLASON_OIDC_EDITOR_EMAILS`,
  `BLASON_OIDC_VIEWER_EMAILS`. Adresses séparées par des virgules.
- **Par domaine** : `BLASON_OIDC_ALLOWED_DOMAINS=example.com` avec
  `BLASON_OIDC_DEFAULT_ROLE=viewer`. Toute adresse **vérifiée** du domaine
  reçoit ce rôle.

Une adresse listée explicitement prend toujours le rôle le plus élevé où elle
figure. Exemple courant :

```bash
BLASON_OIDC_ADMIN_EMAILS=rssi@example.com
BLASON_OIDC_EDITOR_EMAILS=auditeur1@example.com,auditeur2@example.com
BLASON_OIDC_ALLOWED_DOMAINS=example.com
BLASON_OIDC_DEFAULT_ROLE=viewer
```

Sans liste ni domaine, BLASON refuse de démarrer : aucun compte Google
quelconque ne peut entrer par défaut.

Redémarrez (`docker compose up -d`). La page de connexion affiche **Se
connecter avec Google**.

### 4.3 Ce que vérifie BLASON

- Flux *authorization code* avec **PKCE** (S256), `state` et `nonce`, à usage
  unique et valables 10 minutes.
- Signature et émetteur du jeton d'identité, vérifiés par `openid-client`.
- `email_verified` doit valoir `true`, sinon la connexion est refusée.

## 5. Autres fournisseurs OIDC

Tout fournisseur conforme à OpenID Connect Discovery convient. Indiquez son
émetteur et changez le libellé du bouton :

| Fournisseur | `BLASON_OIDC_ISSUER` |
| --- | --- |
| Keycloak | `https://sso.example.com/realms/<realm>` |
| Microsoft Entra ID | `https://login.microsoftonline.com/<tenant-id>/v2.0` |
| Authentik | `https://auth.example.com/application/o/<slug>/` |
| Okta | `https://<org>.okta.com` |

```bash
BLASON_OIDC_LABEL=Keycloak
```

Le fournisseur doit renvoyer `email` et `email_verified: true`. Pour Entra ID,
ajoutez la revendication facultative `email` et vérifiez que les adresses sont
vérifiées dans votre locataire.

## 6. Jetons d'API pour les scripts

![Jetons d'API et utilisateurs](auth/jetons-api.png)

1. Connectez-vous, ouvrez **Paramètres → Jetons d'API**.
2. Donnez un nom (« pipeline CI »), une portée et une durée (1 à 365 jours).
3. Copiez le jeton : il commence par `blas_` et n'est **affiché qu'une fois**.
   BLASON n'en garde qu'une empreinte SHA-256.

Utilisation :

```bash
export BLASON_TOKEN=blas_...
curl -fsS https://grc.example.com/api/v1/plans \
  -H "Authorization: Bearer $BLASON_TOKEN"

curl -fsS -X POST https://grc.example.com/api/v1/plans \
  -H "Authorization: Bearer $BLASON_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"year":2027,"name":"Plan annuel 2027","perimeter":""}'
```

Avec un jeton, les en-têtes `Origin` et `X-Blason-Request` ne sont **pas**
nécessaires : un jeton n'est pas un cookie, une page web hostile ne peut pas
l'envoyer à votre place.

Règles :

- Un jeton ne peut pas créer d'autres jetons. Seule une session navigateur le
  peut.
- Un jeton ne peut pas approuver ni refuser une proposition MCP, ni changer
  les permissions MCP (`403 session_required`) : ces décisions sur l'activité
  d'une IA restent celles d'une personne connectée.
- Chaque route de l'API est testée avec un jeton généré pour chaque portée
  (`tests/security/api-tokens-coverage.test.ts`).
- **Révoquer** dans la même page arrête le jeton immédiatement. Désactiver le
  compte de son propriétaire aussi.
- Un administrateur voit et peut révoquer tous les jetons.

Toutes les routes sont décrites dans [API.md](API.md).

## 7. Référence des variables

Chaque secret accepte aussi la forme `NOM_FILE=/chemin`, pour un secret Docker
ou Kubernetes.

### Général

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `BLASON_AUTH_PROVIDERS` | vide (mode local) | `ldap`, `oidc` ou `ldap,oidc` |
| `BLASON_PUBLIC_URL` | `http://127.0.0.1:4327` | origine publique ; `https://` obligatoire hors bouclage |
| `BLASON_TRUST_PROXY` | `0` | `1` derrière un reverse proxy |
| `BLASON_SESSION_TTL_HOURS` | `12` | durée maximale d'une session |
| `BLASON_SESSION_IDLE_MINUTES` | `120` | déconnexion après inactivité |

### LDAP

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `BLASON_LDAP_URL` | — | `ldaps://…` ou `ldap://…` |
| `BLASON_LDAP_STARTTLS` | `0` | `1` : StartTLS sur `ldap://` |
| `BLASON_LDAP_CA_FILE` | — | CA du serveur LDAP (PEM) |
| `BLASON_LDAP_ALLOW_PLAINTEXT` | `0` | test uniquement |
| `BLASON_LDAP_BIND_DN` / `_BIND_PASSWORD` | — | compte de service (sans : recherche anonyme) |
| `BLASON_LDAP_USER_BASE_DN` | — | base de recherche des personnes |
| `BLASON_LDAP_USER_FILTER` | `(&(objectClass=inetOrgPerson)(uid={username}))` | doit contenir `{username}` |
| `BLASON_LDAP_GROUP_BASE_DN` | — | base de recherche des groupes |
| `BLASON_LDAP_ADMIN_GROUPS` / `_EDITOR_GROUPS` / `_VIEWER_GROUPS` | — | DN de groupes, séparés par `;` |
| `BLASON_LDAP_NAME_ATTRIBUTE` | `cn` | nom affiché |
| `BLASON_LDAP_EMAIL_ATTRIBUTE` | `mail` | e-mail |
| `BLASON_LDAP_TIMEOUT_MS` | `5000` | délai réseau |

### OIDC

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `BLASON_OIDC_ISSUER` | — | émetteur (Google : `https://accounts.google.com`) |
| `BLASON_OIDC_CLIENT_ID` / `_CLIENT_SECRET` | — | identifiants du client |
| `BLASON_OIDC_LABEL` | `Google` ou `SSO` | texte du bouton |
| `BLASON_OIDC_ADMIN_EMAILS` / `_EDITOR_EMAILS` / `_VIEWER_EMAILS` | — | adresses, séparées par des virgules |
| `BLASON_OIDC_ALLOWED_DOMAINS` | — | domaines admis avec le rôle par défaut |
| `BLASON_OIDC_DEFAULT_ROLE` | aucun | `viewer`, `editor` ou `admin` |

## 8. Sécurité : ce que fait BLASON

- **Sessions** :
  - cookie `__Host-blason_session` : `HttpOnly`, `Secure`,
    `SameSite=Lax` ;
  - identifiant aléatoire de 256 bits, stocké sous forme d'empreinte SHA-256 ;
  - expiration absolue et expiration par inactivité.
- **Protection CSRF** des écritures en session : origine vérifiée et en-tête
  `X-Blason-Request: 1` exigé.
- **Jetons** :
  - 256 bits d'aléa, empreinte seulement ;
  - expiration obligatoire, révocables ;
  - portée et rôle vérifiés à chaque appel.
- **Connexion LDAP** :
  - limitée à 10 échecs par 15 minutes, par adresse IP et par identifiant ;
  - mot de passe vide refusé : il équivaudrait à un *bind* anonyme ;
  - caractères spéciaux échappés dans les filtres (RFC 4515).
- **Identités séparées des données** : utilisateurs, sessions et jetons vivent
  dans `auth.sqlite` (droits 600), hors des sauvegardes métier. Restaurer une
  sauvegarde ne ressuscite donc ni un jeton révoqué ni une session fermée.
- **HSTS** dès que l'adresse publique est en HTTPS.

## 9. Dépannage

| Symptôme | Cause probable |
| --- | --- |
| Le conteneur s'arrête : `refusing to expose BLASON without authentication` | `BLASON_PUBLIC_URL` n'est pas en bouclage mais `BLASON_AUTH_PROVIDERS` est vide |
| `BLASON_LDAP_URL uses ldap:// without StartTLS` | passer en `ldaps://` ou ajouter `BLASON_LDAP_STARTTLS=1` |
| « L'annuaire est injoignable » (`503 directory_unavailable`) | réseau, certificat (CA manquante, expirée, nom différent) ou compte de service refusé ; voir `docker logs blason` |
| « Identifiant ou mot de passe incorrect » pour un compte valide | `USER_BASE_DN` ou `USER_FILTER` ne trouvent pas l'entrée ; tester avec `ldapsearch` (§ 3.1) |
| « Ce compte n'a pas de rôle » | la personne n'est dans aucun groupe configuré, ou son adresse Google n'est ni listée ni dans un domaine admis |
| Google : `redirect_uri_mismatch` | l'URI de redirection déclarée chez Google diffère de `BLASON_PUBLIC_URL/api/v1/auth/oidc/callback` |
| `403 host_not_allowed` derrière le proxy | le proxy ne transmet pas l'en-tête `Host` d'origine |
| `401 invalid_token` | jeton expiré, révoqué, mal copié, ou propriétaire désactivé |
| `403 insufficient_role` | le rôle (ou la portée du jeton) ne permet pas l'action |
