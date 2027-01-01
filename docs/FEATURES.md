# FriRSS — inventaire des fonctionnalités

**Ce fichier est la mémoire du projet.** Il recense tout ce que FriRSS sait
faire, où chaque chose vit dans le code, et les pièges qui ont déjà coûté du
temps. Il sert deux usages : éviter de casser ou de réinventer une
fonctionnalité existante, et servir de source à la documentation utilisateur.

**À mettre à jour dans le même commit que toute fonctionnalité ajoutée,
retirée ou modifiée.** `src/lib/featuresDoc.test.ts` échoue si une route
serveur, une variable d'environnement ou une famille de traductions n'est pas
mentionnée ici.

> **Ce que le test ne peut pas voir** : il attrape les **oublis d'ajout**, pas
> les descriptions devenues fausses. Une fonctionnalité dont le comportement
> change sans changer de route ni de clé i18n passera au travers. La prose reste
> sous responsabilité humaine.

---

## Architecture en bref

Frontend React 19 + Vite 6, servi par nginx. Backend Express + SQLite
(`better-sqlite3`), compilé par `tsc` vers `server-dist/`. Une seule image
Docker embarque les deux. Tous les appels à FreshRSS passent par le proxy
backend `/api/proxy` — même origine, donc pas de CORS. Le jeton greader est
obtenu à l'ajout du serveur et à chaque changement de son mot de passe API
(`ClientLogin` depuis le navigateur, `src/api/auth.ts`) ; une fois
enregistré, il ne revient plus jamais du serveur au navigateur.

FriRSS ne stocke aucun article : la source de vérité reste FreshRSS, interrogée
via son **API Google Reader**. La base SQLite ne contient que des comptes, des
connexions serveur et des préférences (~68 Ko).

---

## Authentification et comptes

### Comptes FriRSS
Comptes locaux avec mot de passe, session par JWT conservé en `localStorage`
(décision documentée dans `SECURITY.md`). Le premier compte créé devient
administrateur. **Une déconnexion n'efface que la session de son onglet**
(1.8.0, `authStore.multitab.test.ts`, et les réglages en attente dans
`prefsSync.stopSync`) : un onglet resté sur un ancien compte, déconnecté par un
401, effaçait le jeton, le serveur actif et les réglages en attente du compte
qu'un autre onglet avait ouvert depuis.

- **Où** : `server/routes/auth.ts`, `src/components/Login/Login.tsx`, `src/stores/authStore.ts`
- **La déconnexion arrête la préchauffe des flux** (1.12.0,
  `feedStore.logoutPrefetch.test.ts`) : le balayage qui lit d'avance la première
  page des flux non lus (`warmFeedLists`, 3 s au moins après l'ouverture) continuait
  après « Se déconnecter » ; sans serveur ni session, ses lectures partaient
  telles quelles vers l'origine et revenaient en 404. Même arrêt qu'à une
  bascule de serveur (`warmListsToken`). Le retour sur l'onglet aussi
  (`silentRefresh`), et « tirer pour recharger » sur une vue triée par date de
  publication ou sur un tirage (`ArticleList.pull.test.tsx`) : quand leur
  relevé des compteurs découvre la session fermée (401, déconnexion), la liste
  n'est pas relue ; elle partait vers l'origine (404).
- **Session fermée par le serveur : l'écran le dit** (1.9.0,
  `Login.sessionEnded.test.tsx`) : quand un 401 de notre middleware ferme la
  session (`endsCurrentSession`, intercepteurs de `src/api/client.ts` et
  `src/api/backend.ts`), la déconnexion porte la raison `'session_ended'`,
  le store lève `sessionEnded`, et l'écran de connexion affiche
  `login.sessionEnded` (« Votre session a été fermée par le serveur ») dans
  la zone d'erreur. Sans deviner la cause (expirée, révoquée, mot de passe
  changé ailleurs). Une déconnexion voulue ne dit rien ; la connexion
  suivante efface le drapeau. Avant, on revenait à l'écran sans un mot.
  En mode « SSO seul » (formulaire local masqué), cette zone d'erreur
  s'affiche au-dessus du bouton SSO, pour ce message comme pour l'échec d'un
  retour SSO (`Login.ssoOnly.test.tsx`) ; avant, elle restait muette.
- **Compte désactivé : l'écran le dit** (1.12.0, `loginErrors.test.ts`) : le
  403 « Account disabled » de `POST /api/auth/login`, qui n'arrive qu'après le
  bon mot de passe (voir ci-dessous), affiche `login.errorDisabled` (« Ce
  compte est désactivé. Contactez l'administrateur. », dix langues) au lieu de
  « Identifiants incorrects ». Un 401, ou un 403 sans ce texte, garde
  « Identifiants incorrects » : le message ne révèle donc rien de plus.
- **Connexion sans fuite de noms** (1.8.0) : un nom inconnu coûte le même
  bcrypt qu'un nom connu (`DUMMY_HASH`), et « Account disabled » (403) n'est
  répondu qu'après le BON mot de passe. Avant, la réponse et son délai (~250 ms
  de moins) disaient à n'importe qui quels noms existent et lesquels sont
  désactivés. Un compte local **sans hachage** passe aussi par le factice
  (même délai) mais n'est jamais valide : le mot de passe du factice est
  écrit en clair dans ce dépôt public, et il ouvrait la session.
- **Valeurs du client en temps linéaire** (1.8.0, `server/validate.ts`,
  `server/test/inputBounds.test.ts`) : `isValidEmail` (254 caractères au
  plus, domaine découpé par ses points sans chevauchement) et
  `stripTrailingSlashes` (une boucle) remplacent `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`
  et `/\/+$/`, quadratiques : un `@` suivi de 300 000 points gelait
  l'instance 72 s pour UNE inscription, sans compte ; une rafale de barres
  dans l'URL d'un serveur gelait à l'enregistrement puis à chaque requête
  proxifiée. L'URL d'un serveur doit en outre être en http(s) et tenir en
  2 048 caractères (`normalizeServerUrl`, 400 sinon). **Ne pas réintroduire
  de quantificateur suivi d'une ancre de fin sur une valeur venue du client.**
- **Types vérifiés avant usage** (1.9.0, `server/test/requestShapes.test.ts`) :
  connexion et changement de mot de passe exigent des chaînes. Un objet ou un
  tableau levait dans SQLite ou bcrypt : un 500 et une ligne « Internal server
  error » au journal pour une faute du client ; c'est un 400. Un corps absent
  ou qui n'est pas du JSON vaut un corps vide (1.12.1, `missingBody.test.ts`) :
  l'inscription et les routes de compte de l'admin répondaient 500, en HTML pour
  ces dernières. Deux créations du même nom à la fois par l'admin : un compte,
  et 409 « nom pris » pour l'autre.
- **Changer un mot de passe chasse aussi qui se connecte à cet instant**
  (1.12.1, `server/test/passwordRace.test.ts`) : vérifier ou hacher un mot de
  passe prend ~0,2 s, pendant lesquelles d'autres requêtes passent. Une
  connexion commencée avec l'ancien mot de passe ouvrait sa session APRÈS que
  le changement avait fermé les autres : qui se reconnectait en boucle restait
  connecté 30 jours. `createSession` écrit la session en une seule instruction
  SQL, à condition que le compte existe, soit actif et porte encore le hachage
  vérifié (401 sinon, 403 si le compte vient d'être désactivé) ; une relecture
  avant l'écriture laisserait un trou, le script de réinitialisation étant un
  autre processus. Même règle partout où une attente précède une écriture :
  le changement de mot de passe n'écrit que par-dessus celui qu'il a vérifié
  et depuis une session encore ouverte (l'intrus posait sinon le sien
  par-dessus celui de l'admin) ; un admin écarté pendant sa requête ne crée
  plus de compte et ne remplace plus de mot de passe (`isAdminSession`, 403), et
  une restauration revérifie l'admin une fois le corps reçu : un envoi gardé
  en suspens remplaçait toute l'instance. Le script change le mot de passe et
  ferme les sessions ensemble, ou rien.
- **Limites « par adresse » regroupées par /56 en IPv6** (1.8.0,
  `rateLimitIpKey`) : connexion, inscription et sauvegardes. Depuis que nginx
  transmet l'adresse réelle, un client IPv6 changeait d'adresse dans sa /64 à
  chaque essai et recevait un seau neuf : force brute illimitée, et un bcrypt
  par essai sur le thread principal (`server/test/rateLimitIpv6.test.ts`).
- **Inscriptions réussies bornées** (1.8.0, `registerLimiter`,
  `server/test/registerLimits.test.ts`) : 5 comptes par heure et par adresse
  (/56 en IPv6). `authLimiter` ne compte que les échecs : une fois les
  inscriptions ouvertes, une seule adresse créait autant de comptes qu'elle
  voulait. Les refus (nom pris, champ invalide) ne comptent pas. Placé AVANT
  `authLimiter` : ses 429 entameraient sinon la limite de connexion de
  l'adresse. Son 429 porte `code: 'too_many_accounts'`, affiché
  `login.errorTooManyAccounts` (« réessayez dans une heure ») : « quelques
  minutes » faisait réessayer pour le même refus. Derrière un proxy dont les
  clients partagent une adresse (voir *Atteindre FriRSS par le reverse proxy*),
  ils partagent aussi ce plafond.
- **Longueurs d'un compte** (1.8.0, `accountFieldError`, `server/validate.ts`) :
  nom ≤ 64 caractères, nom affiché ≤ 128, mot de passe ≤ 1 024, et des chaînes
  (`['a','b','c']` passait le contrôle de longueur minimale). Inscription,
  création et modification par l'admin, changement et réinitialisation du mot
  de passe, 400 sinon. L'adresse l'était déjà (254, `isValidEmail`). Les noms
  provisionnés par le SSO ne passent pas par là : ils viennent du fournisseur.
- **Rôle d'un compte** : `admin` ou `user`, chaîne vide comprise — `""`
  passait les gardes `role && …` et `COALESCE` l'écrivait, ce qui laissait
  une instance sans administrateur.
- **Premier compte = un seul admin** (1.8.0) : le compte de comptes est relu
  APRÈS le hachage, sans `await` jusqu'à l'insertion. Deux inscriptions
  simultanées sur une base vide devenaient toutes deux admin
  (`server/test/registerRace.test.ts`).
- **Réglages** : inscriptions ouvertes/fermées (Préférences → Administration)
- **Fermée par défaut** : depuis la 1.4.4, une instance neuve refuse les
  inscriptions. Le **premier** compte reste toujours autorisé (`count === 0` est
  exempté), sans quoi une instance neuve serait inaccessible à son propre
  installateur ; les suivants demandent un geste explicite de l'administrateur.
  Le défaut précédent (`true`) laissait n'importe qui créer un compte sur une
  instance neuve exposée publiquement — et un compte est ce qui donne accès au
  proxy sortant.
- **Piège** : `INSERT OR IGNORE` sur `settings` — changer ce défaut ne touche que
  les bases **neuves**. Une instance existante garde la valeur enregistrée, ce
  qui est le comportement voulu : personne ne se fait fermer la porte par une
  mise à jour.
- **Piège — un 401 ne dit pas de quelle couche il vient.** Le compte FriRSS et
  le serveur FreshRSS rattaché sont deux authentifications indépendantes, et le
  proxy relaie le statut amont tel quel. Les intercepteurs de **deux** clients,
  `src/api/client.ts` (FreshRSS via le proxy) et `src/api/backend.ts` (API
  FriRSS), ne déconnectent donc que sur les 401 de **notre** middleware,
  reconnus par `isBackendAuthFailure` (`src/lib/loginErrors.ts`) — voir
  « Serveurs FreshRSS ». `backend.ts` déconnectait avant sur tout 401 : un mauvais
  mot de passe actuel au changement de mot de passe (« Current password is
  incorrect ») éjectait l'utilisateur. La déconnexion volontaire après une
  restauration (`BackupBlock.tsx`) reste, elle, explicite.
- **Changer son mot de passe** (1.8.0) : Préférences › Compte, sous-partie
  « Mot de passe » (`AccountSection.tsx`), **comptes locaux seulement** — un compte
  SSO le change chez son fournisseur. Mot de passe actuel, nouveau,
  confirmation ; le minimum (6) et l'égalité des deux saisies sont vérifiés
  avant l'appel, et chaque refus a son message (`preferences.account.*` :
  actuel faux = 401 qui ne déconnecte pas, trop d'essais = 429). Le serveur
  ferme les **autres** sessions du compte, ce que l'aide annonce. **Piège** :
  les réponses de connexion et d'inscription locales n'envoyaient pas
  `auth_provider` (seul `/me`, lu au retour SSO, l'incluait) ; elles
  l'envoient depuis la 1.8.0, et un champ **absent** est lu comme local —
  une session ouverte avant ne l'a pas, et ne doit pas perdre la section. La route
  existait sans écran depuis 0d3d327 (août 2026, wrapper client retiré) :
  seul un administrateur pouvait réinitialiser un mot de passe. Elle a sa
  propre limite, **par compte** (`passwordLimiter`, 10 échecs / 15 min,
  après `requireAuth`) : un mot de passe actuel se devine depuis une session
  restée ouverte. La réussite s'annonce dans une région `role="status"`
  montée en permanence (vide, `sr-only`, au repos) et s'efface dès qu'on
  retape ; un champ `autocomplete="username"` caché porte le nom du compte,
  pour que les gestionnaires de mots de passe sachent à quel compte rattacher
  le nouveau. Tests : `AccountTab.password.test.tsx`, bloc
  `change-password` de `server/test/api.test.ts` (sa limite est propre au
  compte, elle n'entame pas celle de la connexion).

### SSO / OIDC
Connexion par fournisseur OIDC en complément des comptes locaux, ou mise en
avant seule (mode « SSO uniquement ») : le formulaire local est alors
**masqué, pas refusé** — la connexion par mot de passe reste possible côté
serveur, volontairement, comme filet si le fournisseur tombe (`SECURITY.md`
le dit aussi).

- **Où** : `server/oidc.ts`, `server/routes/auth.ts` (`/oidc/*`), `src/lib/shouldHideLocalLogin.ts`
- **Le fournisseur décide de qui entre** : une première connexion SSO crée un
  compte pour toute identité qu'il laisse passer, **quel que soit le réglage
  des inscriptions** (qui ne gouverne que le formulaire local). Écrit dans
  `SECURITY.md` en 1.8.0 : restreindre l'application FriRSS dans le
  fournisseur (Authentik : groupe ou politique).
- **Retour du fournisseur borné** (1.8.0, `server/test/oidcCallback.test.ts`) :
  `GET /api/auth/oidc/callback` est anonyme. Sans borne, un seul `state` et un
  cookie fourni par l'appelant faisaient envoyer autant de `POST /token` qu'on
  voulait, `client_secret` compris : FriRSS relayait vers le fournisseur depuis
  sa propre adresse, et une protection qui bannit l'émetteur des échecs coupait
  le SSO de toute l'instance. Deux bornes : 30 retours par adresse (/56 en
  IPv6) et par 15 minutes (`oidcCallbackLimiter`, qui compte TOUT : ses issues
  sont des redirections, `authLimiter` n'y verrait rien), et un `state` à usage
  unique (son `jti`, gardé en mémoire jusqu'à son expiration, comme les tickets
  de liaison). Le `state` est consommé juste avant l'échange du code : un
  rappel sans `verifier` ne coûte rien au fournisseur et ne l'use pas. Un
  `state` de plus de 4 096 caractères ou trop imbriqué est refusé sans être
  analysé (1.12.0) : la vérification d'un jeton lit son JSON avant sa
  signature. `requireAuth` cherche de même la session avant de lire le jeton
  (`tokenLookup.test.ts`). Au-delà
  de la limite : redirection vers `#oidc_error=too_many`, pas un 429 (le
  navigateur aurait affiché du JSON) ; le client le dit `login.errorTooMany`
  (`oidcErrorKey`, et dans le message de liaison depuis le compte). ⚠️ Limite
  connue : le seau compte tout, même un appel vide. À adresse partagée, un
  anonyme peut donc l'épuiser et bloquer les vrais retours, comme pour la
  limite de connexion par adresse ; sans repli en mode SSO seul, hors `?local=1`. Un `state` émis avant la mise à jour n'a
  pas de `jti` et répond `invalid_state`.
- **Un lien `#oidc_token=…` fabriqué ne touche plus à la session** (1.12.0,
  `oidcFragment.test.ts`, `oidcReturn.test.ts`, `oidcLink.test.ts`) : la page
  adoptait tout jeton lu dans l'adresse. Un lien au jeton inventé fermait la
  session de qui l'ouvrait ; un lien au jeton de son auteur la remplaçait par
  la sienne, et le serveur FreshRSS ajouté ensuite allait sur son compte. Le
  retour SSO laisse maintenant avec le jeton un cookie de 5 minutes, nommé
  d'après la fin de ce jeton (`oidc_return_…`, un par retour : deux onglets ne
  se gênent pas), que la page lit puis efface. Pas de marque posée au départ
  par notre bouton : une tuile du fournisseur mène droit à
  `/api/auth/oidc/login`. Cookie introuvable : la page demande au serveur
  (`POST /api/auth/oidc/return`), qui le voit même quand un reverse proxy
  ajoute `HttpOnly` à tous les cookies ; un 404 (serveur d'avant la 1.12.0,
  page plus récente gardée par le service worker) laisse entrer comme avant.
  Refusé : le jeton quitte l'adresse, la session ouverte reste, sans message ;
  sans session, l'écran de connexion dit que le SSO a échoué. Pendant la
  question, une autre connexion ou une déconnexion voulue l'emporte ; une
  session morte que le serveur ferme alors (401) n'empêche pas le retour
  d'aboutir. `App.oidcReturn.test.tsx` monte l'application entière. Limite connue :
  un site voisin du même domaine peut déposer un cookie, comme pour ceux de
  l'aller.
- **Rattacher un compte existant : depuis le compte seulement** (1.8.0,
  décision du propriétaire). Préférences › Compte, « Lier à
  {fournisseur} » (comptes locaux, SSO actif, pas encore liés) :
  `POST /api/auth/oidc/link` (authentifié, **mot de passe actuel exigé**,
  même plafond par compte que le changement de mot de passe) rend l'URL du
  fournisseur, dont l'état signé porte `link: <id>`. **Le retour ne rattache
  rien** : il remet un ticket signé de 5 min (`#oidc_link_ticket=…`, `uid` +
  `sub` + `jti`), à usage unique (`usedLinkTickets`, en mémoire : un
  redémarrage l'oublie, l'échéance de 5 min reste), que le client valide par `POST /api/auth/oidc/link/complete` depuis
  une session du compte qui a lancé la liaison (403 `link_mismatch` sinon, 409
  `already_linked` si l'identité est liée ailleurs). Aucune session n'est
  ouverte. Pourquoi les deux (seconde relecture 1.8.0) : sans mot de passe,
  une session volée rattachait l'identité de l'attaquant, qui survivait au
  changement de mot de passe ; et le retour n'est lié au navigateur que par
  des cookies, qu'un site voisin du même domaine peut déposer — l'attaquant
  lançait SA liaison, la victime revenait du fournisseur dans ce navigateur, et
  son identité allait sur le compte de l'attaquant. **Délier** : le titulaire
  (« Délier », `DELETE /api/auth/oidc/link`) ou l'admin (🔗,
  `DELETE /api/admin/users/:id/sso`, après confirmation), comptes locaux
  seulement — un compte qui n'a que le SSO se fermerait. **Délier ferme les
  sessions** : toutes les autres du titulaire, toutes celles du compte pour
  l'admin (sauf la sienne). Rien ne dit quelle session vient du SSO, et une
  identité rattachée à tort (par l'e-mail, avant 1.8.0) gardait sinon la
  sienne jusqu'à 30 jours (`oidcLink.test.ts`). La liste de
  l'administration montre « Local + SSO » (`sso_linked`). Un compte lié garde
  son mot de passe et `auth_provider = 'local'`. `sso_linked` (connexion,
  `/me`) dit s'il l'est. Le bloc SSO de la section Compte est séparé du
  changement de mot de passe par un filet et son propre intitulé : à 320 px,
  son aide se lisait comme la suite du mot de passe. **Retiré** : le rattachement d'office, à la première
  connexion SSO, au compte local qui portait la même adresse e-mail — sans
  exiger qu'elle soit vérifiée (Authentik envoie `email_verified=false` par
  défaut) : qui inscrivait l'adresse de l'admin dans son profil chez le
  fournisseur recevait une session admin. Une telle connexion répond
  désormais `#oidc_error=link_required` (« connectez-vous avec le mot de
  passe, puis liez »), sans créer de doublon ; en mode « SSO uniquement », le
  formulaire local apparaît alors (`shouldHideLocalLogin`, `linkRequired`).
  **Limite connue, assumée** : avec les inscriptions ouvertes, un compte local
  créé avec l'adresse de quelqu'un qui viendra plus tard par SSO bloque sa
  première connexion (`link_required`) ; l'admin débloque. Tests :
  `server/test/oidcLink.test.ts` (fournisseur simulé), `AccountTab.password.test.tsx`,
  `AdminTab.confirm.test.tsx`, `oidcFragment.test.ts`.
- **`redirect_uri` sans `X-Forwarded-Host`** (1.8.0) : sans `FRIRSS_BASE_URL`,
  l'hôte vient de `Host` seul, que nginx transmet avec son port
  (`$http_host` : `$host` perdait le port, et le SSO cassait derrière un proxy
  sur un port non standard). `Host` vient lui aussi du client : seule l'URI
  enregistrée chez le fournisseur protège ; derrière un reverse proxy,
  `FRIRSS_BASE_URL` fixe l'adresse. `X-Forwarded-Host` n'est plus lu : il
  n'était qu'une seconde façon de dicter le `redirect_uri` signé. Le schéma vient de
  `X-Forwarded-Proto`, que nginx relaie désormais depuis le proxy amont (voir
  « nginx »). Le journal du retour SSO n'écrit plus l'adresse e-mail, seulement
  si elle existe.
- **Spec** : `docs/superpowers/specs/2026-08-15-sso-only-mode-design.md`
- **Piège** : une URL « break-glass » permet de revenir au formulaire local si le
  SSO tombe. Sans elle, un OIDC cassé enferme dehors l'administrateur.
- **Retour SSO par-dessus la session d'un autre compte** (1.12.0,
  `setBackendAuth`, `accountLeft` dans `authStore.ts`) : le serveur actif de ce
  compte est oublié, dans l'app et dans le navigateur. Le nouveau compte arrive
  sur son propre serveur (celui par défaut), ou sur l'écran d'ajout s'il n'en a
  pas, comme après une déconnexion. Avant, il gardait le serveur de l'autre :
  « impossible de charger les articles » jusqu'à ce qu'on clique sur le sien. Le
  même compte qui revient garde le serveur ouvert. Les listes et la file hors
  ligne de l'autre compte restent rangées sous sa portée, ni montrées ni
  envoyées.
- **Retour SSO tolérant aux pannes réseau** (`src/lib/oidcReturn.ts`,
  `completeOidcReturn`, appelé par `App.tsx`) : après la redirection, le jeton
  est posé puis `getMe()` lit l'utilisateur. Une erreur réseau ou un 5xx est
  réessayé quatre fois (attentes de 1, 2, 4 puis 8 s) au lieu de renvoyer
  aussitôt à l'écran de connexion ; notre 401 de session invalide, ou tout autre
  4xx (jeton inutilisable), déconnecte tout de suite. Après le dernier échec,
  l'écran de connexion affiche `login.errorUnavailable` (via la prop `oidcError`
  de `Login`, valeur `unavailable`) ; toute autre valeur garde `login.errorSso`.
  Chaque lecture y a son propre délai, court : **15 s**
  (`OIDC_GETME_TIMEOUT_MS`), pas les 75 s par défaut — avec un serveur muet,
  l'échec final tombait au bout de ≈ 6,5 min et déconnectait une session que
  l'utilisateur avait pu poursuivre ; pire cas désormais 90 s. `/api/auth/me`
  ne fait aucun appel amont, la règle « le serveur répond avant le client »
  tient. **Garde de session** : avant `setAuth`, `logout` ou l'annonce
  d'échec, le jeton du store doit être encore celui qu'on termine
  (`currentToken`) ; sinon (déconnexion ou autre connexion pendant les
  réessais) la boucle s'arrête sans rien toucher — elle ressuscitait la
  session fermée, ou déconnectait celle d'un autre. La garde ne suffisait pas
  seule : le 401 d'un `getMe` parti avec l'ancien jeton passait d'abord par
  l'intercepteur, qui fermait la session ouverte entre-temps. Depuis la 1.8.0,
  les deux intercepteurs ne déconnectent que si le jeton envoyé est encore
  celui du store (`endsCurrentSession`, `src/lib/loginErrors.ts`).
- **Piège** (1.6.1, issue #23) : le callback lit les cookies de l'hôte avec un
  parseur maison (`server/cookies.ts`, `parseCookieHeader()`), et cet hôte
  porte aussi les cookies des **autres** services posés sur le même domaine
  (Authelia derrière SWAG, par exemple). Une seule valeur avec une séquence
  `%` invalide faisait lever `URIError: URI malformed` à `decodeURIComponent`
  et échouer TOUT le callback. Une valeur indécodable est maintenant gardée
  brute : elle n'est jamais la nôtre (`oidc_verifier` et `oidc_nonce` sont
  encodés par Express). Test : `server/cookies.test.ts`.
- **L'hôte de l'émetteur est de confiance pour la garde anti-SSRF** (1.6.1).
  Tout appel sortant du flux passe par `oidcFetch()` (`server/oidc.ts`) =
  `fetchUpstream` avec `trustedHosts: [hôte de l'émetteur]` : découverte,
  échange du code et `userinfo` — ces deux derniers étaient des `fetch` nus,
  hors garde, pour des URL dictées par le document de découverte. La confiance
  s'arrête à l'hôte nommé : un saut de redirection vers un autre hôte privé
  reste refusé. **Piège corrigé** : en split-DNS, le nom public du fournisseur
  se résout en IP privée (le reverse proxy) depuis le conteneur, et la garde
  de la 1.4.4 refusait la découverte — `login_failed` sans explication, sept
  semaines en prod sans que personne ne le voie, le JWT courant n'expirant
  pas. Le contournement d'alors (`PROXY_INTERNAL_HOSTS`) reste valable mais
  n'est plus nécessaire. Décision et coût écrits dans `SECURITY.md`. Tests :
  `server/oidc.test.ts`, `server/routes/proxy.test.ts` (`trustedHosts`),
  `server/test/api.test.ts` (découverte).

### Écran de connexion
Trois étapes : compte FriRSS, puis serveur FreshRSS, puis identifiants FreshRSS.
Animation de connexion configurable (aucune / portail / scanline).

- **Où** : `src/components/Login/` (`Login.tsx`, `LoginTransition.tsx`, `MatrixRain.tsx`)
- **Champ actif** (1.12.1) : l'anneau commun de l'application, plus le cadre
  bleu de Tailwind. L'écran étant sombre dans tous les thèmes, `.login-screen`
  prend l'accent de la barre latérale (`--sidebar-badge-text`), pour les champs
  comme pour les boutons et les liens. Les formulaires de serveur des
  Préférences ont perdu le même cadre bleu, le champ « Nouvelle catégorie » de
  la barre latérale a gagné l'anneau, et l'aide clavier n'a plus de cadre : seul
  son conteneur reçoit le focus. Garde-fou sur tout `src` :
  `loginFocus.test.ts`.
- **Couleur d'erreur fixe** (1.8.0) : `.login-error` (#f87171), pas
  `--danger`. La carte est sombre quel que soit le thème, et le rouge foncé
  des thèmes clairs (Papier, Riso, Contraste) y tombait à 2,7:1
  (`loginErrorContrast.test.ts` exige 4,5:1).
- **Voir le mot de passe** (1.4.5) : la bascule vit dans le composant partagé
  `InputField`, donc les quatre champs de mot de passe de l'écran l'ont d'un
  coup. `aria-pressed` porte l'état.
- **Ce que le trousseau comprend** (1.11.2, campagne m10) : à l'inscription,
  le mot de passe et sa confirmation sont `autocomplete="new-password"` (le
  trousseau propose d'en créer un fort) ; à la connexion,
  `current-password`. Le mot de passe d'API de FreshRSS reste
  `current-password` : il existe déjà, dans FreshRSS.
- **Stockage du navigateur plein à la connexion** (1.11.2, campagne m2) : on
  entre quand même, et un message (`login.notRemembered`) dit qu'un
  rechargement déconnectera ; avant, la déconnexion au rechargement était
  muette. `setBackendAuth` rend faux quand le jeton n'a pas pu être gardé.
  Test : `Login.fields.test.tsx`.
- **Copie** (1.4.5) : en mode connexion, le sous-titre disait « Connexion »
  entre « Bienvenue sur FriRSS » et le bouton « Se connecter » — trois fois la
  même chose, dont deux inutiles. Il dit maintenant ce que l'application EST
  (`login.tagline`). En inscription et en restauration le sous-titre portait
  une vraie information : il la garde. `login.loginTitle` est devenue morte et
  a été retirée des 9 locales — `i18nCoverage.test.ts` l'a signalée.
- **Pas fait** : la composition en deux colonnes sur grand écran, proposée par
  la revue d'interface. La branche de restauration est imbriquée dans le même
  bloc d'en-tête que le titre, donc la refonte les emporterait ensemble ; à
  reprendre avec cette contrainte en tête.

---
- **« Mot de passe oublié ? »** : aide repliée sous « Se connecter ». Il n'y a
  pas d'e-mail de réinitialisation : un administrateur pose un nouveau mot de
  passe (Préférences → Administration) ; s'ils sont tous enfermés dehors, un
  lien mène au script de secours (`docs/INSTALL.md`, « Locked out of every admin
  account »). Le même texte pour tous, sans rien demander au serveur : il ne dit
  pas si un compte existe. Absente à l'inscription et en SSO seul.

## Serveurs FreshRSS

Plusieurs connexions FreshRSS par utilisateur, avec un serveur par défaut et un
basculement rapide. Le jeton greader est **chiffré en base** (AES-256-GCM) et
injecté côté serveur par le proxy ; une fois le serveur ajouté, il ne revient
plus jamais au navigateur (seule sa présence est exposée, `has_token`).

- **Un serveur n'est enregistré qu'une fois** (1.9.0, `serverIdentity`,
  `server/routes/servers.ts`) : le doublon (409) se juge sur l'origine
  analysée — schéma, hôte en minuscules, port par défaut omis — et le chemin
  sans barre finale, pour le même utilisateur FreshRSS ; à l'ajout comme à la
  modification d'adresse. La chaîne brute laissait passer `:443`, `:80` ou
  une majuscule : deux portées hors ligne et deux files pour un seul
  FreshRSS. L'adresse enregistrée reste celle qui a été saisie. Une
  modification qui garde l'identité (nom, nouveaux identifiants) n'est pas
  contrôlée : des jumeaux ajoutés avant 1.9.0 restent modifiables, sinon on
  ne pouvait plus leur donner un nouveau mot de passe d'API.

- **L'adresse se tape sans « https:// »** (`src/lib/serverAddress.ts`, écran de
  connexion et « Ajouter un serveur ») : espaces retirés et schéma ajouté en
  quittant le champ et à l'envoi, à l'écran, donc corrigeable. `https` pour tout
  ce qui passe par Internet ; `http` sur le réseau local (`localhost`, nom sans
  point, `.local`, `.lan`, `.internal`, `.home.arpa`, IP privée), où presque
  aucun serveur n'a de certificat. Un schéma tapé n'est jamais changé. Le champ
  n'est plus `type="url"` : le navigateur refusait l'envoi avant la correction.
  Sous le mot de passe d'API, une ligne rappelle d'activer l'accès par API dans
  FreshRSS (`login.apiAccessHint`).

- **Changer le mot de passe API d'un serveur existant** (1.8.0,
  `ServerCredentialsForm`, `servers.changeCredentials`) : dans la ligne dépliée
  du serveur, à côté de Renommer (l'un ou l'autre ouvert, pour que le focus
  ait toujours son bouton où revenir). Utilisateur affiché **en lecture
  seule**, mot de passe API, l'aide habituelle ; FreshRSS éprouve d'abord les
  identifiants (ClientLogin, erreurs de `serverConnectErrorKey`), puis
  `PUT /api/servers/:id` reçoit le seul `freshrssToken`. Deux étapes, deux
  messages : un échec de cet enregistrement dit `servers.errorGeneric`, pas
  « échec de connexion à FreshRSS », qui vient d'accepter. Échap ne ferme rien
  pendant l'envoi : envoyé par le bouton, qui se désactive, le focus passe au
  formulaire, sinon il tombait sur `<body>` et l'Échap des Préférences fermait
  tout ; après un refus il revient au mot de passe. ⚠️ L'utilisateur ne
  change pas : un autre utilisateur sur le même serveur garderait la même
  portée hors ligne, et la file, les listes du premier seraient servies au
  second — un autre utilisateur est un autre serveur à ajouter, qui a sa propre
  portée et, avec Redis, ses propres clés de cache (la clé porte l'id du
  serveur, voir « Cache Redis » ; avant 1.9.0, deux serveurs à la même
  adresse partageaient leurs listes en cache). Le serveur
  **garde son identifiant**, donc sa portée hors ligne : jusque-là, le seul
  moyen était de le supprimer puis de le rajouter, et les actions en attente
  ne repartaient plus. Serveur actif : un rejeu encore en vol sous l'ancien
  jeton est attendu (il reposerait le refus), puis `replayRefusedByServer`
  tombe et la file repart ; le jeton d'écriture, tenu par le serveur, suit
  seul les nouveaux identifiants. **La vue se recharge seule** (1.12.0,
  `reloadAfterRepair`) : après un refus, la liste, les flux, les compteurs et
  les étiquettes reviennent sans « Réessayer ». La file d'attente part d'abord,
  4 s au plus (`QUEUE_WAIT_MS`) : lus avant elle, les compteurs remontaient puis
  redescendaient. Plus lente, ou sans réponse, elle ne retient pas la vue, et
  les compteurs se relisent quand elle a fini. Une liste lue normalement ne
  bouge pas, et réparer un autre serveur que l'actif ne recharge rien. Région de statut
  montée en permanence ; Échap ferme ; le focus revient au bouton. Le bandeau
  de refus (`connection.refusedByServer`) y renvoie avec les vrais libellés
  de chaque langue (`OfflineBanner.test.tsx` le vérifie). ⚠️ Limite : une
  connexion héritée (`synthetic`, sans enregistrement en base) ne se déplie
  pas et n'a donc pas ce bouton.
- **Où** : `server/routes/servers.ts`, `server/crypto.ts`,
  `src/components/Preferences/servers/` (gestion complète),
  `src/components/ServerSwitcher/` (sélecteur), `src/lib/serverList.ts`
  (logique partagée).
- **Champs bornés** (1.8.0, `serverFieldError`, `serverBounds.test.ts`) : nom et
  identifiant FreshRSS de 200 caractères au plus, jetons de 1 024, chaînes
  seulement, 50 serveurs par compte (400 sinon) — cinq serveurs nommés de 4 Mo
  passaient. Une adresse qui porte des identifiants (`https://nom:mdp@hôte`)
  est refusée aussi (1.12.0) : `fetch` ne sait pas l'appeler, et son message
  d'erreur, que l'état de la relève rend au navigateur, citait l'adresse
  entière, jeton maître compris. `sanitizeError` masque en plus le jeton sous
  sa forme encodée (`+` → `%2B`). **La relève compte dans le seau par minute** du proxy
  (`FRIRSS_PROXY_RATE_LIMIT`) : elle y échappait, test du jeton maître compris.
  Le test du jeton maître (`RefreshTokenField`) ne dit « refusé »
  (`testFail`) que sur un 401, un 403, ou sa forme réelle : un mauvais jeton ne
  reçoit pas un 403 de FreshRSS mais un **302** (`Minz_Error::error`) vers
  `?c=error&code=403` depuis la 1.30.2, vers `?c=error` sans code avant (il reste
  en session), ou vers `?c=auth`. `isRefusalRedirect`
  (`server/routes/servers.ts`) relit ces formes comme un 403, et laisse un autre
  code ou une autre page en 302 non concluant. ⚠️ Mesuré sur un vrai FreshRSS :
  les tests moquaient un `answered 403` qui n'arrive jamais, et « Tester » ne
  disait plus « refusé » à personne. Un 429 affiche
  `preferences.refresh.testRateLimited`, une absence de tâche, de réponse ou
  une autre erreur `testInconclusive`, un enregistrement raté
  `servers.errorGeneric` : tous disaient « Le jeton a été refusé » d'un jeton
  peut-être bon.
- **Changer l'adresse ou le compte d'un serveur exige un nouveau jeton**
  (1.8.0) : `PUT /api/servers/:id` refuse (400) une autre ORIGINE (schéma,
  hôte, port) ou un autre `freshrssUser` sans `freshrssToken` dans la même
  requête, et oublie alors le jeton maître sauf s'il est fourni aussi. Avant,
  les deux jetons suivaient la nouvelle URL : le proxy y attachait le jeton
  greader, la relève le jeton maître en clair dans l'URL — une session FriRSS
  suffisait à les convertir en identifiants FreshRSS durables. Un changement de
  chemin sur la même origine garde les jetons — **limite connue, assumée**
  (2026-10-29) : le jeton peut alors suivre un autre chemin du même hôte, qui
  le recevait déjà. Le client n'envoie jamais d'URL par cette route
  (renommage, jeton maître, et jeton greader neuf par « Changer le mot de
  passe API », sans changer d'utilisateur).
- **Portée du jeton — piège** : le proxy n'attache le jeton greader qu'aux
  cibles dont l'**origine analysée** vaut celle du serveur, le chemin étant
  comparé avec une frontière explicite (`targetBelongsToServer`,
  `server/routes/proxy.ts`). Une comparaison par préfixe de chaîne — ce
  qu'elle était jusqu'à la 1.4.4 — acceptait `https://serveur.tld.tiers.tld/`
  et `https://serveur.tld@tiers.tld/`, deux hôtes étrangers. Ce n'est pas
  théorique : les URL d'images d'articles et de favicons viennent du **contenu
  des flux**, et `src/api/client.ts` attache `X-Server-Id` à toutes ses
  requêtes sans distinction — celui qui publie un flux choisit donc la cible.

- **Échec du rattachement — ce que l'écran a le droit de dire** :
  `serverConnectErrorKey()` (`src/lib/loginErrors.ts`) ne nomme que les causes
  réellement vérifiées, et rien d'autre :
  - **403 + `Target host not allowed`** → notre garde anti-SSRF a refusé une
    cible privée ; le message renvoie à `PROXY_INTERNAL_HOSTS`.
  - **401 qui n'est pas l'un des nôtres** → FreshRSS a refusé les identifiants ;
    le message rappelle que le mot de passe d'**API** se définit à part de celui
    du compte. `greader.php` répond le même 401 `Unauthorized!` pour un mot de
    passe faux **et** pour un mot de passe d'API jamais défini : le message
    couvre donc les deux.
  - Tout le reste — hôte injoignable, coupure réseau, et le 400 d'un nom
    d'utilisateur inconnu — garde le générique `login.errorServer`. Ce 400 est
    partagé avec notre propre « cible absente » : deux causes, un statut, donc
    aucune nommée.
  - **Pourquoi** : le proxy relaie le **statut amont tel quel**, donc un 403 peut
    aussi bien venir de FreshRSS que de nous ; seul le corps distingue les deux.
    Avant la 1.4.6, le `catch` de `Login.tsx` jetait l'erreur sans la lire et
    affichait « connexion impossible » pour tout. Héberger FreshRSS sur une IP
    privée — le cas majoritaire — produisait donc le message le moins
    exploitable, sans jamais mentionner la variable qui débloque (issue #8).
  - **Piège** : le marqueur est écrit des deux côtés d'une frontière que le
    typage ne traverse pas. `loginErrors.test.ts` relit `server/routes/proxy.ts`
    pour vérifier qu'il correspond encore ; sans lui, une reformulation côté
    serveur ferait repasser l'écran au message générique **en silence**, sans
    qu'aucun test de comportement ne rougisse.
  - **Le tri des 401 se fait par exclusion, et c'est délibéré.** `/api/proxy`
    répond aussi 401 quand le JWT **FriRSS** a expiré, avant même de joindre
    FreshRSS. On écarte donc les nôtres (`BACKEND_AUTH_MARKERS`) au lieu de
    reconnaître ceux de FreshRSS : nos messages vivent dans ce dépôt et sont
    vérifiables contre la dérive, ceux de FreshRSS non. Un quatrième message
    ajouté à `server/middleware/auth.ts` sans être listé ferait accuser le mot
    de passe de l'utilisateur alors que sa session a simplement expiré —
    `loginErrors.test.ts` relit le middleware et rougit dans ce cas.
  - **Pas de déconnexion parasite**, à deux verrous. `src/api/auth.ts` utilise
    **axios nu**, pas le client de `src/api/client.ts` : le rattachement d'un
    serveur ne passe donc pas du tout par l'intercepteur. Et depuis la 1.4.8,
    cet intercepteur ne déconnecte plus sur **tout** 401 : il n'agit que sur
    les nôtres (`isBackendAuthFailure`, même `BACKEND_AUTH_MARKERS`) — critère
    repris par `src/api/backend.ts` depuis la 1.8.0, qui ajoute un troisième
    verrou aux deux : le 401 doit répondre au jeton **encore en place**
    (`endsCurrentSession` compare l'en-tête `Authorization` de la requête au
    store) — une requête partie avant un retour SSO ou un renouvellement ne
    ferme pas la session suivante. Un 401 de
    FreshRSS — session expirée là-bas, mot de passe d'API changé — traversait
    tout le reste de l'application (listes, favicons, extraction) et fermait la
    session FriRSS : une panne d'une couche déconnectait de l'autre. Un corps
    illisible (`responseType` binaire des images) n'est **pas** attribué à
    FriRSS : ne rien affirmer coûte une requête en erreur, se tromper coûte la
    session.
  - **Les deux sites d'appel comptent** : `Login.tsx` (première connexion) et
    `AddServerDialog.tsx` (Préférences → ajouter un serveur) mènent au même
    échec et partagent la fonction.
  - **Liste des serveurs illisible après la connexion** (1.12.1) : l'écran le
    dit (`login.errorUnavailable`) et propose « Réessayer » ou de se
    déconnecter. Il demandait avant d'ajouter un serveur, comme à un compte
    neuf. Un serveur déjà enregistré (409) est nommé ainsi, comme dans les
    Préférences. Test : `Login.serverStep.test.tsx`.

- **Deux endroits, un seul complet** : Préférences → Flux liste les serveurs et
  porte toutes les actions — basculer, ajouter, renommer, définir par défaut,
  supprimer, et le jeton maître de chaque serveur. La barre du haut ne fait que
  basculer ; son `+` et son clic droit sont des raccourcis vers Préférences,
  ils n'exécutent rien.
- **La barre se montre d'elle-même dès deux serveurs** (1.12.1) : avec un seul,
  elle prenait une ligne entière pour rien. Préférences → Mise en page offre
  trois choix, *Automatique* (défaut), *Toujours*, *Jamais* ; le bouton de la
  piste d'options inverse ce qui est à l'écran, et ne retient un choix que s'il
  s'écarte d'*Automatique* (`toggledServerBarMode`) : montrer puis masquer avec
  un seul serveur revient à *Automatique*, et un second la ramène ; masquée avec
  deux serveurs, elle le reste. Deux clés
  synchronisées : `topbarVisible`, inchangée, et `topbarChosen`.
  `serverBarMode()` (`src/lib/serverList.ts`) les lit : `topbarVisible: false`
  vient toujours d'un clic, *Jamais* ; `true` n'est *Toujours* qu'avec
  `topbarChosen`, car la 1.12.0 envoyait `true` pour tout compte neuf. Une
  version antérieure ignore la seconde clé et rien n'est réécrit à la lecture :
  deux versions côte à côte ne se corrigent pas l'une l'autre. **Limite** : qui
  avait masqué puis remontré la barre avant la 1.12.1 ne se distingue pas du
  défaut. Les composants lisent `useServerBarShown`, jamais `topbarVisible`.
  Le nombre de serveurs est retenu (`frirss_serverCount`, oublié avec la
  session) : la barre ne surgit pas après coup au lancement, ni ne manque hors
  ligne. Sans elle, « Ajouter un serveur » reste dans Préférences → Flux et
  dans la palette. Test : `uiStore.serverBar.test.ts`.
- **Jeton par serveur** : le jeton maître se configure et s'éprouve depuis la
  ligne de n'importe quel serveur, sans y basculer — les routes sont adressées
  par `/:id`. Le drapeau global `hasRefreshToken` ne décrit que le serveur
  actif : `RefreshTokenField` ne l'écrit que depuis la ligne de celui-ci.
- **Affichage immédiat, revalidation derrière** : la liste s'affiche dès que des
  serveurs sont déjà en mémoire (`shouldShowServerList()` dans
  `src/lib/serverList.ts`), et le rechargement court en arrière-plan. Le
  squelette ne sert plus qu'au démarrage à froid — indispensable, car
  `displayServers()` fabrique une ligne synthétique à partir de `serverUrl`
  quand la liste est vide : rendue trop tôt, elle se ferait passer pour un
  compte hérité et une panne réseau affirmerait que l'utilisateur n'a qu'un
  serveur ingérable. Un échec de chargement se dit toujours, même quand des
  données connues restent affichées.
- **Piège corrigé le 2026-08-26** : la gestion vivait uniquement dans
  `ServerSwitcher`, qui ne se monte que si la barre du haut est visible — la
  masquer emportait la bascule avec elle. Pire, renommer, définir par défaut et
  supprimer passaient par `onContextMenu`, que Safari iOS n'émet pas : trois
  actions sur cinq n'existaient pas dans la PWA installée.
- **Piège subsistant** : la connexion FreshRSS sans enregistrement en base
  (première connexion, comptes anciens) s'affiche en entrée synthétique, en
  lecture seule et non dépliable. Elle n'a pas d'identifiant en base : aucune
  action de gestion ne peut la viser.

---

## Navigation et mise en page

### Barre latérale
Catégories repliables, flux avec favicon et compteur de non-lus, entrées fixes
(Tous, Non lus, Favoris, À lire plus tard), étiquettes, réordonnancement par
glisser-déposer, masquage des flux entièrement lus. Déposer un article de la
liste sur une étiquette, une catégorie de favoris, Favoris ou « À lire plus
tard » l'y classe — **à la souris seulement** (au doigt, l'appui long ouvre
le menu ; voir *Menu d'un article*, piège Chrome Android).

- **Où** : `src/components/Sidebar/Sidebar.tsx`, `src/stores/uiStore.ts`
- **Icônes des flux, gardées par le serveur** (1.11.2, issue #37 ;
  `server/routes/favicons.ts`, `src/lib/feedIcons.ts`,
  `src/components/FeedFavicon.tsx`) : le navigateur demande l'icône d'un flux
  au serveur FriRSS (GET `/api/favicon`, paramètres `s` = serveur et `u` =
  adresse de l'icône, connexion exigée comme pour le reste de l'API). Le serveur la demande **une fois** à
  FreshRSS (`f.php?h=…`, sans jeton : FreshRSS sert ses icônes sans
  connexion), par `fetchUpstream` (garde anti-SSRF à chaque saut, réécritures
  internes), seulement sur le serveur FreshRSS du compte
  (`targetBelongsToServer`, segments `..` refusés), six demandes à la fois
  pour toute l'instance et quatre au plus pour un même hôte (un serveur muet
  laisse de la place aux autres), une seule par adresse, 15 s au plus
  en-têtes et corps compris. Le fragment d'une adresse (`#…`) est
  ignoré. Il la garde dans la table `favicons` (hors sauvegarde : un cache),
  **telle que FreshRSS la sert**, jamais redessinée, 1 Mo au plus, et
  seulement si c'est une image. Sinon, **404 si FreshRSS n'a pas d'icône**
  à cette adresse (404, pas une image, trop grosse : l'appareil n'y revient
  pas de la session), **503 si c'est une panne** (FreshRSS injoignable, en
  panne, derrière une authentification frontale, délai dépassé, ou écriture
  refusée par la base : l'appareil redemande passé 30 s) ; dans les deux cas
  le navigateur essaie l'adresse de FreshRSS directement, puis la
  pastille-lettre. **Un échec est retenu dix minutes**, sans nouvelle demande
  d'ici là : pour tout le serveur déclaré (son adresse complète, chemin
  compris : un autre compte qui déclare un autre chemin du même hôte n'y
  touche pas) s'il est injoignable, en panne (5xx) ou derrière une
  authentification frontale (401, 403, 407, 429), ou après **trois délais
  dépassés de suite** ; pour cette adresse seule si l'icône manque, ou si
  elle seule a dépassé le délai (FreshRSS va chercher chez le site une icône
  qu'il n'a pas encore, et un site lent ne fait pas de FreshRSS un serveur
  muet). **Icône provisoire** : une icône neuve,
  ou qui vient de changer, est relue une heure plus tard et n'est confirmée
  que si cette seconde lecture rend la même (colonne `settled`). C'est ce qui
  remplace le globe que FreshRSS sert pour une icône qu'il n'a pas encore
  (REG-256). **Revérification par le serveur** : une icône confirmée est
  redemandée à FreshRSS passé une semaine, en arrière-plan, l'ancienne rendue
  tout de suite ; un échec garde l'ancienne et repousse l'essai.
  **Place bornée, à chaque écriture** : 64 Mo et 20 000 icônes au plus ;
  au-delà, les moins récemment demandées partent aussitôt (avant, le plafond
  ne comptait que les lignes, une fois par jour, et un compte pouvait remplir
  le disque). **Ménage** : au plus une fois par jour, au passage d'une
  demande, les icônes que personne n'a demandées depuis 30 jours partent
  (REG-297). Une écriture refusée (disque plein, volume en lecture seule)
  n'arrête pas le serveur : l'icône n'est pas gardée, c'est tout. La route a
  son propre plafond par compte (3000 par minute) : les icônes ne prennent
  rien au quota du proxy (`FRIRSS_PROXY_RATE_LIMIT`) (REG-300). Réponse :
  confirmée, `Cache-Control: private, max-age=1209600` (deux semaines) et
  `X-FriRSS-Icon: settled` ; provisoire (neuve, changée, ou en cours de
  revérification), `max-age=3600` et `X-FriRSS-Icon: provisional`. ETag (304
  au navigateur qui l'a déjà), `Content-Security-Policy: default-src 'none';
  sandbox` (une icône SVG n'exécute rien). **Dans le navigateur**, rien n'est
  écrit dans le `localStorage` : le service worker garde deux semaines les
  réponses confirmées seulement (route `frirss-feed-icons`, `CacheFirst`,
  `cacheableResponse` sur l'en-tête `X-FriRSS-Icon`, `vite.config.js`), parce
  que Safari ne garde pas une réponse demandée avec `Authorization` et
  redemandait toutes les icônes à chaque ouverture ; Chrome les garde aussi
  dans son cache ordinaire. « Vider les images » (Préférences › Hors ligne)
  vide aussi ce cache ; le serveur, lui, les garde. Deux semaines plutôt
  qu'une : à l'échéance, chaque appareil retélécharge ses icônes (Safari en
  entier, environ 11 Mo à 1000 flux). Le globe d'un flux neuf est remplacé
  dans l'heure si FreshRSS a la vraie icône à la relecture ; sinon le globe,
  relu identique, est confirmé, et la vraie icône arrive comme une icône
  changée : aux appareils en trois semaines au plus (une semaine pour le
  serveur, deux pour l'appareil). Une
  icône déjà reçue dans la session s'affiche au premier rendu, une seule
  demande par adresse même si plusieurs endroits la montrent, **quatre
  demandes à la fois au plus** (en HTTP/1.1, le navigateur n'ouvre que six
  connexions : il en reste pour « marquer lu ») ; une panne (réseau, 503 ou
  autre erreur) est réessayée au prochain affichage passé 30 s ; une icône
  restée à l'écran l'est au retour dans l'app passé 30 s, et dès le retour du
  réseau (après plus de deux semaines hors ligne, le service worker ne les a
  plus : les lettres restaient jusqu'au rechargement ; ce qui est affiché reste
  jusqu'à la réponse, rien ne clignote). Un 404 vaut pour la session. En attendant la réponse, sa place reste vide à sa
  taille (une pastille-lettre y
  clignoterait à chaque rechargement). Mesuré à 1000 flux (2026-12-01) :
  premier chargement, 1050 icônes affichées en 3 s, 1000 demandes à FreshRSS ;
  second navigateur (Safari), aucune demande à FreshRSS ; rechargement, aucune
  demande au serveur, dans Chrome comme dans Safari. **Avant** (jusqu'aux
  bêtas de la 1.11.2), chaque navigateur demandait chaque icône à FreshRSS
  par le proxy, la gardait dans son `localStorage` et la revérifiait chaque
  semaine : gardées telles que le site les sert (jusqu'à 288 Ko pour 16 px à
  l'écran), quelques centaines remplissaient le quota (REG-296) ; une icône
  ne partait jamais (REG-297) ; au-delà de 550 flux, les demandes épuisaient
  le quota du proxy (REG-300). Les entrées qu'elles ont laissées
  (`frirss_favicon:*`, `frirss_faviconChecked`, `frirss_faviconSize`) sont
  retirées au démarrage (`forgetLegacyFavicons`, `src/main.tsx`). Tests :
  `server/test/favicons.test.ts`, `FeedFavicon.test.tsx`,
  `feedIcons.test.ts`, `localStore.test.ts`, `storageEstimate.test.ts`. La
  pastille-lettre et la place vide sont muettes pour le lecteur d'écran
  (`aria-hidden`) : le nom du flux est toujours écrit à côté.
- **Stockage du navigateur plein ou refusé** (1.11.2, issue #37) : aucune
  écriture dans le `localStorage` ne peut faire tomber l'application. Elles
  passent toutes par `writeLocal` (`src/lib/localStore.ts`), qui ne lève
  jamais : le réglage vaut alors pour la session. Avant, redimensionner une
  colonne avec un stockage plein affichait l'écran d'erreur (REG-295). Un
  garde-fou interdit tout `localStorage.setItem` écrit ailleurs
  (`localStore.test.ts`).
- **« Ajouter un flux » dans le tiroir du téléphone** (1.9.0) : le libellé
  est **dans** le bouton, contre son « + », à droite de la ligne ; toute la
  pastille « Ajouter un flux + » se touche. Seul à gauche, il suivait
  l'icône œil (« masquer les flux lus ») et semblait la nommer, le « + »
  restant au bout de la ligne. Sur ordinateur et tablette, le « + » reste une
  icône seule. Test : `Sidebar.addFeedLabel.test.tsx` ; mesuré à 320 px
  (tiroir de 272 px) dans les dix langues : une ligne, 6 px entre le
  libellé et le « + ».
- **Barre latérale étroite : les icônes passent à la ligne** (`.sidebar-tools`) :
  sur tablette en disposition bureau, les deux boutons « ordinateur / mobile »
  s'ajoutent à la rangée, qui demande alors 262 px pour une barre latérale de
  220 px par défaut ; à la souris, elle en demande 186, et la barre se réduit
  jusqu'à 160. Le « + » finissait sous la liste, hors d'atteinte ; il garde
  maintenant sa place en haut à droite, de 160 à 350 px, et les autres icônes
  se replient à sa gauche. Quand tout tient, la rangée ne change pas. Vaut
  aussi sous 768 px, où la disposition bureau peut être forcée.
  Test : `sidebarToolsWrap.test.ts` ; mesuré dans les dix langues.
  **Au doigt, une seule ligne à la largeur par défaut** (1.12.1) : « A A » se
  retrouvait seul sur la seconde. Les sept icônes sont des colonnes égales et
  jointives (`grid`, 24 px au moins, 44 de haut) qui s'élargissent avec la
  barre. Sous 212 px, ou texte très agrandi, elles passent à la ligne sous les
  mêmes colonnes, sans séparer « A A ».
- **Tiroir et barre d'état (app installée)** : la hauteur de la barre d'état
  **s'ajoute** à la marge de l'en-tête (`calc(1.25rem + …)`), sur téléphone
  comme sur tablette droite. Elle la remplaçait (`max(…)`), et le logo
  collait à la zone de l'heure. Dans le navigateur, et sur un téléphone
  couché, elle vaut zéro : rien ne change (`edgeInsets.test.ts`).
- **Compte et « ⋯ » d'une ligne de flux échangés par le CSS** (1.8.0) : les
  deux sont rendus, et `.sidebar-feed-item:hover` sous `@media (hover: hover)`
  montre « ⋯ » à la place du compte. Un état JavaScript de survol
  (`onMouseEnter` / `onMouseLeave`) se coinçait : un `mouseleave` perdu
  cachait le compte pour de bon (vu : 111 non lus masqués, la souris
  ailleurs), et au doigt une tape émet `mouseenter` sans `mouseleave` — sur
  tablette, le flux touché perdait son compte. Au doigt, le menu s'ouvre par
  l'appui long ; « ⋯ » n'y apparaît plus.
- **Menu d'un flux** — renommer, ouvrir le site, extraction automatique, se
  désabonner. Trois chemins : le clic droit, le bouton ⋯ révélé au survol, et
  **un appui long de 500 ms au doigt** (`useLongPress`, le même que partout :
  voir *Menu d'un article*). Ses entrées
  (`ContextMenuItem`) font 44 pt de haut au doigt (`.context-menu-item`,
  comme celles du menu d'un article), contre 40 px avant.
  ⚠️ **L'appui long n'est pas un agrément, il était indispensable.** Jusqu'à la
  1.4.11, ces quatre actions n'avaient AUCUN chemin tactile : le ⋯ ne paraît
  qu'au survol, et le clic droit n'existe pas au doigt. L'extraction
  automatique par flux, mise en avant, ne se réglait donc que depuis un bureau.
  Confirmé sur appareil par le propriétaire avant correction.
  ⚠️ **Pourquoi pas simplement montrer le ⋯ au doigt**, comme le font
  `.article-card__actions` et `.prefs-row-action` sous `@media (hover: none)` :
  ici le ⋯ **occupe l'emplacement du compteur de non-lus** (un carré fixe de
  24×20 qui évite tout saut de mise en page). L'afficher en permanence
  masquerait le compteur — l'information la plus utile de la barre latérale.
  - Le geste s'annule dès que le doigt dépasse la tolérance de 8 px (sinon un
    défilement de la barre ouvrirait un menu), sur `touchcancel` et sur un
    second doigt ; un tremblement en deçà ne l'annule pas. Il est inerte en
    mode organisation, où la ligne se glisse. Et le clic qui le termine est
    avalé, sans quoi le flux se chargerait derrière le menu.
  - ⚠️ **Chrome Android émet `contextmenu` AVANT le minuteur** (mesuré sur
    émulateur, délai système 400 ms : à ~491 ms, trois fois sur trois) :
    transmis au gestionnaire du clic droit, il ouvrait le menu au point du
    doigt, puis le minuteur le rouvrait au rectangle de la ligne — le menu
    sautait sous le doigt (jusqu'à la 1.7.0). Désormais `claimContextMenu()`
    fait aboutir l'appui tout de suite, avec la même ancre que le minuteur, et
    absorbe un `contextmenu` qui arriverait après (voir *Menu d'un article*).
    Ce délai ne vaut que pour l'agent Android : en **« version bureau »**
    (grande tablette), Chrome l'envoie après le minuteur (~970 ms), sur le
    menu déjà ouvert sous le doigt, hors de la ligne ; non annulé, le menu de
    page de Chrome se posait par-dessus celui de FriRSS. Un appui tactile
    abouti absorbe donc ce `contextmenu` au niveau de la fenêtre
    (`useLongPress`), pendant son contact et la seconde qui suit, jusqu'au
    toucher suivant : un appui long sur un lien ou une image de l'article
    garde le menu de Chrome.
  - **Faiblesse assumée** : rien ne signale le geste. Même situation que
    l'appui long de classement d'un article, sans l'équivalent de la barre
    latérale pour le faire découvrir.
  - **Tests** : `src/components/Sidebar/FeedItem.longpress.test.tsx`.
- **Les compteurs de non-lus se lisent avec leur nom** : le badge d'un flux, d'une
  ligne spéciale (Non lus, Tous les flux) et d'une catégorie de flux porte un
  libellé pluriel (`sidebar.unreadCount`, « 3 673 non lus ») — en
  `aria-label` dans un bouton, en **texte masqué** (`sr-only`, chiffre visible
  `aria-hidden`) pour le compte d'une catégorie ou d'une étiquette
  (`CategoryBadge`) : celui d'une catégorie est hors de son bouton, et un
  `aria-label` sur un simple <span> y est ignoré par beaucoup de lecteurs
  d'écran, qui ne lisaient que « 70 » ; le lecteur
  d'écran annonçait sinon « Non lus3673 », le chiffre collé au nom. Aucun effet
  visuel — à condition que le badge soit **positionné** (`relative`) : le texte
  masqué est en position absolue, et sans parent positionné il se rapportait
  à la page, échappait au rognage de la barre latérale et allongeait le
  document (2 649 px pour 747 de haut). La page entière devenait défilable :
  une molette au-dessus d'une zone fixe ou l'ouverture des Préférences
  remontait toute l'app, laissant une bande blanche (corrigé en 1.8.0). Le badge gris d'une étiquette (et celui d'un groupe d'étiquettes, qui en
  additionne les enfants) se lit **« N articles »** (`sidebar.itemCount`), pas
  « non lus » : `getStreamItemCount` interroge `/stream/items/ids` sans filtre
  `xt`, donc le chiffre est le **total** de l'étiquette, lus compris. Depuis
  la 1.9.1, une étiquette peut aussi porter la **pastille des flux** avec ses
  non-lus (`LabelCounts`, réglage « Afficher les non-lus des étiquettes »,
  voir *Compteurs de Favoris, d'À lire plus tard et des étiquettes*). Tests :
  `src/components/Sidebar/FeedItem.badge.test.tsx`, `LabelBadge.test.tsx` et
  `LabelBadge.unread.test.tsx`.
  ⚠️ **Le menu s'ouvrait hors écran, et le geste paraissait donc inopérant.**
  `FeedContextMenu` portait le commentaire « keep menu in viewport » au-dessus
  d'un `left: x, top: y` brut : l'intention était écrite, jamais implémentée.
  Le tiroir mobile fait `min(360, 85 %)` — 331 px sur un iPhone de 390 — et le
  menu s'ancre au bord droit de la ligne, pour une largeur minimale de 236 px :
  il s'ouvrait de 331 à 567. `clampToViewport()` (`src/lib/`) le ramène, après
  mesure, la hauteur dépendant du mode et la largeur du plus long libellé
  traduit. Vaut aussi au clic droit près du bord d'une fenêtre étroite.
  ⚠️ **La fermeture au clic en dehors écoutait `mousedown`**, que iOS n'émet
  pas avant le `click` : une tape à côté laissait le menu ouvert. Passée à
  `pointerdown`.
  ⚠️ **L'appui long déclenchait aussi la sélection de texte d'iOS** : le titre
  du flux se surlignait en bleu, poignées comprises, par-dessus le menu.
  `.sidebar-feed-item` porte donc `-webkit-touch-callout: none` **et**
  `user-select: none` — la première seule laisse le surlignage, la seconde
  seule laisse la bulle système.
  ⚠️ **La rangée « Disposition de ce flux » débordait du menu** et se faisait
  couper par son `overflow: hidden` : le libellé traduit et les quatre boutons
  ne tiennent pas dans 236 px. Elle passe à la ligne (`flex-wrap`) plutôt que
  d'imposer un menu plus large partout.
  ⚠️ **Le menu était rendu DANS le tiroir, qui le rognait** (vu le 2026-10-14
  sur iPhone à 320 px, reproduit sur l'émulateur Android à 320 px). Le tiroir
  mobile est `fixed`, transformé (glissement) et `overflow: hidden` : un
  `position: fixed` rendu dedans s'ancre au tiroir, et `clampToViewport()`
  recalait sur la **fenêtre** — 76 → 312 px dans un tiroir de 272. Les lignes
  dont le sélecteur tient à droite du libellé (« Article complet auto »,
  « Ordre de ce flux », 225 → 299 px) étaient coupées ; celle de la
  disposition passait à la ligne et restait visible à gauche. Le menu est
  maintenant rendu par **portail sous `<body>`**, comme `ArticleContextMenu`,
  en `width: max-content` (mesure indépendante de `left`, donc recalage exact)
  plafonné à la fenêtre moins deux marges. Plus haut que l'écran (téléphone
  couché), il **défile** (1.12.1), comme celui des articles : « Se désabonner »
  restait sous le bord. Test : `FeedContextMenu.portal.test.tsx`.
- **« Tout marquer comme lu » depuis la barre latérale** (1.12.1) : dans le menu
  d'un flux, et dans celui d'une **catégorie** (clic droit, « ⋯ » au survol de son
  compteur, appui long). Il **ouvre la vue**, attend que sa liste soit relue (la
  liste gardée s'arrête aux anciens articles : les arrivées restaient non lues),
  quitte le Focus, puis lance la commande « Tout lu » de la liste : même question, même choix des anciens, même « Annuler ». Absent
  sans non-lu, sur une vue en ordre aléatoire (elle ne se marque pas), sur « Sans
  catégorie » et pendant l'organisation. Test : `Sidebar.markAllRead.test.tsx`.
- **Menu d'une étiquette** (`LabelContextMenu.tsx`) : clic droit, touche Menu ou
  appui long, comme pour un flux. Renommer, tout marquer comme lu, choisir la
  couleur, supprimer : les actions de Préférences → Étiquettes, avec le même
  refus d'un nom pris et la même confirmation (`useLabelEdits`,
  `LabelColorPalette`). Une étiquette parente a le sien ; un groupe qui n'est
  qu'un préfixe (`Tech/` sans étiquette « Tech ») garde le menu du navigateur.
  « Tout marquer comme lu » est absent sans non-lu, sauf si le serveur ne compte
  pas ceux des étiquettes (avant FreshRSS 1.26). Le focus va ensuite à l'étiquette
  sous son nouveau nom, ou à la voisine de celle supprimée. Déplacer d'un groupe
  à l'autre reste dans les Préférences. Test : `Sidebar.labelMenu.test.tsx`.
- **Sur téléphone, ces menus sont des feuilles du bas** (flux, catégorie,
  recherche enregistrée, étiquette), au nom de la ligne, lignes et boutons de
  44 px ; renommer et choisir la couleur se font dans la même feuille. Ailleurs,
  le menu flottant (`useFloatingMenu`). Coque commune : `SidebarMenu.tsx`, prop
  `sheet`. Échap, le voile et le retour d'Android ferment la feuille, pas le
  tiroir, et le focus revient à la ligne. Tant qu'un menu est ouvert, la barre
  latérale retient `touchmove` : le doigt de l'appui long, en glissant, refermait
  le tiroir dessous. Test : `Sidebar.menuSheet.test.tsx`.
- **« Ouvrir directement le site »** (1.12.1) : un interrupteur du menu d'un flux.
  Cliquer un article de ce flux, ou Entrée sur sa ligne, ouvre sa page dans un
  onglet et le sélectionne (`openArticleAtSource`), dans toutes les vues. Hors
  ligne ou sans adresse, il s'ouvre dans FriRSS. Passer d'un article à l'autre
  (touches, balayage, « À suivre ») n'ouvre aucun onglet. `feedSettings.openSite`,
  synchronisé et rangé par serveur (`feedOverride`). Test :
  `ArticleList.openSite.test.tsx`.
- **Flux silencieux** (1.12.1, `src/lib/silentFeeds.ts`) : un flux sans article
  reçu depuis 90 jours dit « Rien depuis {mois} » dans son menu, et figure dans
  Préférences → Flux avec « Se désabonner » (même confirmation). La date
  (`newestItemTimestampUsec`) vient avec les compteurs, sans requête de plus ; un
  flux dont FreshRSS ne garde aucun article n'est pas signalé. C'est la date de
  RÉCEPTION : un flux déjà muet au moment où on l'ajoute n'est signalé que trois
  mois après. Aucun flux
  silencieux : la partie n'apparaît pas. Tests : `silentFeeds.test.ts`,
  `SilentFeeds.test.tsx`.
- **Liens du pied** (1.4.5) : étoile GitHub et soutien (BuyMeACoffee), à côté
  de l'engrenage des préférences. Discrets (opacité 0,4), éclairés au survol :
  c'est une application qu'on ouvre vingt fois par jour, un appel au soutien
  visible en permanence y deviendrait pesant.
  - **Une rangée séparée a été essayée puis abandonnée** : mal placée. Les deux
    liens sont revenus dans le pied.
  - **Le libellé cède, les icônes non.** À la largeur minimale (160 px), trois
    icônes et « Se déconnecter » ne tiennent pas ensemble et l'engrenage
    sortait du cadre : le texte est tronqué (`truncate min-w-0`) et les icônes
    portent `flex-shrink-0`. À la largeur par défaut, tout tient.
  - La règle de 44 pt du pied mobile vise `button` **et `a`** : ces liens sont
    des ancres, et la règle les laissait à 27 px au doigt.
  - **Pas de lien « proposer une idée » dans l'application** — essayé, retiré.
    Les modèles d'issue restent sur GitHub (`.github/ISSUE_TEMPLATE/` :
    rapport de bug, idée, plus des liens vers les discussions FreshRSS et le
    signalement privé de vulnérabilité) et servent à qui ouvre une issue
    depuis le dépôt.

### Dispositions
Trois colonnes, deux colonnes (liste seule), ou **grille**. La disposition est
globale, mais surchargeable **par flux**.

- **Où** : `src/lib/effectiveLayout.ts` — toujours résoudre par `effectiveLayout()`
  (surcharge du flux ?? global), jamais en lisant `panelLayout` directement
- **Trois colonnes forcées sur un téléphone** (1.12.0) : la barre latérale et la
  liste ne laissaient que 188 px à l'article, barre d'actions à faire défiler et
  date coupée. Sous 320 px pour l'article, deux colonnes s'affichent à la place
  (`useArticleCramped`, `src/hooks/`) : l'article remplace la liste, Retour y
  ramène. La liste garde ses 340 px au moins, quitte à dépasser sur un téléphone
  droit : plus étroite, elle écrivait les titres lettre par lettre. Le réglage
  reste sur trois colonnes, et elles reviennent dès que la
  place y est (barre latérale masquée, par exemple). Un téléphone se reconnaît
  au tactile et au petit côté de l'**écran** (moins de 600 px) : iPad, écran
  partagé et petites fenêtres d'ordinateur ne changent pas. Test :
  `App.phoneColumns.test.tsx`
- **Spec** : `docs/superpowers/specs/2026-08-18-grid-view-design.md`

### Taille des cartes de la grille
Trois réglages dans **Préférences › Apparence › Tailles**, section « Grille »,
sous les tailles de texte (demandés dans l'issue #26) : **Largeur des cartes**
(curseur de 160 à 480 px, au pixel près, défaut 240), **Remplir la ligne**
(interrupteur, activé par défaut) et **Format d'image** (16:9, 4:3, 1:1 ou
3:4 en portrait, défaut 16:9 ; le 3:4 a suivi en 1.9.0, demandé dans la même
issue). Les défauts reproduisent exactement la grille d'avant.

- **Où** : `src/lib/gridCards.ts` (bornes, normaliseurs, `gridCardStyle()`,
  `gridClassName()`, testés), `uiStore.gridCardWidth` / `gridImageRatio` /
  `gridCardFill` / `resetGridCards`,
  `GridCardsSection` dans `AppearanceTab.tsx`, les deux `.article-grid`
  d'`ArticleList.tsx`, `index.css`
- **Remplir la ligne, activé** (la grille d'origine) : la largeur est un
  minimum, les cartes s'élargissent pour remplir la ligne (`auto-fill` +
  `minmax`). ⚠️ Le curseur n'agit alors que **par paliers** : entre deux
  nombres de colonnes, il ne change rien à l'écran (dans une grille de
  1 011 px intérieurs, hors des 14 px de marge de chaque côté, écart de
  14 px : 5 colonnes jusqu'à 191 px, 4 cartes de 242 px de 192 à 242, 3 de
  327 px de 243 à 327). C'est ce
  qu'a relevé le propriétaire au premier essai, et la raison de l'interrupteur.
- **Remplir la ligne, désactivé** (`.article-grid--fixed`) : chaque carte
  mesure exactement la largeur choisie, la fenêtre ne décide que du nombre de
  colonnes, et la place restante se partage des deux côtés
  (`justify-content: center`, moins d'une demi-carte de chaque côté). Le
  curseur agit à chaque pixel.
- **Un seul curseur pour tous les écrans** : sous 768 px, la largeur est
  réduite d'un tiers (`--grid-card-min-mobile`, 240 → 160 comme avant), et
  la grille **remplit toujours** la largeur, interrupteur ou non : une carte de
  taille exacte flotterait au milieu d'un écran de 300 px. La règle du média
  vient après `--fixed` dans `index.css` pour l'emporter.
  `min(…, 100%)` borne en plus la colonne à la largeur disponible : à 480 px
  (320 sur téléphone), une liste plus étroite affiche une carte par ligne au
  lieu de déborder à l'horizontale.
- **Synchronisés, communs à tous les thèmes** : ce sont des réglages de
  l'interface (`UI_SYNC_KEYS`), pas du thème, contrairement aux tailles de
  texte de la même page. Changer de thème ne les touche pas ;
  « Réinitialiser les tailles » les remet aussi aux défauts (remplissage
  compris). Toute valeur hors
  bornes (client ancien, valeur trafiquée) retombe sur le défaut.
- **Pas de format « original »**, assumé : des images de hauteurs différentes
  casseraient l'alignement des rangées — ce serait une autre vue, pas un
  réglage. **Rien par flux** non plus, pour ne pas alourdir le menu du flux.
- **L'aperçu en haut de la page montre la liste, pas la grille** : la grille
  derrière le panneau sert d'aperçu.
- **Curseurs nommés** (1.8.0) : tous ceux de la page Tailles (`FontRow`)
  relient leur `<label>` à l'`input` (`useId`) et annoncent leur valeur avec
  l'unité (`aria-valuetext`, « 240px ») ; le chiffre affiché à côté est
  masqué aux lecteurs d'écran, qui le liraient deux fois. Avant, ils
  annonçaient « curseur, 240 » sans dire lequel. Chaque section de tailles de
  texte (Barre latérale, Liste d'articles, Lecture) est un **groupe nommé par
  son titre** (`role="group"` + `aria-labelledby`, 1.9.0) : « Titre » et
  « Nom du flux » existent deux fois, et rien ne les distinguait à l'oreille.
  La section « Grille » l'est aussi depuis la 1.11.4 (`AppearanceTab.grid.test.tsx`) ;
  la « Colonne de lecture » de Mise en page est une `section` nommée par son
  titre. Test : `namedGroups.test.tsx`.
- **Piste des curseurs** (1.12.1) : dessinée par FriRSS (`RangeInput`, classe
  `.prefs-range`), pas par le navigateur. Avec un accent clair, Chromium
  peignait la partie vide presque en noir : elle se voyait plus que la partie
  choisie. Elle prend la couleur des bordures (`--panel-border`), avec un filet
  un peu plus soutenu qui la garde visible dans les thèmes sombres et sur le
  fond vert d'une sous-partie choisie. Si les bordures du thème sont foncées
  (contraste de 3:1 ou plus avec le panneau : High Contrast), la partie vide
  reste claire et seul le filet est foncé (`data-hollow`). Couleurs forcées : les
  couleurs du système. **iPhone et iPad gardent le curseur du système**, déjà
  gris clair, dont le bouton est plus large sous le doigt. Tout nouveau curseur
  passe par `RangeInput`. Test : `RangeInput.test.tsx`.
- **Libellé long à la ligne** (1.11.4, idée de la campagne 1.9.2) : le
  libellé d'un `FontRow` passe à la ligne au lieu d'être tronqué
  (« Larghezza della colonna » perdait sa fin à 320 px), et la valeur
  (« 1200px ») ne se coupe jamais (`FontRow.test.tsx`).

### Taille des vignettes de la liste
Un curseur **Vignettes** dans **Préférences › Apparence › Tailles**, groupe
« Liste d'articles », sous les tailles de texte (issue #34, 1.10.0) : largeur de
la vignette des lignes, de 56 à 160 px par pas de 4, **défaut 80**. La hauteur
suit le rapport 5:4 d'origine (80 × 64, l'ancien `w-20 h-16`). La vignette ne
s'affiche qu'avec la densité Aperçu, et la ligne d'aide sous le curseur le
dit : en Standard ou Compact, le curseur semblait sans effet. Vaut pour toutes
les listes (deux colonnes et côte à côte) ; la grille a ses propres réglages.

- **Où** : `src/lib/listThumbnail.ts` (bornes, `normalizeListThumbWidth`,
  `listThumbStyle`), `uiStore.listThumbWidth` / `resetListThumb`,
  `ListThumbRow` dans `AppearanceTab.tsx`, la zone de défilement
  (`[data-article-scroll]`) et `.article-row__thumb` d'`ArticleList.tsx`,
  `index.css`
- **Pas d'interrupteur**, assumé avec le propriétaire : comme pour les autres
  tailles, le curseur à sa valeur de départ **est** l'affichage d'origine, et
  « Réinitialiser les tailles » y revient. Un interrupteur n'aurait rien fait
  de plus.
- **Bornée à la ligne** : `width: min(var(--list-thumb-w, 80px), max(80px,
  40%))`. Dans une liste étroite (téléphone à 320 px, colonne de la vue côte à
  côte), une vignette de 160 px écrasait le titre ; elle s'arrête à 40 % de la
  ligne, et ne descend jamais sous les 80 px d'origine. **`align-self:
  flex-start`** : la ligne étire ses enfants, et une hauteur étirée l'emporte
  sur `aspect-ratio` (80 × 138 au premier déploiement de test).
- **Petit logo montré à sa taille** : une image que le recadrage agrandirait
  plus d'une fois et demie (logo de 60 × 60 dans une vignette de 160 px,
  56 × 20 dans 80 × 64) est marquée `data-small` au chargement et s'affiche
  centrée, sans agrandissement (`object-fit: scale-down`), au lieu d'être floue.
  Même règle pour la carte de la grille. Mesuré une fois, au chargement : la
  vignette agrandie ensuite au curseur garde le choix fait à sa taille d'alors
  (`src/lib/smallThumb.ts`, idée de la campagne 1.9.2, 1.11.4).
- **Lignes d'attente à la forme du mode** (`ListSkeleton.tsx`, idée de la
  campagne 1.9.2, 1.11.4) : pendant le premier chargement, la vignette
  d'attente partage la règle de taille de `.article-row__thumb`
  (`.list-skeleton__thumb`) ; en Standard, pas de vignette ; en Compact, une
  seule ligne. Avant, toutes avaient une vignette de 80 × 64, et la liste
  sautait à l'arrivée des articles. La grille garde des lignes d'Aperçu.
- **Fond pendant le chargement** : `var(--list-hover)`, comme la carte de la
  grille. L'ancien `bg-gray-100` faisait des pavés presque blancs (jusqu'à
  160 × 128) en thème sombre (campagne 1.9.2, corrigé en 1.11.1).
- **Propre à l'appareil** (décision du 2026-11-24), hors `UI_SYNC_KEYS` : la
  bonne taille n'est pas la même sur téléphone et sur grand écran. Commune à
  tous les thèmes ; une valeur hors bornes retombe sur 80. L'aide sous le
  curseur le dit, ainsi que la borne de 40 % (en vue côte à côte, le curseur
  au-delà de ~120 px ne change plus rien : c'est voulu).
- Tests : `listThumbnail.test.ts` (bornes et règle CSS),
  `AppearanceTab.listThumb.test.tsx`, `uiStore.test.ts`,
  `ArticleRow.compact.test.tsx`, `ArticleList.toolbar.test.tsx`.
### L'endroit de lecture quand l'appareil tourne
Tourner le téléphone ou la tablette pendant la lecture garde le paragraphe lu
en haut du volet (1.12.0) ; l'article repartait du début, chaque disposition
ayant son propre volet, recréé au passage. Le repère est un bloc du texte et la
part déjà lue de ce bloc, noté pendant le défilement, puis tenu 3 s après la
rotation (article complet ou image qui arrive au-dessus) ou jusqu'au premier
geste. En mémoire seulement, pour l'article resté ouvert. Code : `src/lib/readingSpot.ts`,
`ReadingPane.tsx` ; tests : `ReadingPane.rotate.test.tsx`.

**Reprendre un long article** (1.12.1). Un article de plus de trois hauteurs de
volet, quitté en route (fermé, ou en passant à un autre), se rouvre au même
paragraphe, sur cet appareil ou un autre ; un bandeau le dit et propose
« Début ». Un article à peine entamé (moins d'une demi-hauteur) ou lu jusqu'au
bout est oublié et repart du haut, comme un article court. Même repère que
ci-dessus, dans la préférence synchronisée `readingSpots` (clé
`serveur|article`, les 30 plus récents), écrite à la fermeture ou quand
l'application passe à l'arrière-plan, et envoyée aussitôt (`onHidden` de
`prefsSync.ts`). Article complet encore en route : l'endroit est tenu 20 s au
plus, ou jusqu'au premier geste ; l'endroit d'un autre appareil, plus récent, n'est
jamais écrasé ; l'extrait affiché entre-temps ne l'efface pas.
Tests : `ReadingPane.rotate.test.tsx` (« reprendre un long article »).

**Pendant une vidéo, rien n'est recréé** (1.12.0). Un `<iframe>` recréé, ou
seulement déplacé dans la page, repart de zéro : la vidéo s'arrêtait. Tant
qu'un lecteur YouTube est dans la page (`PLAYER_FRAME`, même en pause), la
disposition d'avant la rotation est gardée (`useBreakpoint`), et avec elle le
même volet ; la bonne revient dès que le lecteur part (article fermé, suivant).
Lancée téléphone droit, la vidéo occupe tout l'écran couché ; lancée couchée ou
sur tablette, la liste s'efface si l'écran devient trop étroit pour elle
(`useSqueezedTo`), et le bouton Retour y ramène. Les Préférences, elles, suivent
l'écran réel : plein écran sur un téléphone redressé (`fullScreen`).
Le lecteur est remis au milieu
de l'écran si on le regardait, sinon c'est la ligne lue qui reste. Sur un
téléphone couché, la vidéo lancée tient entière entre les deux barres. ⚠️ Ne
pas déplacer le volet dans l'arbre d'une disposition : il serait recréé. Tests :
`App.videoRotate.test.tsx`, `ReadingPane.rotate.test.tsx`.
### Colonne de lecture limitée
Un réglage dans **Préférences › Mise en page**, sous-partie « Colonne de
lecture », valable sur tous les écrans (dans Apparence › Tailles avant la
sortie de la 1.10.0, déplacé le 2026-11-24 avec les réglages de disposition) :
**Limiter la largeur de la colonne** (interrupteur, désactivé par défaut).
Activé, l'article est centré dans une colonne dont la largeur est au choix
du lecteur (curseur « Largeur de la colonne », 480 à 1 200 px par pas de 8,
défaut 768 px). **La largeur compte les marges intérieures** de l'article
(48 px de chaque côté sur ordinateur) : 480 donne 384 px de texte, 768 en
donne 672. Elle est en px et ne suit pas la taille du texte. Posée en
variable `--reading-column-width` sur l'`<article>` (`.reading-column-limited`
dans `index.css`, une seule classe : `ReadingPane` retire puis remet
`article-enter` à chaque article, et le fantôme du balayage ne l'a pas) : les marges
latérales grandissent et les images et vidéos, qui se calent sur la
colonne, rétrécissent d'autant — sur un écran large, le texte occupait
sinon tout le panneau, bien au-delà des ~75 caractères lisibles par
ligne. Désactivé, rien ne change : la pleine largeur reste le
comportement historique. Sur un écran étroit, le plafond ne change rien.

- **Où** : `uiStore.limitReadingColumn` / `setLimitReadingColumn` et
  `uiStore.readingColumnWidth` / `setReadingColumnWidth` (bornes et
  normalisation dans `lib/readingColumn.ts`), **propres à l'appareil**
  (hors `UI_SYNC_KEYS`, décision du 2026-11-24) comme la largeur des
  panneaux : c'est un réglage géométrique. Zone dans `LayoutTab.tsx` (la
  ligne à curseur `FontRow` est exportée d'`AppearanceTab.tsx`) ; la classe
  et la variable posées sur l'`<article>` de `ReadingPane.tsx` et sur le
  fantôme du balayage (`swipeGhost.tsx`) ; `index.css`. Aucune
  réinitialisation : l'interrupteur suffit. L'aide dit qu'elle est sans
  effet quand le volet est déjà plus étroit que la colonne (vue côte à côte
  sur un écran de 1 280 px, téléphone). Les `iframe` et `video` du corps d'article
  sont en outre bornées à la largeur de la colonne dans tous les cas :
  elles n'avaient aucune contrainte et pouvaient déborder du panneau. La
  `video` a en plus `height: auto` (1.11.4) : avec ses attributs `width` et
  `height`, elle rétrécissait en largeur et gardait sa hauteur (bandes noires) ;
  pas l'`iframe`, sans format propre, que `height: auto` écraserait à 150 px.
- Contribution de babenaldt (PR #32, 1.10.0). Test de l'écran :
  `LayoutTab.readingColumn.test.tsx` ; magasin :
  `uiStore.limitReadingColumn.test.ts`.

### Vue à l'ouverture
Ce que FriRSS ouvre au lancement et au rechargement : **Dernière vue**
(défaut — la vue quittée sur ce serveur, `lastView.ts`, locale à l'appareil),
**Tous les flux** ou **Non lus**, toujours. Préférences → Lecture, synchronisé.
Demandé dans la discussion #19 par un lecteur qui ne veut pas rétablir le
filtre Non lus à chaque ouverture.

- **Où** : `src/lib/startupView.ts` (`normalizeStartupView`, `startupAction`,
  testés), `uiStore.startupView`, le premier effet de démarrage d'`App.tsx`,
  `ReadingTab.tsx`
- **Une vue choisie compte comme « restaurée »** (`restoredViewRef`) : sans
  quoi le réconciliateur de portée du filtre Non lus, qui tourne après la
  synchronisation des préférences, la renverserait. « Tous les flux » appelle
  `selectHomeAll()` et « Non lus » `selectView(null, 'unread')` — exactement
  les deux entrées de la barre latérale, pour que l'état d'accueil
  (`homeEntry`, surlignage) soit le même qu'après un clic.
- **La dernière vue reste enregistrée** quel que soit le réglage : repasser à
  « Dernière vue » rouvre bien la vue quittée. **Une bascule de serveur la
  note aussi** (`useServerReload`) : l'accueil du nouveau serveur s'affiche, et
  c'est lui qu'un rechargement rouvre, plus le dernier flux lu autrefois sur ce
  serveur (1.12.0). Se connecter ne la touche pas.
- Favoris et À lire plus tard ne sont pas proposés : non demandés, faciles à
  ajouter.

### Fin de l'article
Sous le texte (`src/components/ReadingPane/ArticleEnd.tsx`, 1.12.1) : « À
suivre », l'article d'après dans la liste (le même que la flèche bas et le
balayage), puis « Ouvrir l'original » et, quand l'article cache la liste
(téléphone, tablette, deux colonnes, grille), « Retour à la liste ». Dernier
article chargé : sans « À suivre ». Rien pendant le squelette de chargement. Le
focus repart en haut du volet. Test : `ArticleEnd.test.tsx`.

### Adresse d'un article (lien direct)
L'adresse du navigateur suit l'article ouvert, et une adresse d'article rouvre
cet article : on peut la copier, la mettre en favori, ou l'ouvrir depuis une
autre application. Issue #45.

- **Formes écrites** : `/?server=<id>&article=<décimal>` quand le compte a
  plusieurs serveurs, `/?article=<décimal>` avec un seul, `/` sans article
  ouvert (ou si son identifiant est illisible). Seul autre paramètre gardé :
  l'accès de secours `local` (`/?article=<décimal>&local=1`, `/?local=1`), y
  compris à la déconnexion voulue ; sans lui, une instance en SSO seul ne
  reproposait plus que le SSO à l'expiration de la session (1.12.0).
- **Formes lues** : l'article en décimal, ou en forme longue Google Reader
  (contient un `/`, convertie). L'hexadécimal nu est refusé (on ne devine pas
  sa base), comme un `server` non numérique : message « Article introuvable ».
- **Ouvert depuis une autre app (Android)** : le premier retour revient à cette
  app, pas à la liste. L'article s'ouvre au démarrage sans geste du lecteur :
  Chrome saute au retour l'entrée qu'il pousse, et un onglet ouvert par une
  autre app y retourne quand il n'a plus rien à parcourir — l'usage d'Android
  pour un lien externe. Après un premier toucher sur la page, le retour ferme
  d'abord l'article.
- **Bascule de serveur** : si le lien nomme un autre serveur que l'actif,
  FriRSS liste les serveurs du compte, bascule (`switchServer`) et affiche
  « Serveur {{name}} ouvert » (`toast.serverOpened`). Serveur inconnu :
  « Article introuvable ».
- **Trois messages** : `toast.articleNotFound` (« Article introuvable » : lien
  invalide, serveur inconnu, article absent ou refusé par FreshRSS),
  `toast.articleOpenFailed` (« Impossible d'ouvrir l'article » : réseau en échec
  et article pas gardé, ou liste des serveurs en échec), `toast.serverOpened`.
- **Attentes** : le lien ne bouge rien avant la vue de départ
  (`markStartupViewReady`) ni avant l'application des préférences du compte
  (`markPrefsApplied`) : sinon leur `selectView` ou le mode aléatoire
  refermeraient l'article sans un mot (navigateur neuf). Après une bascule, il
  attend aussi le rendu du nouveau serveur.
- **Les gestes du lecteur gagnent** : si, pendant l'attente, le lecteur ouvre
  un article, un flux ou une recherche, le lien cède la place sans message. La
  remise à zéro d'une bascule et le recalage des préférences n'en sont pas.
  Un changement de serveur ou de vue pendant la requête rend `'abandoned'`.
- **Déconnexion voulue** : un lien en attente est abandonné et l'adresse revient à `/`,
  pour que l'écran de connexion ne garde pas l'article et que le compte suivant
  ne le rouvre pas.
- **Session expirée** (premier 401, `sessionEnded`) : le lecteur n'a rien
  demandé, donc l'adresse garde le lien (un lien gardé pour OIDC y est
  réécrit), et il est relu une fois reconnecté. La nouvelle session attend de
  nouveau sa vue de départ et ses préférences ; la fin de la lecture refusée
  des préférences de l'ancienne session ne compte pas.
  Sur Android, Retour pressé sur l'écran de connexion renonce à l'article : la
  reconnexion montre la liste (sauf article venu d'un lien extérieur, rouvert).
- **Connexion OIDC** : la reconnexion quitte la page ; le lien est gardé dans
  `sessionStorage` (`frirss_pendingArticleLink`, une seule lecture, effacé aussitôt)
  puis suivi au retour. Rien n'est gardé si le lien est absent ou invalide. Il
  s'ouvre aussi quand la session d'un autre compte était en place au retour
  (`App.oidcLink.test.tsx`) : il attend le serveur du nouveau compte. ⚠️ Pas si le
  cookie du retour est caché à la page (`HttpOnly`) : le lien est alors lu sous
  l'ancienne session, encore ouverte le temps de la question.
- **`replaceState` seulement** : l'adresse est réécrite sans jamais ajouter
  d'entrée d'historique, et `history.state` est conservé (le retour d'Android y
  lit `frirssDepth`). Les boutons Précédent / Suivant du navigateur ne
  parcourent donc pas les articles : choix délibéré.
- **Réécritures regroupées** (`lib/addressWrites.ts`) : Safari refuse plus de
  100 `replaceState` en 10 s et lève une `SecurityError` ; tenir ↓ dans des
  articles lus faisait tomber l'app sur son écran d'erreur (1.12.0). Hors
  rafale, l'adresse change tout de suite (réserve de 8, une écriture rendue par
  400 ms) ; en rafale, une seule écriture 300 ms après le dernier changement,
  avec l'article ouvert à ce moment-là. Au pire 33 écritures en 10 s. Un refus
  du navigateur ne remonte jamais : l'écriture est retentée chaque seconde
  (15 fois au plus). Une écriture en attente part au `pagehide`, pour qu'un
  rechargement rouvre l'article où l'on était.
- **Une entrée, une adresse** (Android) : l'article ouvert a sa propre entrée
  d'historique, et son adresse s'écrit sur celle-là, une fois l'entrée poussée
  (`afterBackLayers`) ; l'entrée de la liste garde `/`. Écrite avant, elle
  restait sur les deux, et Retour après un arrêt de Chrome rechargeait
  l'article. Hors Android, rien n'est poussé et l'adresse s'écrit aussitôt.
- **Recalage au `popstate`** : l'entrée de la liste d'un lien venu d'une autre
  app porte encore l'adresse de l'article. À chaque `popstate`, l'adresse est
  recalée sur l'état des stores (une microtâche après le `popstate` des
  couches).
- **Retour avant l'arrivée de l'article** (Android, page rechargée, article
  venu d'un lien compris) : la liste
  s'affiche et le lien est abandonné sans message (`abandonOpenById` : une
  réponse en vol n'ouvre plus rien). Un retour qui ferme une feuille ouverte
  pendant l'attente ne ferme qu'elle : le lien suit son cours.
- **Ce qu'est le nombre** : l'identifiant d'entrée FreshRSS, soit l'instant de
  réception en microsecondes, propre à chaque serveur. Il disparaît avec
  l'article quand FreshRSS le purge (le lien donne alors « Article
  introuvable »).
- **Ouverture** : un article déjà dans la liste s'ouvre tel quel ; sinon il est
  demandé au serveur (`getItemsByIds`), et seul l'article demandé s'ouvre.
- **Sans réponse de FreshRSS** (réseau coupé, panne, portail ; 1.12.0,
  `keptArticle`, `articleFind`) : la copie gardée hors ligne s'ouvre, cherchée
  sur le disque, puis dans la liste affichée et les vues en mémoire, sous le
  compte et le serveur actifs seulement. De plusieurs copies, celle de la liste
  lue le plus récemment : une vieille liste d'accueil ne cache pas l'étoile ou
  l'état lu que le flux, relu depuis, connaît. Recharger la page avec un article ouvert le
  rouvre donc aussi hors ligne. FreshRSS qui répond a toujours le dernier mot :
  un article supprimé reste « introuvable », même gardé. Sur un réseau muet, la
  copie ne s'ouvre qu'au bout du délai de la demande (75 s).
- **Limites** : sur iPhone, un lien externe s'ouvre dans Safari, pas dans
  l'application installée ; pas de bouton « copier le lien » (l'adresse du
  navigateur suffit) ; hors ligne, un lien vers un autre serveur que l'actif ne
  s'ouvre pas (la liste des serveurs ne se lit pas).
- **Où** : `src/lib/articleLink.ts` (`parseArticleLink`, `formatArticleLink`,
  garde OIDC), `src/hooks/useArticleLink.ts`, `openArticleById` dans
  `src/stores/feedStore.ts`, signaux posés par `App.tsx`.

### Ordre des articles
Plus récents d'abord (défaut) ou **plus anciens d'abord**. Réglage global dans
Préférences → Lecture (synchronisé), surchargeable **par flux** depuis le menu
contextuel du flux, sous le sélecteur de disposition. Demandé dans l'issue #20
par un lecteur qui lit dans l'ordre de parution.

- **Par serveur** (1.8.0) : l'ordre et la disposition d'un flux se rangent sous
  `<serveur>|<flux>` dans `feedSettings` (`serverViewKey`, `src/lib/feedOverride.ts`) :
  FreshRSS numérote les flux par serveur, et `feed/12` n'est pas le même flux d'un
  serveur à l'autre. Les réglages de la version publiée, sans serveur, restent lus sur
  tous les serveurs, comme avant, tant qu'on n'y touche pas : à un seul serveur, rien ne
  change. Toute écriture retire, pour ce flux et ce champ, l'entrée sans serveur, sinon
  elle ressortirait sous un « Défaut » ; l'autre serveur perd donc ce flux-là. L'entrée
  rangée passe devant : une valeur posée ensuite depuis un appareil encore en 1.7 ne se
  voit pas en 1.8 sur ce flux. Un serveur supprimé puis rajouté reçoit un nouveau numéro :
  son ordre, sa disposition et ses choix d'aléatoire ne reviennent pas (`PUT /servers/:id`
  modifie un serveur sans ce défaut), et les anciennes clés restent dans `feedSettings`
  et `randomViews`.
  ⚠️ Ne pas déplacer les anciens réglages d'office. Un rattachement au serveur actif a
  été écrit puis retiré avant la 1.8.0 : `feedSettings` part en bloc, donc l'envoyer
  effaçait les réglages des autres appareils, et ne pas l'envoyer gravait les réglages
  d'un serveur sous le numéro d'un autre au premier geste.
  ⚠️ L'article complet et les choix d'IA par flux restent, eux, communs aux serveurs.
- **Où** : `src/lib/effectiveOrder.ts` — toujours résoudre par
  `effectiveOrder()` (surcharge du flux ?? global), jamais en lisant
  `articleOrder` ou `FeedSetting.order` directement ; `uiStore.articleOrder`,
  `setArticleOrder`, `setFeedArticleOrder` (pas `setFeedOrder`, qui range les
  flux d'une catégorie) ; `ReadingTab.tsx`, `Sidebar.tsx` (`FeedOrderPicker`)
- **C'est FreshRSS qui livre l'ordre, pas FriRSS qui trie.** La liste se charge
  page par page : trier localement ne réordonnerait que les pages déjà reçues,
  et les plus anciens d'un flux sont sur la dernière. `getStreamContents()`
  envoie `r=o` (`src/api/feeds.ts`), que l'API greader de FreshRSS traduit en
  `ASC`, continuation comprise. Rien n'est écrit chez FreshRSS.
- **L'ordre fait partie de la vue** : `viewKey` du `feedStore` le porte
  (`feed:filter:oldest`, écrite et relue dans `src/lib/viewLists.ts` :
  `viewListKey`, `parseViewKey`), donc cache mémoire, liste hors-ligne et cache
  serveur (clé = URL complète) ne mélangent jamais les deux sens. L'ordre par
  défaut garde l'ancienne forme de clé.
- **Changer l'ordre recharge la vue** — c'est l'appelant qui le fait
  (`chooseOrder.ts` pour la section Lecture et la liste, `loadArticles()` depuis
  le menu du flux quand ce flux est affiché), pas le store : `uiStore` ne peut pas importer `feedStore`.
  Un nouveau point de réglage doit le faire aussi.
- **Piège — « Marquer au-dessus / en dessous »** : les libellés sont des
  positions, mais `markReadRelative()` raisonne en entrées plus récentes /
  plus anciennes. En ordre inverse, « au-dessus » désigne les plus anciens :
  `entryDirection()` (`effectiveOrder.ts`, testé) fait la traduction dans
  `ArticleList.tsx`, aux deux appels (menu et boîte de confirmation). Sans
  elle, l'action marquerait l'autre moitié.
- **Bandeau « N nouveaux articles »** : il suit le sens de la liste (issue
  #44). En ordre inverse, les nouveautés sont en bas : voir « Bandeau
  « nouveaux articles » », « Du plus ancien au plus récent ».
- **Non suivis par l'ordre, à dessein** : la recherche (`searchCorpus`, date
  décroissante), la préparation hors-ligne et le worker de cache (Modèle B),
  qui ne connaissent que l'ordre par défaut — un lecteur en ordre inverse ne
  profite pas du cache chaud du worker. La préparation lit donc toujours
  l'ordre par défaut et range sous sa propre clé (`<flux>:prepared`), jamais
  sous `:oldest` : elle y rangeait une liste du plus récent au plus ancien,
  servie telle quelle à une vue qui demandait l'inverse. Hors ligne, la vue en
  ordre inverse se sert de cette liste, retournée (`offlineViewList`, voir
  « Hors-ligne et PWA »).


#### Changer l'ordre et le tri depuis la liste
Les deux réglages se changent aussi sans ouvrir les Préférences, avec les mêmes
textes et le même effet.

- **Ordinateur et tablette** : un bouton « deux flèches » ferme la piste
  d'options, dans les trois dispositions, et ouvre un petit menu : l'ordre, un
  filet, « Trier par », une coche sur le choix en cours. Un choix ferme le menu.
  C'est `Popover` (flèches, Échap, clic dehors, retour d'Android, jamais sur son
  bouton), rendu sous `<body>`. La bulle du bouton dit l'ordre en cours.
- **Téléphone** : deux rangées en bas de la feuille « Options », qui reste ouverte.
- **Un flux qui a son propre ordre** (menu de la barre latérale) : le choix change
  l'ordre de CE flux, sinon rien ne bougerait à l'écran ; le titre devient « Ordre
  de ce flux ». Ailleurs, c'est le réglage général. Le tri est toujours général.
- **« Anciens d'abord »** : « Trier par » est pâle et inerte, la publication ne
  valant que pour « Récents d'abord ». Inerte plutôt que retiré : la feuille du
  téléphone changerait de hauteur sous le doigt.
- **Absent pendant un tirage et une recherche**, qui ont leur propre ordre.
  Présent partout ailleurs : Favoris, « À lire plus tard », catégories et
  étiquettes suivent l'ordre (`viewOrder`).
- **Masquable** (`optOrder`) ; palette : l'ordre et le tri qui ne sont pas en
  cours (`order:<ordre>`, `sort:<tri>`), sous les mêmes conditions.
- **Où** : `src/lib/chooseOrder.ts` (`chooseOrder` et `chooseSort`, aussi pour les
  Préférences ; `chooseListOrder` pour la liste), `src/hooks/useOrderChoices.ts`,
  `src/components/ArticleList/OrderMenu.tsx`. Tests : `chooseOrder.test.ts`,
  `ArticleList.order.test.tsx`.

#### Trier par date de réception ou de publication
Réglage global « Trier par » (1.12.0, issue #42) dans Préférences → Lecture,
sous « Ordre des articles » : **date de réception** (défaut, l'ordre de
FreshRSS) ou **date de publication**. Avec la publication, un article arrivé
en retard se range à sa date au lieu de monter en haut de la liste. Le réglage
ne vaut que pour « Récents d'abord ».

- **Où** : `uiStore.articleSort` / `setArticleSort` (`ArticleSort`,
  `src/lib/effectiveOrder.ts`) ; le réglage dans `ReadingTab.tsx`. Avec
  « Récents d'abord », l'ordre de la vue devient `published`
  (`effectiveListOrder`) : une autre liste, gardée sous sa propre clé
  (`…:published`), en mémoire comme hors ligne.
- **Changer le critère remet la liste à zéro, puis la recharge**
  (`reloadForSort` du store, appelé par les Préférences ET par un réglage
  arrivé d'un autre appareil, `prefsSync`) : la liste gardée en mémoire sous
  le nouveau critère s'affiche tout de suite ; sinon la liste et sa suite sont
  vidées avant le chargement (comme à l'entrée dans un tirage), et une page en
  vol de l'ancienne liste est jetée (`listGeneration`). Avant ce correctif, un
  rechargement raté (hors connexion) laissait l'ancienne liste à l'écran : sa
  suite `pub1:` partait au défilement vers FreshRSS, et un geste la rangeait
  sous la clé de l'autre critère. Pendant un tirage, rien ne bouge ; pendant
  une recherche, elle se complète comme d'habitude. Le drapeau
  `listReceptionOrder` se recalcule aussi dès que le critère change (abonnement
  du store à `articleSort`), sans rechargement : une vue « Anciens d'abord »
  montre ou retire sa ligne « Ordre de réception » quand le réglage arrive d'un
  autre appareil.
- **La lecture triée** (`publishedPage` dans `src/api/feeds.ts`, règles pures
  dans `src/lib/publishedOrder.ts`) : une lecture virtuelle derrière
  `getStreamContents`, sur le modèle de « Toutes les étiquettes ». Elle lit les
  pages de FreshRSS (toujours en ordre de réception), les trie par la clé
  `min(publication, arrivée)` puis l'arrivée et l'identifiant, et ne rend que
  ce dont la place est sûre : tout ce qui reste à lire est arrivé avant le plus
  ancien de la page, donc se trie en dessous du seuil (l'arrivée la plus
  ancienne de la page). Le reste attend en **réserve**. Elle lit jusqu'à avoir
  **20** articles sûrs (`PUBLISHED_MIN_OUT`), par lectures de **50**, puis
  **200**, puis **1 000** quand rien ne sort (`PUBLISHED_READ_SIZES`, un flux
  ajouté ou un import), et ne rend jamais une page vide avec une suite, sauf
  devant une suite qui n'avance pas (plus bas). À la
  fin du flux, toute la réserve sort. La première lecture garde l'adresse
  d'aujourd'hui (cache du serveur, « cache seul » du premier affichage, où rien
  de plus grand ne se lit). Le préchargement (`prefetchView`) s'en tient à une
  seule lecture de 50 (`singleRead`) : survoler des flux après un import ne
  fait pas relire 1 250 articles par flux. Une suite qui n'avance pas (page
  vide, même suite) s'arrête là : ce qui a déjà pu sortir est rendu ; si rien
  n'a pu sortir, la page est vide et garde sa suite avec sa réserve, et la
  liste affiche son message habituel puis réessaie au geste suivant.
- **La suite `pub1:` porte la réserve** : la suite de FreshRSS et les
  identifiants (décimaux) des retenus, encodés dans une continuation opaque.
  Une liste gardée garde donc sa réserve sans rien de plus dans le store. À
  chaque reprise, les retenus sont relus (`getItemsByIds`, en parallèle de la
  page suivante) avec leur état à jour ; un retenu sorti de la vue entre-temps
  est écarté : lu sous « Non lus », étoile retirée dans Favoris, étiquette ôtée
  dans « À lire plus tard » (relu par son identifiant, il revenait en
  défilant, encore étoilé à l'écran, jusqu'à la 1.12.0). Une suite `pub1:` n'est jamais envoyée à FreshRSS :
  arrivée dans une lecture ordinaire (critère ou ordre changé entre deux
  pages), elle vaut « pas de suite ».
- **L'heure affichée suit la clé** : dans une liste triée, `published` d'une
  ligne est ramené à son arrivée quand le flux la date après elle, pour que les
  heures affichées descendent toujours ; les séparateurs de date regroupent
  sur cette même valeur. La bulle « Publié le … » montre cette valeur aussi.
- **Retour sur l'onglet** (`silentRefresh`) : une liste triée n'est pas dans
  l'ordre des identifiants, `mergeRefreshedPage` ne peut pas la recoudre. Tout
  en haut (`noteListAtTop`) et sans article ouvert, la page relue la
  **remplace** ; sinon **aucune ligne ne bouge** et rien n'entre (la pastille
  « N nouveaux articles » garde son compte). Seules partent les lignes qui ont
  quitté la vue (`dropGoneRows`, `src/lib/refreshMerge.ts`) : celles arrivées
  dans ce que la page relue et sa réserve couvrent, et absentes des deux. Une
  page relue **sans suite** couvre tout le flux : toute ligne absente part,
  quelle que soit son arrivée (l'article ouvert reste, `keepOpenRow`). Les
  lignes plus anciennes que cette couverture gardent leur état affiché
  jusqu'au prochain retour en haut ou rechargement.
- **Tirer pour recharger** (téléphone, tablette) et la pastille rechargent une
  liste triée **depuis le haut** (`loadNewArticles`) : la relecture discrète
  n'y ferait rien entrer quand la liste est défilée ou qu'un article est
  ouvert. Ailleurs, le geste garde `silentRefresh`.
- **Ligne « Ordre de réception »** : quand le réglage demande la publication
  mais que la liste montrée est dans l'ordre de réception, `ArticleList.tsx`
  affiche une ligne discrète en tête de la zone défilante (clé
  `articleList.receptionOrderNote`), avant la première bande de date. Texte
  simple, sans bouton ni `role="alert"` ; rien n'est rendu sinon, donc aucun
  décalage. Jamais pendant une recherche ou un tirage, jamais avec le tri par
  réception.
- ⚠️ **« Anciens d'abord » reste dans l'ordre de réception** : le sens inverse
  n'est pas trié par publication, la ligne le dit, et ses requêtes sont
  exactement celles de la date de réception. Idem pour une liste préparée hors
  ligne.
- ⚠️ **Renoncement** : au-delà de **2 000** articles en réserve
  (`PUBLISHED_HELD_MAX`, import massif), la lecture rend tout ce qu'elle a en
  main en ordre de réception, avec la suite de FreshRSS telle quelle, et la vue
  continue en ordre de réception (`receptionOrder`, ligne « Ordre de
  réception »). Limite connue : cette page peut compter plus de 2 000 lignes
  d'un coup. Pendant le défilement, le haut déjà affiché reste trié et la
  suite vient dessous en ordre de réception ; le drapeau vaut alors pour toute
  la liste. Un identifiant d'article illisible (pas un horodatage) fait aussi
  renoncer, sans rien perdre : un retenu doit pouvoir se relire par son
  identifiant décimal.
- ⚠️ Un article arrivé en retard est placé à sa date, donc parfois sous des
  articles déjà lus : c'est voulu, ce n'est pas un article perdu.

### Affichage aléatoire
Un bouton de la barre de liste (issue #27) tire au hasard des articles de la vue
affichée, comme l'ordre aléatoire de FreshRSS : un tirage et pas une suite stable.
Un nouveau tirage peut ramener un article. Le bouton suit toujours « Non lus »,
en icône sur téléphone et en toutes lettres ailleurs. En 3 colonnes comme en 2
colonnes (tablette, article ouvert), si la ligne déborde, « Rechercher » cède son
mot le premier, puis lui, et seulement alors (`useToolbarFold`, le même que la barre
du lecteur, `.list-actions`, `data-cede`) ; en dernier recours, elle passe à la
ligne, boutons compris. Un trait séparateur resté alors seul au bout d'une
ligne (le trait après le titre en tablette, quand le groupe d'actions passe
dessous) ou en tête de la suivante est marqué `data-orphan` par la même
mesure (`src/lib/orphanSeparators.ts`, traits repérés par
`data-toolbar-sep`) et rendu invisible — `visibility: hidden`, pas
`display: none`, pour ne pas changer le passage à la ligne qu'on vient de
mesurer (1.9.0). En 2 colonnes, le titre et le compte de non-lus vivent dans
la barre : la mesure se refait aussi quand ils changent (dépendances de
`useToolbarFold`), un autre titre déplaçant le passage à la ligne sans
changer la taille de la barre — les traits restaient marqués selon l'ancien
(relecture 1.9.0, `ArticleList.toolbar.test.tsx`). ⚠️ Mesuré et pas un seuil : la longueur
des mots change avec la langue, et une requête `@container` à 430 px retirait
« Random » qui tenait. Placé sur la ligne du titre, sans texte, le bouton ne se
trouvait pas.

- **Où** : `src/lib/randomDraw.ts`, `drawRandomList` et `setRandomView` dans
  `src/stores/feedStore.ts`, `getStreamIdsSince` et `getItemsByIds` dans
  `src/api/feeds.ts`, `ArticleList.tsx`, `RandomViewSettings.tsx`.
- **Le choix reste, vue par vue et serveur par serveur** : le bouton est le réglage
  (`randomViews`, synchronisé, clé `<serveur>|<vue>` par `randomViewKey`, vue vide pour
  l'accueil), pour un flux, une catégorie, une étiquette ou l'accueil. ⚠️ Pas dans
  `feedSettings` : `feed/12` ne désigne pas le même flux d'un serveur à l'autre, et
  l'accueil de l'un n'est pas celui de l'autre. Changer de serveur applique les choix de celui-ci. La vue se rouvre en tirage à chaque visite et après un rechargement ;
  l'éteindre retire le réglage. « Ordre de ce flux », dans le menu du flux (clic
  droit), propose aussi Aléatoire. Une vue est en tirage si son réglage le dit, si le
  filtre le permet et s'il y a du réseau (`opensRandom`), à chaque ouverture : hors
  ligne ou serveur muet (pas de réponse, 502, 503, 504), elle s'ouvre normalement avec
  sa liste gardée, et le réglage attend. Une autre réponse (500, refus) se dit, avec
  « Réessayer ». ⚠️ Un réglage allumé ne suffit pas à déclarer un tirage : la liste
  affichée peut être normale, et seul un tirage réel pose `randomView`. **Le choix suit** une étiquette ou une catégorie renommée
  (`moveViewRandom`). ⚠️ Un bouton valable pour la seule visite ne répondait pas à la
  demande : le choix doit rester fixe. ⚠️ Pas un ordre : `effectiveOrder` n'en sait
  rien, pour que clés de vue et listes gardées ne bougent pas. Le menu choisit l'un
  ou l'autre ; le bouton laisse `order` en place pour le jour où on l'éteint.
- **Réglages** : Préférences → Lecture, sous-partie « Aléatoire », synchronisés :
  `randomCount` (champ libre, 1 à 500, 20 par défaut) ; ancienneté maximale,
  `randomWindowAmount` (champ libre, vide ou 0 = tous) et `randomWindowUnit`
  (heures ou jours). Une valeur synchronisée illisible revient au défaut.
  **Une saisie s'enregistre en sortant du champ** ou en fermant le panneau, jamais
  à la frappe : « 501 » laissait 50 en route. Une saisie invalide rend la valeur
  retenue. ⚠️ `type="number"` rend une valeur vide pour « e » ou « - » : sans
  `validity.badInput`, elle passait pour un champ vidé et élargissait le tirage à
  tous les articles, en silence.
- **Comment** : l'API greader ne sait pas ce tri (`r` n'a que deux sens). Le tirage
  relève les identifiants de la vue (`stream/items/ids`), au plus
  `RANDOM_MAX_IDS` = 10 000, en tire `randomCount`, charge ces articles
  (`POST stream/items/contents`, par 100) et refait l'ordre du tirage, FreshRSS les
  rendant triés par identifiant.
- **L'ancienneté se lit dans l'identifiant d'entrée**, l'heure d'arrivée dans
  FreshRSS (`randomCutoffUsec`). ⚠️ Pas `ot` : FreshRSS le lit comme « publié après
  OU modifié après », et un vieux billet corrigé s'y glisserait.
- **L'état affiché** (`randomView`) suit la vue et son réglage : il survit à Tous ↔
  Non lus, où il refait un tirage, s'interrompt à Favoris, À lire plus tard et le
  temps d'une recherche, et revient ensuite. La déconnexion l'éteint. Le changement
  de serveur applique aussitôt le choix de l'accueil du nouveau serveur. Un tirage de
  l'accueil sans abonnements les lit lui-même : ils désignent le flux, et sans eux le
  tirage lirait les flux masqués (`drawRandomList`). `openHome` lit le choix quand aucune vue n'est mémorisée, et `syncRandomView` le recale au
  démarrage si les préférences changent le choix de la vue déjà ouverte, abonnements
  chargés ; sinon le choix s'applique à sa prochaine ouverture. Un réglage reçu d'un autre appareil en cours
  de session attend la prochaine visite : la liste ne change pas sans geste. Absent
  sous Favoris et À lire plus tard : les favoris d'un flux sont filtrés côté client.
  Hors ligne, le bouton ne s'active pas, mais reste cliquable pour en sortir.
- ⚠️ **Un tirage ne se range jamais.** `persistCurrentView` s'abstient dans ce mode,
  et `drawRandomList` n'appelle ni `memSet` ni `listPut` : un tirage sous la clé de
  la vue fausserait sa lecture normale, en ligne comme hors ligne. `loadMore` jette
  sa page dès qu'un tirage est affiché, par quelque chemin qu'on y soit entré : elle
  s'y ajoutait et rangeait le mélange. Une réponse normale en vol est jetée aussi
  (`sameView`, `silentRefresh`), et ne relâche pas l'attente du tirage. Lu, favoris
  et file hors ligne suivent leur chemin habituel, `reportOnLists` compris.
- **La liste ne change que sur un geste** : bouton « Nouveau tirage » en fin de
  liste (le squelette l'emporte : il donne d'abord le focus à la liste, sinon
  le clavier retombait sur `<body>` — 1.9.0 ; de même pour « Nouveau tirage »
  et « Réessayer » de l'écran vide), Rafraîchir (une fois, à la fin de la relève), tirer-pour-rafraîchir, après
  ses compteurs. `silentRefresh` et un changement d'ordre, ici ou reçu d'un autre
  appareil, s'abstiennent : un tirage ne dépend pas de l'ordre. Le bandeau des
  nouveaux articles se tait (`newInView` reste à 0).
- **Un tirage repart du haut** : un effet remet `scrollTop` à 0 à chaque
  `randomDraw`, en mode aléatoire seulement. ⚠️ `scrollKey` n'y suffit pas : il
  ne remonte rien, et l'ancrage de défilement de Chromium ramenait au bas de la
  liste, le tirage s'affichant par sa fin dès que le squelette débordait. En
  sortant du mode, la liste normale retrouve sa position (`listScrollMem`) ;
  depuis 1.9.0, la restauration par vue (voir « Liste d'articles ») remet
  aussi chaque tirage en haut, une fois son contenu arrivé.
- **Tirage vide** : ni « Tout est lu » ni l'allure d'une réussite, il peut rester
  des milliers d'articles (cinq lignes lues sous Non lus vident un tirage de cinq).
  L'écran propose « Nouveau tirage ».
- **Masqués dans ce mode** : « Tout lu » et son pied de liste, gardés aussi dans le
  store car l'écriture viderait toute la vue ; « Marquer au-dessus / en dessous » ;
  les séparateurs de date, qui alterneraient à chaque ligne.
- **Bouton masqué** (Préférences → Mise en page, desktop) (1.9.0) : rien ne
  disait qu'un tirage était en cours, la liste paraissait en désordre. Une
  pastille `RandomChip` (`.random-chip`, mêmes couleurs que le compte de
  non-lus, à côté de lui) dit « Aléatoire » à côté du titre, en 2 comme en
  3 colonnes ; la toucher quitte le tirage (croix, infobulle
  `palette.randomOff`, 24 px de haut au moins pour le doigt sur iPad
  paysage). Elle disparaît avec son clic : **le focus passe à la liste**,
  comme au pied du tirage, au lieu de retomber sur `<body>` (relecture
  1.9.0). Son nom accessible commence par le mot affiché, suivi de
  « Quitter le tirage aléatoire » en texte masqué : un `aria-label` l'aurait
  remplacé (WCAG 2.5.3). Absente hors tirage et quand le bouton est visible
  (il est enfoncé) ; téléphone et tablette montrent toujours le bouton. Barre
  de la liste entière masquée : pas de titre, donc pas de pastille ; reste la
  palette. **Dans la palette**, la commande dit son effet comme les filtres :
  « Afficher un tirage aléatoire » / « Quitter le tirage aléatoire »
  (`palette.randomOn` / `palette.randomOff`) — « Aléatoire » au libellé fixe
  faisait sortir du tirage sans le dire.
- **Limite** : au-delà de 10 000 identifiants, « tous » veut dire les plus récents.
- **320 px** : six boutons sur la barre, mesuré sans débordement. Leur largeur
  dépend du titre : 40 px avec un titre court, 19 px avec un titre long, comme
  avant ce bouton.
### Visibilité par flux (réglage FreshRSS)
FreshRSS règle, par flux, où il apparaît : *flux principal*, *sa catégorie
seulement*, *sa propre vue seulement*, ou *caché*. FriRSS honore ce réglage
dans ses vues d'accueil (Tous les flux / Non lus) **sans réglage propre** :
c'est celui de FreshRSS qui fait foi, comme dans l'interface de FreshRSS.
Demandé dans la discussion #18.

- **Où** : `src/lib/mainStream.ts` — `homeStreamId()` (le flux de l'accueil),
  `inMainStream()`, `homeUnreadTotal()` (le badge) ; `Subscription.priority`
  lu depuis `frss:priority` dans `src/api/feeds.ts` ; `viewFeedIds()`
  (`src/lib/newArticles.ts`) pour le bandeau « N nouveaux » ; `server/worker.ts`
- **Deux flux greader, pas un filtre local.** `reading-list` = « tout sauf
  caché ». `user/-/state/org.freshrss/main` (FreshRSS **1.28+**) = « ce qui a
  demandé le flux principal » (priorités `main` et `important`). L'accueil
  charge ce second flux : pages, filtre Non lus, recherche, continuation.
- **Les écritures suivent le même flux — c'est le point qui compte.** « Tout
  lu » sur l'accueil vise `org.freshrss/main`, que FreshRSS borne par la
  priorité : un flux « catégorie seulement » n'est jamais marqué lu depuis
  Tous les flux. « Au-dessus / en dessous » lit ses identifiants
  (`stream/items/ids`) et envoie sa borne sur ce même flux. L'instantané
  d'annulation aussi. Tout passe par `resolveSearchStreamId(…, subscriptions)`
  ou `homeStreamId()` : ne jamais réécrire `reading-list` en dur.
- **Le badge de l'accueil, la pastille d'en-tête de la liste et le compte de
  la boîte « Tout lu »** n'additionnent que les flux du flux principal
  (`homeUnreadTotal`, `viewUnreadCount`) ; avant, ils additionnaient tout et
  promettaient des articles que la liste ne montrait pas. Piège rencontré au
  premier essai : le badge était juste (4325) et l'en-tête encore à 4865 —
  deux sommes écrites à deux endroits. Une seule porte désormais.
- **Piège — la mise à jour optimiste de « Tout lu »** mettait *tous* les
  compteurs locaux à zéro sur l'accueil, Zoomit compris, alors que FreshRSS
  l'avait laissé intact : le badge mentait jusqu'au relevé suivant. Elle ne
  touche plus que `mainStreamFeedIds()` ; les clés dérivées (étiquettes,
  total) attendent le relevé de la minute. Vu en vrai le 2026-10-13.
- **Piège — le démarrage.** La vue restaurée à l'ouverture était choisie
  AVANT que les abonnements soient là : `resolveSearchStreamId(…, [])` retombe
  sur `reading-list`, et les flux « catégorie seulement » s'affichaient à
  l'accueil jusqu'au premier clic (vu le 2026-10-14 sur dev, Zoomit présent
  après rechargement, absent après un clic sur Non lus). L'effet de démarrage
  (`App.tsx`) attend maintenant `restoreSubscriptionsSnapshot()` — l'instantané
  hors-ligne des abonnements, lecture locale de quelques millisecondes, qui
  porte les priorités — avant de sélectionner la vue. Un tout premier
  lancement sans instantané part encore sur `reading-list` ; le chargement
  direct des abonnements suit, et le lancement suivant est juste.
- **Repli automatique, FreshRSS < 1.28** : aucun abonnement ne porte de
  priorité → `reading-list` partout, comportement inchangé. La détection se
  fait sur les abonnements, pas sur un numéro de version ; les flux cachés ne
  sont pas renvoyés du tout par l'API, à aucune version.
- **Ce qui ne suit pas la visibilité, à dessein** : les vues de catégorie
  (FreshRSS y inclut ses flux « catégorie seulement », comme chez lui),
  Favoris et À lire plus tard (des sélections transversales, pas des flux).
- **Worker de cache** : préchauffe `org.freshrss/main` *et* `reading-list`,
  ne sachant pas la version du serveur ; le flux inconnu répond 400 et est
  sauté.
- **Pas de marqueur dans la barre latérale** pour les flux hors flux principal
  — à ajouter si le besoin se montre.

### Adaptation aux formats
`useBreakpoint()` renvoie `mobile` / `tablet` / `desktop`. Sur mobile, navigation
par onglets et pile de vues ; un basculement manuel permet à une tablette
d'adopter la disposition mobile.

- **Où** : `src/hooks/useBreakpoint.ts`, `src/components/MobileDrawer.tsx`, `src/components/MobileStack.tsx`
- **Règle** : conditionner le **survol** à `(hover: hover)`, jamais à la largeur —
  une tablette avec trackpad est un pointeur fin. Cibles tactiles ≥ 44 pt.
  Tenue partout depuis 1.11.2 : `future.hoverOnlyWhenSupported` dans
  `tailwind.config.js` pour les classes `hover:`, et chaque règle `:hover` de
  `src/styles/index.css` sous `@media (hover: hover)` (garde-fou
  `src/styles/hoverOnlyWithPointer.test.ts`, qui n'excepte que les ascenseurs
  dessinés et les règles qui annulent un survol). Avant, le survol restait
  appliqué après un toucher : ligne teintée comme l'article ouvert, carte de
  grille soulevée, lignes décalées sur une tablette en paysage (disposition
  « ordinateur », hors de portée des exceptions `data-layout`).
  **Sans survol, c'est l'appui qui répond** : `.hover-tint:active` et ses
  variantes, `.article-row:active` (teinte du survol, 70 ms après le contact
  pour qu'un défilement ne fasse pas clignoter la ligne, et pas pendant l'appui
  sur un de ses boutons), `.article-card:active` (`scale(0.98)`).
- **Champs à 16 px** (pas de zoom d'iOS à la saisie) : sous 768 px de large,
  **et** sur un téléphone tenu en paysage (`(pointer: coarse) and (max-height:
  500px)` — un iPhone récent couché fait 844 à 956 px). Un iPad garde ses champs.
- **Geste retour Android** (`src/lib/historyLayers.ts`, testé ;
  `src/hooks/useAndroidBack.ts`) : chaque surface qui recouvre l'écran pousse
  une entrée d'historique, et un retour (geste depuis le bord, bouton
  Précédent) ferme la couche du dessus, **elle seule** ; un retour sans couche
  ouverte quitte l'app, comme toute app. Deux familles, un seul registre :
  - les **couches fixes** — recherche, article, Focus, tiroir des flux,
    Préférences — branchées dans `App.tsx` par `useAndroidBack`
    (`fixedBackLayers`), dans cet ordre de superposition (Préférences avant
    tiroir avant Focus avant article avant recherche).
    La **recherche** (1.12.0) est une couche à toute taille d'écran : le retour
    la ferme comme sa croix, au lieu de quitter l'app. Un article ouvert depuis
    les résultats se ferme d'abord et rend les résultats. Sur tablette,
    l'article déjà ouvert à côté de la liste se ferme aussi avant elle. La barre
    encore vide compte (`useSearchBarBack`, dans la liste) ; envoyer la
    recherche, ou en lancer une autre, garde la même entrée. Clavier affiché, le
    premier retour ne ferme que lui : c'est Android qui le fait.
    Test : `ArticleList.searchBack.test.tsx`.
    L'article et les Préférences sont des couches **à toute taille d'écran** :
    sur tablette, l'article ouvert à côté de la liste se ferme au retour et la
    liste reste ; le tiroir, seulement sous la disposition bureau, où la barre
    latérale n'en est pas un (issue #48 : sur tablette, le retour depuis un
    article quittait l'app). Le **mode Focus**, hors téléphone, est une
    quatrième couche, au-dessus de l'article : le retour quitte d'abord le
    Focus, comme Échap, puis ferme l'article (fermer l'article laissait un
    volet vide, sans liste ni barre d'outils, dont seul Échap au clavier
    sortait). Son entrée est poussée quand on l'active, par un toucher ou une
    touche : Chrome saute au retour une entrée poussée sans geste — un premier
    essai qui reprenait l'entrée de l'article après un retour refusé quittait
    l'app au retour suivant (mesuré sur l'émulateur). **Fermer l'article
    quitte le Focus** (`selectArticle(null)`, toutes tailles) : resté allumé,
    il revenait sans article quand la fenêtre repassait du format téléphone
    au grand format (tablette en écran partagé, téléphone qu'on couche),
    poussait alors son entrée sans geste, et le retour suivant quittait
    l'app ; au bureau, le bouton « Retour » du volet en 2 colonnes, en grille
    ou en « Liste » laissait le même écran vide. Les autres chemins qui vident
    l'article ouvert le quittent aussi (`leaveFocusWithArticle` : retrait de
    « À lire plus tard » dans sa vue, désabonnement de son flux, changement de
    serveur). Changer de vue en Focus ne ferme pas l'article par ce chemin :
    le Focus et sa couche restent, et le premier article de la vue s'ouvre
    (le volet est vide le temps du chargement). Filet pour tout autre cas :
    Focus allumé sans article, le volet vide propose « Quitter le mode
    Focus », un bouton atteignable au doigt et au clavier ;
  - les **surfaces flottantes**, au-dessus de toutes, la dernière ouverte
    d'abord : `useBackLayer(open, onClose)` est appelé par `BottomSheet`
    (menus d'options, feuille « More », menu d'article, d'étiquettes et menus de
    la barre latérale au format mobile, menus IA au doigt), `ConfirmDialog` (« Tout lu ? »,
    désabonnement…), `Popover`, `ArticleContextMenu` flottant,
    les menus flottants de la barre latérale, celui du sélecteur de serveurs, `SavedCategoryPicker`,
    `AddFeedDialog`, la palette de commandes, l'aide des raccourcis, la liste
    d'étiquettes du volet, le sélecteur de couleur des étiquettes et une
    recherche de réglage en cours (le retour l'efface).
    `src/lib/backLayerCoverage.test.ts` échoue si un composant rend une
    surface par portail sans la brancher (seul un `Popover` portalisé en est
    dispensé : il la porte). Avant la 1.9.0, seules les trois couches fixes
    existaient : le retour fermait l'app (ou l'onglet de Chrome) sous le menu
    d'un article, les Options ou « Tout lu ? », fermait l'article avec la
    feuille « More », et le tiroir en laissant le menu d'un flux à l'écran.
  Les entrées sont anonymes : chacune inscrit sa **profondeur** dans son état
  (`frirssDepth`), et un `popstate` ferme les couches du dessus jusqu'à ce que
  le reste tienne dans les entrées restantes. Les changements sont accordés
  **une fois par microtâche** : une entrée de feuille qui ouvre une
  confirmation (fermer + ouvrir) n'écrit rien, l'ouvrir-fermer-rouvrir de
  StrictMode pousse une seule entrée, une feuille fermée avec son article
  reprend ses deux entrées d'un seul `history.go(-2)`, et une ouverture
  pendant un retour en cours attend son `popstate` avant de pousser. Une
  confirmation **au travail** refuse le retour comme elle refuse Échap : elle
  reste, et **revient à son entrée** par un `history.go(1)` : l'entrée qu'elle
  avait poussée, sous le geste qui l'a ouverte, est toujours devant. Elle en
  poussait une nouvelle jusqu'à la 1.12.0 : poussée sans geste, Chrome sautait
  au retour l'entrée du dessous, et deux retours pendant « Tout marquer comme
  lu ? » quittaient l'app (défaut mesuré sur l'émulateur, réseau ralenti).
  Que Chrome Android suive bien ce `go(1)` reste **à vérifier sur un vrai
  appareil** (seul le modèle est testé). Filet : une traversée demandée par
  l'app qui ne livre pas son `popstate` en 3 s (`TRAVERSAL_TIMEOUT_MS`) est
  abandonnée, le registre reprend la profondeur de l'entrée courante et ne
  pousse rien sur-le-champ (une entrée poussée sans geste serait sautée) : le
  changement suivant, venu d'un geste, écrit ce qui manque.
  **Page reconstruite ou rechargée** (passage en sombre, taille d'affichage
  changée, « Actualiser », mise à jour de FriRSS) : les entrées de l'app sont
  encore là. Le registre les **reprend** au lieu d'en pousser : l'article que
  l'adresse rouvre retrouve la sienne, et un retour le ferme. Celles que rien
  ne reprend (Préférences, feuille, Focus, article introuvable ou hors ligne)
  sont rendues d'un seul `history.go`, une fois le lien réglé
  (`releaseBackLayers`, donc après la reconnexion si la session a expiré).
  **Session expirée, article ouvert** : son entrée est gardée pour lui
  (`holdBackLayers`) pendant que l'app recharge tout ; il la reprend en
  revenant, sans rien écrire dans l'historique.
  Poussée au démarrage, sans geste, l'entrée était sautée par Chrome et un
  seul retour quittait l'app ; sinon, chaque rechargement ajoutait un retour
  sans effet (1.12.0). Une entrée seule dans son onglet n'a rien à reprendre :
  les profondeurs repartent d'elle, comme avant.
  Le tiroir **ne s'ouvre jamais seul** : `sidebarVisible` est la préférence de
  la barre latérale du bureau (`true` par défaut), mais sous 1024 px elle pilote
  aussi le tiroir, qui s'ouvrait donc au chargement sur téléphone et au
  passage du bureau au téléphone. Le store démarre à `false` sous 1024 px et
  `useDrawerOffDesktop` (`src/hooks/useDrawerOffDesktop.ts`, testé) le referme
  hors bureau **sans persister** — la préférence du bureau reste intacte dans
  `localStorage` et est relue au retour sur le bureau. Ouvrir ou fermer le
  tiroir à la main ne la touche pas non plus (2026-10-23) : `toggleSidebar`
  et `setSidebarVisible` n'enregistrent que si `sidebarIsPreference` est
  vrai, ce que `useDrawerOffDesktop` pose sur le bureau seulement. Avant, un
  tiroir fermé sur tablette masquait la barre latérale au retour sur
  ordinateur (iPad qu'on tourne, fenêtre redimensionnée).
  **Toucher une vue dans le tiroir le ferme**, même celle déjà affichée
  (flux, catégorie, étiquette, Favoris et leurs catégories…) : il ne se
  fermait que si la vue changeait (1.12.0). Chevrons, appui long et mode
  réorganisation le laissent ouvert.
  Tiroir ouvert, **la page derrière est `inert`** (1.12.1) : ni Tab ni un
  lecteur d'écran ne l'atteint. À la fermeture, le focus revient au bouton qui
  l'a ouvert, sauf s'il est déjà posé ailleurs. Demander la recherche au clavier
  ferme le tiroir.
  Fermer depuis l'app (croix, doigt sur le fond, Échap, bouton retour en bas à
  gauche, démontage) reprend l'entrée par un retour synthétique : l'app
  reconnaît son `popstate` à la profondeur où il arrive, et il ne ferme rien.
  Une surface déjà fermée par un vrai retour ne reprend rien en se démontant.
  Avant la 1.6.0, le geste retour natif fermait l'app depuis un article
  (discussion #19, reproduit sur l'émulateur). ⚠️ **Android seulement, par
  plateforme** (`androidBackGesture(userAgent, maxTouchPoints)`), jamais par
  largeur d'écran. Sur une grande tablette (10 pouces et 8 Go), Chrome
  demande par défaut la version bureau des sites : son agent dit alors
  `X11; Linux x86_64`, sans « Android » (relevé sur l'émulateur, « Desktop
  site » coché), et le retour n'était plus pris en charge sur une Galaxy Tab
  S9 (issue #48). Un agent Linux avec un écran tactile compte donc comme
  Android ; un PC Linux tactile ou un Steam Deck en héritent (le retour du
  navigateur y ferme d'abord l'article) ; ChromeOS (`CrOS`, sans « Linux »),
  Windows, macOS et iOS non. Le reste
  du réglage Android (hauteur de l'écran, `useAndroidViewportHeight`) suit
  toujours `isAndroid` seul : le
  propriétaire a demandé qu'iOS ne bouge pas — l'iPhone n'a pas de bouton
  système et son balayage depuis le bord a sa propre sémantique. Les gestes
  gauche/droite (article suivant/précédent) sont inchangés : le retour, c'est
  le bord gauche, celui d'Android.
- **Barre d'état Android (app installée)** : sa couleur est `<meta
  name="theme-color">`, et Chrome teinte la barre de navigation à l'avenant.
  Une seule règle, `src/lib/statusBarColor.ts` (testée), appliquée par un
  effet dans `App.tsx` sur mobile et tablette : **la barre prend la couleur
  de la surface juste dessous** — `topbar-bg` si la barre des serveurs est
  affichée, sinon `panel-header-bg` (en-tête de liste), et `panel-bg` en
  lecture. Trois couleurs du thème déjà réglables : pas de réglage propre.
  ⚠️ Jusqu'en 1.6.0 la balise valait `#201f1b` en dur — la barre des
  serveurs, **masquée par défaut sur mobile** — d'où une barre noire sur un
  en-tête clair (discussion #19, vue sur l'émulateur Android 17) ; et
  `ReadingPane` la passait à l'accent en lecture, « pour Safari ». Décision
  du propriétaire (2026-10-13, option B) : jamais l'accent, la surface
  dessous, sans exception. **iOS n'est pas concerné** : sa bande est peinte
  par la page (`.safe-area-top`, décision du 2026-09-25), pas par cette
  balise.
  ⚠️ **Le plafond de Chrome** : en app installée, une couleur de luminosité
  HSL **> 0,94** est ignorée et Chrome retombe sur la couleur d'installation
  (celle du manifeste) — mesuré sur Android 17 par DevTools : `#e8e8e8`
  appliqué, `#f0f0f0` refusé, alors qu'en mode navigateur tout passe. Le
  thème par défaut (`#fafafa`, `#ffffff`) est dans la zone interdite :
  `clampForChromeWebapp()` ramène toute surface trop claire au plafond, teinte
  gardée (`#fafafa` → `#efefef`), et le `theme_color` du manifeste vaut ce
  même `#efefef` pour que le repli ne soit plus noir. C'est pourquoi la barre
  n'est jamais *exactement* blanche sur Android ; décision du propriétaire
  (2026-10-13) plutôt que l'accent. Le `background_color` du manifeste reste
  sombre : c'est l'écran de lancement, autre surface.
- **Hauteur de la coque sur Android** (`src/hooks/useAndroidViewportHeight.ts`,
  testé ; branché dans `App.tsx`) : `--app-height` reçoit `innerHeight` et
  suit `resize` ; `.app-shell` et `body` la lisent avant de retomber sur
  `100vh`/`100dvh`. Mesuré sur Chrome 145, app installée, Android 17 : la
  règle `height: 100vh` de la feuille se résolvait à 946 px pour une fenêtre
  de 890 px et gardait cette valeur — une règle `100vh` injectée après coup
  donnait 890. La colonne dépassait l'écran de 56 px et le bas de toute liste
  était inatteignable ; le pied « Tout marquer lu » l'a révélé (bouton coupé).
  ⚠️ Android seulement (`isAndroid`), jamais ailleurs : iOS garde ses unités,
  où `dvh` en app installée a déjà laissé une bande blanche (commentaire de
  `index.css`). La variable n'existe pas hors Android, donc les replis
  s'appliquent tels quels.
- **La même coque pour les trois dispositions** (`.app-shell`) : la hauteur
  visible (`100dvh`) dans un navigateur, `100vh` en app installée. La
  disposition « ordinateur » restait calée sur `100vh`, qui compte la barre du
  navigateur comme repliée : sur une tablette Android à l'horizontale dans
  Chrome (96 px) et sur un iPad Pro 13" vertical dans Safari (29 px), le bas de
  la barre latérale et la dernière ligne de l'article étaient hors d'atteinte
  (1.12.0). Un navigateur sans `dvh` (Chrome avant 108, Safari avant 15.4)
  garde `100vh` par un `@supports`. `shellHeight.test.ts` refuse tout écran
  calé sur `h-screen` ou `100vh` en dur.

- **Téléphone couché : rien sous l'îlot.** La page va d'un bord à l'autre de
  l'écran (`viewport-fit=cover`), et sur un iPhone tourné l'îlot (ou l'encoche)
  recouvrait boutons, vignettes et fins de lignes. Chaque surface qui touche un
  bord ajoute la largeur de l'encoche à sa marge (`--edge-l`, `--edge-r`,
  `index.css` ; classes `edge-px-*`, les marges de Tailwind plus le bord) : le
  **fond va jusqu'au bord, le contenu s'en écarte**. Liste, grille, volet de
  lecture et sa barre, article voisin pendant le balayage, tiroir, Préférences,
  recherche, feuilles du bas, bandeaux, menus flottants (`clampToViewport`).
  Côte à côte, seule la liste dégage la gauche et seul le volet la droite
  (`edge-r-inner`, `edge-l-inner`) : la place n'est pas perdue deux fois, et la
  liste garde sa largeur utile. Sans encoche (ordinateur, iPad, téléphone
  droit), les deux valent zéro et rien ne change.
  ⚠️ **Toute nouvelle surface collée à un bord** doit prendre `edge-px-*` au
  lieu de `px-*`, sinon elle repasse sous l'îlot.

### Raccourcis clavier
Navigation et actions au clavier, chaque raccourci réassignable. Gestes intégrés
non réassignables : Espace, Échap, double-clic (mode Focus), clic prolongé (ranger).

- **Où** : `src/hooks/useKeyboardNav.ts`, `src/components/ShortcutBar.tsx`,
  `src/components/ShortcutHelp.tsx`, Préférences → Clavier
- **Libellé d'une touche** : une seule fonction, `src/lib/keyLabel.ts`, pour
  la barre, l'aide-mémoire, les Préférences et l'infobulle de la barre
  latérale (1.8.0). Trois copies divergeaient : la barre écrivait « Suppr » en
  français dans toutes les langues, l'aide-mémoire « Esc » quand les
  Préférences disaient « Échap » ; et l'infobulle « Masquer la barre
  latérale » écrivait « (B) » en dur, faux après une réassignation.
- **Barre d'espace** (1.12.1, comme NetNewsWire) : article ouvert, elle descend
  d'un écran moins 12 % (`src/lib/pageArticle.ts`), et au bout ouvre l'article
  suivant ; Maj la fait remonter, sans changer d'article. Tenue, elle descend
  sans passer au suivant ; l'article complet encore attendu non plus.
  `useKeyboardNav` la reçoit, le volet y répond
  (`PAGE_ARTICLE_EVENT`). Un bouton ou un lecteur **atteint au clavier** garde sa
  touche ; un bouton qui n'a le focus que d'un clic le perd, sinon Espace le
  pressait de nouveau. Attribuée à une action par un ancien réglage, elle lui
  reste. Tests : `pageArticle.test.ts`, `useKeyboardNav.space.test.tsx`.
- **« Échap : Retour à la grille »** suit la disposition du flux affiché s'il a
  la sienne (`effectiveLayout`), comme la touche elle-même ; la mention lisait
  la disposition générale (1.12.0).
- **Masquable** (1.9.0) depuis Préférences → Mise en page → Barre des raccourcis,
  d'un seul interrupteur (voir « Barres personnalisables sur desktop »).
- **Barre du bas** : les deux entrées globales — palette (⌘K / Ctrl+K) et
  aide-mémoire (`?`) — sont poussées à droite derrière un séparateur et leur
  touche est en accent. Elles ne sont ni réassignables ni contextuelles,
  contrairement à tout ce qui les précède, et les mélanger le laisserait
  croire. Le libellé de la touche suit le clavier (`src/lib/platformKeys.ts`) :
  nommer ⌘ sur une machine qui n'a pas cette touche est la pire des deux
  erreurs.
  Elles se **cliquent** (1.11.2) : ce sont des boutons (`.shortcut-global`) qui
  ouvrent la palette et l'aide-mémoire — à la souris, ou sur une tablette sans
  clavier, rien d'autre de visible n'y menait. La barre garde sa hauteur : au
  doigt, la zone sensible s'étend au-dessus et au-dessous par un pseudo-élément.
- **Une seule ligne, jamais de défilement** (1.8.0) : à 1280 px avec un
  article ouvert, la barre débordait (barre de défilement horizontale, palette
  et aide poussées hors de vue). Les raccourcis du contexte vivent dans une
  zone d'une ligne (`data-shortcut-context`, `flex-wrap` + 19 px de haut —
  la touche en fait 18, plus son liseré — + `gap-y-2` qui pousse la rangée
  suivante hors de vue + `overflow: hidden`) : celui qui ne tient pas passe à la ligne suivante,
  rognée. L'ordre de `shortcutGroups` fait la priorité, **après Échap**,
  placé en tête parce qu'il est la seule sortie du mode Focus. Les deux
  globales restent hors de la zone, donc toujours visibles. Pur CSS, aucune
  mesure.
- **Résumer l'article (IA)** : `summarize`, touche `s` par défaut. Fonction
  conditionnelle : ni la barre du bas ni l'aide-mémoire ne la montrent tant que
  l'IA est éteinte ou inutilisable, et la touche est alors laissée au
  navigateur. Détails dans « Résumés et traductions par IA ». Les raccourcis
  enregistrés avant son ajout reçoivent sa valeur par défaut
  (`withDefaultShortcuts`) — **sauf si l'utilisateur l'a déjà donnée à une
  autre action** : elle arrive alors sans touche (`''`), à régler, plutôt que
  de disputer `s` à « Rechercher », qui passait avant et la laissait muette.
  Une action sans touche n'apparaît ni dans la barre du bas ni dans
  l'aide-mémoire ; dans les Préférences, son bouton dit « Aucune touche »
  (`preferences.shortcuts.unassigned`).
- **Traduire l'article (IA)** : `translate`, touche `t` par défaut. Même
  condition et même garde que `summarize` (la même ligne de
  `useKeyboardNav.ts` : ni ⌘T / Ctrl+T, ni Alt, ni touche maintenue). Elle
  traduit l'article ouvert, ou remontre sans requête sa traduction tenue si
  elle est dans la langue cible (dans une autre langue, une nouvelle demande
  part), et ne fait rien quand la traduction est déjà affichée. Même
  rattrapage des raccourcis enregistrés avant son ajout. Si l'utilisateur
  avait déjà mis `t` sur une autre action, cette action-là gagne (sa branche
  passe avant dans `useKeyboardNav.ts`) et l'aide-mémoire liste les deux
  actions sur `t` : en réassigner une.
- **Tout marquer comme lu** : `markAllRead`, **Maj+A** par défaut (discussion
  #40 ; la touche de Feedly et d'Inoreader, qu'on ne presse pas par accident).
  Le raccourci ne recopie rien : il demande à la liste si elle offre « Tout
  lu » (`probeToolbarCommands`) et lui fait exécuter sa propre commande
  (`runToolbarCommand('markAllRead')`), celle de son bouton — même
  confirmation si elle est activée, même bandeau « Annuler », même passage au
  flux suivant si l'option de l'issue #35 est allumée. Là où la liste ne
  l'offre pas (Favoris, À lire plus tard, pas de liste montée), la touche
  reste au navigateur. Sans répétition quand on la tient. Pas dans la barre
  du bas (pleine) ; listé dans Préférences → Clavier et dans l'aide-mémoire.
  Un compte qui avait déjà donné Maj+A à une autre action garde son réglage :
  le nouveau raccourci arrive sans touche (`withDefaultShortcuts`).
- **Casse d'une lettre** (`shortcutKey`, `src/lib/shortcutKeys.ts`) : au
  déclenchement comme dans l'éditeur, la casse suit la touche **Maj**, pas le
  verrouillage des majuscules. Verrou allumé, le navigateur envoie « A » pour
  un simple `a` : il aurait valu Maj+A, et tous les raccourcis en minuscule
  se taisaient. Une lettre qui demande Maj s'affiche avec un ⇧ (`keyLabel` :
  « ⇧A ») ; sans lui, `a` et Maj+A s'affichaient tous deux « A ».
- **Enregistrer sur Instapaper** : `instapaper`, touche `i` par défaut (discussion #36,
  1.11.1). Même garde que l'IA (ni ⌘I / Ctrl+I, ni Alt, ni touche maintenue),
  et elle n'agit que si le compte a branché son jeton et qu'un article est
  ouvert ; sinon la touche reste au navigateur, et ni la barre du bas ni
  l'aide-mémoire ne la montrent (`INSTAPAPER_SHORTCUT`). Elle lance
  `frirss:instapaper-save` (`INSTAPAPER_SAVE_EVENT`), que le volet écoute avec
  les conditions du bouton (adresse web, en ligne, envoi déjà en cours), même
  quand le bouton est masqué de la barre. Même rattrapage des raccourcis
  enregistrés avant son ajout (`withDefaultShortcuts`).
- **Retirer la touche d'une action** (1.12.1) : une croix à droite de la touche,
  dans Préférences → Clavier. L'action garde `''`, comme une action arrivée sans
  touche : « Aucune touche » dans les Préférences, absente de la barre du bas,
  de l'aide-mémoire et des infobulles. Ce `''` est enregistré et synchronisé, et
  `withDefaultShortcuts` n'y remet pas la touche par défaut (il ne complète que
  les actions absentes) ; « Réinitialiser » la rend. Un événement clavier sans
  nom de touche (`key` vide) est ignoré : il valait toutes les actions sans
  touche. Suppr et ⌫ ne retirent rien, ce sont des touches attribuables. La
  croix vient après la touche dans la ligne, parce que la recherche des réglages
  donne le focus au premier bouton (`controlOf`). Tests :
  `ReadingKeyboard.test.tsx`, `uiStore.test.ts`, `useKeyboardNav.test.tsx`.
- **Aide-mémoire sur `?`** (1.4.5) : fenêtre listant **tous** les raccourcis
  configurables avec les touches **réellement configurées**, plus les gestes
  intégrés dans une section à part — les mélanger laisserait croire qu'on peut
  les réassigner. **L'aide et la section « Gestes et touches intégrés » de
  Préférences → Clavier lisent la même liste** (`src/lib/builtInGestures.ts`,
  1.9.0) : Espace et Maj+Espace (1.12.1), Échap → Quitter le mode Focus, Échap → Retour à la grille,
  Double-clic, Clic prolongé, **⌘K / Ctrl+K → Palette de commandes** (la
  touche du clavier, `isAppleKeyboard`) et **`?` → Raccourcis clavier** —
  libellés de la barre des raccourcis (`palette.title`,
  `preferences.shortcuts.helpTitle`). Deux listes tenues à part avaient
  divergé : l'aide n'avait pas « Retour à la grille », Préférences pas
  `?`, et ⌘K n'était dans aucune ; `gestureHelp` (« Afficher cette
  fenêtre ») a disparu avec la liste de l'aide. Test :
  `builtInGestures.parity.test.tsx` (mêmes paires, même ordre).
  `?` est traité **avant** les raccourcis
  configurables, sans quoi on pourrait le masquer en l'attribuant à une action.
  Échap y est capté en phase de capture, pour passer avant le gestionnaire
  global qui s'en sert pour quitter le mode Focus. `?` la referme aussi, par
  son propre gestionnaire : le global se tait tant qu'une boîte est ouverte.
  La liste qui défile (`.shortcut-help__body`) porte `tabIndex={0}` et un nom
  (`role="region"`, titre de la fenêtre) depuis 1.9.0 : Chromium rend une zone
  défilante focalisable de lui-même, **pas Safari**, où la fin de la liste
  restait inatteignable au clavier.
- **Ce qui fait taire les raccourcis** : un champ de saisie (`input`,
  `textarea`, contenu éditable), un `<select>` qui a le focus (sa recherche
  lettre par lettre tapait `s` dans « Fournisseur préféré » et lançait un
  résumé, peut-être payant), et **toute boîte ouverte** (`[role="dialog"]` ou
  `[role="alertdialog"]` :
  Préférences, confirmation, palette, feuille du bas, aide-mémoire, « Ajouter
  un flux » (`AddFeedDialog`) et « Ajouter un serveur » (`AddServerDialog`),
  toutes deux `role="dialog"` `aria-modal` nommées par leur titre, et qui
  ferment à Échap **quel que soit le focus** (écouteur du document en capture
  + `stopPropagation` : ouverte depuis les Préférences, « Ajouter un serveur »
  laisse le focus sur le bouton qui l'a ouverte, hors de la boîte ; son
  ancien `onKeyDown` sur la boîte ne voyait pas la touche, qui fermait tout le
  panneau avec les identifiants saisis ; même règle pour les champs édités
  en place — renommer une étiquette, une catégorie, nommer une nouvelle
  catégorie, renommer un serveur : Échap y annule l'édition et s'arrête là,
  au lieu de fermer aussi tout le panneau, corrigé en 1.8.0 pour les trois
  premiers, `escapeInPlace.test.tsx`) — **hors
  corps d'article** : un `role="dialog"` dans `.article-content`, modale de
  newsletter que DOMPurify conserve, coupait tous les raccourcis tant que
  l'article restait ouvert), et le
  focus posé **dans un menu** (`[role="menu"]` : « Traduire en… »,
  « Résumer avec… » sur ordinateur — après une flèche, `t` y lançait une
  traduction payante derrière le menu et `j`/`k` changeaient l'article
  dessous), et **toute surface flottante ouverte, quel que soit le focus** :
  chacune marque la racine de sa surface `data-floating-surface`, et la garde
  cherche un élément marqué **hors `.article-content`** (même piège que
  `role="dialog"` : DOMPurify garde les `data-*`, et un article qui portait
  l'attribut coupait j/k, `s`, `t` tant qu'il restait ouvert). En plus,
  `sanitizeHtml` / `sanitizeArticleBody` retirent l'attribut
  (`FORBID_ATTR`, `src/utils/sanitizeHtml.ts`) et `sanitizeExtracted` refuse
  déjà tous les `data-*`. Même retrait pour `data-tip`, le texte de la bulle
  d'aide de l'app (`HoverTip`) : un article y affichait le sien, comme s'il
  venait de FriRSS (1.11.2, campagne m9). Les six : menu
  contextuel d'article sur ordinateur (`ArticleContextMenu`, volontairement
  sans `role`), menus de la barre latérale (`SidebarMenu` ; leurs confirmations sont des `ConfirmDialog`), sélecteur
  de catégorie (`SavedCategoryPicker`), `Popover` (« Traduire en… »,
  « Résumer avec… », menus des Préférences IA), liste d'étiquettes du volet de
  lecture (`LabelMenu`) et menu « Gérer » du sélecteur de serveur
  (`ManageMenu`, dans `ServerSwitcher.tsx` : `position: fixed` **sans
  portail**, donc invisible à une recherche de `createPortal`). Le test sur
  `[role="menu"]` ne les voyait pas : le menu d'article n'a pas de rôle, trois
  sont des portails ou des `fixed` nus, et un Popover reste ouvert quand le
  focus est ailleurs — `t` et `s` lançaient un appel d'IA payant derrière le
  menu. **Chacune ferme à Échap par son propre écouteur** (capture +
  `stopPropagation`, un seul effet par pression) : la garde n'intercepte pas
  la touche, donc une surface sans Échap laisserait tout le clavier mort
  jusqu'à un clic — c'était le cas de `SavedCategoryPicker`, de
  `FeedContextMenu` (hors renommage), de `LabelMenu` et de `ManageMenu`
  avant ce correctif. **Toute nouvelle surface flottante** — en portail
  **ou** en `position: fixed` sans portail — doit porter l'attribut **et**
  fermer à Échap ; et tout nouveau code qui **lit** le marqueur doit, comme
  la garde, ignorer ce qui vit sous `.article-content`. Hors périmètre, assumé : le tiroir mobile, qui n'est pas un
  menu ; la pastille de couleur de l'onglet Étiquettes vit sous les
  Préférences, déjà couvertes par `[role="dialog"]`.
  Sur ordinateur le volet de lecture reste monté derrière les
  Préférences : sans cette garde, `r`, `d`, `l` ou `s` agissaient sur
  l'article qu'elles recouvrent. ⌘K est traité avant ces gardes, par convention,
  sauf sous une question (`ConfirmDialog`) : la palette s'ouvrait derrière elle
  et recevait la frappe. La touche reste retenue, pour que le navigateur ne la
  prenne pas, mais n'ouvre rien (1.12.1). Un simple bouton
  qui a le focus **ne** fait **pas** taire les raccourcis : après un clic dans
  la barre d'outils le focus y reste (Chrome), et `j`/`k` doivent suivre.
- **Un Échap déjà traité n'agit pas deux fois** (1.9.0) : la garde des
  boîtes ne suffit pas pour Échap. Les Préférences se
  ferment dans leur propre écouteur ; dans un vrai navigateur, la file des
  microtâches se vide entre deux écouteurs, React rend aussitôt, et la boîte
  a déjà quitté le DOM quand la touche atteint `window`. Le même Échap
  refermait alors aussi l'article ouvert en grille, ou quittait le mode
  Focus. `useKeyboardNav` ignore donc un Échap `defaultPrevented` : toute
  surface qui traite Échap sans `stopPropagation` doit l'appeler. ⚠️ Un
  `dispatchEvent` de test ne vide la file qu'à la fin de l'envoi : la boîte
  y est encore là, et un test qui rend les vraies Préférences passe avec
  le bug (`useKeyboardNav.escape.test.tsx` simule l'état réel).
- **Une saisie chinoise, japonaise ou coréenne garde ses touches** (1.12.0,
  `src/lib/imeKeys.ts`, posé par `main.tsx`) : pendant la composition, Entrée,
  Échap, Tab et les flèches valident, annulent ou parcourent les propositions.
  La palette lançait son premier résultat, un renommage partait à moitié
  écrit. Un seul écouteur, en tête de `window`, retire ces touches à tous les
  autres quand elles portent la marque de la saisie (`keyCode` 229, ou
  `isComposing` sans écran tactile) ; un nouveau champ n'a rien à prévoir. Sur
  Android, Entrée porte le code 13 même sur un mot encore souligné : elle agit.
- **Aucun raccourci ne reprend une touche du navigateur ou du système**
  (règle du propriétaire, 1.7.0). Deux gardes :
  - *à l'usage* (`useKeyboardNav.ts`) : une touche tenue avec ⌘, Ctrl ou Alt
    n'est jamais traitée ni `preventDefault` — seul ⌘K / Ctrl+K (palette)
    fait exception. Avant, ⌘R / Ctrl+R marquait lu au lieu de recharger, et
    +L, +D, +B, +O, +U, +F étaient avalés de même ; ⌘F / Ctrl+F ouvrait la
    recherche de la liste par ce seul effet de bord, jamais par choix. Une
    touche **maintenue** (`e.repeat`) ne rejoue pas les actions non
    idempotentes (favori, à lire plus tard, panneau latéral, ouvrir
    l'original, `?`) ; les flèches, elles, continuent de défiler ;
  - *dans l'éditeur* (`handleKeyCapture`, liste dans `src/lib/shortcutKeys.ts`) :
    refus, avec un message sous la ligne, de F1–F12, Tab, Espace, Entrée,
    Début, Fin, PgPréc et PgSuiv (défilement de la page, refusées depuis
    1.9.0 — l'éditeur les acceptait et les affichait « HOME »), des
    modificateurs pressés seuls, de `/` et `'` (recherche rapide de Firefox),
    de `?` (aide-mémoire), d'une touche morte ou sans nom propre (`Dead`,
    `Compose`, `Process`, `Unidentified`, 1.12.0 : « DEAD » s'enregistrait,
    et tout accent déclenchait l'action), de toute combinaison avec ⌘, Ctrl ou Alt (laissée
    au navigateur) et d'une touche déjà attribuée à une autre action. La
    capture reste ouverte pour essayer une autre touche ; Échap l'annule. Le
    bouton prend le focus au clic (1.12.0) : Safari et Firefox sur Mac ne le
    donnent pas, et la touche tapée ensuite partait au panneau.
  - **Les flèches restent permises et restent les défauts** (↑ ↓ →), bien
    qu'elles servent aussi au défilement : décision du propriétaire, « elles
    sont pratiques ». Ne pas les remettre en cause.
  - Un raccourci réservé déjà enregistré avant son refus n'est pas migré : il
    continue de fonctionner tel quel jusqu'à sa prochaine modification. Début,
    Fin, PgPréc et PgSuiv ont donc un nom traduit dans `keyLabel.ts`
    (`preferences.shortcuts.keyHome` / `keyEnd` / `keyPageUp` /
    `keyPageDown`), comme Échap ou Suppr.

---

## Liste d'articles

Affichage compact inspiré de GoodRead : source en accent, titre, résumé sur deux
lignes, barre verticale pour les non-lus. Scroll infini paginé. En-têtes de
groupe par date. Trois densités (Aperçu / Standard / Compact) et le mode grille.

- **Nom d'une icône au survol** (1.11.2, `src/components/HoverTip.tsx`) : les
  icônes de la barre de la liste — densités, bascules d'options, dispositions,
  Rechercher et les autres boutons de la barre — portent `data-tip` au lieu de
  `title`. Un seul composant, monté une fois dans `App.tsx`, écoute le document
  et affiche le nom **dès que la souris arrive**, dans une bulle en
  `position: fixed` rendue à la racine, à côté des toasts (`.hover-tip`, encre
  et fond du thème inversés, sans animation ; pas de portail, ce n'est pas une
  couche à fermer par « Retour »).
  L'infobulle du navigateur attendait une seconde : onze commandes n'avaient
  pas de nom visible. Souris seulement (un `mouseover` qui suit un toucher est
  ignoré) ; le nom accessible reste l'`aria-label`, la bulle est
  `aria-hidden`. Tout autre bouton d'icône peut l'adopter en posant `data-tip`.
- **Heure exacte au survol** (`src/lib/exactTimes.ts`) : l'heure relative d'une
  ligne (« il y a 2 h », dans les trois densités et sur la carte de la grille)
  porte un `data-tip` à deux lignes, « Publié le … » puis « Reçu le … » (la
  réception se lit dans l'identifiant FreshRSS ; la ligne manque s'il n'est pas
  un horodatage). Quel que soit le réglage « Trier par ». Même format de date
  que le volet de lecture, dans la langue de l'interface ; texte retenu par
  ligne (`useMemo`), un `Intl.DateTimeFormat` gardé par langue
  (`src/utils/exactDate.ts`, même sortie que `toLocaleDateString`). `.hover-tip` rend le saut de ligne (`white-space:
  pre-line`). Souris seulement : au toucher, la date exacte de publication se
  lit déjà dans le volet de lecture.
- **Titre entier au survol, en Compact** : un titre coupé par l'ellipse s'affiche
  en entier dans la même bulle, le nom du flux aussi ; rien quand il tient, rien
  au doigt. `tipWhenCut` (`src/components/ArticleList/cutTip.ts`) mesure à
  l'arrivée de la souris, jamais au rendu (mille lignes montées), et pose ou
  retire `data-tip`. La bulle fait 320 px au plus, passe à la ligne, coupe un mot
  sans fin (`overflow-wrap: anywhere`) et se mesure toujours depuis la gauche :
  passée de l'heure au titre, elle se pliait au bord droit. Tests :
  `cutTip.test.tsx`, `HoverTip.test.tsx`.
- **Dates impossibles et dates à venir** (1.12.0) : un flux peut dater une
  entrée de l'an 275 761 ou d'une époque en microsecondes, et FreshRSS la garde
  telle quelle. `Date` ne sait pas porter ces instants (au-delà de ±8,64e15 ms)
  et `Intl.DateTimeFormat` lève alors une exception, dans Chrome comme dans
  Safari : la bulle de l'heure d'une seule ligne faisait tomber toute
  l'application sur « Something went wrong », à chaque rechargement.
  - `normalizeArticle` (`src/stores/feedStore.ts`) ramène une date absente,
    illisible ou hors limites à l'**heure de réception** (lue dans
    l'identifiant), comme la clé du tri par publication ; sans réception
    lisible, l'instant présent. Une date absente valait l'instant présent :
    elle restait « à l'instant » à chaque rechargement. Les dates étranges
    mais valides (an 1, an 9999, millisecondes prises pour des secondes)
    restent telles quelles.
  - Chaque formateur refuse un instant hors limites (`isValidTime`,
    `src/utils/exactDate.ts`), pour une liste gardée hors ligne avant le
    correctif : la bulle omet la ligne illisible, l'heure de la ligne et la
    date du volet restent vides, la bande de date n'a pas de libellé.
  - **Une date à plus d'un jour dans le futur** (un flux qui écrit 2031 par
    erreur, un agenda daté du jour de l'événement) affichait « à l'instant »
    jusqu'à sa date. L'heure de la ligne porte désormais la date courte
    (« 1 janv. 2031 », l'année seulement si elle diffère), comme sa bande et
    le volet (`timeAgo`, `src/lib/timeAgo.ts`). En deçà d'un jour, « à
    l'instant » reste : horloge de l'appareil en retard, flux qui écrit son
    heure locale sans fuseau (jusqu'à 14 h d'avance). La bande d'une date à
    venir porte la date seule, sans nom de jour (réservé à la semaine
    écoulée). Le tri par publication n'est pas concerné : la date y est déjà
    bornée par la réception.
- **Deux pictogrammes redessinés** (1.11.2) parce qu'ils se confondaient avec
  leur voisin : « Standard » (deux articles, titre et résumé plus court, au
  lieu de trois traits égaux à côté des quatre de « Compact ») et « Barre des
  serveurs » (deux serveurs empilés, au lieu d'une fenêtre à bandeau à côté du
  calendrier des séparateurs de date).
- **Recherches enregistrées** (1.12.1, `src/lib/savedSearches.ts`,
  `SaveSearchButton.tsx`) : le signet à côté de la recherche en cours la garde
  dans la barre latérale, sous « À lire plus tard ». Un clic rouvre la vue où elle
  a été faite (flux, catégorie, Favoris…), puis cherche ; si cette vue a disparu,
  dans tous les flux ; renommée depuis FriRSS, la recherche la suit. Le même signet, le clic droit ou l'appui long sur la ligne
  la retire. Synchronisées, par serveur, 20 au plus. Pas de compteur : la recherche
  se fait dans le navigateur, il faudrait tout balayer pour en donner un. Tests :
  `savedSearches.test.ts`, `Sidebar.savedSearches.test.tsx`.
- **Recherche sans résultat** : « Chercher dans tous les flux » n'est proposé
  que s'il élargit vraiment (un flux, une catégorie ou une étiquette choisi,
  ou la vue Favoris / À lire plus tard). Sans flux choisi, sous Tous ou Non
  lus, la recherche couvre déjà tout et le bouton relançait la même (1.11.2).

- **Où** : `src/components/ArticleList/`
- **Titres de droite à gauche** : la ligne porte `text-left`, le titre et le
  résumé `dir="auto"` **et** `text-start`. Sans `text-start`, un titre arabe ou
  persan héritait de l'alignement à gauche alors que l'article ouvert est à
  droite (campagne 1.9.2, corrigé en 1.11.1). La carte de la grille
  n'a pas de `text-left` et n'en a pas besoin.
- **Noms de droite à gauche** (1.11.2) : la source d'une ligne ou d'une carte,
  un nom de flux, de catégorie ou d'étiquette dans la barre latérale et une
  entrée de la palette portent `dir="auto"`. Tronqué dans un bloc de gauche à
  droite, un nom arabe ou persan trop long perdait son **début**. La barre
  latérale garde `text-left` (colonne alignée).
- **Titre démesuré borné dans la liste** (1.12.0, `listTitle`,
  `src/lib/articleTitle.ts`, `listTitleBound.test.tsx`) : au-delà de 300
  caractères, la ligne (Standard et Compact), la carte de la grille et la
  feuille du menu d'un article sur téléphone (titre et nom accessible)
  coupent le titre, au dernier espace proche, avec « … », libellé accessible
  compris. La coupe tombe sur une limite de graphème (`Intl.Segmenter`, repli
  par points de code) : ni indicateur régional seul d'un drapeau, ni ZWJ
  pendant, ni accent combinant séparé de sa lettre.
  Un flux qui envoyait un titre de 2 000 caractères donnait une ligne de
  1 117 px de haut à 320 px. Les vrais titres longs (208 caractères relevés)
  restent entiers ; FreshRSS n'en fabrique pas de tels. Le volet de lecture
  garde le titre entier : c'est le contenu, et il peut y être lu en entier
  (limite assumée : un tel titre y occupe plusieurs écrans).
- **Mot sans espace** (1.11.2) : `.article-title`, `.article-title-target` (titre
  du volet) et `.toast__message` portent `overflow-wrap: anywhere` ; la source
  d'une ligne Standard est tronquée (`min-w-0 truncate`) comme en Compact.
- **Vignette d'une ligne** (vue Aperçu) : `loading="lazy"` et
  `decoding="async"`, comme la carte de la grille (1.11.2).
- **Tirer pour rafraîchir** écoute aussi `touchcancel` (1.11.2) : un geste
  repris par le système remet la liste à sa place sans rafraîchir. Dans une
  liste triée par date de publication, le geste recharge la liste depuis le
  haut (voir « Trier par date de réception ou de publication »).
- **L'aperçu ne répète pas le titre** (1.12.1, `src/lib/repeatedPreview.ts`,
  lignes et cartes). Le titre en tête du texte est retiré ; s'il ne reste pas 40
  caractères, l'aperçu disparaît (la ligne garde au moins la hauteur de ses
  icônes). Pareil pour un aperçu
  fait seulement d'adresses, celui de Hacker News (« Article URL: … ») et le mot
  « Comments » seul. Restent entiers : une phrase qui commence par les mots du
  titre (« Rust 1.90 est sorti… », « Rust 1.90, la version… »), un titre de moins
  de 12 lettres, et tout résultat de recherche. Sous 80 caractères, le titre n'est
  retiré que devant une ponctuation de fin, ou une majuscule à partir de 40. Un
  titre plus long, coupé par le flux au milieu d'un mot, laisse un aperçu qui
  commence par ce mot entier (« développeuses », pas « peuses ») ; les écritures
  sans espaces (chinois, japonais, thaï) reprennent au caractère. Le titre n'est jamais
  coupé. Tests : `repeatedPreview.test.ts`.
- **L'aperçu d'une carte est du texte** (`src/lib/articlePreview.ts`, appelé
  par `normalizeArticle`) : les 200 premiers caractères du résumé du flux,
  balises retirées puis entités décodées par `decodeEntities`, le décodeur de
  la recherche. Jusqu'au second round 1.9.0, les entités restaient brutes
  (« `Health &amp; Bioscience` »). Le décodage vient après le retrait
  (`&lt;b&gt;` reste du texte) et ne lit que les 1 600 premiers caractères du
  texte : le résumé porte souvent l'article entier, et le balayage de la
  recherche normalise des milliers d'articles. Une balise au fil du texte
  s'efface sans espace (`<b>mot</b>.` ne devient pas « mot . ») ; celle d'un
  bloc ou un `<br>` en laisse une, et les blancs sont réduits (1.12.0 : deux
  paragraphes se collaient, « subscribe.Subscribe nowHow »). Une liste
  déjà rangée hors ligne garde son ancien aperçu jusqu'à sa relecture.
  Des chevrons écrits dans un attribut (`alt="… <em>…"`, The Verge) sont
  d'abord neutralisés (`src/lib/tagAttributes.ts`, 1.12.1), pour l'aperçu comme
  pour la vignette.
  **La légende d'une photo n'y est pas** (1.12.1) : l'aperçu commençait par
  « Photo : Marie Dupont Il est un peu… ». Partent `<figcaption>` et les
  légendes d'anciens gabarits, reconnues à leur classe exacte (WordPress,
  Blogger, Wikipédia, SPIP). Une légende jamais fermée reste. Quand il ne
  reste aucune phrase de l'article (dessin, photo seule), l'aperçu garde tout :
  une phrase, même courte, suffit à écarter la légende, mais pas un bloc vide,
  un lien « Lire la suite » ni la signature automatique de WordPress (« The
  post… appeared first on… », en neuf langues ; `src/lib/feedTrailer.ts`).
  Un crédit écrit dans un simple paragraphe n'est pas reconnaissable et reste.
  La recherche lit toujours les légendes : elles sont dans le corps, et
  l'extrait du résultat les montre.
- **L'article ouvert garde son titre foncé** (1.12.1) : ouvrir un article le
  marque lu, et son titre passait au gris des articles lus, sur le fond de la
  ligne choisie. Il reste à la couleur « non lu » tant qu'il est ouvert, dans
  les trois densités et en grille (où la carte ne s'estompe pas non plus) ; la
  graisse, normale, dit toujours « lu » (`openTitle.test.tsx`).
- **Une longue liste se monte par tranches** (1.8.0, `src/lib/listWindow.ts`,
  `ArticleList.window.test.tsx`). 50 lignes (`ROW_SLICE`), puis 50 de plus à
  l'approche du bas. Le store garde toute la liste : « article suivant », « Tout
  lu » et la recherche hors ligne travaillent dessus, seul le DOM est tranché.
  Depuis que la préparation sert jusqu'à 400 lignes, elles partaient entières à
  l'ouverture du flux (10 000 nœuds en vue Aperçu), et chaque ouverture d'article
  les re-rendait toutes.
  - **Ce qui est en mémoire passe avant le réseau** : tant qu'il reste des lignes
    à monter, le défilement n'appelle pas `loadMore`. Une fois tout monté, il
    l'appelle comme avant, et la page reçue s'affiche d'un coup.
  - **La limite est gardée par vue** (`listLimitMem`, comme `listScrollMem`) : une
    position de défilement ne se restaure que dans une liste de la même hauteur.
  - **La position appartient à la vue** (1.9.0, `ArticleList.scroll.test.tsx`).
    Le conteneur survit au changement de vue : restaurée une seule fois par
    montage, la position du flux précédent restait, et un flux s'ouvrait au
    milieu d'un autre, ou bloqué en bas de sa première page. Elle se restaure
    désormais **à chaque vue** (flux, filtre, recherche, tirage, ordre et tri :
    `listViewKey`, `src/lib/listScroll.ts`), dès qu'elle a du contenu ; une vue
    jamais visitée s'ouvre en haut. L'ordre et le tri en font partie depuis la
    1.12.0 : passer à « Plus anciens d'abord » ou à la date de publication
    ouvrait la nouvelle liste à la position de l'ancienne, ses premiers
    articles cachés au-dessus. Le serveur FreshRSS aussi : « Tous les flux »
    porte le même identifiant sur chaque serveur, et changer de serveur
    ouvrait la liste à la position de l'autre (corrigé en 1.12.0, campagne r2,
    anomalie 9). Revenir sur un serveur rouvre sa vue à sa position : la vue
    qui repart vide en chargement se restaure encore à l'arrivée de sa liste
    (le changement de serveur la rendait d'abord sur la liste de l'ancien
    serveur, puis la vidait, et elle rouvrait en haut ; corrigé en 1.12.0,
    `ArticleList.serverSwitch.test.tsx`). La liste de l'ancien serveur, encore
    affichée sous la vue du nouveau, n'est ni restaurée ni relevée : une image
    entre la bascule et le rechargement (lien d'article d'un autre serveur,
    suppression du serveur actif) y rangeait la position de l'ancienne liste,
    bornée à sa hauteur. **Fermer une recherche** suit la même règle : ses
    résultats restent affichés le temps que la liste revienne, et rien n'est
    rendu ni relevé sur eux. La position était posée sur les résultats, le
    navigateur gardait ensuite l'un d'eux en place à l'arrivée de la liste, et
    l'on se retrouvait des dizaines d'articles plus loin (corrigé en 1.12.0,
    sur tous les appareils). Tourner l'appareil ou marquer lu un résultat
    pendant cette attente n'y change rien (`noteListOwner`, gardé hors du
    composant, que la rotation remonte). Rouvrir le flux depuis la barre
    latérale remplace les résultats d'un coup : sa place est rendue tout de
    suite, même si la recherche trouvait toute sa liste. Chaque vue retient aussi l'article qui était en haut et son
    décalage (`listAnchorMem`, relevé au défilement par `firstVisibleIndex`) :
    il reprend sa place dès la restauration s'il est dans la liste affichée
    (cache mémoire vide, liste remontée après la relecture en 2 colonnes), et
    encore quand la liste relue arrive après la position rendue (retour à
    l'autre ordre ou tri, retour sur une vue), tant que le lecteur n'a pas
    défilé entre-temps. En Non lus, la liste relue n'a plus
    les lignes lues du haut, et la position en pixels cachait au-dessus les
    non-lus qu'on avait sous les yeux (corrigé en 1.12.0, campagne r2,
    anomalie 8). Absent de la liste relue, l'article cède la place aux pixels.
    Tout en haut, rien n'est retenu : une vue laissée en haut rouvre en haut et
    montre les articles arrivés entre-temps, comme au retour d'onglet (la fin
    de chaque relecture relève la vue, et l'ancien premier article était remis
    à sa place au-dessus des nouveautés, sans bandeau ; corrigé en 1.12.0,
    campagne r3, anomalie 4).
    Ce saut n'est pas un défilement pour « Marquer lu au défilement ». Tant que la vue
    affichée n'est pas restaurée, le défilement n'écrit rien dans
    `listScrollMem` (la position héritée se serait rangée sous la nouvelle).
    Une vue sans rien à restaurer (vide, en chargement, en échec, recherche
    sans résultat) **oublie la vue précédente** : gardée comme « restaurée »,
    elle faisait sauter la restauration au retour sur elle, et le défilement
    suivant y écrivait 0 (relecture 1.9.0).
    ⚠️ Revenir sur un flux retrouve sa position, mais `loadArticles` ramène sa
    liste à la première page : une position profonde retombe au bas de cette
    page, qui charge alors la suite (point suivant). La relecture de #30 ne
    s'applique qu'au retour sur l'onglet.
  - **La relecture d'une vue finie en bas de la liste charge la suite**
    (1.9.0). Seul un `scroll` en décidait, et `loadMore` le refuse en silence
    pendant `revalidating` : rien ne relançait une liste ramenée en bas pendant
    la relecture. Au passage de `revalidating` à faux, la liste rejoue une fois
    la décision du défilement (`handleScroll`). Une fois par relecture, jamais
    sur `loadingMore` ni sur une page reçue (les emballements de
    `useAutoLoadMore`, plus bas, ne peuvent pas revenir), et pas sur une vue
    sans ligne affichée, qui garde son bouton « Charger la suite ».
    ⚠️ **Une relecture qui finit pendant qu'une page suivante est en vol**
    (retour sur l'onglet au milieu d'un chargement, relecture 1.9.0) :
    la décision attend que `loadingMore` retombe. Sinon `handleScroll` la
    refusait, puis `loadMore` jetait sa page (la relecture avait remplacé la
    suite, REG-120) sans rien relancer — liste bloquée en bas de sa première
    page. La marque de cette décision en attente est consommée avant l'appel :
    toujours une seule par relecture, et la page qu'elle demande ne la réarme
    pas (`ArticleList.scroll.test.tsx` › « …pendant le chargement de la
    suite… »).
    ⚠️ **Les deux relectures posent `revalidating`** : `loadArticles` et
    `silentRefresh` (retour sur l'onglet, tirer-pour-rafraîchir, relevé en
    cours). Jusqu'au second round 1.9.0, `silentRefresh` ne le posait pas : la
    marque ci-dessus n'était jamais armée sur le chemin même qu'elle visait,
    la page en vol était jetée et rien ne la redemandait (second round 1.9.0).
    `silentRefresh` ne prend le drapeau que s'il est libre (un `loadArticles`
    déjà en vol le relèvera lui-même) et ne le rend que sur la même vue.
    Pendant ce vol, « Charger la suite » de l'état vide attend lui aussi.
  - **↓/↑ font défiler la liste jusqu'à la ligne choisie** (1.9.0,
    `src/lib/listScroll.ts`). Toute sélection, en fait (palette, balayage,
    volet) : la ligne vient au bord le plus proche, au plus juste, sous une
    bande de date qui colle en haut. Le défilement est posé sur la liste seule,
    jamais par `scrollIntoView`, qui ferait défiler aussi la pile mobile ou la
    page. L'article ouvert étant toujours monté, cela vaut au-delà de la
    tranche. Un article ouvert avant l'arrivée de sa liste (lien d'article au
    démarrage : l'article seul arrive souvent avant la page) est montré une
    fois, juste après la position rendue de sa vue, et seulement dans cette
    vue. Absent de la liste reçue (plus loin, ou lu sous « Non lus »), il n'est
    pas cherché plus tard : la page suivante qui le monte ne fait rien sauter
    (1.12.0). La ligne se mesure posée, sans les 4 px de son animation
    d'entrée (`settledBox`). Amenée ou déjà visible pendant une relecture, elle
    est gardée à sa place quand la liste à jour remplace la copie du serveur
    avec des nouveautés en haut (`pendingAnchorRef`, à la place de l'article du
    haut) : WebKit, sans ancrage du défilement, la laissait descendre hors de
    vue, et une vue laissée tout en haut (qui ne retient pas d'article du haut)
    la poussait aussi hors de vue sur tous les moteurs (corrigé en 1.12.0,
    campagne r3, relecture J). Une ligne déjà visible n'est tenue que si la
    liste à jour la ferait sortir de la vue : si elle reste visible, les
    nouveautés se voient au-dessus d'elle ; si elle manque à la liste à jour
    (lue sous « Non lus »), l'article du haut retenu reprend sa place. Si le
    lecteur a défilé entre-temps, sa position gagne. Un clic sur une ligne visible ne retient rien : la liste à
    jour la pousse comme avant.
  - **Changer de disposition garde l'article du haut** (1.9.0) : liste ↔
    grille, 2 ↔ 3 colonnes. **Changer de densité** (Aperçu, Standard, Compact)
    aussi depuis la 1.12.0 ; une ligne à moitié sortie, trop basse dans la
    nouvelle densité pour rester visible, se montre alors en entier. Ce bond ne
    marque rien lu, et une relecture en cours rend cette place-là. Le décalage
    en pixels restait, et l'article 47
    devenait le 80. L'article du haut est relevé dans un abonnement au store
    (appelé dans `set`, le DOM est encore l'ancien), puis remis au même
    décalage une fois la nouvelle disposition montée (`listAnchor`,
    `anchoredScrollTop`). Ne vaut que si la liste reste montée : ouvrir la
    grille avec un article ouvert en 3 colonnes la démonte, et son retour
    restaure le décalage en pixels mémorisé.
  - **L'article ouvert est toujours monté**, même atteint au clavier au-delà de la
    tranche, et les lignes montées pour lui le restent à sa fermeture.
  - **Une tranche qui ne remplit pas la fenêtre** (grille sur grand écran, ou
    fenêtre agrandie après coup : la hauteur est une dépendance de l'effet de
    remplissage) monte la suite sans attendre un `scroll`. Pas de hauteur, pas de décision : sur mobile,
    la liste reste montée derrière le volet.
  - **Une bande de date compte toutes ses lignes**, montées ou non, et le pied
    « Tout lu » attend que tout soit monté.
  - **La recherche n'est pas tranchée** : elle pagine déjà `articles` elle-même
    (`searchVisible`).
  - **Pas de `content-visibility: auto`** : sa taille estimée fausse le
    `scrollTop` restauré au retour d'un article (la taille mémorisée par
    `contain-intrinsic-size: auto` ne survit pas à un remontage), et sa
    confinement de peinture rogne les anneaux de focus des lignes.
  - **Les lignes et les cartes sont mémoïsées** (1.12.0, `ListArticleRow`,
    `ListArticleCard`, `ArticleList.rowMemo.test.tsx`) : un marquage, une étoile
    ou une sélection ne rend que la ligne concernée. Avec mille lignes montées
    et « Marquer lu au défilement », chaque marquage rendait toute la liste
    (150 à 440 ms par image dans Safari, campagne 1.11.5-r3). Une ligne se rend
    quand ce qu'elle montre change : l'article (le store en fait un nouvel
    objet), la sélection, la densité, la source, les icônes, les boutons, la
    recherche, et l'âge de l'article en minutes (l'heure relative suit au
    rendu suivant de la liste, dès que son libellé peut changer). Ses gestes sont les mêmes d'un rendu à l'autre et lisent au moment
    de l'appel la vue (menu) et la disposition (morphing du titre).
    Un marquage ne regroupe plus les bandes de dates (`src/lib/dateGroupsReuse.ts` :
    regroupées seulement si l'ordre, les dates de publication, le jour ou la
    langue changent ; `groupByDate` faisait 67 ms sur 88 ms de JavaScript par
    marquage) et ne remesure plus la barre de la liste (`useToolbarFold`) que si
    le compte des non-lus change de nombre de chiffres (ou si le tiroir de la
    barre latérale s'ouvre ou se ferme, ce qui ajoute ou retire un bouton) : chaque mesure forçait
    une mise en page des mille lignes (120 ms dans WebKit).
- **Une réponse qui n'est pas du JSON est une panne** (1.8.0, `expectJson`,
  `src/api/feeds.ts`) : un proxy d'authentification ou une page de maintenance
  répond 200 en HTML, et `data.items || []` en faisait une liste vide, sans
  erreur, qui écrasait la copie hors ligne et posait le plancher de non-lus à
  0. Articles, abonnements, étiquettes, compteurs, listes d'identifiants : la
  lecture rejette, et le repli hors ligne joue. Lue comme `[]`, la même page
  faisait de « Marquer au-dessus » un geste muet : les lignes lues à l'écran,
  rien d'envoyé, rien de dit.
- **Titres en ASCII** (1.8.0, `src/lib/freshrssText.ts`) : FreshRSS rend
  `& < >` des titres d'articles en pleine chasse (`＆ ＜ ＞`,
  `escapeToUnicodeAlternative`), et `/` aussi dans les noms de flux
  (« r／selfhosted »). Rendus en ASCII à la lecture : `fromFreshrssTitle` dans
  `normalizeArticle`, `fromFreshrssName` pour le nom du flux de l'article et
  les abonnements (`getSubscriptionList`). Ils se voyaient, partaient tels
  quels dans un titre copié ou partagé, et une recherche sur « & » ne les
  trouvait pas. **Entités d'un titre échappé deux fois** (#28) : FreshRSS retire
  une couche et remplace le `&` restant, et `＆#127916;` s'affichait au lieu de
  🎬. Décimales, hexadécimales et nommées se décodent (`decodeEntities`) en un
  seul passage, donc une couche, seulement entières et marquées par `＆`, et
  avec un `；` final dans les noms, où FreshRSS remplace aussi `;`. Le résultat
  reste du texte. ⚠️ Le décodeur du navigateur prend aussi `&copy` sans
  point-virgule : appliqué au titre entier, il ferait de « R&D&copy » un « R&D© ».
  **Limite** : un titre qui parle vraiment de `&nbsp;` ne se distingue pas d'un
  double échappement. ⚠️ Pas `？` ni `；` pleine chasse, que FreshRSS produit aussi
  dans les noms : ce sont des signes ordinaires du chinois et du japonais.
  Et jamais sur un nom d'étiquette ou de catégorie, qui sert d'identifiant à
  l'API. Un article sans titre garde `title: ''` dans le store : le libellé
  `articleList.untitled` se pose **au rendu**, par `articleTitle()`
  (`src/lib/articleTitle.ts`) — ligne, carte, feuille du menu d'article, volet,
  partage, aperçu du balayage, image de glissement. « Sans titre » était écrit
  en dur, servi aux dix langues ; calculé à la normalisation, il serait resté
  figé dans les caches après un changement de langue, et la recherche
  l'indexait. Tout nouvel affichage d'un titre d'article passe par ce helper.
  Le résumé et la traduction reçoivent le titre vide. ⚠️ Une liste rangée
  avant cette version garde son « Sans titre » jusqu'à sa prochaine réécriture.
- **Titre de l'en-tête en infobulle** (1.8.0) : avec le volet de lecture ouvert à
  1280 px, la barre d'outils écrase le titre (`truncate`) jusqu'à « To… », voire
  à rien. Les trois variantes de l'en-tête portent `title={heading}`, le titre
  entier (ou « Recherche : … »). Le titre n'a pas reçu de largeur minimale : la
  barre d'outils l'aurait payée.
- **Menus du format mobile** : `src/components/BottomSheet.tsx`. Le motif
  existait — le menu d'étiquettes du volet de lecture le posait à la main —
  mais les menus d'options s'ouvraient en liste ancrée sous leur icône, donc en
  **haut** de l'écran, hors de portée du pouce, avec des rangées de 13 px. Une
  seule implémentation, utilisée par les trois (options de liste, menu « ⋯ » du
  volet, étiquettes).
- **Le fond de la feuille ne s'arme qu'une fois relevé le doigt qui l'a
  ouverte** (1.4.12). Un appui long ouvre la feuille alors que le doigt est
  encore posé ; au lever, iOS émet un **clic d'écho** à ses coordonnées, qui
  tombait sur le fond et refermait la feuille dans la foulée — au doigt, le
  menu d'article disparaissait la plupart du temps. `BottomSheet.tsx` compte
  les touchers actifs au niveau du module et retient l'armement jusqu'à la fin
  du toucher d'ouverture, plus `BACKDROP_GRACE_MS` (300 ms). ⚠️ **Un délai
  compté depuis l'ouverture ne suffit pas** — première tentative, insuffisante :
  l'écho n'arrive pas après l'ouverture mais au **lever du doigt**, donc après
  un appui long de durée quelconque.
- **Le clavier ne recouvre pas la feuille** (`useKeyboardInset`) : iOS et Chrome
  Android l'ouvrent par-dessus la page sans la raccourcir. Quand un champ de la
  feuille a le focus, elle se pose sur le clavier et défile dans la place qui
  reste, d'après `visualViewport`. Rien sous 120 px (barre du navigateur) ni sur
  une page agrandie au pincement. Test : `BottomSheet.keyboard.test.tsx`.
- **La poignée est un bouton « Fermer »** (1.12.1), premier élément de la
  feuille : un lecteur d'écran ne sait pas la tirer, et rien d'autre ne
  nommait la fermeture. Même trait à l'œil, zone de 96 × 20 px (le voile et le
  glisser restent les gestes au doigt). La toucher ferme aussi ; tirer la
  feuille par la poignée marche comme avant.
- **Un double-clic n'ouvre et ne choisit pas d'un même geste** (1.12.1,
  `useOpeningClick`, dans `BottomSheet` et `Popover`). Le second toucher tombait
  sur la feuille qui monte, et y choisissait une ligne. Un clic au même endroit
  que celui qui a ouvert (24 px) est ignoré s'il est le second d'un double-clic
  ou s'il suit de moins de 500 ms (iOS compte chaque toucher pour un premier
  clic). L'événement `dblclick` est retenu de même : il remontait au volet de
  lecture et allumait le mode Focus. Un clic ailleurs et le clavier passent
  toujours.
- **La feuille redescend, et se tire** (1.11.2). Elle arrivait en glissant et
  disparaissait d'un coup ; sa poignée ne se tirait pas.
  - **Sortie** : à la fermeture — `open` repassé à faux **ou** feuille démontée,
    ce que font la plupart des huit appelants — une **copie** de ce qui était à
    l'écran finit de descendre (`leave`, `Element.animate`, 200 ms, courbe
    `--ease-drawer`), puis s'enlève. Une copie parce que l'appelant vide le
    contenu du même geste. Elle porte `data-leaving`, `inert`, `aria-hidden`,
    plus de rôle, et ne retient ni clic ni focus. Rien sous mouvement réduit ni
    là où `Element.animate` manque. Le nettoyage attend une micro-tâche et ne
    copie que si le nœud a vraiment quitté le document (le mode strict rejoue
    les nettoyages).
  - **Glisser pour fermer** : la feuille suit le doigt vers le bas (le voile
    s'éclaircit avec elle) et **résiste** vers le haut ; tirée de plus d'un
    quart de sa hauteur, ou lancée d'un coup vif, elle se ferme, à la vitesse
    du doigt (160 à 250 ms). Pas quand son contenu a défilé : le geste est
    alors à lui. Le contenu, c'est **tout bloc qui défile sous le doigt**, de
    lui jusqu'à la feuille comprise : une liste de la feuille (les 28 langues
    de « Traduire en… », `max-h-[40vh]`) ou la feuille elle-même en paysage.
    Défilé, il garde le geste ; en tête, il défile vers le haut et laisse la
    feuille suivre le doigt vers le bas ; arrivé en bas, il rebondit sans que
    la feuille bouge. Les bêtas de la 1.11.2 ne regardaient que la feuille :
    une liste intérieure ne défilait plus au doigt (campagne 1.11.2, R1 ;
    `BottomSheet.test.tsx` › une liste qui défile dans la feuille).
- **Un message s'efface au lieu de disparaître** (1.11.2). Un message du bas de
  l'écran (toast) arrivait en glissant et partait d'un coup, quelle que soit la
  cause : délai écoulé, croix, action. Même procédé que la feuille du bas : au
  démontage de sa rangée (`Toaster.tsx`, `leave`), une **copie** inerte s'efface
  en 160 ms (opacité, 6 px vers le bas) puis s'enlève. Elle est posée dans
  `<body>`, à la place exacte mesurée avant le retrait (`.toast[data-leaving]` :
  `position: fixed`, `animation: none` pour ne pas rejouer l'entrée) — **hors de
  la région `aria-live`**, où une copie serait relue — avec `inert` et
  `aria-hidden`. Rien sous mouvement réduit ni là où `Element.animate` manque.
  Pas de copie pour un message **encore dans le magasin** : chaque disposition
  (téléphone, tablette, bureau) monte son propre `<Toaster/>`, et une rotation
  démontait l'ancien pendant que le nouveau montrait le même message (deux
  messages ~170 ms, campagne 1.11.2, m6).
- **La grâce de la boîte de confirmation se voit** (1.11.2). Pendant les 350 ms
  où la validation refuse de répondre (`CONFIRM_GRACE_MS`, garde contre le
  double-clic de l'issue #17), le bouton ne disait rien : on tapait, rien ne se
  passait, on retapait. Il porte maintenant `aria-disabled="true"` et s'affiche
  estompé (opacité 0,5), puis s'allume (transition d'opacité de 150 ms). Pas
  `disabled` : il garde sa place dans l'ordre de tabulation, et le focus de
  départ reste sur Annuler. La boîte elle-même n'a toujours pas d'animation
  d'entrée (seul son voile fond).
- **« Marquer non lu » dans l'article, au doigt** (1.11.2) : deuxième rangée de
  la feuille « … » du volet (après « Résumer », qui reste la première). Ouvrir
  un article le marque lu, et rien dans l'article ne permettait de revenir
  dessus sans retourner à la liste.
- **Bascules d'affichage groupées** : nom du flux, icônes des flux, séparateurs
  de date, barre serveur et le bouton de l'ordre (« Changer l'ordre et le tri
  depuis la liste ») vivent dans une même piste (`.option-track`), comme
  la densité et la disposition en avaient déjà une. Leur état actif passe par
  la **seule couleur de l'icône** : le fond `--accent-glow` d'origine ressortait
  beaucoup plus sur le nouvel en-tête tiède que sur l'ancien blanc froid, et
  pesait plus que l'information ne le mérite.
- **En-tête à trois colonnes, colonne étroite** (1.8.0) : le titre garde
  8rem et la rangée passe à la ligne (`flex-wrap`, bascules en `ml-auto`).
  Dans une liste d'environ 340 px (à 1 280 px de large), les dix bascules
  prenaient toute la largeur et « BleepingComputer » se réduisait à « B ».
- **Favicon du flux dans la ligne** (1.4.5) : `src/components/FeedFavicon.tsx`,
  extrait de la barre latérale où il ne servait qu'elle. La source n'était
  qu'un mot en majuscules de 10 px : repérer un flux dans une vue Tous les flux
  demandait de lire au lieu de reconnaître. Suit le réglage `showFavicons`
  existant. `ArticleList` construit une **carte** `sourceId → iconUrl` plutôt
  qu'un `find()` par ligne. **Pas dans la grille** : la carte a déjà sa
  vignette et son repli lettre, un favicon y ferait doublon.
- **Vignette** (`src/lib/articleThumbnail.ts`) : première `<img>` du contenu,
  lue par motif dans le HTML brut — donc avec ses entités, décodées par
  `normalizeImageUrl` (1.8.0) : un `&amp;` partait tel quel au serveur, et
  les vignettes signées de Reddit répondaient en erreur. Un **bouton de
  partage** n'est jamais une vignette (1.12.0 ; le flux de Slashdot n'a que
  ceux-là) : une image dans un lien vers la page de partage d'un réseau
  (`SHARE_LINK`) est sautée, sauf déclarée d'au moins 100 px. Ni la taille
  seule, ni le nom du fichier ne comptent. Dans la grille, une
  image qui ne charge pas prend le **même repli lettre** qu'une carte sans
  image (il laissait une case vide), retenu par URL dans `ArticleCard` ; dans
  la liste, la vignette en échec disparaît et le texte prend la place.
- **Nom du flux d'une carte sur une ligne** (1.9.0) : `.article-card__source`
  ne passe plus à la ligne et se coupe par une ellipse (`min-width: 0`, sans
  quoi l'élément flexible ne rétrécit pas sous son texte) ; l'heure garde sa
  place à droite (`flex-shrink: 0`), et le nom entier reste en infobulle
  (`title`). Un nom long prenait jusqu'à quatre lignes en tête de carte et
  repoussait titre et résumé. Test : `articleCardSource.test.ts`.
- **En-tête personnalisable sur desktop** (1.9.0) : chaque bouton, et la
  barre entière, se masquent depuis Préférences → Mise en page ; voir
  « Barres personnalisables sur desktop » (règles des séparateurs et de la
  zone de recherche).
- **En-tête** : titre à 15-16 px (il était à 14 px, noyé au milieu de huit
  icônes de même poids) et compte de non-lus de la vue à côté. Le compte n'est
  affiché que pour un flux et pour « tous les flux » : favoris, à lire plus
  tard et catégories sont des sélections transversales, un compte y voudrait
  dire autre chose.
- **Séparateurs de date** : 11 px sur `--list-summary` (ils étaient à 10 px
  dans le gris le plus clair de la palette) et suivis du nombre d'articles du
  jour. Ce sont les seuls repères de progression d'un scroll infini.
  **Chaque libellé porte une date**, pas seulement un mot : « MERCREDI » seul
  ne dit pas de quel mercredi il s'agit, et « Aujourd'hui » devient faux dès
  qu'on laisse l'onglet ouvert une nuit. Format : `AUJOURD'HUI · 31 AOÛT`.
  Composant `DateSeparator` (`ArticleList.tsx`, liste et grille), classe
  `.date-separator` : il **descend sous le bandeau « nouveaux articles »**
  tant que celui-ci s'affiche (voir cette section), au lieu d'être recouvert.
- **Apparition échelonnée** : les dix premières lignes se déposent avec 25 ms
  d'écart (`data-stagger`). La décision revient à `staggerIndexes()`
  (`src/lib/rowStagger.ts`) : **la position ne sert qu'à ATTRIBUER un retard,
  une seule fois, à une ligne jamais rendue**. Ce qui a déjà été attribué ne
  bouge plus (une ligne en pleine animation ne doit pas perdre `data-stagger`
  au rendu suivant : elle sauterait à son état final), et ce qui a été rendu
  sans retard n'en reçoit jamais. La liste garde cette mémoire dans une ref
  (`rememberStagger`), remise à zéro à chaque changement de vue (flux, filtre,
  recherche) pour qu'y entrer anime toujours ses lignes. **Jamais sur le scroll infini** — une page ajoutée en bas arrive
  au-delà du seuil, et ses lignes ne sont de toute façon rendues qu'une fois.
  **Piège** : la règle portait d'abord sur la seule position. Depuis que le ✓
  retire une ligne (issue #10), tout ce qui la suit remonte d'un cran : la
  onzième ligne devenait la dixième, franchissait le seuil pour la première
  fois et rejouait l'animation d'entrée (`opacity: 0 → 1`, `fill: both`) alors
  qu'elle n'avait jamais quitté l'écran — un article clignotait à chaque clic.
  Le suivi des identifiants vus est mis à jour dans un effet, **jamais pendant
  le rendu** : un double rendu (StrictMode) verrait sinon toutes les lignes
  comme déjà vues dès la première peinture, et plus rien ne s'animerait.
  L'animation **ne garde pas son état final** (`backwards`, pas `both`) : le
  `transform` gardé sur ces lignes empêchait Chrome de s'y appuyer quand des
  articles arrivaient au-dessus, et la ligne qu'on lisait glissait au retour
  sur l'onglet (1.12.0).
  **Second piège, même symptôme** : la clé de rendu d'une bande de date valait
  `${label}-${index}`. Vider une bande — marquer lu le dernier article
  d'« Aujourd'hui » — décalait l'index de toutes les suivantes, donc leur clé :
  React démontait puis remontait leurs sous-arbres entiers, et les lignes
  remontées, portant encore `data-stagger`, rejouaient leur animation sur des
  nœuds neufs. Jusqu'à dix lignes clignotaient d'un coup. La clé vient
  désormais de `DateGroup.key` (`src/utils/dates.ts`), **indépendante de la
  position** : le libellé, complété de l'identifiant du premier article quand
  un même jour rouvre une bande plus bas dans la liste.
  **« Aujourd'hui », « Hier » et le nom des six jours d'avant** se comptent au
  calendrier (`calendarDay`, 1.12.1), pas en tranches de 24 h : la semaine du
  passage à l'heure d'été, le jour d'il y a une semaine gardait son nom, et là
  où l'heure change à minuit (Le Caire, Santiago) « Hier » manquait un jour
  par an.
- **Repère « non lu »** : une barre de 3 px à gauche de la ligne, posée en CSS
  depuis l'attribut `data-unread` (`.article-row[data-unread]`), plus la pastille
  du mode Compact. Cette phrase a longtemps été fausse : `--list-unread-bar`
  n'était lue que par la pastille, et dans les modes Standard et Aperçu — les
  deux par défaut — l'état non-lu ne reposait que sur la graisse du titre et sa
  couleur. Barre ajoutée en 1.4.5. Même idiome (`inset 3px`) que la ligne
  sélectionnée : quand une ligne est les deux, les barres ont la même couleur.
- **Fonctions** : marquer lu au clic, favori, à lire plus tard, ouverture de
  l'original, balayage sur mobile (`SwipeableArticleRow`, exclusif de l'appui
  long : voir *Menu d'un article*), sélection multiple
  via les actions de ligne
- **Piège** : ouvrir un article marque lu **dans `selectArticle`**, pas dans
  `toggleRead`. Il y a **cinq** sites d'écriture dans `feedStore` (lecture via
  `selectArticle`, lecture via `toggleRead`, favori, à lire plus tard,
  étiquettes) — toute modification du traitement des échecs doit couvrir les cinq.
- **Règle** : **deux** de ces cinq écritures RETIRENT une ligne de la liste ;
  les trois autres la modifient seulement, et la vue se réconcilie au
  rechargement. Une mise à l'écart explicite retire, sous le filtre qu'elle
  concerne — ailleurs, rien ne disparaît.
  - `toggleRead` (le ✓) retire sous le filtre « Non lus », depuis le
    2026-09-01 (issue #10). **De façon optimiste**, avec un rollback capable de
    réinsérer la ligne à son index d'origine, et jamais la ligne de l'article
    ouvert. Décision assumée, détaillée plus bas.
  - `toggleReadLater` retire de la vue « À lire plus tard » quand on enlève
    l'étiquette, **après confirmation du serveur** depuis le 2026-09-01. Le
    retrait était optimiste, avec un rollback qui n'est qu'un `.map()` :
    incapable de remettre une ligne déjà partie, il laissait sur un refus
    `articles: []` au-dessus d'un `readLaterCount: 1` — un élément compté sans
    ligne, l'étiquette restant posée côté FreshRSS. C'était le défaut payé puis
    corrigé sur `toggleStar` en 1.4.4, réglé ici de la même façon : seuls
    l'étiquette et le compteur bougent avant la réponse.
  - `selectArticle`, `toggleStar` et les étiquettes ne retirent rien. Retirer
    le favori depuis la vue Favoris sortait l'article de la liste — hérité du
    commit initial, sans décision consignée. Le prix en était un rollback
    impossible : un refus du serveur faisait disparaître l'article alors qu'il
    restait en favori côté FreshRSS, avec un compteur correctement restauré
    annonçant « 1 favori » au-dessus d'une liste vide. Aligné en 1.4.4.
- **Cache hors-ligne** : les cinq sites appellent `persistCurrentView()`, à
  l'aller **et** au rollback. Seuls les deux chemins de lecture le faisaient :
  mettre un favori puis recharger hors ligne le montrait non favori. Elle met à
  jour la vue affichée en mémoire et sur disque : le cache mémoire passe avant
  le disque hors ligne, et seul l'état `read` le suivait. **Elle n'écrit jamais
  une vue construite hors ligne** (`rebuiltViews`, voir « Ce que la préparation
  range »). En mémoire, **la suite est rangée avec ses lignes** (1.12.0) :
  gardée d'avant une relecture, elle faisait sauter les articles entre les deux,
  au retour sur la vue après un geste (`feedStore.viewContinuation.test.ts`).
- **Cache mémoire des vues** : les DEUX écritures qui retirent une ligne
  appellent `memRemoveFromViews(articleId, filter)`, qui la retire du cache
  mémoire de **toutes** les vues portant ce filtre (la clé vaut
  `<feedId>:<filter>`). Sans cela, le retrait ne dure que le temps de la vue :
  `loadArticles` repeint depuis ce cache en posant `loading: !cached`, donc
  quitter la vue puis y revenir réaffiche la ligne retirée, sans spinner et
  sans limite de temps. Le helper n'a d'abord couvert que « Non lus » ;
  `toggleReadLater` avait le même défaut et l'a gardé jusqu'à ce que le helper
  soit généralisé. Un jumeau à moitié corrigé est un piège : **si un site
  d'écriture retire une ligne, il purge ce cache** — y compris le chemin qui
  garde la ligne retirée sans confirmation du serveur : le `catch` réseau de
  `toggleRead`, qui met l'action en file et laisse la ligne partie, purge de
  son côté.
- **Le ✓ retire la ligne sous le filtre « Non lus »** (issue #10, 2026-09-01).
  La décision est prise par `shouldLeaveList()` (`src/lib/removeOnRead.ts`) et
  appliquée par `toggleRead` **avant l'appel au serveur**, comme le drapeau
  `read` lui-même.
  - **Le geste compte, pas l'état.** Ouvrir un article le marque lu
    (`selectArticle`) mais laisse sa ligne : elle disparaîtrait pendant qu'on
    le lit. Le marquage au défilement, seul écrivain implicite, passe
    `{ implicit: true }` et ne retire rien — sans quoi la liste s'effondrerait
    en continu sous le lecteur.
  - **Le retrait est optimiste, et le rollback sait remettre la ligne.** Il a
    d'abord attendu la confirmation du serveur, ce qui faisait payer
    l'aller-retour vers FreshRSS à chaque clic : instantané quand il répond
    vite, plusieurs secondes sinon. Ce qui interdisait de retirer d'avance
    n'était pas le principe mais le rollback — un simple `.map()`, incapable
    de remettre une ligne déjà sortie du tableau. C'est le bug payé sur
    `toggleStar`, où l'article disparaissait de l'écran en restant favori côté
    FreshRSS. `toggleRead` retient donc la ligne AVANT de retirer, et un refus
    la réinsère — mais **la place se recalcule au moment du refus**, jamais
    depuis un index. Trois choses ont pu changer entre-temps, et un index n'en
    survit à aucune ; `planRowRestore()` (`src/lib/rollbackRow.ts`) les tranche
    toutes les trois :
    - **La vue n'est plus la même.** Le ✓ part du flux A, l'utilisateur ouvre
      le flux B pendant que l'écriture est en vol (`selectView` remplace
      `articles` en bloc) : réinsérer posait un article du flux A au milieu de
      la liste du flux B, et `persistCurrentView` l'écrivait aussitôt dans le
      cache de B, où il survivait au rechargement et au retour hors ligne. La
      vue est donc comparée par `viewIdentity()` — flux, filtre **et**
      recherche en cours, qu'une clé de cache ne distingue pas.
    - **La ligne est déjà revenue.** Un tiré-pour-rafraîchir ou un
      `silentRefresh` remplace la liste par une page serveur qui contient
      toujours l'article, le marquage ayant échoué : réinsérer en faisait une
      SECONDE copie, deux enfants React sous la même clé, et le doublon
      persisté.
    - **La liste a bougé.** Deux ✓ rapprochés dont l'un est confirmé : l'index
      retenu pour l'autre désigne la fin de la liste. La place se déduit de la
      DATE de publication, l'ordre de la liste elle-même ; le voisin du dessus
      ne sert qu'à départager un bloc publié à la même seconde, et il est
      vérifié présent, jamais supposé.

    Ce chemin n'a rien d'exotique : le jeton d'écriture CSRF était mis en
    cache pour toute la session. Un jeton périmé envoyait donc chaque ✓ dans
    le refus, et pour toujours — voir « Jeton d'écriture (CSRF) » plus bas : le
    serveur redemande maintenant un jeton et rejoue l'écriture une fois. Sur un échec RÉSEAU, en revanche, la ligne **reste retirée** :
    l'état optimiste est celui qu'`enqueueAction` rejouera, le remettre
    contredirait la file.
  - **Un échec ne se déguise plus en réussite.** Le retrait étant optimiste, une
    écriture perdue est indiscernable d'une écriture passée : la ligne s'en va,
    le compteur baisse, et l'utilisateur ne l'apprend qu'au rechargement — où
    tout ce qu'il croyait avoir lu revient non lu. Les deux chemins d'échec de
    `toggleRead` poussent donc un toast d'erreur, la décision revenant à
    `writeFailureNotice()` (`src/lib/writeFailureNotice.ts`) :
    - **refus du serveur** → `toast.markFailed`, qui explique la ligne
      réapparue ;
    - **mise en file alors que le navigateur est EN LIGNE** →
      `toast.markQueued` : un 5xx de FreshRSS ou une requête restée sans
      réponse n'est pas une situation hors ligne, mais `isNetworkFailure` les
      range là — la ligne reste partie sans que rien n'ait été écrit ;
    - **hors ligne pour de bon** → silence, le bandeau global le dit déjà et un
      toast par clic serait du bruit.

    La notification n'a rien reclassé : `isNetworkFailure` garde son contrat et
    la file d'attente son comportement.
  - **Un favori, une étiquette, « À lire plus tard » ou la lecture d'un article
    ouvert, refusés par le serveur**, sont remis comme avant et le disent
    (`toast.changeUndone`, `notifyUndone`) : l'étoile s'éteignait sans un mot
    quand le mot de passe d'API avait changé. Répété, le message se renouvelle
    au lieu de s'empiler. Une panne de réseau n'y passe pas (file d'attente),
    notre propre session expirée non plus ; serveur quitté entre-temps, rien ne
    s'affiche sur le suivant.
  - **Le cache mémoire attend la confirmation — sauf hors ligne.**
    `memRemoveFromViews` et la décision de rattrapage restent APRÈS la réponse
    du serveur : c'est le seul cache qu'un refus n'a alors rien à défaire, la
    ligne réinsérée y étant toujours. Le cache DURABLE, lui, est réécrit
    d'avance avec la liste optimiste (`persistCurrentView`). D'où le piège
    payé : sur échec réseau, la ligne reste retirée pour la file d'attente,
    mais le cache mémoire la gardait — quitter la vue et y revenir la
    repeignait, marquée LUE, sous « Non lus », sans spinner et sans limite de
    temps, soit le symptôme exact de l'issue #10 par le seul chemin qui ne
    purgeait pas. Le `catch` réseau purge donc lui aussi.
  - **Jamais la ligne de l'article OUVERT.** Deux bascules depuis le volet de
    lecture atteignent une vraie transition non-lu → lu sur lui : sans garde,
    sa ligne partait pendant qu'il restait affiché, `selectNextArticle` ne le
    retrouvait plus (`findIndex` → -1, puis `articles[0]`) et sautait en tête,
    et le balayage suivant/précédent du mobile devenait inerte. C'est
    l'invariant que `silentRefresh` entretient déjà en RÉINSÉRANT l'article en
    cours de lecture.
  - **Le retrait vaut aussi pour le cache mémoire** (`memRemoveFromViews`
    dans `feedStore.ts`, toutes les vues au filtre `unread`, lu par
    `parseViewKey` : un test de suffixe manquait les clés `:unread:oldest`).
    Il ne touchait que `articles` et le cache hors-ligne : quitter le flux et y
    revenir repeignait depuis le cache mémoire — et comme `loadArticles` pose
    `loading: !cached`, la ligne lue réapparaissait dans « Non lus » sans même
    un spinner, indéfiniment hors ligne. C'est le symptôme exact de l'issue #10.
  - **Une réponse partie avant un geste ne l'écrase pas** (1.8.0,
    `src/lib/localWrites.ts`, `reconcile` dans `feedStore.ts`, tests
    `feedStore.staleResponse.test.ts`). Une lecture en vol rapporte l'état
    d'avant le geste : la ligne de l'article ouvert repassait en gras, le volet
    l'indiquait non lu, cet état partait dans le cache mémoire et la liste hors
    ligne, et rouvrir la ligne décomptait une seconde fois (le badge tombait à 0
    jusqu'au relevé suivant). Toute écriture locale (lu, favori, à lire plus
    tard, étiquette, plage, lignes affichées d'un « Tout lu ») s'enregistre dans
    un registre par portée, article et champ. Une lecture note son rang à son
    départ (`localWrites.mark()`) et, à l'arrivée, réapplique ce qui est en vol
    et ce qui est plus récent qu'elle, champ par champ : `loadArticles` (cache
    serveur et réponse), `silentRefresh`, `loadMore`, `prefetchView`,
    `warmOfflineCache`, `prepareOffline`.
    - **Une écriture reste en vol de `record` à sa confirmation ou à son
      rollback**, et s'applique alors quel que soit le départ de la lecture :
      une lecture partie APRÈS le geste peut passer au serveur avant lui et
      répondre avant sa confirmation (FreshRSS lent sur `edit-tag`, cache Redis
      rapide). Un compteur, pas un drapeau : deux gestes se croisent sur une
      ligne. ⚠️ La première version ne comparait que les numéros : la ligne
      restait non lue, et la rouvrir décomptait une seconde fois.
    - **Un geste compte aussi à sa confirmation** (`touch`, dans
      `settleAction`, le marquage de plage pour ses lignes confirmées, et
      `enqueueAction`, où la file prend le relais) : une lecture partie pendant
      le vol peut passer au serveur avant l'écriture et répondre après. La
      valeur reste celle du dernier geste.
    - **Un rollback** (`localWrites.rollback`, avec la portée du geste) termine
      le vol : sa valeur est la dernière, pour les seules réponses déjà parties.
      Un marquage de plage quitté en route (serveur changé, session fermée)
      règle aussi ses lignes (`settleMarks`, 1.12.1) : restées en vol, elles
      s'affichaient lues au retour, non lues chez FreshRSS, et refaire le geste
      les sautait.
    - **Une ligne sortie de la vue n'y revient pas** (✓ sous Non lus, retrait
      d'« À lire plus tard ») ; celle qui y est encore y reste, comme l'article
      ouvert sous Non lus.
    - **Le compteur n'a pas de garde à lui** : il suffit que la ligne soit juste,
      `selectArticle` ne décompte que les lignes non lues. **Limite assumée** :
      une ligne qu'un autre appareil a rendue périmée (article déjà lu là-bas,
      ligne encore en gras ici, la liste ne changeant jamais d'elle-même) est
      décomptée une seconde fois quand on la coche ; le relevé suivant (60 s au
      plus) remet le compteur juste. L'éviter demanderait une requête par
      geste.
    - **Ne couvre pas** : les pages du balayage de recherche (le corpus a ses
      propres relais). Une action en file passe par `applyQueued` (voir « File
      d'actions hors-ligne »).
    - **Durée de vie** : 5 minutes (`LOCAL_WRITE_TTL_MS`), au-delà du délai
      d'attente de 75 s. Une réponse partie APRÈS un geste a le dernier mot : un
      autre appareil a pu le défaire.
  - **La pagination doit continuer** (`shouldTopUpAfterRemoval`,
    `src/lib/listTopUp.ts`). Le scroll infini ne partait que d'un événement
    `scroll` : en dépilant par le haut, `scrollTop` reste à 0 et aucun
    événement n'est émis — et quand le reste tient dans la fenêtre, la liste
    n'est même plus défilable. `toggleRead` demande donc **une** page
    supplémentaire quand, après le retrait, **la liste n'a plus rien à faire
    défiler** et que `continuation` n'est pas nulle.
  - **Le critère est le débordement, pas un nombre de lignes (2026-09-02).**
    La première version comparait les lignes restantes à un seuil
    (`TOP_UP_MIN_ROWS = 8`), ce qui ne veut rien dire d'un écran à l'autre :
    huit lignes sont plausibles sur un téléphone et absurdes sur un grand
    écran. Une vue charge ~50 non-lus ; en marquer 25 d'affilée en laisse 25,
    très au-dessus du seuil — donc aucun rattrapage — mais trop peu pour
    remplir une grande fenêtre — donc plus aucun `scroll` non plus. Les deux
    mécanismes se taisaient ensemble et la liste restait bloquée sur le reste
    d'une seule page (~25 lignes affichées pour ~80 non lus, seul un
    rechargement complet en sortait). Le fait « la liste défile-t-elle
    encore ? » est mesuré par `ArticleList` (`listOverflows`,
    `src/lib/listOverflow.ts` : `scrollHeight > clientHeight +
    OVERFLOW_SLACK_PX`) et **publié dans un canal hors React**
    (`publishListCanScroll`), que `toggleRead` lit au moment du retrait. La
    mesure est rafraîchie **après chaque rendu**, **au défilement** (les
    images qui finissent de charger changent `scrollHeight` sans rendu) et par
    un `ResizeObserver` sur le conteneur (fenêtre agrandie, barre latérale
    repliée : un simple redimensionnement suffit à faire cesser un
    débordement). Au démontage de la liste, elle revient au défaut prudent
    « défile encore » — sans quoi un ✓ depuis le volet de lecture plein écran
    demanderait une page par geste. Une mesure périmée coûte au pire une page
    inutile ou un rattrapage repoussé au ✓ suivant, jamais une boucle : rien
    de ce que fait `loadMore` ne réécrit cette mesure.
  - **Piège — pas pendant une recherche.** `shouldLeaveList` ne regarde que le
    filtre, resté « unread » quand une recherche est active : la ligne part
    donc bien, mais le rattrapage se tait (`shouldTopUpAfterRemoval` prend
    `searching`). La garde a été posée quand `loadMore` ignorait `searchQuery`
    et rapportait le FLUX NU ; depuis la 1.4.8 il pagine la recherche
    elle-même, donc **elle est devenue conservatrice** et non plus un
    contournement : rien ne dit qu'on veuille voir une liste de résultats se
    réalimenter sous le curseur après un simple ✓, et lever la garde se ferait
    exprès. Même précédent que `markReadOnScroll`, éteint en recherche.
  - **Piège — jamais depuis un effet React.** Une première version du
    rattrapage était un effet qui surveillait l'état de la liste
    (`useAutoLoadMore`, retiré le jour même). Deux emballements l'ont
    condamné : (1) le `catch` de `loadMore` remet `loadingMore` à `false` sans
    toucher `continuation`, donc `true → false` relançait l'effet, qui
    rappelait `loadMore` — 51 appels consécutifs mesurés ; (2) une page de 50
    éléments serveur peut ne rendre AUCUNE ligne (les favoris d'un flux sont
    filtrés côté client dans `fetchArticleStream`), l'effet voyait une liste
    trop courte et repaginait jusqu'à vider le flux — un seul appui sur le ★
    d'un gros flux suffisait. La décision est donc prise **au moment du
    retrait**, une fois : un geste ⇒ au plus une page. Un rattrapage en échec
    s'arrête, il ne se replanifie pas. `toggleRead` appelle
    `loadMore({ once: true })` : une page de doublons (suite d'une relecture
    qui repasse par la queue) n'en enchaîne pas d'autres sous ce geste
    (relecture 1.9.0).
  - **Ne jamais annoncer « tout est lu » à tort, ni enfermer dans un
    squelette.** L'état vide « Non lus » est un message de réussite ; tant que
    `continuation` promet une page suivante, il serait faux. La première
    correction rendait alors le **squelette de chargement** — et ce squelette
    était **terminal** : rien ne le relançait jamais (le sondage d'`App.tsx` ne
    touche qu'aux compteurs, `silentRefresh` attend un retour d'onglet, et un
    squelette plus court que la fenêtre n'émet aucun `scroll`, donc
    `shouldLoadMore` n'était jamais consulté). Il ne portait pas non plus sur
    le seul ✓ : **toutes** les vues étaient concernées, et un ★ sur un flux
    dont les 50 premiers articles ne sont pas favoris suffisait à y tomber
    (`fetchArticleStream` filtre les favoris côté client, donc `articles: []`
    avec une continuation non nulle est un résultat normal). Le corps de la
    liste est désormais décidé par **`listBodyState`** (`listPagination.ts`),
    qui garantit que le squelette n'apparaît **que** pendant un vrai
    chargement : liste vide + continuation ⇒ état vide **neutre**
    (`emptyState.morePages`, jamais `emptyState.allRead`) avec un bouton
    « Charger la suite ». Pendant une **recherche**, cet état retombe sur
    l'état vide ordinaire — non plus faute de savoir paginer (voir ci-dessous),
    mais parce que l'état vide de recherche a déjà sa propre sortie
    (« chercher dans tous les flux »), plus utile là qu'un bouton de page
    suivante sur zéro résultat.
  - **« Tout est lu » mène à la suite** (1.12.1) : un bouton « Suivant : {nom} »
    ouvre le flux suivant qui a des non-lus, ou la catégorie suivante depuis une
    catégorie (`nextUnreadView`, comme le raccourci). Absent s'il ne reste rien.
    « Voir tous les articles » reste dessous. Test : `ArticleList.nextFeed.test.tsx`.
  - **Un chargement en échec n'est pas une liste vide** (1.8.0). Sans liste de
    secours (hors ligne), l'échec laissait `articles: []` : l'écran disait
    « Tout est lu ! » en vert, ou « Ce flux est vide », et le seul indice était
    un point rouge sur la ligne du flux — absent pour Tous / Non lus /
    Favoris, invisible sur téléphone. `feedStore.listFailed` (levé dans le
    `catch` de `loadArticles`, retombé à chaque nouveau chargement et au
    changement de serveur) fait rendre l'état **`failed`** :
    `emptyState.loadFailed` + bouton « Réessayer » qui relance
    `loadArticles`. Des lignes déjà affichées (cache) gardent la priorité.
    **FreshRSS refuse le mot de passe d'API** (1.11.2, campagne m3) : un 401
    de FreshRSS (pas un 401 de FriRSS, `isBackendAuthFailure`) lève aussi
    `feedStore.serverRefused`, et l'état vide dit `emptyState.serverRefused`
    avec où changer le mot de passe (Préférences › Serveurs). Une liste hors
    ligne affichée à la place n'empêche pas de le dire : un message, une
    fois. Retombé au premier chargement réussi. **Réparé ailleurs** (autre
    onglet, autre appareil, FreshRSS lui-même) : le relevé des compteurs de
    chaque minute, dès qu'il aboutit, recharge la vue (`reloadRefusedView`,
    1.12.0) ; avant, l'écran de refus restait jusqu'à « Réessayer ». Des lignes
    gardées à l'écran sont complétées comme au retour sur l'onglet. **Une
    première ouverture ratée** (réseau, 502, 429) laissait aussi la barre
    latérale vide, sans copie à montrer : le même relevé relit les abonnements
    (`subsReadFailed`, 1.12.1), une fois, et « Réessayer » aussi. **La liste**
    ratée se relit seule **au retour du réseau** (événement `online`,
    `retryFailedList`, 1.12.1) ; le relevé de la minute, lui, n'y touche pas : après
    une panne du serveur, elle attend « Réessayer ». Le 401 d'un portail d'accès
    placé devant FriRSS n'en est pas un (1.12.0, voir « De qui vient un
    refus ») : c'est un échec ordinaire.
    Tests : `listPagination.test.ts`, `feedStore.loadFailed.test.ts`,
    `ArticleList.serverRefused.test.tsx`, `feedStore.refusalRepaired.test.ts`.
  - **Le serveur met du temps à répondre** (1.12.0). Un serveur joignable mais
    muet laissait 50 à 75 s de lignes grises, sans un mot. Au bout de
    **5 secondes** sans réponse (`SLOW_ANSWER_MS` ; un chargement ordinaire en
    prend 1 à 3, un serveur sain ne montre donc jamais ce message), l'attente le
    dit (`feedStore.serverSlow`) et, si une liste de cette vue est gardée sur
    l'appareil, propose **« Afficher la liste gardée »**. Rien ne s'affiche de
    soi-même : une liste qui se peint puis se remplace fait ouvrir le mauvais
    article. Rien n'est proposé quand rien n'est gardé.
    - Au clic (`showSavedList`), la liste est celle que montre une panne
      (`offlineList`), avec l'avis « hors ligne » en haut. Lire, mettre en favori
      et ranger vont droit à la file d'attente, comme hors ligne : fermer l'app
      avant la réponse ne perd rien, et aucun message ne s'affiche. La barre
      latérale montre en même temps les compteurs et les étiquettes gardés, et
      les catégories des flux gardés ne passent pas pour des étiquettes de
      l'article. Les gestes partent
      au premier relevé des compteurs qui réussit, une minute au plus après le
      retour du serveur.
    - La demande reste en route. Sa réponse ne remplace, n'ajoute ni ne déplace
      aucune ligne ; elle se range seule, sans les anciennes lignes. Le bandeau
      des nouveaux articles dit alors **« Recharger la liste »**, même si
      sa pastille est désactivée, et un clic la montre. Bandeau fermé, le même
      bouton reste en bas de la liste. Réponse identique : l'avis s'efface, c'est
      tout. « Rafraîchir » charge aussi la liste à jour.
    - Tant que la liste gardée est à l'écran, **« Tout marquer lu » et les
      plages « au-dessus / en dessous » sont refusés**, avec un message : le
      serveur a peut-être des articles que cette liste ne montre pas. Le bas
      dit « Fin de la liste gardée sur cet appareil ».
    - Changer de vue, de filtre ou de serveur, chercher ou se déconnecter
      l'oublie : au retour, la vue se charge normalement.
    - Un tirage aléatoire qui tarde propose la liste gardée de la vue normale ;
      le réglage reste.
    - Un relevé des compteurs qui réussit montre aussi ce bandeau : le serveur
      répond, la liste n'est peut-être pas encore là. D'où « Recharger », qui ne
      promet rien. ⚠️ Limite : si la lecture de la liste seule reste muette, un
      clic laisse les mêmes lignes et l'avis « hors ligne » revient.
    - « Rafraîchir » dont la liste échoue garde les lignes et dit « Relève
      inachevée », jamais « À jour ». Un refus du mot de passe se dit à chaque
      appui ; mot de passe réparé, le bandeau propose la liste sans rien bouger.
    - Les articles apparaissent là où était le bouton : pendant 0,7 s, un appui
      à cette place (24 px autour) est ignoré, sinon il ouvrait un article et le
      marquait lu. Le reste de la liste et le clavier répondent tout de suite.
    Tests : `feedStore.slowServer.test.ts` (dont des suites au hasard),
    `ArticleList.slowServer.test.tsx`, `OfflineBanner.test.tsx`.
  - **Sous « Non lus », la suite ne saute pas d'article** (1.12.0,
    `src/lib/unreadPageStart.ts`, `fetchNextPage` du store). La suite de
    FreshRSS est l'identifiant du dernier article envoyé, et jusqu'à la 1.31.0
    il jette toujours le premier article de la page qui suit, sans vérifier que
    c'est lui. Lu entre-temps, ce dernier article n'est plus dans le flux : un
    non-lu jamais montré partait à sa place. La page est alors demandée depuis
    le dernier article affiché encore non lu, ou depuis le début si tout est
    lu ; les articles d'avant la suite (arrivés depuis) sont écartés et
    attendent « Rafraîchir ». Toujours une seule requête, sauf si la page
    n'apporte rien après la suite (plus d'une page d'arrivées) : on continue
    depuis la page reçue, dix pages au plus, puis la suite est demandée comme
    avant. Même résultat avec FreshRSS 1.31.1, dans les deux
    ordres. ⚠️ **Limites**, avec une 1.31.0 ou plus ancienne : un
    non-lu peut encore être sauté si le dernier article a été lu sur un autre
    appareil, s'il est lu ici pendant que la page est en vol, si une plage
    marquée lue n'arrive à FreshRSS qu'entre deux de ces demandes, ou s'il est
    arrivé plus de dix pages d'articles. Il revient au rechargement. Le tri par
    date de publication et la vue des étiquettes ne sont pas concernés par ce
    calcul.
    Tests : `feedStore.unreadNextPage.test.ts` (les deux règles de FreshRSS).
  - **Le bouton « Charger la suite » ne doit jamais être un no-op silencieux
    (2026-09-02).** Trois manières dont il pouvait cliquer pour rien, sans un
    mot :
    - **Échec réseau/serveur.** Le `catch` de `loadMore` se contentait de
      remettre `loadingMore` à `false` ; sur un 502 le bouton affichait
      « Chargement… » le temps de l'aller-retour puis revenait à son état de
      départ. Il pousse désormais un toast d'erreur — réutilise le mécanisme
      existant (`useUiStore.pushToast`, `tone: 'error'`) et le message déjà
      traduit `sidebar.loadError`, plutôt que d'en inventer un nouveau.
      `continuation` n'est pas touché : le bouton reste actionnable pour
      retenter. Seulement si la vue est encore celle de la demande (voir
      *Une page appartient à la vue qui l'a demandée*).
    - **Page qui n'ajoute aucune ligne visible.** Les favoris d'un flux sont
      filtrés côté client (voir plus haut) : une page de 50 éléments peut
      légitimement n'en rendre aucun. Sur un flux de 500 articles dont
      l'unique favori se trouve vers la position 480, dix clics d'affilée
      repeignaient le même écran vide. `shouldReportInvisibleProgress`
      (`listPagination.ts`) détecte ce cas — page reçue, zéro ligne ajoutée,
      flux non épuisé — et déclenche un toast neutre (`toast.loadMoreEmpty`).
      Se tait quand le flux est épuisé : l'état vide définitif le dit déjà,
      et mieux.
    - **Course avec la revalidation d'une vue en cache.** `loadArticles` peint
      une vue déjà visitée depuis le cache mémoire (`loading` reste faux, pas
      de squelette) pendant que sa requête authoritative revalide encore en
      tâche de fond — rien ne le disait avant. Un clic dans cette fenêtre
      lançait `loadMore` en même temps que cette revalidation, qui gagne
      presque toujours la course et écrase la page ajoutée en réinitialisant
      `continuation` : le travail du clic était jeté sans un mot. Un nouveau
      champ `revalidating` du store couvre cette fenêtre ; `canLoadMore`
      (`listPagination.ts`) bloque à la fois le clic (bouton grisé, même
      libellé « Chargement… » que `loadingMore`) et l'action `loadMore`
      elle-même (garde-fou côté store, en plus de l'UI). La relecture du
      retour sur l'onglet (`silentRefresh`) couvre la même fenêtre depuis le
      second round 1.9.0.
  - **Une page appartient à la vue qui l'a demandée (1.4.8).** `loadMore`
    capturait le flux et le filtre avant sa requête puis écrivait le résultat
    sur l'état d'APRÈS : changer de flux pendant l'aller-retour abîmait deux
    choses d'un coup. `state.articles` étant déjà la NOUVELLE liste, la page de
    l'ancienne vue lui était appendue ; et cette liste mélangée était persistée
    sous la clé de l'ANCIENNE vue (cache mémoire **et** cache hors ligne), donc
    la corruption survivait au rechargement. `loadMore` retient désormais
    `viewIdentity()` avant la requête et la relit après : si elle a changé, la
    page est **jetée entièrement** — pas d'ajout, pas d'écriture de cache, pas
    de `continuation` — et seul `loadingMore` retombe. Même garde que le
    `sameView()` de `loadArticles`, qui l'avait depuis toujours ;
    `viewIdentity` couvre en plus la recherche, qui change la liste à l'écran
    sans changer la clé de cache.
    **L'échec aussi** (troisième round 1.9.0,
    `feedStore.loadMoreStale.test.ts`) : le `catch` a la même garde. Il
    affichait « Erreur de chargement » sur une vue saine quand la page de
    l'ancienne vue échouait après une bascule de flux ou de serveur.
    **`loadingMore` n'est rendu que par la dernière demande**
    (`loadMoreTicket`) : `resetAndReload` le remet à faux, la nouvelle vue
    lance sa propre suite, et le règlement tardif de l'ancienne — échec ou
    réussite — le faisait retomber sous elle (un second clic partait alors
    en double). Une bascule de flux, elle, ne le remet pas : l'ancienne
    demande reste la dernière et rend la main, sans quoi la nouvelle vue ne
    pourrait plus paginer.
  - **Écarté** : réglage optionnel, bandeau « Annuler » (il ne rattrapait pas
    le cas invoqué), uniformisation des hauteurs de ligne. Détail et raisons
    dans `docs/superpowers/specs/2026-09-01-mark-read-removes-row-design.md`.
- **La ligne compacte ne déborde jamais, et rien ne s'y masque tout seul**
  (1.9.0, `ArticleRow` en mode `compact` dans `ArticleList.tsx`). Une
  seule ligne porte, de gauche à droite : le point de non-lu (6 px), l'icône du
  flux (14 px), la source, le titre, l'heure, puis les boutons de ligne
  (4 × 22 px + 3 × 8 px = 112 px). Le point, l'icône, l'heure et les boutons
  gardent leur taille ; **la source et le titre se partagent le reste, à un
  contre deux**, depuis une base nulle (`flex: 1 1 0` pour la source, `2 1 0`
  pour le titre, `min-width: 0` aux deux) : la source n'a jamais plus d'un
  tiers de cette place, ni plus que son propre texte (`max-width:
  max-content`), et ce qu'elle ne prend pas revient au titre. Le titre a donc
  toujours au moins le double de la largeur de la source, et une source courte
  (« BBC ») reste entière. Écart entre les éléments de la ligne : **8 px**
  (`gap-2`, 12 px auparavant).
  - **Avant** : la source avait `min-width: 80px` et `flex-shrink: 0`, comme
    l'heure et les boutons ; le titre (`flex-1`) était seul à céder. Mesuré au
    navigateur sur le vrai balisage et la feuille **construite**, tous
    éléments affichés : titre de **2 à 22 px** dans une liste de 340 px
    (ordinateur, « Côte à côte »), **0 px** au téléphone à 320 px, et une
    ligne qui débordait de l'écran — jusqu'à 255 px avec une source longue,
    ✓ « Marquer lu » compris.
  - **Après**, même banc : à **320 px**, titre de **46 à 69 px**, source de
    21 à 35 px ; à **340 px**, titre de **59 à 83 px** ; dans une liste de
    600 px, une source longue (« Le Monde.fr – Actualités… ») laisse
    **256 px** au titre, contre 9 px avant. Dans tous les cas, le dernier
    bouton finit à 16 px du bord (la marge `px-4`) : plus aucun débordement.
    Le cas le plus serré est un article de moins d'une minute, dont l'heure
    (« à l'instant », « przed chwilą ») est la plus large.
  - **Écarté** : un rapport d'un contre trois. Il rendait 9 px au titre à
    320 px, mais la source n'y gardait qu'une lettre — « BBC » devenait
    « B… » à 0,25 px près —, doublon de l'icône du flux.
  - **Gagner de la place reste un réglage**, décision du propriétaire
    (2026-11-06) : masquer des icônes de ligne (Préférences → Mise en page) ou
    le « Nom du flux » (Options de la liste). L'aide de la section des icônes
    (`preferences.layout.hint`) le dit en une phrase, dans les dix langues.
  - **Test** : `ArticleRow.compact.test.tsx` garde la règle de partage (la
    source rétrécit, ne dépasse pas son texte, le titre a deux parts contre
    une, écart de 8 px). jsdom ne calcule pas la mise en page : les largeurs
    ci-dessus ont été mesurées au navigateur (`getBoundingClientRect()`), à
    refaire si la ligne change.
- **Le ✓ est arrivé en mode Compact avec l'issue #10** (2026-09-01). Il
  manquait aux lignes compactes alors qu'il existait dans la ligne normale et
  la vue grille. Ces lignes ayant toutes la même hauteur, le ✓ suivant se
  place exactement où était le précédent : on enchaîne les marquages sans
  bouger la souris. Le mode Compact comptait alors trois actions (à lire plus
  tard, favori, ✓, dans cet ordre) ; la barre d'actions ci-dessous en compte
  désormais quatre, dans un ordre commun aux trois modes.
- **Une barre d'actions unique pour les trois modes** (`ArticleRowActions`,
  `src/components/ArticleList/ArticleActions.tsx`) remplace les trois copies
  qu'écrivaient la ligne normale, la ligne compacte et la carte de grille.
  La ligne compacte n'avait **aucun conteneur** pour ses boutons : ils étaient
  enfants directs de la ligne et héritaient donc de son `gap-3` (la ligne est
  passée à `gap-2` en 1.9.0, voir plus haut), comme le
  titre et l'heure — un conteneur dédié leur donne maintenant leur propre
  écartement : **`gap-2`, soit 8 px**. Il avait d'abord été fixé à `gap-1`
  (4 px), et c'était trop peu : `.article-row button` est volontairement
  exempté du `min-height: 40px` tactile (`src/styles/index.css`), donc chaque
  cible reste **22 × 22 px**, sous le minimum de 24 px de la règle WCAG 2.5.8 —
  et elles sont désormais quatre de front. Depuis l'arrivée de la 4ᵉ icône, une
  méprise coûte cher : le doigt qui visait le ✓ tombait sur « ouvrir
  l'original », qui ouvre un onglet, marque lu **et** sélectionne l'article — soit
  trois effets pour un doigt mal posé. Doubler l'écart rend l'essentiel de la
  séparation d'avant pour 8 px de largeur de ligne. L'ordre est désormais **le même partout** :
  étoile → à lire plus tard → ouvrir l'original → ✓, alors que le mode
  Compact inversait auparavant étoile et « à lire plus tard ». Le ✓ reste en
  DERNIER : c'est ce qui permet d'enchaîner des clics de marquage sans bouger
  la souris (issue #10, voir plus haut) — l'insérer avant l'aurait cassé.
  Les emplacements viennent de `rowActionSlots()` (`src/lib/rowActions.ts`),
  qui distingue deux absences : un article **sans URL** — ou dont l'URL n'est
  pas en `http(s)` (`safeHref()`, voir « Le titre est un vrai lien ») — laisse un emplacement
  **réservé**, vide mais de la même taille qu'un bouton (sinon les icônes
  suivantes se décaleraient sur cette seule ligne) ; une icône masquée par
  réglage laisse un emplacement **retiré**, rien n'occupant sa place (la
  cause vaut pour toute la liste, rien n'a besoin d'absorber une variation).
  **Chaque mode garde sa disposition**, passée en `className` : la ligne
  compacte et la carte de grille alignent leurs icônes **en ligne** ; la ligne
  normale (et l'aperçu) les empile en **colonne**
  (`flex flex-col items-center gap-1 flex-shrink-0 pt-0.5`), comme du temps où
  elles étaient trois.
  ⚠️ **Cette colonne coûte de la hauteur de ligne, et c'est un choix assumé.**
  Quatre boutons empilés mesurent **102 px**, alors que le bloc de texte voisin
  (source, titre, résumé sur deux lignes) en fait **79,25 px** : la colonne est
  donc ce qui dicte la hauteur de la ligne, qui passe de **104,25 px** (trois
  icônes, la barre tenant alors dans le texte) à **127 px** — +22,75 px, à peu
  près un article de moins par écran dans la vue par DÉFAUT. Une **grille
  2 × 2** rendait ces 22,75 px et a été essayée un temps ; elle a été refusée à
  l'usage : les quatre icônes doivent rester alignées comme les trois d'avant.
  Les chiffres sont mesurés au navigateur (`getBoundingClientRect()`) sur le
  vrai balisage et la feuille de styles **construite**, panneau de 420 px, pas
  à l'œil. Rétrécir les boutons n'est pas l'échappatoire : ils sont déjà à
  22 × 22 px, sous le minimum WCAG 2.5.8 rappelé ci-dessus.
  Réglages de visibilité : `ArticleRowActions` reçoit désormais le choix de
  l'utilisateur (`useUiStore(s => s.rowActions)`), réglable dans Préférences →
  **Mise en page** (voir *Préférences* ci-dessous) — toutes visibles par
  défaut.
  ⚠️ **Masquer l'étoile ou « à lire plus tard » retire aussi un geste.**
  `useCategoryPicker` vit DANS `StarButton` et `ReadLaterButton` : l'appui long
  (ou le clic droit) qui ouvre `SavedCategoryPicker` disparaît avec le bouton,
  et avec lui la seule façon de classer un article dans une catégorie **depuis
  la liste** — le volet de lecture garde la sienne. Les balayages et les
  raccourcis clavier, eux, ne bougent pas. Le texte d'aide de la section
  « Mise en page » (`preferences.layout.hint`) le dit, dans les dix langues :
  il a affirmé le contraire (« les gestes ne changent pas ») le temps d'un
  cycle.
  Le geste est l'appui long commun (`useLongPress` avec `mouse: true` : le
  bouton principal de la souris arme aussi, pas le droit ; voir *Menu d'un
  article*) ; `useCategoryPicker` ne porte que l'état du sélecteur et son
  ancre, et son clic droit passe d'abord par `claimContextMenu()` (le
  `contextmenu` de Chrome Android, émis avant le minuteur, fait aboutir
  l'appui ; après, il est absorbé). Les deux boutons inscrivent leur appui
  dans le registre de la ligne (`useRegisterRowPress`, `rowPress.ts`) : le
  balayage et le drag natif de la ligne le voient. **Tests** du geste :
  `src/components/ArticleList/ArticleActions.longpress.test.tsx`.
  **Tests** : la carte de grille par `ArticleCard.test.tsx`, la ligne compacte
  par `ArticleRow.compact.test.tsx` (ordre des quatre icônes, emplacement
  réservé en 3ᵉ position sans URL, emplacement retiré par réglage, et le clic
  sur « ouvrir l'original » qui appelle `onOpenSource` sans déclencher
  `onSelect` par propagation) — d'où l'export de `ArticleRow` depuis
  `ArticleList.tsx`, qui n'a pas d'autre consommateur.
- **Un seul nom, « Ouvrir l'original »** (1.12.1) : la même action s'appelait
  « Original » dans le volet, « Ouvrir à la source » dans la liste et « Ouvrir
  l'original » au clavier. Un seul libellé par langue partout (icône, menu,
  volet, palette, raccourcis, réglages) ; les clés restent distinctes, leur
  texte est tenu égal par `i18nCoverage.test.ts`. « Ouvrir le site » d'un flux
  est une autre action et garde son nom.
- **Ouvrir l'original** (4ᵉ icône, `OpenSourceButton`) : un **lien** `<a
  href target="_blank" rel="noopener noreferrer">` qui porte l'URL de
  l'article (1.6.1, issue #21 : les extensions de prévisualisation, « copier
  l'adresse du lien » et le clic molette natif lisent le `href` ; un bouton ne
  leur donnait rien). Le clic simple est neutralisé (`preventDefault`) et suit
  le chemin d'avant : ouvre l'URL d'origine dans un nouvel onglet
  (`openExternal()`, `src/lib/openExternal.ts`
  — `window.open(url, '_blank', 'noopener,noreferrer')`, qui ne navigue
  jamais DANS FriRSS et, comme le `rel` des liens, n'envoie pas l'adresse de
  l'instance au site : la touche `o` l'envoyait, le lien du volet non) puis **sélectionne** l'article dans FriRSS (`openArticleAtSource()`,
  `src/lib/openArticleAtSource.ts`, qui reçoit un sélecteur en argument —
  `ArticleList.tsx` lui passe `selectArticleAtSource`, un habillage
  d'`openArticle`, voir plus bas). L'article ouvert devient donc l'article
  courant : au retour de l'onglet, le volet de lecture, les raccourcis et les
  actions portent déjà sur lui, sans avoir à le retrouver dans la liste. C'est
  ce que l'usage réel a demandé ; l'icône se contentait auparavant de le
  marquer lu **sous condition**.
  Deux conséquences, et ce sont elles qui font l'intérêt du changement :
  - `selectArticle` (`src/stores/feedStore.ts`) marque lui-même l'article lu,
    de façon optimiste et par le chemin de lecture normal — celui qui sait
    survivre hors ligne. La garde « jamais une bascule » de l'ancienne version
    n'a donc plus d'objet : elle protégeait de `toggleRead`, qui aurait
    repassé non lu un article déjà lu ; `selectArticle` sur un article déjà lu
    se contente de le sélectionner.
  - **La ligne ne quitte plus la liste sous « Non lus ».** Le retrait est
    décidé par `shouldLeaveList()` (`src/lib/removeOnRead.ts`), que seul
    `toggleRead` consulte — et dont le critère `selected` protège de toute
    façon l'article sélectionné. Le clic laisse donc la ligne en place, là où
    il la faisait disparaître.
  ⚠️ **« La ligne reste dans la liste » ne veut pas dire « la liste reste à
  l'écran ».** Sélectionner un article ouvre le volet de lecture, et selon la
  disposition (`src/App.tsx`) celui-ci prend la place de la liste dans quatre
  cas sur cinq : en **mobile** (`:334`, `MobileStack` avec
  `showOverlay={!!selectedArticle}`) le volet recouvre la liste ; en
  **tablette** (`:378-390`) la liste se rétrécit à 38 % de la largeur ; sur
  **desktop en 2 panneaux et en grille** (`:427`,
  `showArticleList = !readingFocus && (!is2Panel || !selectedArticle)`) la
  liste est démontée. Seul le **3 panneaux desktop** garde la liste intacte à
  côté du volet. Concrètement, sur téléphone ou tablette : on touche l'icône,
  on lit sur le site d'origine, on revient sur l'onglet FriRSS, et on retombe
  sur le volet de lecture de l'article qu'on vient de lire ailleurs — un
  bouton Retour est nécessaire pour retrouver la liste. C'est un compromis
  assumé (l'icône existe pour lire hors de FriRSS, et fait pourtant entrer
  dans FriRSS au retour), pas un oubli : il n'y a volontairement **aucune**
  condition par disposition, la sélection se comporte pareil partout.
  Le clic appelle `e.stopPropagation()` en premier, comme les trois autres
  boutons de la ligne, et la sélection est appelée **explicitement** dans le
  gestionnaire : laisser le clic remonter jusqu'à la ligne donnerait un
  comportement différent d'un mode à l'autre, la carte de grille arrêtant déjà
  la propagation sur son conteneur d'actions.
  La sélection passe par `selectArticleAtSource`, un petit habillage
  d'`openArticle` (le même callback que le clic sur la ligne — commentaire
  « Ouverture d'un article, avec morphing du titre » dans `ArticleList.tsx`)
  plutôt que par `selectArticle` directement : sans ce détour, le passage
  liste → volet en 2 panneaux et en grille se ferait d'un coup, alors que
  toute autre sélection l'anime avec la transition de morph du titre.
  Sans URL `http(s)` (`safeHref()`), `openArticleAtSource()` ne fait **rien du
  tout** — ni ouverture, ni sélection. La garde est dans le module et pas seulement dans l'affichage :
  aucun bouton ne mène là aujourd'hui (`rowActionSlots()` rend l'emplacement
  vide), mais un futur appelant qui ne consulterait pas les emplacements — un
  raccourci clavier, par exemple — changerait sinon l'état de l'article sans
  que rien ne s'ouvre.

### Menu d'un article
Clic droit sur une ligne (normale ou compacte) ou une carte de la grille,
touche Menu du clavier, ou **appui long** au doigt : un menu propose **Ouvrir
l'original**, **Marquer lu / non lu**, **Tout lu au-dessus / en dessous**,
**Favori**, **À lire plus tard**, **Étiquettes…**, **Copier le lien** et
**Partager…**. Le **clic molette**
sur le titre suit le lien natif (onglet en arrière-plan) ; ailleurs sur la
ligne, il ouvre la source au premier plan (voir plus bas). Demandé dans l'issue #11 : le réflexe vient de
FreshRSS, où le titre est un vrai lien — et depuis 1.8.0, il l'est aussi dans
FriRSS (voir « Le titre est un vrai lien » plus bas).

- **Où** : `src/components/ArticleList/ArticleContextMenu.tsx` (rendu,
  icônes, groupes), `src/hooks/useArticleMenuGestures.ts` (gestes),
  `src/hooks/useLongPress.ts`, `src/lib/articleMenu.ts` (entrées, groupe,
  point d'ouverture), `src/lib/copyLink.ts` ; état du menu dans
  `ArticleList.tsx`
- **Spec** : `docs/superpowers/specs/2026-09-13-article-context-menu-design.md`
- **Présentation** : feuille du bas sur téléphone (`useBreakpoint() ===
  'mobile'`), menu flottant ailleurs, rendu dans un portail et replacé par
  `clampToViewport()`. Un iPad au trackpad reçoit le menu flottant : le choix
  suit le format, pas le pointeur. Ses entrées font 44 pt de haut au doigt
  (`.context-menu-item`, comme celles du menu d'un flux), contre 40 px avant —
  les rangées de la feuille du bas (`.sheet-row`) étaient déjà à 48 px.
- **Icônes et groupes** (retouche visuelle, décidée avec le propriétaire) :
  chaque entrée porte désormais une icône à gauche du libellé, dans une
  colonne de largeur fixe (20px) pour que les libellés s'alignent, et trois
  blocs séparés par un filet (`1px solid var(--panel-border)`, 4px de marge
  verticale) — 1 : ouvrir l'original ; 2 : marquer lu et ses deux marquages
  de plage ; 3 : favoris, à lire plus tard, étiquettes, copier le lien,
  partager. Le groupe est un
  champ de l'entrée (`ArticleMenuItem.group`, `src/lib/articleMenu.ts`), pas
  déduit de sa position : une entrée absente (pas d'URL, pas de plage) ne fait
  donc jamais glisser un filet sur la mauvaise frontière. **Les icônes sont
  celles déjà utilisées pour le même geste sur une ligne d'article**
  (`ArticleActions.tsx` pour ouvrir/marquer lu/étoile/à lire plus tard,
  `ReadingPane.tsx` pour le lien) — aucun second vocabulaire pour désigner la
  même action. Les deux marquages de plage n'avaient pas d'icône existante :
  elles reprennent le ✓ de « Marquer lu », réduit et accompagné d'un petit
  chevron directionnel (haut pour au-dessus, bas pour en dessous), pour se
  lire comme des variantes de « Marquer lu » plutôt que des actions
  étrangères. Icônes secondaires (16px, `stroke-width: 1.75`, couleur
  `--list-summary`), sauf sur l'entrée en attente de confirmation
  (« Tout lu au-dessus/en dessous »), où l'icône suit la couleur du libellé
  (`--list-title`) — seul le libellé change côté texte pendant l'attente,
  mais l'icône reste cohérente avec lui.
- **« Étiquettes… »** ouvre `LabelPicker`, la liste du volet de lecture, à la place
  du menu : au même point sur ordinateur, en feuille du bas ailleurs (une seule
  couche de retour Android ; à la fermeture, le focus revient à la ligne). Elle
  suit l'article courant et se ferme s'il quitte la liste ou si la vue change.
  Retirer l'étiquette de la vue affichée ne retire pas la ligne sur le moment :
  on peut en cocher une autre. Le second clic d'un double-clic sur l'entrée ne
  coche rien (`useOpeningClick`). État `labelPick` dans `ArticleList.tsx`.
- **« Partager… »** (`src/lib/shareArticle.ts`) n'est là que si le système sait
  partager (`navigator.share`) et si l'adresse est en `http(s)` : il refuse les
  autres. Sinon, « Copier le lien » suffit. Appelé dans le clic même, que le
  navigateur exige. Tests : `ArticleList.menuLabels.test.tsx`.
- **Les actions sont celles des icônes** : « Ouvrir l'original » passe par
  `openArticleAtSource()` (sélection, la ligne garde sa place), « Marquer lu »
  par `toggleRead` (retrait sous « Non lus » compris). Sans URL, « Ouvrir
  l'original » et « Copier le lien » disparaissent ; avec une URL qui n'est pas en
  `http(s)`, seul « Ouvrir l'original » disparaît (il n'ouvrirait rien),
  « Copier le lien » reste — copier n'exécute rien. **Le clic molette hors du
  titre ouvre l'onglet au premier plan** (`window.open` dans
  `openExternal()`, puis sélection, comme l'icône) : un navigateur n'ouvre en
  arrière-plan qu'un vrai lien cliqué par l'utilisateur, jamais un
  `window.open`. Sur le titre, c'est désormais un lien natif, donc en
  arrière-plan (point suivant).
- **Le titre est un vrai lien** (1.8.0, `TitleLink.tsx` dans
  `src/components/ArticleList/`, utilisé par les lignes normale, aperçu et
  compacte et par la carte de la grille) : `<a href target="_blank"
  rel="noopener noreferrer">` à l'intérieur de l'élément du titre, qui garde
  sa classe, sa couleur, sa graisse lu / non lu, l'ellipse ou la coupure à
  deux lignes et les `<mark>` de la recherche — le lien hérite couleur et
  décoration du préflight Tailwind, et `.article-title-link` coupe la bulle
  d'aperçu et le flash gris d'iOS. **Seul le titre** : toute la surface en
  lien (choix rejeté le 2026-10-28) aurait affiché l'URL au survol de chaque
  ligne, glissé un lien et fait annoncer chaque ligne comme un lien.
  Comportement (`titleClickIsNative()`, `markReadOnBackgroundOpen()`,
  `src/lib/titleLink.ts`) :
  - **clic gauche simple** : `preventDefault()`, le clic remonte à la ligne
    qui sélectionne l'article — inchangé ;
  - **clic molette, ⌘/Ctrl-clic, Maj-clic** : laissés au navigateur (onglet en
    arrière-plan, ou fenêtre pour Maj). L'article est **marqué lu mais PAS
    sélectionné** : ouvrir en arrière-plan, c'est garder sa place, le volet ne
    change pas d'article. Le marquage passe par `toggleRead(article, {
    implicit: true })` — jamais une bascule (rien sur un article déjà lu), et
    implicite comme celui du défilement, donc la ligne **reste** sous « Non
    lus » (`shouldLeaveList`), comme le gardait la sélection du clic molette
    d'avant. Le clic ne remonte pas (sinon la ligne sélectionnerait), et le
    clic molette n'atteint pas l'ouverture à la source de la ligne
    (`useArticleMenuGestures` laisse à un lien le clic molette parti de lui) ;
  - **Alt-clic** : traité comme un clic simple — Chrome et Firefox
    téléchargeraient la page ;
  - **appui long tactile** : reste celui de la ligne. `fromInteractive()`
    reconnaît le titre (`data-row-link`) et ne le traite pas comme un lien pour
    le toucher ; le menu natif de lien de Chrome Android tombe sous le
    `preventDefault` du `contextmenu` de la ligne, le clic d'écho est avalé
    navigation comprise (`onClickCapture`) ;
  - **drag** : `draggable={false}` sur le lien, le navigateur remonte à la
    ligne déplaçable, qui emporte l'article vers la barre latérale comme
    avant au lieu de glisser l'URL ;
  - **clavier** : `tabIndex={-1}`, pour ne pas doubler l'arrêt de tabulation
    de la ligne. Le focus qu'un clic donne au lien est rendu à la ligne (sinon
    la touche suivante allumait `a:focus-visible` autour du seul titre) ;
    Entrée sur le lien, s'il l'a quand même, ne le suit pas et remonte à la
    ligne, qui sélectionne ;
  - **URL autre que `http(s)`** (`safeHref()`, `src/lib/safeHref.ts`, analyse
    par `URL`, donc `java\tscript:` compris) : pas de lien du tout, le titre
    reste du texte et la ligne garde tous ses gestes.
  **Règle (1.8.0) : toute URL venue d'un flux passe par `safeHref()` avant de
  devenir un `href` ou un onglet.** Puits couverts : ce titre ; l'icône
  « ouvrir l'original » (`OpenSourceButton` refuse lui-même, et
  `rowActionSlots()` réserve l'emplacement) ; l'entrée « Ouvrir l'original »
  du menu (`articleMenuItems()`) ; dans le volet de lecture, le bouton
  « Ouvrir l'original », le titre-lien et l'entrée de la feuille du bas
  (`ReadingPane.tsx`) ; et `openExternal()`, qui renvoie `false` sans rien
  ouvrir — par où passent l'icône, le clic molette de la ligne
  (`openArticleAtSource()`), la touche `o` (`useKeyboardNav.ts`), « Ouvrir
  l'original » de la palette (commande `original` du volet, 1.9.0 — elle avait
  sa propre copie `safeHref` + `window.open`, sûre mais hors des tests de
  REG-027) et « ouvrir le site » d'un flux (`Sidebar.tsx`, `feedSiteUrl`). Le refus est
  silencieux, comme une URL vide. Restent volontairement bruts
  `navigator.share` et le presse-papiers (« Copier le lien », « Partager ») :
  ils n'exécutent rien. Le corps de l'article a sa propre garde (DOMPurify,
  `sanitizeHtml.ts`). ⚠️ React 19 neutralise un `href` en `javascript:`, pas
  un `data:`, et ne protège pas `window.open` : ne pas s'en remettre à lui.
  Le clic molette natif repose sur `auxclick`, comme celui de la ligne avant
  lui : un navigateur qui ne l'émettrait pas ouvrirait l'onglet sans marquer
  lu.
- **« Copier le lien » copie toujours**, même là où `navigator.share` existe :
  l'entrée dit « copier ». `navigator.clipboard` n'existe qu'en contexte
  sécurisé ; son absence est un échec annoncé (`toast.copyFailed`).
- **« Tout lu au-dessus / en dessous » (issue #15)** appellent
  `markReadRelative(article, 'below' | 'above')` (`useFeedStore`, testé dans
  `src/stores/feedStore.markRange.test.ts`) : marque lu ce que l'écran montre
  au-dessus ou en dessous de l'article cliqué — jamais lui-même. Comment
  l'action le retrouve dépend du critère de tri de la liste.
  - **Tri par date de réception** (et toute recherche) : l'écran suit l'ordre d'insertion, donc
    l'action marque tout ce qui a été inséré strictement avant (en dessous)
    ou après (au-dessus). Le critère est l'**identifiant d'entrée** de
    l'article (`src/lib/entryId.ts`, `isOlderEntry`/`exclusiveOlderThanEntryId`),
    JAMAIS sa date de publication : FreshRSS compare `ts` à l'`id`
    d'insertion de l'entrée, pas à `published` — un correctif de la revue
    finale, la première version comparait des dates et se trompait sur tout
    flux dont l'ordre d'insertion diverge de l'ordre de publication (import en
    masse, republication). « En dessous » passe par `markAllAsRead` du flux
    avec cette borne exclusive ; un identifiant illisible n'envoie aucune
    borne et l'action ne part pas — cette garde ne couvre QUE « en dessous ».
    « Au-dessus » relève d'abord les identifiants plus récents
    (`itemIdsNewerThanEntry`, qui s'arrête de lui-même à l'article cliqué —
    pas de borne de date envoyée) puis les marque par lots de 100 ; un
    identifiant illisible n'y empêche pas l'appel réseau, seul le marquage
    local ne touche alors rien.
  - **Tri par date de publication** (toute vue `published`, même quand sa
    liste a renoncé au tri, en tout ou en partie) : ce qui est
    au-dessus à l'écran n'est plus ce qui est arrivé après — un article reçu
    à l'instant mais publié il y a un mois s'affiche en bas. La plage se lit
    donc sur la liste affichée (`src/lib/publishedRange.ts`). « Au-dessus » :
    les lignes affichées avant celle cliquée, encore non lues, marquées par
    lots de 100. « En dessous » : les lignes affichées après elle (non lues)
    et les articles retenus en réserve (`publishedOrder.ts`), par lots ; puis,
    si la liste a une suite, `markAllAsRead` avec une borne exclusive sur
    l'article chargé (affiché ou retenu) le plus anciennement arrivé — tout ce
    qui reste à charger est arrivé avant lui et se trie sous chaque ligne
    affichée. Une arrivée illisible parmi les articles chargés retire cette
    borne : l'action ne couvre alors que ce qui est chargé. Le critère local
    (lignes, corpus de recherche gardé, autres listes, retour en arrière) est
    le même : appartenance à la plage, ou arrivée strictement avant la borne.
    Une liste en ordre de réception dans une telle vue passe par le même
    chemin, exact là aussi : sa suite n'a pas de préfixe, donc aucun retenu, et
    la borne tombe sur la plus ancienne arrivée affichée. ⚠️ Après un
    renoncement en cours de défilement, le bas de la liste porte d'anciens
    retenus arrivés APRÈS des lignes du haut : le chemin par identifiant
    d'entrée, qu'elle prenait jusque-là, marquait des lignes affichées
    au-dessus (correctif de la revue d'ensemble). « Au-dessus » n'y marque que
    ce que l'écran montre, pas les articles arrivés depuis le chargement.
  **Toujours présentes dans les
  vues où elles ont un sens, quelle que soit la position de la ligne dans la
  liste chargée** : celle-ci ne dit rien de ce que le flux contient au-delà
  (page suivante non chargée, articles arrivés depuis), donc les masquer par
  index mentirait une fois sur deux. **Absentes du menu en Favoris et À lire
  plus tard** — `articleMenuItems(article, isReadLater, canMarkRange, canShare)` prend
  `canMarkRange` en troisième paramètre, et `ArticleList` lui passe
  `canMarkAllRead(filter)` (`src/lib/markAllRead.ts`) : l'action du store s'y
  refuse déjà, ce ne sont pas des flux qu'on vide mais des sélections
  transversales, et une entrée de menu qui ne fait rien est plus déroutante
  qu'une entrée absente — d'où le masquage plutôt qu'un clic qui ne
  produirait rien. **Respectent le réglage « Confirmer avant de tout marquer
  comme lu »** (`confirmMarkAllRead`, `uiStore`) — mais **par la même boîte de
  dialogue que le bouton « Tout lu »** (1.5.0). Le menu ne pose plus de
  question : il appelle son action et se ferme ; c'est `ArticleList` qui, si le
  réglage le demande, ouvre `ConfirmDialog` avec `dialog.markAboveTitle` /
  `dialog.markBelowTitle` et l'article capturé au clic — `menuArticle` n'existe
  plus une fois le menu fermé.
  ⚠️ **Le « Confirmer ? » posé dans le menu a été retiré** (et sa clé
  `articleList.confirm` avec) : ce second état tombait sous le curseur, donc un
  double-clic le validait — exactement le défaut de l'issue #17 sur le bouton
  « Tout lu ». Un délai de grâce avait d'abord été ajouté ; la boîte le rend
  inutile et unifie la question, ce qui était la demande du propriétaire.
  L'écriture est comptée dans
  `readWritesInFlight`, comme `toggleRead` : sans cela, un relevé de compteurs
  concurrent fabriquerait une fausse pastille « nouveaux articles ». L'échec
  ne restaure jamais un instantané : il recalcule sur la liste telle qu'elle
  est au moment du retour, et seuls les identifiants non confirmés par le
  serveur reviennent — un lot déjà accepté avant l'échec du suivant reste lu,
  et un ✓ posé ailleurs pendant le vol n'est pas défait. Ce retour en arrière
  des lignes ne réécrit l'écran que s'il appartient encore à cette action —
  la **vue** affichée au lancement (flux, filtre, recherche) est comparée à
  la vue courante avant d'y toucher, comme pour le corpus (plus bas) : sans
  cette garde, basculer de vue pendant l'aller-retour peut faire repasser non
  lu, à tort, un article qui partage un identifiant touché mais qui est
  légitimement déjà lu dans le nouveau contexte. Cette comparaison
  passe par l'identifiant d'entrée normalisé (`entryIdUsec`) des deux côtés :
  `Article.id` (forme greader) et le décimal nu que rend
  `itemIdsNewerThanEntry` ne vivent pas dans le même espace, et les comparer
  tels quels laisserait l'intersection toujours vide. Une ligne déjà lue
  AVANT l'action n'entre jamais dans ce qui peut revenir en arrière : ce
  refus ne parle que de ce que CETTE action a changé, jamais de l'état
  antérieur de la ligne. Le message (`toast.markRangeFailed`) suit
  `writeFailureNotice` : un refus ne s'annonce que si le serveur a répondu,
  le hors-ligne véritable reste muet. Le corpus de recherche est corrigé par
  le critère de la plage (identifiant d'entrée, ou celui de l'écran dans une
  liste triée par publication) plutôt que jeté : contrairement à « tout marquer comme
  lu », le critère reste vrai pendant une recherche en cours — patché à
  l'aller INCONDITIONNELLEMENT (une plage dépasse ce qui est chargé), et
  annulé de la même façon — **même quand aucune ligne de la plage n'est
  affichée**, puisque le corpus connaît des articles que la liste n'a jamais
  chargés. Ce qu'il épargne au retour : ce que le serveur a confirmé, et tout
  ce que CETTE action n'avait pas fait passer lu (déjà lu avant elle, ou
  arrivé depuis dans le corpus). Les résultats de la recherche affichée
  (`searchResults`) suivent le corpus, aller et retour, par le même critère
  (`inEntryRange`).
- **Un marquage de plage se voit, et deux marquages se suivent** (1.8.0).
  *Progression* : la barre du haut (`feedStore.bulkWork`, `TopProgressBar`,
  la même que pour « Tout lu ») s'allume dès la demande, indéterminée ; en
  « au-dessus », elle se chiffre une fois le relevé des identifiants rendu
  (`total` = le nombre d'identifiants, `done` croît de cent en cent, à chaque
  lot accepté). « En dessous » est un seul appel : elle reste indéterminée —
  sauf dans une liste triée par publication, où ses lots se chiffrent de même.
  Aucun élément d'interface nouveau. Le champ est partagé par toutes les
  écritures de masse : un **compteur** (`bulkPending`, `beginBulk` /
  `endBulk`) ne l'éteint que quand la dernière est réglée — « Tout lu » et le
  retour en arrière du bandeau (`restoreUnread`) comptent aussi dans
  `bulkPending`, sans quoi la première à finir éteignait la barre des autres.
  Comme le champ est unique, **des travaux simultanés se partagent une seule
  barre dont les chiffres peuvent sauter** d'un total à l'autre (celui du
  dernier lot rendu) ; elle ne dit jamais que « ça travaille encore ». *File* : `markReadRelative` se range
  derrière le marquage précédent (`rangeQueue`), réussi ou refusé, au lieu de
  le croiser ; une file vide part dans l'appel même (le ✓ optimiste se voit au
  clic). Un marquage qui attend montre déjà la barre. Croisés, deux marquages
  se marchaient dessus : le retour en arrière du premier repassait non lues des
  lignes que le second venait de marquer, et le corpus de recherche restait
  optimiste. **Un marquage en attente ne coche ses lignes que quand son tour
  vient** : il calcule ce qu'il touche à son exécution, pas à la demande (le ✓
  optimiste n'apparaît donc pas au clic s'il y a déjà un marquage en vol), et
  la boîte de confirmation (`ConfirmDialog`), qui attend la promesse de
  l'action, reste occupée pendant l'attente puis pendant l'exécution. Si la
  vue a changé pendant l'attente, le serveur reçoit quand même l'ordre (le
  périmètre est figé au clic) mais aucune ligne affichée n'est touchée, et
  le corpus de recherche n'est patché que s'il a le même flux et le même
  serveur. **Si le serveur actif a changé, ou si la session FriRSS s'est
  fermée, pendant l'attente ou entre deux lots d'un « au-dessus », plus rien
  ne part** (`memeContexte`, comme la garde de `syncCounts`) : la requête
  partirait vers le serveur actif au moment de l'envoi, pas vers celui du clic.
  La promesse rendue ne rejette jamais (l'appelant fait `void …`). **« Tout lu » n'entre PAS dans cette file** : il agit sur la vue
  courante au moment où il s'exécute (son état local, sa fermeture de
  recherche), donc le différer l'appliquerait à un autre écran ; il partage
  seulement la barre. Ses écritures sont pourtant ordonnées avec celles d'une
  plage par la mise en série des écritures « lu » (voir *Les écritures d'un même
  article partent en série*) : la requête « tout lu » attend la borne d'un
  « en dessous » en vol, et les lots d'un « au-dessus » attendent la sienne ;
  seul l'état local de chacun s'applique dans l'ordre où ils se règlent.
  *Le corpus ne se compare plus par référence* : le retour en arrière défait
  les identifiants que CE marquage avait fait passer de non lu à lu
  (`corpusModifie`, relevé avant le patch), sur le corpus qui est là au
  retour. Un Rafraîchir pendant une recherche (`topUpSearch`) réaffecte
  `searchCorpus` ; l'ancienne garde par référence renonçait alors et
  laissait les lignes lues jusqu'à cinq minutes (`CORPUS_TTL_MS`).
- **Limite connue — une catégorie contenant un flux marqué « important »
  côté FreshRSS** : « au-dessus » marque quand même ces articles, puisqu'il
  passe par leurs identifiants un par un (`itemIdsNewerThanEntry` puis
  `markAsRead`, par lots) ; « en dessous », lui, passe par le marquage de
  masse du flux (`markAllAsRead`), et FreshRSS applique à cet appel son propre
  filtre de priorité — les articles du flux important n'y sont pas inclus. La
  liste à l'écran les affiche lus (l'optimisme local ne connaît pas cette
  règle serveur), le compteur non lu, lui, dit vrai dès le prochain relevé :
  les deux directions du même geste ne se comportent donc pas pareil dans ce
  cas précis, et rien dans l'interface ne le signale.
- **Limite connue — « au-dessus » sur un très gros retard** : le relevé des
  identifiants se fait par lots de mille (`itemIdsNewerThanEntry`), le
  marquage par lots de cent (`markAsRead`) — un flux avec des dizaines de
  milliers d'articles non lus produit donc autant de requêtes au proxy
  backend. Au-delà du plafond `FRIRSS_PROXY_RATE_LIMIT` (600 requêtes par
  utilisateur et par minute par défaut, partagé avec l'extraction d'articles
  — voir *Variables d'environnement*), l'action s'arrête en chemin : la
  plupart des lots ont déjà été acceptés par le serveur. `notifyRangeFailure`
  (`src/stores/feedStore.ts`) distingue désormais ce cas du reste via
  `scanErrorKind` (`src/lib/scanError.ts`, déjà utilisé par le balayage de
  recherche) : un 429 affiche `toast.markRangeThrottled` (« trop de
  requêtes — une partie des articles a bien été marquée, réessayez dans une
  minute »), tout autre échec garde `toast.markRangeFailed`. Les lots déjà
  acceptés restent lus dans les deux cas — seuls ceux non confirmés reviennent
  (voir plus haut).
- **Piège — le clic droit des boutons Favori et À lire plus tard est
  prioritaire** : leur rangement par catégorie (`useCategoryPicker`) appelle
  `preventDefault()`, et le menu sort sur `defaultPrevented`. Un appui long ou
  un clic molette partis d'un élément interactif (bouton, lien, champ,
  `contenteditable`) lui appartiennent aussi — **sauf l'appui long parti du
  titre-lien** (`data-row-link`), qui reste celui de la ligne : le titre en
  occupe une bonne part, le menu ne doit pas cesser de s'y ouvrir.
- **`SavedCategoryPicker` tient dans l'écran** (1.12.1) : sa hauteur est mesurée
  puis bornée (`clampToViewport`), et il défile. Placé pour 260 px, il laissait
  des catégories et le champ de création sous le bord. Le choix en cours porte
  `aria-pressed`.
- **Dans un article ouvert, sur téléphone et tablette, le même geste** :
  maintenir Favori ou À lire plus tard dans la barre du bas (ou clic droit dans
  une fenêtre étroite) ouvre ce sélecteur, **au-dessus** de la barre
  (`anchor.above`) ; une tape garde son effet immédiat. `BarBtn` reçoit le même
  `useLongPress` que « Traduire ». Toute la barre (`.reading-bottombar`) coupe la
  sélection de texte et la bulle d'iOS : ses boutons n'ont pas de texte, et un
  appui long y sélectionnait l'article entier. Tests :
  `ReadingPane.bottombar.test.tsx`, `SavedCategoryPicker.test.tsx`,
  `layoutGuards.test.ts`.
- **Piège — le contenu d'un portail est un enfant React de la ligne** :
  `SavedCategoryPicker` (rangement par catégorie) se rend dans un portail —
  son DOM vit hors de la ligne, mais les événements synthétiques React
  remontent quand même jusqu'à ses gestionnaires, en suivant l'arbre React, pas
  le DOM. Chaque geste de la ligne vérifie donc en plus une containment DOM
  (`currentTarget.contains(target)`) avant d'agir : sans elle, un appui long
  dans le champ « nouvelle catégorie », un clic droit ou un clic molette sur le
  fond de fermeture du portail étaient captés par la ligne.
- **Piège — Chrome Android et l'appui long : l'ordre des événements, mesuré**
  (émulateur Android 17, délai système d'appui long 400 ms, vrais contacts
  tenus 1,5 s). Sur un élément **non déplaçable** (ligne de flux, boutons),
  `contextmenu` arrive à ~491 ms, **avant** le minuteur de 500 ms — c'est le
  cas normal, pas une course rare. Sur une ligne d'article (`draggable`, pour
  le classement par glisser-déposer au bureau), c'est un **`dragstart`
  natif** à ~495 ms, suivi d'un `touchcancel` vers 500-530 ms, et aucun
  `contextmenu` : le `touchcancel` annulait l'appui, et le menu ne s'ouvrait
  qu'une fois sur deux (quand le minuteur gagnait de quelques ms) jusqu'à la
  1.7.0. L'écho est donc lié au **contact**, pas à une horloge :
  - `claimContextMenu(e)` (en tête du `onContextMenu` de chaque appelant) :
    pendant un contact tactile armé, l'appui aboutit **tout de suite**, au
    même point que le minuteur (`fireNow()`) — le menu s'ouvre une fois, au
    même endroit, quel que soit l'événement qui gagne ; si l'appui a déjà
    abouti pendant ce contact, le `contextmenu` est absorbé, si tard qu'il
    arrive (délai d'accessibilité ≥ 1 s compris) ; `firedRecently()` ne
    compte en secondes qu'après le relâchement ;
  - `onDragStart` de la ligne (`useArticleMenuGestures`) : **tout**
    `dragstart` qui démarre pendant un contact **tactile** dans la ligne est
    annulé (`preventDefault()`, aucun `setData`) — que l'appui soit armé, ait
    abouti, ait été annulé par un mouvement de plus de 8 px, ou que le doigt
    soit sur un bouton sans appui long. Le contact est suivi par la ligne
    elle-même (`touchstart` → `touchend` sans doigt restant / `touchcancel` ;
    un vrai `mousedown` le remet à zéro, pour qu'une fin de contact perdue ne
    bloque pas la souris). Un appui armé — celui de la ligne, ou celui de
    l'étoile / « À lire plus tard » sous le doigt, via le registre de la
    ligne (`claimTouchDrag()`) — aboutit tout de suite. Le `touchcancel` qui
    suit ne défait pas un appui abouti. Un drag à la **souris** n'est jamais
    réclamé : le glisser-déposer vers la barre latérale reste
    (`handleDragStart`, `ArticleList.tsx`) ; il annule en revanche les appuis
    souris de la ligne (`presses.cancelAll()`) — pendant un drag le
    navigateur n'émet plus ni `mousemove` ni `mouseup`, et un drag parti de
    l'étoile ouvrait le sélecteur de catégorie à 500 ms, en plein drag.
  - ⚠️ **Retrait assumé (1.8.0) : glisser un article sur une étiquette, une
    catégorie, Favoris ou « À lire plus tard » de la barre latérale est
    réservé à la souris.** Au doigt, l'appui long gagne toujours ; avant, un
    doigt qui bougeait de quelques pixels pendant l'appui pouvait encore
    lancer le drag natif de Chrome Android. Au doigt, on classe par le menu
    de l'appui long (favori, à lire plus tard), par l'appui long sur
    l'étoile / « À lire plus tard » (sélecteur de catégorie) ou par la liste
    d'étiquettes du volet de lecture.
- **Piège — touche Menu** : `contextmenu` arrive avec `clientX = clientY = 0` ;
  le menu s'ouvre alors sous la ligne (`menuAnchor()`), pas dans le coin de la
  fenêtre.
- **Appui long — une seule implémentation** (`src/hooks/useLongPress.ts`,
  depuis la 1.8.0) pour tous les appuis longs de l'app : lignes et cartes
  d'article (`useArticleMenuGestures`), lignes de flux (`FeedItem`), étoile et
  « À lire plus tard » de la liste (`useCategoryPicker`, `ArticleActions.tsx`)
  et du volet de lecture (`ActionBtn`), bouton de traduction de la barre du
  bas. Il y en avait quatre, chacune avec ses propres trous (pas de
  `touchcancel` ici, pas de garde à deux doigts là, un minuteur qui survivait
  au composant, un `contextmenu` qui rouvrait le menu d'un flux).
  Option `mouse: true` (étoile et « À lire plus tard » seulement) : le bouton
  **principal** maintenu arme aussi, un mouvement au-delà de la tolérance
  annule ; le clic droit reste le gestionnaire `onContextMenu` de l'appelant,
  qui passe d'abord par `claimContextMenu()`. Le minuteur est nettoyé au
  démontage. **Tests** : `src/hooks/useLongPress.test.tsx`, plus ceux de
  chaque appelant (`useArticleMenuGestures`, `FeedItem.longpress`,
  `ArticleActions.longpress`, `ActionBtn.longpress`, `ReadingPane.ai`).
- **Durée et annulation** : 500 ms (`LONG_PRESS_MS`), annulé par un mouvement de plus
  de 8 px **depuis le point de départ** (`LONG_PRESS_MOVE_TOLERANCE_PX`,
  distance euclidienne), par `touchend`, `touchcancel` et un second doigt
  (pincer, geste à deux doigts — y compris un second doigt posé sur un
  bouton de la ligne). Un tremblement en deçà de la tolérance ne
  l'annule pas : jusqu'à la 1.7.0, tout `touchmove` annulait, et un pouce posé
  sur un téléphone en émet presque toujours un ou deux. Un `touchmove` sans
  doigt mesurable annule, plutôt que de deviner.
- **Appui long et balayage s'excluent** (lignes sur mobile,
  `SwipeableArticleRow` enveloppé par `MobileArticleRow` dans
  `ArticleList.tsx`). Jusqu'à la 1.7.0, un doigt posé ouvrait le menu à 500 ms,
  puis le glisser horizontal qui suivait basculait AUSSI lu / à lire plus tard.
  Désormais la direction décidée (8 px sur un axe, le même seuil que la
  tolérance de l'appui long, importé) annule les appuis longs
  (`onSwipeDecided`), et un appui long abouti pendant le contact en cours
  bloque le balayage (`swipeBlocked`). « Les appuis », ce sont TOUS ceux de
  la ligne : le sien (menu) et ceux de l'étoile et de « À lire plus tard »
  (classement) — un appui long sur l'étoile puis un glisser basculait encore
  l'article tant que seul l'appui de la ligne était consulté. Ils s'inscrivent
  dans un registre (`src/hooks/rowPress.ts`, `RowPressContext`) fourni par
  `MobileArticleRow` ; `ArticleRow` en crée un à lui hors balayage, pour le
  drag natif. Un menu ouvert par le `contextmenu` précoce de Chrome Android
  bloque le balayage dès cet instant (l'appui a abouti).
  ⚠️ Le blocage lit `firedThisContact()` (vrai jusqu'à la fin du contact),
  pas `firedRecently()` : un doigt resté posé deux secondes avant de glisser
  a dépassé la fenêtre d'écho, pas le contact ; et l'étoile relâchée ne
  bloque pas le contact suivant sur la ligne. **Tests** :
  `src/components/ArticleList/SwipeableArticleRow.test.tsx` (le balayage seul,
  et la vraie ligne enveloppée).
- **Piège — le clic de compatibilité après un appui long** : sur téléphone, la
  feuille du bas s'ouvre SOUS le doigt, et le clic émis au relâchement tombait
  sur son fond, qui la refermait aussitôt. Le `touchend` d'un appui abouti est
  donc `preventDefault()` ; le clic qui passerait quand même est avalé en phase
  de capture sur la ligne — mais seulement pendant le contact ou dans la
  seconde qui suit **le relâchement** (`firedRecently()`) : un doigt gardé
  deux secondes, ou le clic d'une souris qui n'arrive qu'au relâchement,
  sortaient sinon d'une fenêtre comptée depuis le déclenchement. Seul le
  relâchement qui termine l'appui abouti la fait partir : un `mouseleave` de compatibilité émis plus
  tard (iOS, en touchant ailleurs) ne la rallonge pas.
- **Piège — ce clic avalé perdait le tap suivant sur un bouton de la ligne** :
  aucun clic ne consommait la consigne « avaler » d'un appui abouti (le
  `touchend` qui la pose est `preventDefault()`), et un contact qui démarrait
  sur un bouton en sortait tôt sans jamais l'effacer. `reset()` l'efface donc
  sur CHAQUE contact qui démarre dans la ligne, avant même de savoir s'il
  appartient à un bouton ; et l'avalage en capture ne joue plus que dans la
  fenêtre d'écho (`firedRecently()`) — passé ce délai, un clic qu'aucun nouveau
  contact n'a effacé est laissé passer plutôt que perdu indéfiniment.
- **Sélection iOS** : sous `(hover: none)`, lignes et cartes coupent la sélection de texte d'iOS
  (`-webkit-touch-callout` ET `user-select`, comme `.sidebar-feed-item`).
- **Clavier** : le menu flottant (pas la feuille du bas) prend le focus sur sa
  première entrée à l'ouverture, et le rend à l'élément qui l'avait avant —
  sauf s'il l'a déjà perdu autrement (fermeture par clic ailleurs). Sans quoi
  un menu ouvert à la touche Menu ne se pilotait plus au clavier une fois
  ouvert.
- **Fermeture** : après chaque action, au `pointerdown` extérieur, à Échap, et
  quand la vue change ou que l'article disparaît de la liste courante (le menu
  garde l'id de l'article et la vue, pas l'objet, et se referme pour de bon
  s'il ne le retrouve plus — pas seulement masqué).
- **Pas de `role="menu"`** : il promettrait une navigation aux flèches
  qu'aucun menu de l'application ne fournit.

### Filtre Non lus
Le bouton **Non lus** de l'en-tête filtre la vue. Sa portée se règle dans
Préférences → Lecture (synchronisée) : **Par flux** (défaut) ou **Tous les
flux**.

- **Où** : `src/lib/unreadScope.ts` (la règle et les changements de portée,
  testés), `src/stores/uiStore.ts` (`unreadOnlyScope`, `unreadOnlyAll`,
  `unreadOnlyByFeed`, `isUnreadOnly`), `feedStore.setUnreadFilter`,
  `src/components/Preferences/ReadingTab.tsx`
- **Spec** : `docs/superpowers/specs/2026-09-10-unread-filter-scope-design.md`
- **Par flux** : chaque flux, catégorie et étiquette retient son choix
  (`unreadOnlyByFeed`, la clé `''` désignant la vue d'accueil). Le filtre a
  d'abord été un drapeau unique ; `6c19c36` (2026-07-31) l'a rendu par flux,
  parce qu'activer le filtre sur un flux l'activait partout. La discussion #13 a
  demandé l'inverse : les deux besoins existent, d'où la portée.
- **Par serveur** (1.12.0) : le choix d'un flux, d'une catégorie ou d'une
  étiquette se range sous `<serveur>|<vue>` (`unreadChoiceKey`,
  `src/lib/unreadScope.ts`) : FreshRSS numérote les flux par serveur, et
  `feed/1` filtré sur un serveur ouvrait filtré le `feed/1` d'un autre.
  L'accueil (clé `''`) garde un choix commun à tous les serveurs : changer
  de serveur rouvre l'accueil avec le même filtre (REG-368). Les choix rangés sans serveur par les versions précédentes
  restent lus, sur tous les serveurs, tant que la vue n'a pas de choix propre au
  serveur actif : à un seul serveur, rien ne change. Ils ne sont ni déplacés ni
  effacés (même raison que pour `feedSettings`, voir « Ordre des articles ») ;
  l'entrée rangée passe devant. Un appareil encore sur une version antérieure ne
  voit que les entrées sans serveur, et une valeur qu'il pose ensuite ne se voit
  pas, sur un nouvel appareil, pour un flux qui a déjà son choix rangé.
- **Tous les flux** : un seul état, `unreadOnlyAll`, pour toutes les vues ; la
  table par flux est ignorée. Le bouton de l'état vide « Tout est lu » désactive
  alors le filtre partout.
- **L'entrée « Tous les flux »** (barre latérale, palette) : par flux, elle
  montre tout, comme avant. En portée « Tous les flux », elle **suit l'état
  global** (`feedStore.selectHomeAll()`) et **reste surlignée** même quand la
  vue ne montre que les non-lus. Le store retient l'entrée d'accueil choisie
  (`homeEntry` — « Non lus » seulement quand la vue non lus est demandée), et
  `homeEntryActive()` (`src/lib/unreadScope.ts`) décide du surlignage. Sans
  cela, cliquer « Tous les flux » allumait « Non lus ». Décision du
  propriétaire, 2026-09-14 ; en portée par flux, la règle de surlignage est
  l'ancienne, à l'identique (test).
- **Une seule porte de lecture** : `isUnreadOnly(clé)`. Ne jamais relire
  `unreadOnlyByFeed` directement pour décider d'un filtre — c'est ce que
  faisaient les quatre sites d'origine, et un cinquième ignorerait la portée.
- **Changer de serveur FreshRSS** ouvre toujours l'accueil du nouveau serveur
  (`resetAndReload`), avec le filtre de l'état initial du store : filtré si
  `isUnreadOnly('')` le dit, rangé sous l'entrée « Tous les flux ». Le réglage
  « Vue au démarrage » ne s'applique pas à une bascule. Jusqu'à la 1.11.4, la bascule éteignait le
  filtre (« Non lus partout » compris), et le retour au premier serveur
  rouvrait une autre vue, en haut.
- **Piège — revenir à « Par flux » efface les choix par flux** : chaque flux
  repart de l'état global du moment. Voulu (les anciens choix ne doivent pas
  ressurgir), et irréversible sur l'appareil qui fait le changement.
  Les autres appareils le reçoivent à leur prochaine relecture (premier plan,
  focus, ou dans la minute s'ils restent affichés) : depuis la 1.8.0, la
  synchronisation n'envoie que les clés modifiées et relit le serveur à ces
  moments-là (voir « Préférences serveur »). Un appareil resté ouvert ne
  renvoie donc plus sa vieille table au premier changement d'un autre réglage.
  ⚠️ **Reste une version antérieure à la 1.8.0** encore ouverte quelque part :
  elle pousse toujours l'instantané complet, vieille table comprise.
- **Non-régression** : tant que le mode global n'a jamais servi,
  `unreadOnlyAll` vaut `false` et la règle rend exactement l'ancienne
  expression. Changer de portée ne recharge jamais la vue affichée.
- **Sans rapport avec la règle du ✓** (issue #10), qui lit `feedStore.filter`,
  l'état dérivé.

### Bandeau « nouveaux articles »
Un bandeau « ↑ N nouveaux articles » en haut de la liste signale les articles
arrivés dans la vue affichée depuis son chargement ; un clic dessus les charge
et remonte en haut. Une croix, à droite, l'ignore sans rien charger — il
réapparaîtra à la prochaine arrivée. La liste ne change jamais d'elle-même.
Réglage « Signaler les nouveaux articles » (Préférences → Lecture, synchronisé,
**activé** par défaut). Demandé dans la discussion #14 ; devenu un bandeau
(retouche visuelle, demande du propriétaire — la pastille d'origine était jugée
mieux qu'avant mais encore trop discrète).

- **Où** : `src/lib/newArticles.ts` (`viewFeedIds`, `countNewInView`, testés),
  `feedStore.newInView`, `loadNewArticles` (cumul dans `syncCounts` et
  `loadSubscriptions`, par `arrivalsInView`) et
  `dismissNewArticles` (remet `newInView` à zéro sans charger, testée),
  `src/components/ArticleList/NewArticlesBanner.tsx`,
  `uiStore.showNewArticlesPill` (clé de réglage conservée telle quelle malgré
  le nom : ce n'est pas un second réglage)
- **Spec** : `docs/superpowers/specs/2026-09-17-new-articles-pill-design.md`
  (nom d'origine, gardé — le document reste la spec de la fonctionnalité même
  si l'objet visuel a changé depuis)
- **Le clic remonte jusqu'en haut, Safari compris** (1.12.0, campagne r3,
  anomalie 6) : la liste relue arrive pendant le défilement doux, avec les
  nouveautés en tête ; le moteur garde la ligne vue à sa place, et WebKit
  (Safari, iPhone, iPad) abandonnait alors le défilement : la liste restait
  vers 1 000 px, plus bas qu'avant le clic. À l'arrivée de la liste relue, la
  liste repart en haut (doux, ou d'un coup en mouvement réduit), seulement
  dans la vue du clic et si le lecteur n'a rien fait depuis : molette, doigt,
  clavier ou clic dans la liste gardent sa position, un article choisi
  ailleurs (bouton « suivant » du volet, balayage, palette) garde sa ligne
  montrée, une autre vue ouverte entre-temps garde la sienne, une relecture en
  échec ne bouge rien.
- **Du plus ancien au plus récent** (issue #44 ; `newArticlesPlacement`,
  `src/lib/newArticles.ts`, selon l'ordre de la vue, surcharge du flux
  comprise). Les nouveautés sont à la FIN : la flèche pointe vers le bas
  (« ↓ ») et le clic ne recharge ni ne remonte plus la liste — il ramenait le
  lecteur en haut, où rien n'est nouveau. Deux cas :
  - **Liste chargée jusqu'au bout** (`below`) : « ↓ N nouveaux articles ». Le
    clic les ajoute dessous (`feedStore.appendNewArticles`) et la liste
    descend au premier d'entre eux. Ils sont lus par identifiants
    (`getStreamIdsSince` au-delà du dernier article affiché, puis
    `getItemsByIds`) : une liste finie n'a plus de suite, et FreshRSS
    jusqu'à la 1.31.0 jette le premier article qui suit une suite refabriquée. 200 au plus par clic, les
    plus anciens d'abord ; le reste garde son bandeau et son compte. En échec,
    la liste et le compte restent, et l'erreur se dit.
  - **Liste pas encore chargée jusqu'au bout** (`end`) : « ↓ N nouveaux
    articles en fin de liste ». Le clic ferme le bandeau ; les articles
    viennent en défilant. Tout charger d'un coup ferait une requête par
    cinquantaine de non-lus, jusqu'à la centaine. La page qui finit la liste
    les apporte : le bandeau s'éteint alors de lui-même
    (`arrivalsLeftAfterPage`, `loadMore`), sauf pour ce qui est arrivé pendant
    sa lecture. Le relevé des compteurs traînant derrière le serveur, un article
    compté pendant la lecture peut déjà être dans la page : dans ce cas
    seulement, FreshRSS est interrogé sur ce qui suit la queue
    (`viewHasBeyond`), et rien ne suit, le bandeau s'éteint aussi. Avant la 1.12.0, il restait au-dessus d'articles déjà à
    l'écran, et son clic ne faisait que le fermer.
  - ⚠️ La descente est **d'un bond, jamais animée**, et oublie les lignes
    « vues » (`seenRef`) : sinon « Marquer lu au défilement » marquerait des
    articles que personne n'a lus.
- **Le signal** : à chaque relevé des compteurs, `computeRefreshDelta()`
  compare les compteurs du serveur à ceux du store ; seules les hausses des
  flux de la vue comptent. Au premier relevé, sans compteur connu, rien n'est
  compté — tout le stock passerait pour une arrivée. **Deux relevés comptent,
  avec les mêmes gardes** (`arrivalsInView`, `feedStore.ts`) : `syncCounts`
  (toutes les 60 s) et `loadSubscriptions` (renommage ou suppression de
  catégorie, déplacement ou ajout de flux ; au démarrage et au changement de
  serveur, la base est vide, donc rien n'est compté). Jusqu'à la 1.7.0, `loadSubscriptions` reprenait les compteurs du
  serveur sans rien compter : les arrivées de la minute qui précédait un
  renommage disparaissaient, le relevé suivant partant d'une base déjà
  relevée. Deux exceptions dans `loadSubscriptions` : **un flux que le store
  ne connaissait pas ne compte pas** (`ignoreUnknownFeeds` — ajouter un flux
  de 30 non-lus n'annonce pas « 30 nouveaux articles » ; un flux supprimé puis
  réabonné en est un aussi, voulu : FreshRSS lui donne un nouvel id, son stock
  n'est donc pas annoncé ; les flux déjà abonnés sans compteur sont posés à 0
  dans la base, pour que leurs vraies arrivées comptent quand même), et **`refresh()` ne compte pas deux fois**
  (`loadSubscriptions({ countArrivals: false })` : son propre bandeau,
  `refreshResult`, annonce déjà ces arrivées, calculées depuis son `before`).
  La vue y est lue sur les nouveaux abonnements : un flux déplacé dans la
  catégorie affichée y compte, c'est ce que montrera le rechargement.
  Comme `syncCounts` (Fix 3), un `loadSubscriptions` revenu après un
  changement de serveur n'écrit **rien** — ni abonnements ni compteurs : il
  donnerait sinon au nouveau serveur la base de l'ancien (les ids `feed/1`,
  `feed/2`… se recouvrent), et son premier chargement annoncerait des
  différences entre deux serveurs comme des arrivées.
  Un relevé lit le serveur APRÈS un aller-retour réseau : une écriture locale
  faite par l'app pendant ce vol (✓, tout marquer lu, une nouvelle vue) change
  le compteur local avant que le serveur ne le sache, et ressemblerait sinon à
  une arrivée. Depuis la revue finale du 2026-09-17 (Fix 2, corrigée à deux
  contrôles ultérieurs le même jour), un relevé ne compte donc **aucune**
  arrivée si l'une de ces conditions tient : une écriture locale a eu lieu
  pendant son vol (`countsEpoch`, un compteur incrémenté à l'écriture ET à son
  règlement — voir ci-dessous) ; un ✓/non-lu était encore EN VOL au démarrage
  du relevé (`readWritesInFlight` : l'epoch seul ne verrait rien si l'appel
  réseau ne se règle pas pendant l'attente du relevé — `markAllAsRead` n'a pas
  besoin de cette garde, elle n'écrit localement qu'après confirmation
  serveur) ; un rejeu hors-ligne (`replayQueue`) est en cours ; un
  rafraîchissement manuel tourne (`refreshPhase === 'running'` — il a son
  propre bandeau, et se termine par `loadArticles`) ; ou une action a été mise
  en file, ou abandonnée par un rejeu (refusée ou rejetée après trop d'échecs
  — les deux cas), depuis le relevé précédent (`skipNextArrivals`, consommé
  par le PROCHAIN RELEVÉ RÉUSSI seulement — un relevé qui échoue le laisse
  posé) ; ou le flux concerné vient de quitter son plancher zéro
  (`zeroUnreadFloor` : posé quand un flux se charge jusqu'au bout et que tout y
  est lu, sous Tous ou Non lus seulement — les favoris d'un flux ne disent rien
  du reste, et ★ sur un petit flux mettait son compteur à 0,
  `feedStore.zeroCount.test.ts` ; il saute de 0 à son vrai compte, ce qui n'est
  pas une arrivée). Un relevé qui se termine après un changement de serveur (Fix 3)
  est ignoré entièrement, y compris pour `unreadCounts`. Les compteurs
  eux-mêmes sont toujours appliqués : seul le décompte du bandeau est
  retenu. **Une arrivée manquée par ces gardes se voit au prochain
  rechargement** (elle finit dans les compteurs, jamais perdue) — c'est le
  compromis assumé : un faux bandeau est pire qu'un bandeau en retard.
  `pendingActions > 0` (des actions en attente) a été essayé puis RETIRÉ : une
  action peut rester longtemps en file (un 5xx n'est pas renvoyé par les
  relevés), et une seule aurait masqué le bandeau pour toute la session — bien
  après que le relevé suivant ait déjà écrasé le compte local par celui du
  serveur. Un relevé qui reprend des actions en attente compte ses arrivées
  aussitôt, mais n'affiche ses compteurs qu'ensuite (voir *File d'actions
  hors-ligne*).
- **Vues** : un flux, une catégorie (ses flux), l'accueil en `all` ou
  `unread`. Pas d'étiquette, de Favoris, d'À lire plus tard ni de recherche —
  une recherche en cours masque aussi le bandeau déjà affiché (le compte
  passe à 0 tant que `searchQuery` est renseigné), et `search()` remet
  `newInView` à zéro dès qu'elle démarre.
- **Remise à zéro** : `loadArticles` (changement de vue, Rafraîchir), fin d'un
  `silentRefresh` (retour sur l'onglet), `loadNewArticles`, `dismissNewArticles`
  (la croix, sans rien charger d'autre), `search()`. `silentRefresh` ignore un
  résultat arrivé pour une vue qui n'est plus à l'écran (la vue a changé
  pendant l'aller-retour) : il n'écrit alors ni la liste ni `newInView`.
- **Limites** : un article marqué non lu sur un autre appareil compte comme une
  arrivée ; des arrivées et des lectures faites ailleurs dans le même
  intervalle, sur le même flux, peuvent s'annuler.
- **Devenu un bandeau** (retouche visuelle — la pastille était jugée mieux
  qu'avant mais encore trop discrète) : pleine largeur de la colonne de liste,
  posé juste sous l'en-tête. L'emplacement (`.new-articles-slot`) reste
  `sticky` et de hauteur nulle comme du temps de la pastille — rien ne se
  décale — et le bandeau se pose par-dessus le haut de la première ligne.
  **Les séparateurs de date, eux, descendent sous lui** : collés en haut du
  même conteneur défilant (z-index 10 sous 15), ils étaient entièrement
  recouverts par le bandeau opaque tant qu'il s'affichait. Le conteneur porte
  `--new-articles-offset` (`newArticlesOffsetStyle`, `src/lib/newArticles.ts`)
  — la hauteur du bandeau quand il s'affiche, 0 sinon — et `.date-separator`
  le lit comme `top`, avec une transition de 0,3 s calée sur l'entrée du
  bandeau (aucune sous `prefers-reduced-motion`). La hauteur vient d'une seule
  variable, `--new-articles-banner-height` (`:root`, `index.css`), lue par le
  bandeau ET par le décalage : pas de second nombre à tenir à jour.
  40 px de haut (44 px sous `pointer: coarse`), fond `--accent`, texte
  `--on-accent`, 13 px, demi-gras. Une simple ombre portée (`box-shadow`,
  `src/styles/index.css`) le détache du texte recouvert ; le liseré
  `--panel-bg` et le voile dégradé (`::before` sur l'ancienne classe
  `--filled`) de la pastille ont disparu avec elle — ils découpaient un petit
  objet du texte, un bandeau opaque pleine largeur n'en a plus besoin. La
  classe `--filled` elle-même a été retirée : plus rien ne la consommait.
  **Deux boutons distincts**, pas un bouton dans un autre :
  `.new-articles-banner__load` (flèche + libellé) couvre toute la zone
  gauche et charge les nouveaux articles ; `.new-articles-banner__dismiss`, la
  croix à droite (cible ≥ 32 px, 44 px au doigt, même couleur à opacité
  réduite), ignore le bandeau via `feedStore.dismissNewArticles()` — remet
  `newInView` à zéro **sans rien charger**. Le bandeau réapparaîtra à la
  prochaine arrivée : c'est voulu, ignorer n'est pas une préférence durable.
  L'entrée n'est animée qu'une fois, le bouton de chargement restant le même
  élément quand le nombre change ; aucune animation sous
  `prefers-reduced-motion` ; région `aria-live="polite"` montée tant que le
  réglage est actif, qui annonce le nouveau nombre à son apparition et à
  chaque changement (une disparition n'est PAS annoncée — `aria-relevant` par
  défaut ne porte que sur le texte ajouté/modifié, pas sur le retrait). Réglage
  éteint = rien n'est rendu, pas même la région `aria-live`. Le conteneur de la
  liste (`tabIndex={-1}`, anneau de focus invisible) peut recevoir le focus
  depuis le code (après un clic sur le bouton de chargement) et au clic
  n'importe où à l'intérieur, dans tous les navigateurs — mais **n'entre
  jamais dans l'ordre de tabulation** (`tabIndex={-1}` en écarte, il ne l'y
  ajoute pas). Un clic sur le bouton de chargement lui donne le focus avant de
  faire remonter la vue (sinon le focus clavier retombe sur `<body>` — le
  bouton disparaît avec le clic). Safari rend cet effet plus visible : il ne
  donne pas nativement le focus aux boutons cliqués, contrairement aux autres
  navigateurs.
- **À ne pas confondre** avec `RefreshBanner`, la notification de 5 s qui suit
  un clic sur Rafraîchir.

### Marquer lu au défilement
Option **éteinte par défaut** (Préférences → Lecture, synchronisée) : un article
est marqué lu une seconde après être sorti par le **haut** de la liste.

- **Où** : `src/lib/markReadOnScroll.ts` (les décisions, testées),
  `ArticleList.tsx` (l'`IntersectionObserver`)
- **Pas un sixième site d'écriture** : l'écriture passe par `toggleRead`, l'un
  des cinq existants — donc le repli en cas d'échec et `persistCurrentView()`
  s'appliquent déjà. C'est aussi pourquoi la décision refuse un article **déjà
  lu** : `toggleRead` le repasserait non lu, l'exact contraire du réglage.
- **Piège majeur — le premier appel de l'observateur** rapporte l'état de
  TOUTES les lignes observées. Sans garde, ouvrir une vue dont la position de
  défilement est restaurée marquerait lu tout ce qui se trouve au-dessus. D'où
  `seen` : seule une ligne **ayant été visible** peut être marquée. L'ensemble
  est vidé, et l'observateur rebranché sur les lignes affichées, à chaque
  changement de vue, d'ordre, de tri, de disposition (liste, côte à côte,
  grille), de densité ou de bandes de dates (`markReadScope`) : les lignes
  changent alors de place sans que personne ait défilé, et rien ne doit être
  marqué. Les lignes montées ensuite (page suivante, tranche agrandie) sont
  observées à leur arrivée, les lignes retirées cessent de l'être
  (`MutationObserver`). ⚠️ Corrigé en 1.12.0 (campagne, anomalies 3 et 4) :
  l'observateur n'était relancé que si le **nombre** de lignes changeait. Une
  vue de même taille (50 → 50, 7 → 7) ou un changement d'ordre le laissait
  branché sur les lignes démontées, et plus rien n'était marqué ; passer en
  grille marquait lu tout l'écran, car une ligne démontée est rapportée avec
  un rectangle nul, pris pour « sortie par le haut ». `leftThroughTop()` ne
  tient pour dépassée qu'une ligne encore dans la liste, avec une taille (une
  liste cachée n'a rien de dépassé).
- **Seul le défilement fait dépasser une ligne** (relecture 1.12.0) : `seen`
  garde, pour chaque ligne, le défilement de la liste et la distance de son
  bas au haut de la liste au moment où elle était à l'écran (`seenAt`). Une
  ligne sortie par le haut n'est marquée que si la liste a défilé vers le bas
  d'au moins cette distance depuis (`scrolledPast`). Des lignes qui remontent
  sans défilement ne sont donc jamais marquées : vue Non lus relue sans ses
  lignes du haut, liste de l'autre ordre arrivée au rendu suivant (Préférences,
  menu du flux, synchronisation), liste élargie quand le lecteur se referme
  sur tablette. Ces mouvements sans défilement (lignes ajoutées ou retirées,
  liste redimensionnée, **une ligne qui change de hauteur**) remettent les
  lignes encore à l'écran à leur nouvelle place, et oublient celles qu'ils ont
  fait passer au-dessus (`seenAfterMove`). Une seule exception : quand c'est
  une ligne qui a changé de hauteur, celle qu'on finissait de dépasser (on a
  défilé depuis qu'elle est vue, il en restait au plus la moitié à l'écran)
  compte comme dépassée. ⚠️ Corrigé en 1.12.0 (campagne r2, anomalie 1) : en
  densité Aperçu, une ligne marquée passe de gras à normal et un titre long
  perd une ligne ; tout ce qui est dessous remontait sans que les repères
  suivent (seuls l'ajout ou le retrait de lignes et la taille de la liste
  étaient relus), et les lignes alors à l'écran n'étaient plus marquées en
  sortant. Chaque ligne est donc aussi observée par un `ResizeObserver`
  (titre reformaté, image chargée, vignette en erreur). Un changement à
  l'intérieur d'une ligne (pastille de non-lu retirée) n'est pas un
  changement de la liste, et une ligne placée avant tout ce que la liste a
  ajouté ou retiré (page suivante, indicateur de chargement en bas) n'a pas
  été déplacée par elle : sans cela, une ligne qui raccourcissait dans la même
  image faisait encore oublier la ligne du bord.
  Une ligne posée pile sur le bord du bas reste à l'écran pour cette relecture,
  comme pour l'`IntersectionObserver`, qui compte ce bord : l'oublier, c'était
  ne plus jamais la marquer, faute d'un nouveau rapport (WebKit, cycle 4 de
  1.11.5-r2).
  Les places des lignes sont lues sans leur translation d'entrée (`rowSettle`,
  4 px de `translateY`, `entranceShift`) : la fin de l'animation ne bouge ni
  la mise en page ni le défilement, et une ligne vue pendant l'animation
  gardait une place 4 px trop basse ; rapportée sortie moins de 2 px après son
  vrai passage, elle n'était pas marquée (WebKit, à l'ouverture d'une vue et
  après un aller-retour d'ordre). La remise sur l'article du haut
  lit la même place : elle rouvrait la liste 4 px trop bas. ↓ au clavier et l'élan du défilement font défiler
  la liste : ils marquent comme le doigt.
- **Sortie par le bas ≠ sortie par le haut** : remonter la liste fait sortir des
  lignes par le bas ; celles-là ne sont jamais marquées, on ne les a pas
  dépassées. `scrolledPastTop()` porte cette distinction.
- **Jamais pendant une recherche** : on parcourt des résultats, on ne dépile pas
  une file. Le délai d'une seconde laisse le temps de remonter, et revenir à
  l'écran annule la programmation.
- **Les derniers articles ne sortent jamais par le haut** : au bout d'une
  liste, on ne défile plus, et ils restaient non lus sans autre recours que la
  barre d'outils (issue #19, point 5). D'où le **pied de liste** : une fois la
  dernière page chargée (plus de `continuation`, rien en cours), s'il reste des
  non-lus parmi les articles chargés — qui SONT alors la vue entière —, une
  ligne « Fin de la liste » et un bouton « Tout marquer lu » terminent la
  liste. Le bouton appelle `handleMarkAllRead`, l'action de la barre d'outils :
  même boîte de confirmation, même Annuler. La décision (`showEndOfListMarkAll`,
  `src/lib/endOfList.ts`, testée) obéit à `canMarkAllRead` (pas dans Favoris ni
  À lire plus tard) et se tait pendant une recherche. Le pied s'affiche que le
  réglage « Marquer lu au défilement » soit actif ou non : il sert dans les deux
  cas. Le balayage vers le haut proposé dans l'issue a été écarté : au bout
  d'une liste, c'est le geste normal de défilement.

### Balayage d'une ligne

Préférences → Lecture → « Balayage d'un article » : ce que fait le glissement
vers la gauche et vers la droite, sur téléphone et tablette. Au choix pour
chaque sens : lu / non lu (gauche, par défaut), « Plus tard » (droite, par
défaut), favori, ou rien.

- **Où** : `src/lib/swipeActions.ts` (réglage et valeurs admises),
  `src/components/ArticleList/swipeSide.ts` (libellé, couleur, icône et action
  d'un sens, sur l'article), `SwipeableArticleRow` (le geste),
  `src/components/Preferences/SwipeSettings.tsx`. Synchronisé : `swipeActions`.
- Le geste ne change pas avec l'action : mêmes seuils, même exclusion avec
  l'appui long (*Menu d'un article*). Un sens réglé sur « Rien » ne s'ouvre pas.
- « Ouvrir l'original » n'est pas proposé : un téléphone peut refuser d'ouvrir
  un onglet au bout d'un glissement.
- Tests : `swipeActions.test.ts`, `swipeChoice.test.tsx`,
  `SwipeableArticleRow.test.tsx`.

### Mots masqués
Préférences → Lecture (1.12.1). Un article qui **arrive** et contient un des mots
est marqué lu dans FreshRSS : il quitte les non lus, et les compteurs restent
justes partout, autres applications comprises.

- **Où** : `src/lib/mutedWords.ts` (la règle), `muteArrivals` dans
  `src/stores/feedStore.ts` (l'examen), `Preferences/MutedWords.tsx`.
- **Pourquoi ici** : l'API de FreshRSS n'a ni recherche ni accès à ses propres
  filtres (Configuration → Lecture). FriRSS lit donc lui-même les arrivées.
- **La règle** : mot entier, sans tenir compte des majuscules ni des accents ;
  `foot*` couvre la suite du mot ; plusieurs mots forment une expression. Une
  langue sans espaces (chinois, japonais, thaï) se cherche au milieu du texte.
  Dans le titre, ou le titre, le texte et les mots-clés. 100 mots au plus.
- **Jamais touchés** : les favoris et « À lire plus tard ».
- **L'examen** précède chaque lecture des compteurs et ne lit que ce qui est
  arrivé depuis le dernier (`mutedUpTo`, par serveur) : un article remis en non
  lu le reste. Sans mot, aucune requête de plus ; sans arrivée, une seule, d'un
  identifiant. Mots changés ou réglages reçus en route : l'examen repart. Il retient les compteurs 3 s au plus : au-delà, ils s'affichent et
  sont relus à la fin. Un échec laisse le repère en place : on recommence.
- **Une liste plus rapide que l'examen** cache déjà ces articles
  (`hideMutedArrivals`), sinon ils apparaissaient un instant.
- **Articles déjà reçus** : un bouton les cherche parmi les non lus, montre
  combien et lesquels, et ne marque qu'après confirmation. Ajouter un mot n'y
  touche pas : le premier mot repart de maintenant, un autre aussi sur les
  serveurs qui ne sont pas ouverts (leur repère est oublié).
- **Synchronisés** : `mutedWords`, `mutedWhere`, `mutedUpTo`.
- **Non couvert, assumé** : l'examen demande FriRSS ouvert ; d'ici là, une autre
  application montre ces articles non lus. Les flux cachés de FreshRSS n'y
  passent pas. Un appareil resté longtemps fermé peut réexaminer, avant d'avoir
  reçu les réglages, des articles déjà vus ailleurs.
- Tests : `mutedWords.test.ts`, `feedStore.mutedWords.test.ts`,
  `MutedWords.test.tsx`.

### Marquer tout comme lu
Confirmation optionnelle avant de vider une vue entière, **par une boîte de
dialogue**, et **retour en arrière** une fois l'action faite.

- **S'arrête à ce qui était là quand la liste s'est affichée** (1.12.1, décision
  du mainteneur, REG-634). Tout le plus ancien est marqué, chargé ou non ; les
  articles arrivés depuis restent non lus. Avant : 3 à l'écran, 4 arrivés
  depuis, 7 marqués.
  - **La borne** (`ViewList.bound`, `listBound` pour la liste affichée) est
    l'identifiant d'entrée le plus haut que FreshRSS avait pour la vue quand la
    liste a été lue, envoyé dans `ts`. Elle vient de la première page : sa
    ligne la plus récente, réserve du tri par publication comprise. Vue vide :
    `0`, et rien n'est envoyé (FreshRSS lit `ts=0` comme « maintenant »).
  - **« Plus anciens d'abord »** : une page suivie d'une autre ne dit pas la
    borne, qui reste **inconnue** (`null`, jamais ses lignes). `learnBound` la
    demande (`newestItemId`, une référence sans contenu, une par étiquette pour
    « Toutes les étiquettes ») **après** la page, si la vue reste affichée
    300 ms ; une seule à la fois, abandonnée quand la vue change ou qu'une page
    suivante est demandée. Les lectures se suivent une par une
    (`proxyReadUrl`) : partie avant la page, elle doublait le temps
    d'ouverture. Un flux préchauffé ne demande rien.
  - ⚠️ **Ni l'heure de l'appareil, ni celle du serveur** (`updated`) : FreshRSS
    numérote un article quand il le lit, et ne le montre qu'à la fin de la
    relève. Une heure prise au milieu couvrirait des articles encore invisibles.
  - Elle suit la liste partout : cache mémoire, liste rangée hors ligne,
    recherche par-dessus la vue. Elle monte quand des arrivées **entrent** dans
    la liste (relecture, bandeau, page suivante en « Plus anciens d'abord »),
    jamais pour des arrivées seulement **annoncées**, et ne redescend pas.
    « Plus anciens d'abord », une relecture **de fond** (retour d'onglet,
    minuterie) ne la monte pas : les arrivées sont en bas, ni chargées ni
    annoncées. Rouvrir la vue, Rafraîchir ou tirer la liste, si
    (`silentRefresh(true)`).
  - **Au moment du geste** : borne, relevé et compteurs datent du clic, ou de
    l'ouverture de la question (`planMarkAll`). Un article arrivé pendant qu'on
    la lit est épargné, et reste à l'écran s'il y est entré.
  - **Tout le reste s'accorde** : compte de la question (`markAllCount`) et du
    bandeau, « Annuler », caches des autres vues (`upTo`), article ouvert. Les
    compteurs gardent les arrivées, FreshRSS est relu aussitôt et le bandeau
    « N nouveaux articles » les annonce (`tellArrivals`).
  - **Rien que des arrivées** (second clic, liste Non lus vide) : rien n'est
    marqué, `toast.markAllOnlyNew` le dit, et on ne passe pas au flux suivant.
  - **Borne inconnue au moment du geste** (liste en chargement, demande pas
    encore partie ou refusée) : aucun ancien article n'est oublié. Le geste
    attend la demande en vol, sinon prend ce que FreshRSS a à cet instant
    (relevé des non-lus, puis une dernière demande). Une arrivée d'entre
    l'affichage et le geste est alors marquée aussi : accepté. Sans aucune
    réponse, rien n'est marqué et `toast.markAllUnknown` le dit ; la question
    garde le compte de la vue, jamais celui des seules lignes chargées. Une
    liste « plus récents d'abord » rangée par une version d'avant : sa première
    ligne fait foi.
  - **Aucun envoi, aucun « marqués comme lus »** : tout est déjà lu,
    `toast.markAllNothing`. Catégorie ou accueil, compteurs muets : le total
    restant est celui des arrivées, réparti au mieux entre les flux jusqu'au
    relevé suivant.
  - Tests : `feedStore.markAllBound.test.ts` (FreshRSS simulé,
    `src/test/fakeFreshrss.ts`), `ArticleList.markAllCount.test.tsx`.
- **« De plus d'un jour, de 3 jours, d'une semaine »** (1.12.1). La boîte porte
  le choix (`MarkAllScope`, « Tous les articles » coché), avec le nombre de
  chacun, compté sur le relevé des non-lus déjà parti (`markAllOlder`).
  Confirmation éteinte : « Tout lu » agit toujours aussitôt, et une flèche à
  côté (téléphone : une ligne de la feuille « Options ») ouvre la question, un
  jour coché. Palette : « Marquer lus les anciens articles… », dans les deux cas.
  - La borne (`olderThanBound`) est un instant : l'identifiant d'une entrée est
    celui de son **arrivée dans FreshRSS**, pas sa date de publication. Jamais
    au-delà de la borne de la liste : une horloge en avance ne marque pas les
    arrivées.
  - `markAllAsRead(days)` : la liste garde ses lignes récentes et sa suite, et la
    borne de la vue ne bouge pas (le « Tout lu » suivant va jusqu'au bout). Ni
    bandeau « nouveaux articles », ni saut au flux suivant. Dans une catégorie
    ou à l'accueil, les compteurs viennent du relevé de FreshRSS, demandé aussitôt :
    rien ne dit ici à quel flux sont les articles marqués.
  - Rien d'aussi ancien : aucun envoi, `toast.markAllNoneOlder`. Non-lus
    illisibles : rien ne part (`toast.markAllUnknown`), faute de pouvoir compter et
    rendre. Au-delà de 25 000, pas de nombre, et l'avertissement « ne pourra pas
    être annulée » s'affiche (`markAllUnsure`).
  - L'âge se compte à l'horloge de l'appareil : trop en avance, elle marque des
    articles plus récents que demandé, jamais ceux d'après l'affichage.
  - Tests : `feedStore.markOlder.test.ts`, `ArticleList.markAllCount.test.tsx`.
- **Passer au suivant** (issue #35, réglage `markAllJumpNext`, désactivé par
  défaut, synchronisé ; Préférences → Lecture → Marquer comme lu). Après un
  « Tout lu » réussi sur un **flux**, `selectNextUnreadFeed` ouvre le flux
  suivant de la barre latérale qui a encore des non-lus ; sur une
  **catégorie**, la catégorie suivante (somme de ses flux, comme son badge).
  Arrivé en bas, il repart du haut ; plus rien de non lu : la vue Non lus.
  Depuis l'accueil ou une étiquette, rien ne bouge. La vue de départ n'est
  jamais choisie (son compteur peut dater d'avant le marquage), ni la
  catégorie synthétique « Sans catégorie ». Seulement si l'utilisateur est
  resté sur la vue vidée ; le bandeau « Annuler » reste valable (il défait par
  identifiants). L'ordre vient de `lib/sidebarOrder.ts`
  (`orderSidebarCategories`), la source unique que la barre latérale affiche :
  deux copies divergeraient. Le même saut sans marquer : raccourci
  `nextUnreadFeed` (touche `n` par défaut, sans répétition quand on la tient)
  et palette de commandes ; d'ailleurs que d'un flux ou d'une catégorie, il
  ouvre le premier flux qui a des non-lus. Le flux ouvert se voit : sa
  catégorie repliée s'ouvre (la barre ne rend pas les flux d'une catégorie
  repliée), et la barre latérale ramène au bord le plus proche toute ligne
  ouverte hors de vue, quel que soit le chemin (`n`, saut, palette ; attribut
  `data-view-id`), le focus clavier suivant s'il était sur une autre ligne de
  la barre — aussi quand une boîte l'avait au moment du saut (1.12.0 : « Tout
  lu » confirmé depuis une ligne avec Maj+A, la palette ouverte depuis une
  ligne) : la boîte le rendait ensuite à l'ancienne ligne, parfois hors de vue.
  Le saut est retenu et honoré au premier focus qui arrive hors de la boîte,
  s'il tombe sur une autre ligne de la barre ; une frappe ou un clic d'abord,
  et il est oublié. Avec « Masquer les flux lus », l'ancienne ligne quitte la
  barre avec le saut et la boîte n'a plus à qui rendre le focus : la barre
  observe sa fermeture (`MutationObserver`) et le donne à la ligne ouverte ;
  sans boîte, de même dès le saut. Sans boîte, rien n'est retenu au-delà de
  la tâche en cours (le retour de focus de la palette), et seulement si une
  ligne de la barre avait le focus juste avant : un clic Safari, qui ne
  focalise rien, n'arme plus rien, et un lecteur d'écran qui déplace le focus
  sans touche n'est pas renvoyé (`Sidebar.focusFollow.test.tsx`). **En mode Focus** (ni liste ni barre), la vue ouverte montre son
  premier article non lu dès que la liste arrive (`openFirstUnreadInFocus`,
  aussi appelé par les vues de la palette) ; vide ou en échec, on sort du
  Focus plutôt que de laisser un écran blanc. Un « Tout lu » sur une
  **catégorie** remet aussi ses flux à zéro (`categoryStreamFeedIds` : sauf
  ceux montrés dans leur seule vue, que FreshRSS ne marque pas) : sans cela, le
  saut repartait pendant une minute vers une catégorie déjà lue. Tests :
  `sidebarOrder.test.ts`, `feedStore.nextUnread.test.ts`,
  `useKeyboardNav.test.tsx`, `Sidebar.reveal.test.tsx`, `CommandPalette.test.tsx`.

- **Garde serveur/session** (1.8.0) : la même que les marquages de plage
  (`memeContexte`), vérifiée après le relevé des non-lus, après l'envoi, et
  avant un retour en arrière. Basculer de serveur pendant le relevé envoyait
  `mark-all-as-read feed/12` au serveur devenu actif, où les identifiants se
  recouvrent (`feedStore.markAllServer.test.ts`).
- **Un « Tout lu » qui ne peut pas aboutir le dit** (1.9.0,
  `feedStore.offlineNotices.test.ts`, `ArticleList.markAllOffline.test.tsx`).
  Hors ligne, le clic ne pose pas la question (`handleMarkAllRead`) : le store
  refuse avant tout relevé et l'annonce (`toast.markAllOffline`, « rien n'a
  été marqué ») — « Tout lu » n'entre pas dans la file d'actions. Un échec du
  marquage lui-même en ligne (502, réseau coupé en route) donne
  `toast.markAllFailed`, ou la phrase hors ligne si le réseau est tombé entre
  deux ; le compteur et la liste restent tels quels. Une erreur APRÈS
  l'accord du serveur reste muette : le marquage a eu lieu. ⚠️ Jusqu'en
  1.8.0, tout échec était avalé (`catch { /* ignore */ }`) : la boîte
  s'ouvrait, se validait, et rien ne se passait, sans un mot.
- **Où** : `src/lib/markAllRead.ts`, `src/components/ConfirmDialog.tsx`
- **La même boîte pour toute action qui défait ou supprime** (1.8.0,
  décision du propriétaire) : réinitialiser le thème, les couleurs, les
  tailles, les couleurs d'étiquettes (`TabResetButton`), les actions sur un
  compte (Administration), et toutes les suppressions — se désabonner d'un
  flux (menu du flux, `FeedContextMenu` : la boîte remplace le menu, dont le
  clic extérieur est ignoré pendant la confirmation), une étiquette
  (`LabelsTab`, et son menu dans la barre latérale), une catégorie de flux (`CategoryList`, qui dit ce que
  deviennent ses flux), un serveur (`ServerRow`), un thème enregistré, une
  catégorie de Favoris / À lire plus tard (`SavedCategoryList`). **Un échec
  se dit** partout (toast `tone: 'error'`) : se désabonner, renommer un flux,
  renommer ou supprimer une étiquette fermaient le menu comme si c'était
  fait. Tests : `*.confirm.test.tsx`, `FeedContextMenu.portal.test.tsx`,
  `ServerRow.test.tsx`. Les anciens mécanismes — bouton
  qui devient « Confirmer ? » pendant 3 s, croix qui devient « ? » pendant
  5 s — validaient sur le second clic d'un double-clic, le piège de l'issue
  #17. `danger` colore le bouton de validation en `--danger` /
  `--on-danger` pour une action destructive.
- **Une question ne vaut que pour ce qui l'a ouverte** (1.12.1). Elle retient le
  serveur actif, et la vue pour « Tout lu » (`subject`) : si l'un change
  dessous (lien vers un article d'un autre serveur, déconnexion), elle se
  referme sans rien faire. Avant, « Se désabonner » supprimait sur le nouveau
  serveur le flux du même numéro. Pendant le travail lui-même elle reste :
  supprimer le serveur actif le change. Le menu et le renommage d'un flux, le
  renommage d'une catégorie se referment aussi (`useOnServerChange`) ;
  « Ajouter un flux » garde ce qui est tapé et l'ajoute au serveur affiché.
  Plus haute que l'écran (téléphone couché), la question défile et garde ses
  boutons en vue. Tests : `ConfirmDialog.test.tsx`, `layoutGuards.test.ts`.
- **Le réglage est ACTIF par défaut** depuis la 1.5.0 (il ne l'était pas depuis
  le 2026-09-25) : une action irréversible ne s'arme pas toute seule sur une
  installation neuve.
  ⚠️ **Sans rien changer aux installations existantes**, et le tri ne peut pas
  se faire sur la valeur : jusqu'à la 1.7.0, `prefsSync` envoyait TOUT le jeu
  de clés dès la première modification, donc côté serveur « jamais touché » et
  « explicitement à faux » sont indiscernables pour un compte déjà utilisé
  (depuis, seules les clés modifiées partent : une clé jamais touchée reste
  absente, et le tri continue de la régler). Le tri se fait sur
  la PRÉSENCE de la clé, dans `applyServerPrefs` : des préférences enregistrées
  **sans** `confirmMarkAllRead` = compte antérieur au changement, qui garde
  l'ancien comportement ; aucune préférence du tout = compte neuf, qui reçoit le
  nouveau défaut. Figé par `uiStore.confirmDefault.test.ts`.
- **La confirmation est une BOÎTE** (1.5.0, famille i18n `dialog`), plus un
  « Confirmer ? » posé à la place du bouton. Motif — **issue #17** : ce second
  état tombait exactement sous le curseur, donc le second clic d'un double-clic
  le validait. Un lecteur a vidé sa liste entière ainsi, en croyant par-dessus
  le marché cliquer un filtre, le bouton étant voisin de « Non lus » et
  « Favoris ». La boîte porte son bouton **ailleurs**, elle annonce le **compte
  et le périmètre** (« Marquer 712 articles comme lus ? · Tous les flux »), son
  focus de départ va sur **Annuler**, et sa validation **ignore un clic qui
  suit l'ouverture de moins de `CONFIRM_GRACE_MS` (350 ms)** — même idée que la
  grâce du fond de `BottomSheet`, où le geste d'ouverture ne doit pas refermer.
  Le **fond** est désarmé pendant la même grâce (1.8.0) : le second clic d'un
  double-clic sur le déclencheur y tombait et annulait aussitôt. À la
  fermeture, le focus **revient** à ce qui l'avait à l'ouverture (1.8.0), si
  le focus s'est perdu (sur `<body>` ou dans la boîte) et que le déclencheur
  existe encore : il tombait sur `<body>`, Tab repartait du haut de la page,
  et dans les Préférences Échap ne fermait plus le panneau. Toutes les
  confirmations destructives passent par cette boîte depuis 1.8.0.
  Le réglage `confirmMarkAllRead` la gouverne : désactivé, un clic agit
  immédiatement, exactement comme avant.
- **Sous le filtre Non lus, « Tout lu » vide la vue** (1.6.0, discussion #19) :
  l'état « Tout est lu » apparaît aussitôt, avec son bouton « Afficher tous
  les articles ». Avant, les lignes restaient à l'écran, passées lues, et il
  fallait tirer pour rafraîchir — alors que le ✓ d'une seule ligne la retire
  déjà sous ce filtre (issue #10). Le cache mémoire et la liste hors-ligne de
  la vue sont vidés avec elle, sinon un retour sur la vue repeignait les
  lignes lues ; `continuation` passe à `null`, sans quoi l'état vide dirait
  « d'autres pages ». Sous « Tous », les lignes restent, passées lues. Le
  retour en arrière recharge la liste (`restoreUnread` → `loadArticles`).

  **Les autres vues suivent** (`markStreamReadInViews`, `markStreamRead` dans
  `src/lib/viewLists.ts`). Dans le cache mémoire de la portée, toutes les vues :
  une vue qui EST le flux marqué (« Tous », « Non lus », accueil compris) passe
  entièrement lue, les autres par `sourceId` (`markedSources` : le flux, les
  flux de la catégorie, ou ceux du flux principal pour l'accueil). Sous Non
  lus, les lignes sortent de la liste. Favoris et À lire plus tard ne sont
  jamais traités en bloc. Hors ligne, seulement les huit listes du flux marqué,
  sa liste préparée, et les huit de l'accueil (quatre filtres, deux ordres).
  **Une page suivante en vol est périmée** (`listGeneration`, comme
  `viewIdentity` pour un changement de vue) : ses lignes, jamais affichées,
  sont inconnues du registre, et sous Non lus elles s'ajoutaient à la liste
  vidée, puis s'y rangeaient.
  **Le retour en arrière vide le cache mémoire de la portée**, sauf la vue
  affichée, qui se relit aussitôt et garde sa peinture : les vues sœurs se
  relisent au lieu de repeindre des lignes lues. **Limites assumées** : après
  un « Tout lu » de l'accueil, les listes hors ligne de chaque flux, préparée
  comprise, gardent leurs lignes non lues jusqu'à leur prochaine relecture (en
  mémoire, elles suivent) ; le retour en arrière ne touche pas au disque : hors
  ligne, les listes sœurs et la liste préparée restent lues jusqu'à leur
  prochaine relecture ou préparation.
- **Les marquages de plage passent par la même boîte** (« au-dessus /
  en dessous », `dialog.markAboveTitle`), avec le **même délai de grâce** : le
  double-clic les traversait aussi. Leur ancien « Confirmer ? » posé dans le
  menu a été retiré.
- **Retour en arrière** (1.5.0) : les identifiants des articles **non lus** sont
  relevés AVANT l'appel (`getUnreadItemIds`, `stream/items/ids` avec `xt`), puis
  un bandeau propose « Annuler », qui les remet non lus par lots de
  `UNDO_BATCH` (**100**).
  Ce bandeau n'est jamais chassé par les messages suivants (`keep`, 1.12.0) :
  la pile est bornée à trois, et le plus ancien partait, « Annuler » compris.
  ⚠️ **100 et non 500.** Un premier essai à 500 a été mesuré sur l'instance de
  dev le 2026-09-30, journaux du conteneur à l'appui : le premier lot passait
  en 784 ms, le second expirait à **30 s** (`POST /api/proxy 504`) en bloquant
  FreshRSS au passage (la lecture suivante a expiré aussi). Ce n'est pas la
  taille de la requête (dix kilo-octets) mais le travail demandé à la base d'un
  coup. Conséquence observée : **500 articles rendus sur 1 998**, en silence.
  ⚠️ **Un lot qui échoue ne fait plus tomber le reste** : une reprise, puis on
  passe au suivant. Le bandeau final dit ce qui a été fait — `toast.undoDone`
  quand tout est rendu, `toast.undoPartial` (« N sur M », ton d'erreur) sinon.
  Et la vue est **relue dans tous les cas** : l'ancien code renonçait au
  premier échec, donc l'écran restait sur un état que le serveur n'avait plus —
  d'où « je dois recharger moi-même ». La vue est **relue** après coup plutôt que rapiécée : les
  identifiants relevés sont la forme décimale de `stream/items/ids`, quand les
  lignes portent la forme hexadécimale d'`Article.id`.
  - **Le relevé PAGINE** (`UNDO_PAGE` = 1 000 par requête, `UNDO_PAGES` = 25,
    soit `UNDO_CAP` = 25 000 articles). La première version s'arrêtait à une
    page : passé quelques dizaines de flux, plusieurs milliers de non-lus sont
    ordinaires, et c'est exactement à ces comptes-là que le retour en arrière
    manquait. Au-delà de la borne, le relevé serait partiel (`complete: false`) :
    rien n'est promis, et la boîte le dit **à l'avance**.
  - **Le relevé démarre à l'OUVERTURE de la boîte** (`prepareMarkAllUndo`), pas
    à la validation : une requête par millier d'articles, c'est du temps qui se
    dépense pendant que la question est lue. Annuler l'abandonne — il n'a rien
    écrit, et il est OUBLIÉ (`cancelMarkAllUndo`, 1.8.0) : gardé, il servait
    au « Tout lu » suivant du même flux (confirmation désactivée entre-temps),
    et le retour en arrière rendait non lus des articles lus à la main depuis.
    **Un article remis en non lus pendant que le relevé se fait encore le reste**
    (1.12.1) : parti avant « Tout lu », ce geste était effacé par lui alors qu'il
    est le dernier. Il est refait derrière, et sa ligne reste sous Non lus.
    « Tout lu » touché de nouveau sur le même flux l'emporte à son tour.
    La restauration revérifie serveur et session **avant chaque lot** : un
    changement de serveur en route envoyait les lots suivants au nouveau. Avant
    la reprise d'un lot en échec aussi (1.12.1) : elle partait au nouveau
    serveur, et le bandeau disait tout remis en non lus. Mesuré sur l'instance de dev le 2026-09-28 :
    **1 020 non lus = 2 requêtes, ~1 s chacune**.
  - **Une annulation interrompue se termine plus tard** (1.12.1,
    `src/lib/pendingUndo.ts`) : ce qui reste à rendre est gardé sur l'appareil,
    par compte et par serveur, 7 jours au plus. Réseau coupé ou page rechargée :
    la suite part au retour de la connexion ou à la réouverture, et le bandeau le
    dit (`toast.undoWaiting`). Un lot refusé pour un temps (5xx, 429) est repris,
    5 fois au plus ; un refus définitif donne `toast.undoPartial`. Trois lots de
    suite en erreur arrêtent la passe, et la reprise lancée par un relevé s'espace
    (1, 2, 4… minutes, une heure au plus) : des compteurs qui répondent ne disent
    pas que l'écriture passe. Un article relu entre-temps sort du reste, comme ce
    que couvre un nouveau « Tout lu » ou « au-dessus / en dessous » (`coverUndo` :
    si le reste vient d'une vue plus large, FreshRSS dit quels articles sont du
    flux marqué). Le stockage fait foi entre onglets. Une reprise corrige les
    lignes en place, sans relire la liste : elle raccourcissait sous le lecteur.
    Tests : `pendingUndo.test.ts`, `feedStore.undoResume.test.ts`,
    `feedStore.gesteCroise.test.ts`.
  - **L'annulation s'affiche DANS SON BANDEAU** : le bandeau cliqué ne
    disparaît pas, il devient l'avancement — « Annulation… 300/1 200 » et une
    jauge de 3 px en pied de pastille — puis le résultat, et c'est seulement
    là qu'il reprend son minuteur d'effacement.
    ⚠️ Première version : seule la barre du haut bougeait. Verdict à l'usage
    (2026-09-30) : « c'est vraiment peu visible que c'est en cours ». Le regard
    est resté en bas, sur le bandeau qu'on vient de cliquer — l'information
    doit s'y trouver. Deux mécanismes le permettent, tous deux dans
    `uiStore` : `updateToast` (changer un bandeau déjà affiché) et un bandeau
    porteur de `progress`, qui ne s'efface pas tant que le travail tourne.
    Une action de bandeau qui **rend une promesse** garde d'ailleurs sa
    pastille ouverte — même convention que `ConfirmDialog`.
  - **Le reste des écritures de masse se voit dans la barre du haut**
    (`feedStore.bulkWork`, `TopProgressBar`) : indéterminée pendant le relevé,
    dont le total est inconnu, puis chiffrée. Les marquages « au-dessus /
    en dessous » s'y inscrivent aussi (voir leur entrée, plus haut). Elle couvre ce que le bandeau ne
    peut pas — le relevé qui précède le marquage, et le cas où l'on ferme le
    bandeau en cours de route.
  - **Si on valide avant la fin du relevé, la boîte RESTE et montre qu'elle
    travaille** : rotation dans le bouton de validation, `aria-busy`, libellé
    inchangé, boutons neutralisés (même patron que `RefreshTokenField`). Ce qui
    s'affiche est le travail, **pas son objet** : un libellé du genre
    « préparation de l'annulation » parlerait d'un filet avant même que l'action
    soit faite — mauvais signal, écarté par le propriétaire. Sans ce retour,
    valider sur un gros compte semblait n'avoir aucun effet, et on recliquait.
  - ⚠️ **Le relevé préparé porte son périmètre.** Annuler la question, changer
    de flux, puis marquer ailleurs consommerait sinon le relevé de la vue
    précédente, et « Annuler » rendrait non lus des articles qu'on n'a jamais
    marqués. `markAllAsRead` ne reprend le relevé que si son `streamId`
    correspond, sinon il en refait un.
- **Pas offert partout** : `canMarkAllRead()` retire le bouton des vues
  **Favoris** et **À lire plus tard**. `markAllAsRead()` s'adresse au flux
  sélectionné ou à la liste de lecture entière, et n'a aucune notion de filtre —
  il ne peut pas en avoir, ces deux vues étant des sélections transversales et
  non des flux qu'on vide. Le bouton y était rendu quand même : un contrôle qui
  se lit « marquer ces articles comme lus » marquait TOUTE la liste de lecture.
  L'action du store s'y refuse elle aussi depuis la 1.12.1, comme
  `markReadRelative` : un nouveau chemin vers elle ne rouvrirait pas le bug
  (`feedStore.markRange.test.ts`).
- **Spec** : `docs/superpowers/specs/2026-08-15-optional-mark-all-read-confirm-design.md`

### Recherche
Recherche **côté client**, respectant le **périmètre** de la vue courante :
chercher depuis un flux cherche dans ce flux, depuis une catégorie dans cette
catégorie, depuis l'accueil dans tous les flux (`resolveSearchStreamId`).

- **Le titre est du texte, pas du HTML** : `articleHaystack` ne lui applique que
  `decodeEntities`. Passé dans `stripHtml`, « Vec<String> » perdait « String »,
  pris pour une balise, depuis que `normalizeArticle` rend les `＜ ＞` de
  FreshRSS en ASCII. Un article sans titre n'indexe aucun libellé.
- **Les mots-clés du flux se cherchent** comme le texte (1.12.1). Toucher un
  mot-clé dans l'article le cherche dans la vue ouverte ; l'article se referme
  s'il cachait la liste. **Le nom du flux**, au-dessus du titre, ouvre ce flux
  (du texte quand on y est déjà). Test : `ReadingPane.everyday.test.tsx`.
- **Les mots-clés d'un article tiennent sur une ligne** (`ArticleTags.tsx`) :
  autant que la largeur le permet, puis « +3 », le nombre de ceux qui restent.
  Le toucher les montre tous, à la ligne ; il disparaît et le focus passe au
  premier révélé. L'article suivant repart replié. Les étiquettes du lecteur
  ne sont jamais repliées et « Résumer » garde sa place. À côté des étiquettes
  si au moins un mot-clé entier y tient, sinon sur leur propre ligne ; seul, un
  mot-clé trop long est coupé (`dir="auto"` : un mot arabe par sa fin). Un
  dernier mot-clé pas plus large que « +1 » se montre à sa place.
  Calcul dans `lib/keywordFit.ts` ; les largeurs sont mesurées avant la
  peinture (`data-measuring`, `index.css`), puis à chaque changement de taille
  (`ResizeObserver`). Le fantôme du balayage rend le même composant, et il est
  dans la page **avant** d'être rempli, sans quoi rien ne s'y mesure. Tests :
  `keywordFit.test.ts`, `ArticleTags.test.tsx`, `swipeGhost.test.tsx`.

> ⚠️ **L'API greader de FreshRSS n'a PAS de paramètre de recherche.** Dans
> `p/api/greader.php`, `streamContentsFilters` ne lit que `xt`, `it`, `n`, `r`,
> `ot`, `nt`, `c`, `s` et `output` ; le `FreshRSS_BooleanSearch` qu'il construit
> n'est rempli qu'avec des bornes de dates. Vérifié sur les versions 1.20.2,
> 1.23.1, 1.24.3, 1.26.0 et 1.27.0. Jusqu'à la 1.4.12, FriRSS envoyait un `q=`
> que le serveur ignorait : la « recherche » rendait le flux entier, non filtré,
> et un terme inexistant ramenait quand même tous les articles. **Ne jamais
> réintroduire `q`** — il ne filtrera rien.

- **La barre de recherche** (`SearchBar.tsx`) : un champ annonçant son
  périmètre, la **loupe qui envoie** et la croix qui ferme (Échap aussi).
  ⚠️ **La loupe est un vrai `type="submit"`** (1.5.0), plus un décor : le
  formulaire n'avait aucun bouton d'envoi, donc la recherche ne partait que par
  la *soumission implicite* du navigateur — laquelle se déclenche sur
  l'événement `keypress` d'Entrée. Tout ce qui n'émet pas ce `keypress` rendait
  la recherche inatteignable : le pilotage du navigateur de test (aucune
  recherche possible depuis Oya, constaté le 2026-09-26, et vérifié sur une
  page témoin — même un formulaire AVEC bouton d'envoi n'y part pas au clavier),
  et le piège classique du clavier iOS dont le « Go » ne soumet pas un
  formulaire sans bouton. Le bouton vient **après le champ dans le DOM** et est
  ramené à gauche par positionnement (`.search-submit`) : dans l'autre ordre, la
  tabulation atteindrait l'envoi avant la saisie. Mesuré à 320 px : 26 × 26 px,
  entièrement dans la gouttière de 32 px que `pl-8` réserve, aucun recouvrement
  du texte saisi. Le champ est en `dir="auto"` (1.9.0) : une requête en persan,
  en arabe ou en hébreu s'écrit de droite à gauche ; la loupe reste à gauche.
  Sur téléphone (1.11.2) : `enterKeyHint="search"` (la touche Retour dit
  « Rechercher »), ni majuscule ni correction automatiques ; le champ porte un
  `aria-label` (son texte d'exemple ne le nommait pas).
- **Balayage** (`feedStore.runScan`) : le périmètre est lu page par page via
  `fetchStreamPage` (tranches de `SCAN_PAGE` = 1 000, la continuation de chaque
  page ouvrant la suivante), et chaque tranche est filtrée au passage : **seule
  la tranche nouvelle** (`matchPage`), ses correspondances s'ajoutant à
  `searchResults`, et `addPage` écarte les doublons par un index
  d'identifiants tenu au fil des pages. Jusqu'à la 1.7.0, chaque page refiltrait
  le corpus entier et reconstruisait cet index — 1 000 + 2 000 + … + 10 000
  tests pour une archive de 10 000 articles. Mesuré
  sur un compte réel : 1 000 articles en ~830 ms pour ~2 Mo, soit ~11 requêtes,
  ~21 Mo et une dizaine de secondes pour une archive de 10 000 articles ; un
  flux seul tient en une requête. Séquentiel par nature — une page ne peut pas
  être demandée avant d'avoir lu la continuation de la précédente.
- **Le corpus balayé est gardé cinq minutes** (`src/lib/searchCorpus.ts`,
  `CORPUS_TTL_MS`), pour un seul périmètre à la fois : affiner une requête
  refiltre la mémoire sans toucher au réseau. Il est refusé — donc rebalayé —
  s'il est **incomplet** (un balayage interrompu ne prouve aucune absence),
  périmé, d'un autre périmètre ou d'un autre serveur. Il **survit** à la
  fermeture de la recherche et au changement de vue — c'est lui qui permet de
  relancer une recherche sans réseau —, et tombe entièrement sur « tout
  marquer comme lu » (`dropSearchCorpus`), au changement de serveur
  (`resetAndReload`) et **à la fin de la session FriRSS** (déconnexion ou
  jeton refusé : abonnement à `useAuthStore` en bas de `feedStore.ts`, qui
  referme aussi la recherche affichée) — un autre compte peut ouvrir le même
  navigateur. Un abonnement plutôt qu'un appel depuis `authStore` :
  `feedStore` importe déjà `authStore`, l'inverse fermerait un cycle.
- **Changer de flux, de filtre, de catégorie ou de vue referme la
  recherche** (`closeSearch`, appelée par `setFilter`,
  `selectView`, `selectCategory` et par `markAllAsRead` après
  `dropSearchCorpus`) : le balayage en vol est périmé (`scanToken`),
  `searchQuery`/`searchResults`/`searchScan` reviennent à l'état neutre. Sans
  ce geste, un balayage abandonné laissait `searchScan.running` bloqué à vrai
  pour toujours — squelette sans fin dans `listBodyState` — ou une barre
  d'état flottant au-dessus d'un tout autre flux. **« Tout lu » pendant une
  recherche** marque la vue NUE (son périmètre ignore la requête), referme la
  recherche puis **recharge la vue nue** : la liste gardait les résultats sous
  l'en-tête de la vue, avec une `continuation` restée à `null` (plus de
  pagination). Sous Non lus, la vue est vidée comme hors recherche.
- **Correspondance** (`src/lib/searchMatch.ts`) : tous les mots de la requête
  doivent être présents dans le titre ou le texte, sans distinction de casse ni
  d'accents (`election` trouve « élection » et l'inverse), HTML retiré et
  entités décodées avant comparaison. Les balises deviennent des espaces : sans
  ça `<b>moteur</b><i>recherche</i>` donnerait « moteurrecherche ». Le contenu
  des `<script>`/`<style>` part avec sa balise, refermée ou non. **Toutes** les
  entités sont décodées (`decodeEntities`), par le décodeur du navigateur : un
  `<textarea>` hors document, lu en RCDATA, où `innerHTML` ne crée jamais
  d'élément. Jusqu'à la 1.7.0, six entités nommées seulement (`&eacute;` restait
  tel quel) et `String.fromCodePoint`, qui **levait** sur une entité numérique
  hors plage et faisait échouer tout le balayage ; hors plage donne désormais
  U+FFFD, comme dans le navigateur. Méthode choisie sur mesure (Chrome, 10 000
  articles de 2,7 Ko, texte cherchable complet) : ~400 ms, contre ~260 ms pour
  une table d'entités embarquée (2 231 noms à tenir à jour) et ~900 ms pour
  `DOMParser` (un document par article) — 150 ms d'écart sur un balayage qui
  en passe ~10 000 sur le réseau. Sans DOM (Node), repli sur les entités de
  base et les numériques, sans exception. ⚠️ Les expressions restent linéaires
  (`[^<>]*` dans l'ouverture d'un `<script>`) : un test de balisage
  pathologique le garde. Le texte
  cherchable de chaque article est calculé **une fois au balayage**, jamais à
  chaque frappe. Pas d'opérateurs, pas de classement par pertinence : l'ordre
  reste celui du flux, date décroissante. **Les guillemets doubles sont
  retirés de la requête** (`parseQuery`, 1.9.0 ; droits, typographiques,
  `„ “` et `« »`) : pas de phrase exacte, `"machine learning"` cherche les
  deux mots. Avant, ils restaient collés aux mots et une recherche entre
  guillemets ne trouvait rien. L'apostrophe reste, elle appartient au mot.
  **Ses sosies se plient sur l'apostrophe droite** (`normalizeForSearch`,
  1.12.0), dans la requête comme dans le texte : typographique `’` (celle des
  titres WordPress), `‘`, `‛`, `ʼ`, l'accent grave `` ` `` et l'aigu `´`
  isolés, `＇` pleine chasse. « l'IA » trouve « l’IA » et l'inverse ; avant,
  les deux requêtes rendaient deux listes disjointes. Un caractère pour un
  caractère : le surlignage garde ses positions. Les primes `′ ″` et les
  guillemets doubles ne sont pas pliés. Même pli dans la palette de commandes.
- **Le filtre Non lus ne restreint pas la recherche** : on cherche parmi tous
  les articles du périmètre, lus compris — retrouver un article déjà lu est le
  premier usage d'une loupe. Chaque ligne porte son état, donc un article lu ne
  se déguise pas en nouveauté.
- **Barre d'état** (`SearchScanBar`) : pendant le balayage, « N articles
  parcourus · M résultats » et un bouton **Arrêter** ; après une coupure, le
  motif de l'échec (réseau, plafond de requêtes, hors ligne) et **Réessayer**,
  qui reprend à la continuation en cours au lieu de tout refaire. **Une fois le
  balayage terminé, elle RESTE** (1.5.0) et annonce « N résultats », suivi de
  « lus compris » quand la vue filtre les non lus (`includesRead`, posé par
  `filter === 'unread'`).
  ⚠️ **Elle disparaissait**, et c'est ce qui a fait conclure, le 2026-09-26, que
  la recherche ne partait pas : plus rien à l'écran ne distinguait une liste de
  résultats d'une liste ordinaire, d'autant que les résultats ramènent les
  articles lus sous une vue « Non lus » (voir la puce précédente). Le compte qui
  subsiste est le seul marqueur permanent de l'état « on lit des résultats ».
  ⚠️ **« Aucun résultat » n'apparaît qu'une fois le balayage terminé** :
  `listBodyState` reçoit `scanning` et rend le squelette tant qu'il tourne. Une
  recherche qui n'a rien trouvé et une recherche qui n'a pas fini se ressemblent
  trop à l'écran — c'est le même mensonge que le « tout est lu » d'une liste qui
  attendait encore sa page.
- **Chaque ligne dit POURQUOI elle est un résultat** (1.5.0,
  `src/lib/searchHighlight.ts`, `Highlighted.tsx`) : les termes sont surlignés
  (`<mark class="search-hit">`) dans le titre et le résumé, et **quand le terme
  ne figure ni dans l'un ni dans l'autre, le résumé cède la place à l'extrait du
  corps qui a fait sortir l'article** (`resultSummary`, entre ellipses).
  ⚠️ **L'extrait COMMENCE juste avant la correspondance** (20 caractères de
  contexte, 200 en tout), il ne la centre pas : la ligne coupe le résumé à deux
  lignes (`line-clamp-2`, ~90 caractères dans un panneau ordinaire), et un
  extrait centré pousse le terme hors du cadre. Première version mesurée sur
  l'instance de dev le 2026-09-27 : **29 extraits sur 34 avaient leur terme
  surligné coupé** — le DOM portait bien les `<mark>`, l'écran n'en montrait
  aucun. Le compte de `<mark>` ne prouve donc rien : ce qui compte est leur
  position dans le cadre rendu.
  ⚠️ **Le résumé qui porte le terme est recadré lui aussi** quand celui-ci
  tombe au-delà de `VISIBLE_SUMMARY` (70 caractères) : même défaut, autre
  branche — 6 des 16 lignes sans extrait avaient leur marque hors cadre à la
  mesure suivante (termes aux positions 105, 120, 179). Une ligne à vignette
  (densité Aperçu) a une colonne de résumé plus étroite (~172 px, ~55
  caractères sur deux lignes), et une carte de grille aussi (147 px sur un
  téléphone de 375 px, 214 px pour la plus petite carte de bureau) : elles
  recadrent dès 35 caractères (`NARROW_SUMMARY`, mesuré dans Chromium) ; avec
  70, un terme aux caractères 55 à 66 tombait à la troisième ligne (corrigé en
  1.12.0, campagne r3). Le **titre**, lui,
  n'est jamais recadré : il est court et se lit depuis son début ; en mode
  compact, où il est tronqué sur une ligne, un terme tardif reste donc
  invisible — c'est assumé. Mesuré sur le défaut d'origine : « docker » sur
  Non lus/tous les flux rendait 50 lignes dont **30 ne montraient le mot nulle
  part**, la recherche fouillant le corps entier que la liste n'affiche pas.
  Le surlignage repasse par les indices du texte ORIGINAL (`foldWithMap`) :
  la comparaison se fait sur du texte déplié, donc marquer « election » dans
  « élection » sans cette carte décalerait tout ce qui suit. Elle avance par
  caractère entier (1.12.1) : Firefox remplace la moitié isolée d'un émoji, qui
  n'était pas surligné. Les termes sont
  découpés une seule fois par requête dans `ArticleList` (`parseQuery` +
  `useMemo`), pas dans chaque ligne.
- **Pagination des résultats, purement locale** : `searchResults` porte toutes
  les correspondances, `articles` en reçoit des tranches de `PAGE_SIZE`
  complétées au défilement, sans un seul appel réseau.
  ⚠️ **Piège** : `search()` remet `continuation` à `null`, or le scroll infini
  ne se déclenche que sur `hasContinuation`. Sans `searchAwareHasContinuation`
  (`src/lib/listPagination.ts`), qui bascule sur `searchVisible <
  searchResults.length` pendant une recherche, une requête à 300
  correspondances en montrerait 50, définitivement.
  « Afficher plus » **ajoute** la tranche suivante aux lignes affichées, il ne
  les recopie pas depuis `searchResults` : une ligne sortie de la liste (✓ sous
  Non lus) ne revient pas.
  ⚠️ **Piège** : `loadArticles` et `silentRefresh` se gardaient sur `viewKey`
  (flux + filtre), qui ignore `searchQuery` — contrairement à `runScan` et
  `loadMore`, gardés sur `viewIdentity`. Un retour d'onglet ou un
  tirer-pour-rafraîchir mobile pendant une recherche déjà terminée
  remplaçaient alors les résultats par le flux nu, sous un en-tête qui
  annonçait toujours « Recherche : … ». Ni l'un ni l'autre ne touche plus à la
  vue nue pendant une recherche.
- **Rafraîchir pendant une recherche** (bouton, tirer-pour-rafraîchir, retour
  d'onglet) : le rafraîchissement fait son travail ordinaire (actualisation
  FreshRSS, compteurs, bandeau) **et complète la recherche par le haut**
  (`topUpSearch`) — des pages de `PAGE_SIZE` depuis le haut du flux jusqu'au
  premier article déjà connu, ou plus ancien que le plus récent du corpus
  (`newerEntries`), en pratique une requête. Les nouveaux qui correspondent
  entrent en tête des résultats et de la liste, la tranche visible s'élargit
  d'autant. Jamais de rebalayage complet. Au-delà de 20 pages (un millier
  d'arrivées), rien n'est ajouté plutôt que de laisser un trou entre les
  nouveaux et le balayage, et le corpus est jeté — sans quoi chaque
  Rafraîchir suivant refaisait les vingt requêtes ; la recherche suivante
  rebalaye. Rien non plus pendant un balayage en cours, hors ligne, **après
  une recherche faite hors ligne** (elle n'a fouillé que la liste en mémoire,
  et compléter depuis le corpus réécrivait « articles parcourus » à sa taille
  sous un motif « hors ligne » resté affiché), ou sur un corpus vide et
  incomplet. `at` ne bouge pas : seul le haut
  a été relu. ⚠️ **Avant**, `silentRefresh` renonçait sans rien faire (le
  tirer-pour-rafraîchir tournait à vide), et `loadArticles` posait
  `loading`/`revalidating` puis renonçait sans les relever — squelette et
  spinner bloqués à vrai. Le même relevé vaut pour un chargement de vue en vol
  qu'une recherche vient doubler.
- **Hors ligne** : aucun balayage. On filtre ce qu'on détient — la liste en
  mémoire et ce que la vue sert hors ligne (`offlineList`, la même source que
  `loadArticles`) —, les doublons entre les deux sources sont écartés, et la
  barre d'état dit ce qui a réellement été fouillé. Prétendre avoir tout vu
  serait pire que ne rien chercher. ⚠️ La seule clé exacte ne suffisait pas :
  sans elle, la seconde recherche ne fouillait que les résultats de la première.
  ⚠️ **Piège** : « lus compris » (ci-dessus) ne vaut qu'**en ligne**. Hors
  ligne, les deux sources portent la vue affichée telle quelle — depuis « Non
  lus », seuls les non-lus sont fouillés. **Réessayer**
  emprunte le même chemin hors ligne (`retrySearch`, via `scanOffline`) : il
  ne relance jamais le réseau, et ne réécrit pas une coupure en panne
  « réseau » alors que la vraie cause est l'absence de connexion.
- **Les écritures suivent le corpus et les résultats** : cocher lu, mettre en
  favori, en « à lire plus tard » ou poser une étiquette depuis un résultat
  met à jour l'article **gardé en mémoire** et `searchResults` comme la ligne
  affichée, rollback compris — un point unique, `patchSearchCorpus`. Sans le
  corpus, la recherche suivante ressortirait l'ancien état (un article coché
  qui redevient non lu) ; sans `searchResults`, « Afficher plus » recopiait les
  résultats d'avant et la coche se défaisait à la tranche suivante. Un patch
  d'étiquette (« à lire plus tard » compris) est **calculé sur l'entrée
  courante** (`withLabel`), à l'aller comme au rollback : restaurer
  l'instantané d'avant le clic emportait une seconde étiquette posée
  entre-temps. Les
  étiquettes (`toggleArticleLabel`) ne suivaient pas le corpus jusqu'à la 1.7.0.
- **Déclenchement** : la recherche part à la validation du champ (Entrée), pas à
  la frappe — un balayage par caractère tapé serait absurde.
  ⚠️ **Piège** : après un **Arrêter**, seul le bouton **Réessayer** reprend à la
  continuation atteinte ; retaper la même requête rebalaye depuis le début,
  parce qu'un corpus incomplet est refusé à la réutilisation. C'est voulu — un
  corpus partiel ne peut pas fonder un « aucun résultat » — mais ça surprend.
- **Un flux qui bouge pendant le balayage** peut livrer deux fois le même
  article d'une tranche à l'autre : `addPage` écarte ceux qu'il a déjà vus. Le
  compteur « articles parcourus » décrit donc les articles **distincts**
  examinés, en ligne comme hors ligne.
- **Recherches récentes** (1.4.5) : `src/lib/searchHistory.ts`, cinq au
  maximum, **par serveur** comme la vue courante (`lastView.ts`) — les flux
  diffèrent d'un serveur à l'autre, donc une requête qui avait un sens sur l'un
  est du bruit sur le suivant. Proposées seulement quand le champ est vide,
  sinon elles recouvriraient ce qu'on est en train de taper. **Locales à
  l'appareil, jamais synchronisées** : c'est la sorte de trace qu'on ne
  s'attend pas à voir apparaître sur un autre écran.
  « Oublier cette recherche » emporte son bouton avec la puce : le focus
  passe à la puce qui prend sa place, à la précédente si c'était la
  dernière, au champ s'il n'en reste aucune (`focusAfterForget`, 1.9.0 —
  avant, il retombait sur `<body>`).
- **Piège** : une page de résultats n'est écrite dans **aucun cache**, ni
  mémoire ni hors ligne. `viewKey` ne connaît que le flux et le filtre : y
  ranger des résultats les ferait repeindre à l'ouverture de la vue nue, hors
  de toute recherche. `persistCurrentView` s'en garde explicitement tant qu'une
  recherche est en cours.
- **Piège** : `activeServerId` vaut `string` sur certains chemins et `number`
  sur d'autres ; la clé de stockage interpole, pour que les deux formes visent
  le même seau.
- **Coût assumé** : le corpus d'une archive de 10 000 articles occupe quelques
  dizaines de mégaoctets en mémoire. Confortable sur ordinateur, à surveiller
  sur téléphone, où le navigateur peut décharger un onglet gourmand laissé en
  arrière-plan. Libéré à la déconnexion (voir plus haut). Si ça coince, ne garder que le texte normalisé et les articles
  correspondants divise la facture par trois.

- **Specs** : `docs/superpowers/specs/2026-08-16-scoped-search-design.md`,
  `docs/superpowers/specs/2026-09-23-client-side-search-design.md`

### Vue agrégée d'une catégorie
Cliquer une catégorie affiche les articles de tous ses flux.

- **Spec** : `docs/superpowers/specs/2026-08-14-category-aggregate-view-design.md`

### Toutes les étiquettes
Cliquer le **nom** de la section « Étiquettes » de la barre latérale ouvre une
seule liste des articles qui portent au moins une étiquette (discussion #7,
1.11.3). La flèche à gauche du nom replie la section, comme celle d'une
catégorie ; avant la 1.11.3, le nom ne faisait que replier. Titre de la vue :
« Toutes les étiquettes ».

- **Où** : `src/lib/allLabelsStream.ts` (identifiant virtuel, fusion, curseurs),
  `src/api/feeds.ts` (chaque fonction qui lit un flux le reconnaît),
  `LabelSection` de `src/components/Sidebar/Sidebar.tsx`.
- **Pourquoi une fusion** : l'API greader de FreshRSS n'a pas de flux « toutes
  les étiquettes » (son type `T` ne sert qu'à son interface web). La vue lit
  donc chaque étiquette (quatre requêtes à la fois au plus) et fusionne les
  pages dans l'ordre de la vue, sans doublon : un article à deux étiquettes est
  dans les deux flux. Une page coûte une requête par étiquette.
- **Identifiant virtuel** `user/-/state/org.frirss/all-labels` : il ne part
  jamais vers FreshRSS. Il n'a pas la forme `user/-/label/…`, qu'un nom
  d'étiquette pourrait reproduire. `isCategoryStreamId` le compte comme une
  vue à plusieurs sources (source affichée sur chaque ligne) ; pas de compteur
  de non-lus dans l'en-tête de la liste, comme une étiquette.
- **Pagination** : la continuation est composée (`frirss-labels:` + curseurs
  encodés), un curseur par étiquette. Page prise en entier : la suite de
  FreshRSS. Page prise en partie : `{ c, after }`, la **même page redemandée**,
  dont on écarte ce qui vient jusqu'à `after` (dernier article pris), par date.
  Repartir de `after` ferait perdre des non-lus : jusqu'à la 1.31.0, FreshRSS
  jette toujours le premier article qui suit une continuation, sans vérifier
  que c'est elle (`LimitIterator`, offset 1 ; corrigé en 1.31.1, qui ne le
  jette que si c'est bien elle) ; si `after` a quitté le flux (lu sous Non lus,
  étiquette retirée), c'est un non-lu jamais montré qui part à sa place (relecture
  de la 1.11.3). Une page relue sans rien de neuf passe à la suite de FreshRSS
  (cinq pages au plus d'affilée). Une étiquette qui a une
  suite **borne** la fusion à son dernier article lu : sa page suivante pourrait
  contenir des articles plus récents que ceux qu'on prendrait chez les autres.
  Une étiquette créée entre deux pages est tenue pour épuisée.
  **Articles arrivés entre deux « Afficher plus »** : plus récents que l'écran,
  ils attendent « Rafraîchir ». `after` reste donc en place quand une page
  relue n'apporte rien, et une étiquette dont rien n'a été pris reçoit celui du
  dernier article affiché. Avant la 1.12.0, plus d'une page d'arrivées se
  glissait sous la liste, dans le désordre, et des articles manquaient.
  Au-delà de cinq pages d'arrivées d'un coup dans une même étiquette, rien ne
  manque, mais l'ordre peut encore se mêler.
  Plus d'une page d'arrivées pile entre les lectures de deux étiquettes d'une
  même page : celles de l'étiquette lue la première attendent « Rafraîchir ».
- **Les étiquettes réunies** sont celles de la section (sans les catégories de
  Favoris et d'« À lire plus tard ») : le store les fournit
  (`provideAllLabelsSources`) ; avant qu'il les ait (vue rouverte au
  démarrage), elles sont demandées à FreshRSS (`tag/list`).
- **Marquer tout comme lu** marque chaque étiquette, une après l'autre, avec la
  même borne (la plus récente de toutes) ; une
  étiquette que FreshRSS ne connaît plus (400, supprimée ailleurs) est passée,
  toute autre erreur arrête là. Changer de serveur ou de compte pendant l'envoi
  l'arrête aussi (1.12.1) : les étiquettes restantes ne sont marquées nulle part.
  Le retour en arrière relève les non-lus de
  toutes, sans doublon.
- **Section sans vraie étiquette** (seulement des catégories de Favoris ou d'« À
  lire plus tard ») : le nom replie, comme avant, au lieu d'ouvrir une vue vide.
- **Tests** : `allLabelsStream.test.ts`, `feeds.allLabels.test.ts`,
  `LabelSection.allLabels.test.tsx`.

---

## Volet de lecture

Titre, méta (source, auteur, date ; l'auteur isolé dans un `<bdi>` : écrit de droite à gauche, il coupait la date en deux sur téléphone, 1.11.0). Sans auteur donné par FreshRSS, l'en-tête prend celui de l'article complet affiché (`byline` de Readability, qui le retire du corps ; blancs réduits, 80 caractères au plus ; `src/lib/articleAuthor.ts`, 1.11.2 : sur worksinprogress.co, « Words by » restait seul ; un chemin de fichier, légende d'un extrait de code chez OpenAI, ou « About the author » n'est pas un auteur, 1.12.0 ; « AFP/Reuters » en est un). Sur ordinateur, quand la ligne manque de place, c'est l'auteur qui se coupe d'abord (`flex-shrink: 1000`), la source ensuite ; à poids égal, une colonne de 480 px réduisait la source à « CLO… » (campagne 1.9.2, corrigé en 1.11.1). La source porte son nom complet en infobulle et, devant elle, l'**icône du flux** (`FeedFavicon`, 14 px, la même que dans la barre latérale et la liste, pastille-lettre à défaut ; sur ordinateur et sur téléphone, issue #38, 1.11.3 ; masquée avec les icônes de la liste, `showListFavicons`), étiquettes en pastilles, corps HTML
**assaini**, liens en accent — chaque lien du corps s'ouvre dans un **nouvel
onglet** (`target="_blank" rel="noopener noreferrer"`, posé par
`sanitizeArticleBody`, zones d'image `<area>` comprises, 1.12.0 ; issue #24 : cliqué dans la page, il remplaçait FriRSS,
sans barre d'adresse pour revenir en app installée ; une ancre interne `#…`
reste dans la page : l'article complet la rend `#id` quand sa cible y est
(Readability écrivait `<page>#id`, et un intertitre de JFrog, Node.js ou
Tailscale ouvrait la source dans un nouvel onglet), sinon `<page>#id`, qui
ouvre la source à cette ancre ; l'ancre d'un intertitre vers lui-même est
déroulée, son texte reste sans lien et sa cible (`id`, `name`) reste dans la
page — le sommaire de Home Assistant garde ses 47 cibles (1.12.0-r2,
`keepAnchorsInPage`) ; un intertitre que la garde de non-perte remet porte
aussi l'ancre visée du bloc qu'il ouvre (`<div id="41-…">` autour de son
`<h4>` : 37 liens sur 38 d'un article d'OpenAI ouvraient la source, 1.12.0). Toucher ou cliquer un lien `#…` fait défiler le volet
jusqu'à la cible cherchée dans le corps de l'article seul (pas un élément de
l'app), sans entrée d'historique : sur Android, la couche de l'article ne se
ferme plus (le saut de fragment du navigateur émettait un `popstate`) ; sans
cible dans l'article, la source s'ouvre à cette ancre dans un nouvel onglet
(`src/lib/inPageAnchor.ts`). La cible tient ensuite en place pendant que les
images se chargent (10 s au plus) : une image sans dimensions arrivée au-dessus
poussait la note visée 512 px plus bas (1.12.0). Tout s'arrête au premier geste
(molette, doigt, souris, touche) ou défilement, et la compensation du
navigateur (`overflow-anchor`) est coupée pendant ce temps pour ne pas corriger
deux fois. Un lien vide (`href=""` ou `#`) ne fait rien :
il rechargeait FriRSS, ou fermait l'article sur Android (1.12.0). **Un appel de
note** (« 1 », « [12] », « * ») ouvre sa note **en bulle** à côté de lui
(`src/lib/footnote.ts`, `NoteBubble.tsx`, 1.12.1), d'après les règles du serveur
(`callsNote`), plus les noms de Word et une note qui renvoie à son appel
(WordPress) ; Échap, un clic à côté ou le retour Android la ferment. Le lien de
retour (« ↩ », « ↑ a et b ») y est retiré, un renvoi vers une autre note y reste en
texte. Dans le texte d'un flux, FreshRSS rend ces liens absolus et renomme leurs
cibles (`data-sanitized-id`) : la bulle et le saut les reconnaissent (1.12.1) ;
l'article d'origine s'ouvrait. **Reste un saut** ce qui ne se découpe pas sûrement : plus de 1500
caractères, un bloc partagé par plusieurs notes, une case de tableau, ou un
paragraphe suivi d'un autre qui pourrait être sa suite. Un clic avec une touche de modification garde le
comportement du navigateur) —, blocs de code et citations stylés. Mode Focus
(article seul : il masque la barre latérale et la liste, sans plein écran du
navigateur — les libellés disaient « plein écran » jusqu'en 1.8.0, puis
« pleine largeur » jusqu'en 1.11.3, que la colonne de lecture limitée
démentait) au double-clic, sauf sur téléphone, où le Focus ne change rien à
l'écran (un double toucher dans la marge l'allumait en douce). Fermer
l'article le quitte, comme Échap ; sans article malgré tout, le volet vide
offre un bouton « Quitter le mode Focus » (sinon, sur iPad en paysage, aucune
sortie au doigt). Contenu bidirectionnel rendu dans son sens propre.

- **Sens d'écriture du corps** (1.12.0, `needsRtl` de
  `src/lib/textDirection.ts`, appliqué par `sanitizeArticleBody`) :
  `dir="auto"` suit le premier caractère fort, et un paragraphe arabe qui
  commence par « Meta » ou « Huawei » partait de gauche à droite (vu dans un
  flux tech arabe). Deux règles du navigateur comptent aussi, relevées dans
  Chromium 159 et conformes à la norme HTML : le `dir="auto"` d'un élément
  **ignore ses descendants qui portent un `dir`** (`auto` compris), et sans
  caractère fort il donne `ltr`. Le conteneur du corps, `dir="auto"` sur des
  blocs qui ont tous le leur, restait donc de gauche à droite pour un article
  arabe (listes, tableaux, images). Désormais `rtl` est posé là où il manque,
  et **jamais `ltr` sur le corps ni sur un bloc** : des noms de produits
  latins ne prouvent pas qu'un texte n'est pas arabe.
  - **Le conteneur** reçoit `rtl` quand la majorité des lettres du corps
    affiché l'est (4 000 premiers caractères, code exclu), sinon `auto`.
    Calculé avec le HTML du corps (`buildArticleBody`, mémoïsé) : flux,
    article complet ou traduction affichée ; le fantôme du balayage fait de
    même.
  - **Un bloc** (`p`, `h1`–`h6`, `li`, `blockquote`, `figcaption` sans `dir`
    de la page) reçoit `rtl` quand trois conditions sont réunies : ce qui
    l'entoure est de droite à gauche (le bloc parent, sinon le corps), son
    `auto` donnerait `ltr`, et la majorité de ses lettres est arabe (1 000
    premiers caractères, hors code et hors blocs imbriqués ; une citation
    faite de paragraphes se juge sur eux, et s'ouvrir en arabe lui suffit,
    même si les noms latins y sont plus longs). Un bloc sans lettre ni chiffre
    (une image) suit aussi ce qui l'entoure ; avec des chiffres il reste en
    `auto` : « +41 22 » se lirait « 22 41+ ».
  - **Dans un corps `rtl`**, un `pre` qui contient un `code`, ou sans aucun
    caractère arabe, reçoit `ltr` (un poème arabe garde son sens) ; le texte
    sans caractère arabe d'une cellule ou d'un `div` simple (sans bloc
    dedans, hors d'un lien) est isolé dans un `<bdi dir="ltr">`
    (« Galaxy S26+ » se lisait « +Galaxy S26 »), la cellule et le tableau
    restent `rtl`.
  - **Dans une traduction** (`translated`), le `dir` de la page d'origine ne
    compte plus : il valait pour l'autre langue.
  Limites : dans un article latin, un paragraphe arabe qui commence par un mot
  latin reste de gauche à droite, une citation arabe faite de paragraphes garde
  sa barre à gauche, et un paragraphe anglais qui commence par un nom arabe
  reste de droite à gauche, comme avant. Dans un article surtout arabe, une
  phrase anglaise qui cite un passage arabe plus long qu'elle passe de droite à
  gauche (rien ne la distingue de « Meta تطلق… ») ; un article anglais écrit
  sans paragraphes (`div`) qui cite un long texte arabe aussi.
  Écritures de droite à gauche : hébreu, arabe (persan, ourdou…), syriaque,
  thâna, n'ko, samaritain, mandéen, adlam, rohingya, par plages de code.
  Titres de la liste, cartes, titre du volet et résumé IA ne changent pas
  (un premier essai qui posait `rtl` partout a été retiré : le corps arabe
  passait de gauche à droite).

- **Où** : `src/components/ReadingPane/ReadingPane.tsx`, `src/utils/sanitizeHtml.ts`,
  `src/lib/articleBody.ts` (fabrication du corps), `src/lib/readingBody.ts`
  (ce qui est montré, et quand), `src/lib/imageAspect.ts` (réservation de la
  place des images), `src/lib/heroWarm.ts` (réchauffage des images en avant),
  `src/lib/readProgress.ts`
- **Fermeture** (1.8.0) : Échap est écouté par le formulaire, pas par le seul
  champ — après un envoi par la loupe, le focus y reste et Échap ne fermait
  plus rien —, et le focus revient au bouton « Rechercher » (noté au premier
  rendu de `SearchBar`). L'en-tête dit « Recherche : … » (`articleList.searchHeading`,
  le nom ; « Rechercher » est le verbe du bouton) et la pastille de non-lus de
  la vue se tait pendant une recherche.
  **Le titre dit où l'on cherche** (1.12.1) : « Recherche dans Orbite : lune »
  dans un flux, une catégorie, une étiquette, « À lire plus tard » ou Favoris
  (`articleList.searchHeadingIn`) ; « Recherche : lune » partout ailleurs, « Non
  lus » compris, où la recherche prend aussi les lus. En allemand, polonais,
  ukrainien et chinois le nom est entre guillemets, pour ne pas avoir à
  l'accorder. Deux lignes au plus ; sur téléphone, 124 px de large, sinon les
  boutons voisins rétrécissaient (40 à 22 px à 375 px). Un nom coupé se lit en
  entier dans l'infobulle et, sur téléphone et tablette, sur la ligne des
  résultats (« 12 résultats · Orbite », `SearchScanBar`).
- **Ce que le volet montre** (1.4.10) : `src/lib/readingBody.ts`
  (`readingBodyKind`, `showsSkeleton`, `showsReadingTime`), testé à part.
  L'extraction si elle est là, **sinon le contenu du flux** — qui est déjà en
  mémoire, arrivé avec la liste — et le **squelette** seulement quand il n'y a
  réellement rien à montrer : un flux sans contenu (texte ni image ; un
  `<p>&nbsp;</p>` ne compte pas) dont on attend l'extraction. Sans extraction
  automatique, un article vide reste vide : pas de squelette que rien ne
  viendrait remplacer. Avec elle aussi, une fois l'extraction réglée pour cet
  article (`autoExtractComing`) : échouée, ou extrait retiré par « Contenu
  RSS » — un flux sans corps montre alors son contenu vide, sans squelette
  (campagne 1.11.5-r3, anomalie 16 : il tournait sans fin).
  **Un extrait qui n'a pas la moitié du texte du flux n'est pas montré**
  (1.9.0, `extractWorthShowing`, appliqué par `readingBodyKind` ET
  `displayedHtml`, donc corps, fantôme et traduction) : c'est un morceau de la
  page, pas l'article complet — sur le CERT-FR, l'extraction ne gardait que la
  section « Solutions » quand le flux portait l'avis entier, et rien ne le
  signalait. Le flux reste affiché. Comptés : le texte visible, balises
  retirées, entités décodées. La moitié tolère l'extrait légitimement plus court (le flux répète
  souvent titre et chapeau). **Ni un extrait qui ne contient pas le texte du
  flux** (troisième round) : sur un billet très court (Simon Willison,
  ~160 caractères), Readability rendait la colonne du site (« This is a
  beat… », « Sponsor me »), plus longue que le flux — la moitié laissait
  passer. Mesure : la part des mots **distincts** du flux (trois lettres ou
  chiffres au moins, adresses retirées, entités décodées) retrouvés dans
  l'extrait ; sous **un cinquième** (`FEED_MIN_SHARED`), le flux reste. Pas de
  jugement sous **20 mots distincts** (`FEED_MIN_WORDS`) : trop peu pour
  conclure. Les adresses sont retirées parce que le flux d'un agrégateur
  (Hacker News : « Article URL », « Comments URL ») n'est fait que de liens.
  **Écritures sans espaces** (chinois, japonais, thaï, lao, khmer, birman ;
  relecture du troisième round) : un « mot » y était une proposition entière,
  et deux rédactions du même article n'en partageaient aucune — la page
  légitime n'était pas montrée. Elles se comparent sur des **paires de
  caractères voisins** (bigrammes), au même seuil. **Autre langue** : un
  extrait d'une autre écriture, ou d'une autre langue reconnue (mots-outils
  de fr, en, de, es, it, nl, pt, pl, sur les 4 000 premiers caractères), sous
  le seuil mais au moins **deux fois plus long** que le flux
  (`FOREIGN_MIN_LENGTH`) est montré : la garde vise l'habillage d'un même
  site, pas une traduction ; un habillage d'une autre langue à peine plus
  long reste écarté. **Entités** : toutes les entités nommées sont décodées
  (`&oslash;`, `&szlig;`, `&lstrok;`, grec, cyrillique par table ; les autres
  par le navigateur) — elles devenaient des blancs et coupaient leur mot.
  **La réponse est gardée** pour les huit derniers couples flux / extrait :
  le volet pose la question plusieurs fois par rendu, et la barre de
  progression re-rend le volet à chaque pas (5,5 ms par mesure sur 170 Ko) ;
  `showingExtract` est en outre mémorisé dans le volet
  (`ReadingPane.extractMemo.test.tsx`). Remesuré sur les 116 pages
  (2026-11-06) : aucune ne change.
  Mesuré (2026-11-06) sur 116 pages réelles dont le flux était connu : le
  billet en cause 13 %, une page d'abonné LWN 16 % ; un vrai extrait 54 % et
  plus, sauf Ars Technica, 24 à 39 % — l'extraction y perdait alors le
  chapeau, que porte le flux, mais gardait la suite, et restait montrée (le
  chapeau est rendu depuis la réunion du corps réparti en blocs, plus bas :
  la part ne peut que monter). Deux textes sans
  rapport se partagent 10 à 20 % de mots courants. Sur les extraits
  d'avant ce round, la garde écarte les deux billets de Simon Willison et les
  deux pages d'abonné LWN ; sur ceux d'après, seulement LWN (le nettoyage du
  serveur retire désormais la colonne) ; aucune autre des 116 pages ne
  change. **La garde ne vaut que pour l'extraction
  automatique** (relecture 1.9.0, `extractShown`, `forced`) : quand le
  lecteur demande lui-même l'article complet (bouton, palette, « Réessayer »,
  `extractForcedFor` dans le volet), l'extrait s'affiche même court — avant,
  rien ne changeait à l'écran et le bouton passait pourtant à « Contenu RSS ».
  **Le bouton, sa version mobile et la palette suivent ce qui est réellement
  montré** (`showingExtract`) : un extrait automatique écarté laisse
  « Article complet », qui le montre. La demande s'oublie en changeant
  d'article. **Le résumé IA porte sur le même texte** que le corps
  (`displayedHtml` avec `forced`) : il résumait l'extrait écarté sous un corps
  qui affichait le flux (`ReadingPane.extract.test.tsx`,
  `ReadingPane.ai.test.tsx`).
- **Pourquoi ce changement** : jusqu'ici, un flux à extraction automatique
  affichait le squelette gris tant que le texte complet n'était pas revenu,
  *alors que le contenu du flux était disponible*. L'application montrait un
  simulacre de chargement en tenant du vrai texte — c'est ce qui lui donnait
  son air de charger sans arrêt, en PWA iOS surtout, où l'on balaie vite. Le
  fantôme de balayage suit la même règle (et consulte `peekExtract`, donc il
  montre l'extrait quand le préchargement l'a déjà ramené) : il n'y a plus
  d'article gris ni pendant le geste ni après.
- **Bascule flux → extraction** : une **seule** réécriture d'`innerHTML`, sur
  le même nœud, sans animation — `reading-body-enter` ne joue qu'au montage, et
  le nœud ne se démonte plus. L'image d'en-tête : `displayedHtml()` réinjecte
  celle du flux quand l'extraction ne porte pas **la même photo, à la taille
  près** (`imageIdentity`, `src/lib/imageIdentity.ts` — par son `src` ou une
  adresse de son `srcset`, REG-227). « À la taille près » : seuls les
  paramètres de taille sortent de la requête (`w`, `h`, `width`, `height`,
  `resize`, `fit`, `quality`, `q`, `dpr`), avec le suffixe `-1200x675` de
  WordPress et la signature (`key`, `sig`) d'une taille demandée ; tout autre
  paramètre — `step`, `id`, `crop`, `format` — est l'identité de l'image
  (relecture 1.9.0). Frandroid donne au flux
  `…-1200x800.jpg?resize=1200,675&key=…` et à la page `….jpg?resize=1200&key=…` :
  comparées telles quelles, la photo s'affichait deux fois. Quand l'extraction
  porte la photo à la même adresse, l'URL ne change pas et le navigateur ne
  repart pas la chercher ; à une autre taille, c'est celle de l'extrait qui
  reste, chargée à la bascule. Une autre photo, ou une image servie par un
  script dont la requête est l'identité (`image.php?id=…`), est réinjectée
  — sauf dans deux cas (REG-245, 1.9.0), pour CE SEUL usage (l'identité
  stricte, qui décide des doublons de l'extraction, ne change pas) :
  l'extrait **ouvre sur une image** (`opensOnImage` : une photo avant son
  troisième bloc de texte — un bloc compte pour son texte visible, au moins
  20 caractères, quelle que soit sa première balise (`<p><strong>`,
  `<p><span>`, `<div>`) : une date, « | », une signature n'en sont pas ; une
  photo a une taille connue d'au moins 100 px — attributs, `srcset` à
  largeurs, taille dans l'adresse —, et n'est ni un `.svg`, ni un pixel de
  suivi, ni un avatar ou un logo par son nom : relecture) : c'est l'image d'en-tête de
  l'article, celle du flux n'est pas remise, même une autre photo (la
  vignette carrée 500×500 du flux d'Ars ne s'ajoute plus au-dessus de la
  photo paysage de la page) ; ou l'extrait porte **la même photo sous une
  autre adresse du même hôte** (`sameLeadPhoto` : même chemin hors
  recadrage, taille, format et signature — `crop=` de The Verge, le suffixe
  `__1200_678__8-48-2066-1208` de Les Numériques, dont le flux donne
  `…serveurs.jpg` : REG-247 ; deux noms différents au même suffixe restent
  deux photos —, ou le
  numéro de l'image du flux — le segment qui suit `images/`, sinon le
  dernier nombre de son nom de fichier, de six à neuf chiffres, ni une date
  ni une heure — à la fin d'un nombre de l'adresse d'UNE SEULE image de
  l'extrait — `/v1/images/2471365/raw` et
  `/b7c53e582471365/1600x900/smart/…` de Clubic). The Verge et Clubic
  montraient la photo d'en-tête deux fois. ⚠️ Un numéro de dossier
  (l'article chez Les Numériques, le site chez Squarespace,
  `v<horodatage>` chez Cloudinary) est commun à toutes les photos d'un
  article : le prendre pour celui de la photo faisait perdre la photo du
  flux (relecture, Les Numériques). Dans le doute, elle est remise. Épinglé par
  `src/lib/articleBody.test.ts` et `ReadingPane.body.test.tsx`.
  **Un flux fait d'une image seule, face à un extrait qui ouvre sur
  l'habillage** : la BD de xkcd revient en tête, avec sa bulle (`title`). La
  page de xkcd n'a ni `<article>` ni `<main>`, Readability y lisait
  l'habillage (bandeau « Selected Comics », pied), qui ouvre sur une image,
  et l'article complet perdait la BD (1.12.0, #5). Les deux conditions sont
  requises : le flux n'a aucun texte visible (le 💾 d'une pièce jointe mis à
  part) et son image n'est ni un pixel, ni une icône par son nom, ni déclarée
  sous 100 px, ni l'image d'une pièce jointe de FreshRSS (`.enclosure`) ; et
  l'image sur laquelle l'extrait ouvre est un **bandeau** (largeur au moins
  trois fois la hauteur : 520×100) ou une **image liée vers une autre page**.
  Un flux réduit au titre avec la vignette de sa pièce jointe, un photoblog,
  une galerie, un pixel sans taille gardent REG-245 : leur image n'est pas
  posée en double devant la photo de la page (relecture). ⚠️ L'habillage
  reste après la BD : un parasite, pas une perte.
- **Pastille « x min »** : affichée dès qu'il y a un corps, sur le contenu
  **montré** ; sa valeur grandit donc quand l'extraction arrive. Elle n'était
  auparavant cachée que parce qu'il n'y avait rien à mesurer sous le squelette.
- **Traduction** : le titre et le corps peuvent être remplacés par leur
  traduction, rebâtie par la même chaîne (`buildArticleBody`) — voir
  « Résumés et traductions par IA », « Traduction de l'article ».
- **Fabrication du corps** (1.4.10) : `src/lib/articleBody.ts` tient toute la
  chaîne — contenu choisi (extrait ou flux, image d'en-tête du flux réinjectée
  si l'extraction l'a perdue), façades vidéo, assainissement, `aspect-ratio`
  réservé, chargement différé au-delà des deux premières images, direction par
  bloc. Elle vivait dans le composant et tournait à **chaque rendu**.
  `reserveImgAspect()` (`imageAspect.ts`) tire ses dimensions des attributs
  `width`/`height` de l'image, puis — depuis la 1.4.10 — des mesures relevées
  par le réchauffage en avant. Sans l'une ni l'autre, l'image ressort intacte.
  Une taille minuscule (2 pixels ou moins des deux côtés) n'est pas un format
  (1.12.1) : une image de mesure d'audience qui ne se charge pas laissait un
  grand carré vide. Elle reçoit `aspect-ratio: auto`, sinon le navigateur tire
  le même carré des attributs. Une vraie photo au faux 1 × 1 s'affiche entière.
  **Une balise qui porte `is="…"`** garde son contenu (1.12.0) : avec
  `RETURN_DOM`, DOMPurify retirait la balise entière, texte et photo compris.
  L'attribut est vidé avant lui, pour toutes les passes (`parsedDocument.ts`).
  **Aucun son sans un geste** (1.12.0) : un `<audio autoplay>` sans commandes
  jouait à l'ouverture, sans rien pour l'arrêter ; il ne part plus seul et a
  ses commandes. Une vidéo `autoplay` sans `muted` part muette, avec ses
  commandes ; une vidéo muette en boucle (un GIF converti) ne change pas.
  **Un `<dialog open>`** rejoint le fil du texte (1.12.0, `index.css`) : le
  navigateur en faisait une boîte opaque posée sur le paragraphe suivant.
  Fermé, il reste caché.
  ⚠️ **Chaque document analysé est vidé après usage** (`src/lib/parsedDocument.ts`,
  1.8.0, `parsedDocument.test.ts`) : `releaseDocument` (jamais le document de
  l'app) et `purifyToString` (DOMPurify en `RETURN_DOM`, `innerHTML`, puis
  vidage), utilisés par les trois sanitiseurs, le repli d'extraction et la
  traduction (`plainText`, `segmentArticle`, dont `apply` réanalyse le HTML au
  lieu de garder le premier document). Chrome garde en mémoire tout document
  analysé qui porte une `<video>` (lecture à distance) ou une
  `<picture><source media>` (requête média), même sans plus aucune référence :
  20 sur 20 retenus, 0 une fois vidés ; 434 documents et 365 000 nœuds au bout
  d'une préparation hors ligne de 6 600 articles, un de plus à chaque
  affichage d'un article à vidéo. Tout nouveau `DOMParser` ou
  `DOMPurify.sanitize` en chaîne doit passer par là.
  **Toute la passe tourne sur l'arbre** que DOMPurify vient d'assainir, avant
  son unique sérialisation (`sanitizeArticleBody`, `RETURN_DOM` puis
  `innerHTML`) : chargement différé, `dir="auto"` (sur `p`, `h1`–`h6`, `li`,
  `blockquote`, `figcaption` sans `dir`) et `aspect-ratio` dans le hook
  `afterSanitizeAttributes`, actif le temps de cet appel seulement ; puis
  le sens de chaque bloc et du corps sur l'arbre assaini (voir *Sens
  d'écriture du corps*) ; puis retrait des paragraphes vides (blancs, `&nbsp;`,
  `<br>`) et des `<br>` / blancs de tête ; puis les publications de Reddit
  (voir *Publications de Reddit* ci-dessous) ; puis chaque autre tableau
  extérieur passe dans un `<div class="article-scroll-x">` (`wrapTables`,
  second round — voir *Tableaux larges et code* ci-dessous) ; puis les listes
  (voir *Listes* ci-dessous). **Plus aucun motif sur le HTML
  après l'assainisseur.** Sur les attributs, la
  passe ne crée que `style`, `dir` et `loading`, par un simple `setAttribute`
  : l'attribut s'ajoute **après** les autres (le `style` d'une image venait
  avant en tête), un `style` existant est complété sur place
  (`border:0;aspect-ratio:4/3`), et un `loading="eager"` (ou toute autre
  valeur) d'une image au-delà des deux premières est remplacé par `lazy` à sa
  place. **`sizes="auto, …"` perd son `auto`** (1.9.0, REG-248 — `<img>` et
  `<source>`) : avec `loading="lazy"`, `auto` fait choisir la variante du
  `srcset` d'après la largeur de l'image avant son chargement, 300 px par
  défaut puisque `.article-content img` est en `width: auto`, et la variante
  choisie fixe ensuite sa largeur naturelle — l'en-tête et les schémas du
  blog de GitHub (et les images différées de Frandroid) restaient à 300 px
  dans un volet de 700 (mesuré dans Chrome : 300 → 700 px). Le reste de la
  liste demeure (`(max-width: 1000px) 100vw, 1000px`), `auto` seul devient
  `100vw` ; un `sizes` sans `auto` en tête (`34px` d'un avatar, `calc(…)`)
  n'est pas touché. Valeur remplacée sur place, comme `loading`. Côté volet,
  donc valable aussi pour le contenu du flux et les extraits déjà gardés.
  Elle ne retire ni ne repose **jamais** un attribut existant :
  DOMPurify garde des noms `data-*` que le parseur HTML accepte mais que la
  vérification de nom XML refuse (`data-a×b`), et les reposer
  (`setAttributeNS`, pour garder `dir` en tête) levait `InvalidCharacterError`
  sur les moteurs à l'ancienne règle (jsdom, Safari et Chrome anciens) —
  l'exception remontait jusqu'à la seule frontière d'erreur de l'application,
  un article de flux la faisait tomber. Le fantôme de balayage
  (`ReadingPane`) prend la même passe avec `eagerImages: Infinity` :
  format réservé, paragraphes vides et sens par bloc, sans chargement
  différé. Un corps sans aucune balise sort désormais
  sérialisé (`&` → `&amp;`), au lieu d'être rendu tel quel ; le rendu est le
  même. Pièges corrigés en 1.7.0 : c'étaient des motifs sur le HTML sérialisé.
  Ceux de `dir`/`loading` n'avaient pas de borne après le nom de balise —
  `<pre>` devenait `<p dir="auto"re>` et `<picture>` `<p dir="auto"icture>`
  depuis la 1.4.0. Tous trouvaient aussi `<p` ou `<img` dans une valeur
  d'attribut, là où le sérialiseur n'échappe pas `<` (jsdom, navigateurs
  d'avant 2025) : le `style="…"` posé sur un `<img` écrit dans un `title`
  refermait la valeur et faisait d'un `onmouseover=` un vrai attribut du lien,
  après DOMPurify ; le ménage des paragraphes vides se refermait sur le `<p`
  d'un `alt` et avalait le `src` et le balisage suivant. Ne pas y revenir.
  Tests : `articleBody.test.ts`, `sanitizeHtml.test.ts`, `imageAspect.test.ts`.
- **Piège majeur — l'objet `dangerouslySetInnerHTML` doit garder son identité**
  (1.4.10). React 19 n'écarte une prop que si `nextProp === lastProp`, puis
  réaffecte `innerHTML` **sans comparer `__html`**. Un littéral
  `{{ __html: … }}` écrit dans le JSX est un objet neuf à chaque rendu : le
  corps entier était reconstruit, chaque `<img>` détruite puis recréée, et donc
  blanche le temps de recharger. Comme le volet re-rend à chaque événement de
  défilement, cela produisait un clignotement violent en PWA iOS sur les flux à
  extraction automatique. Le corps, la façade vidéo d'en-tête et le squelette
  passent maintenant par des objets **mémoïsés** (`SKELETON_PROP` est même une
  constante de module). Mémoïser la seule chaîne n'y suffirait pas : c'est
  l'objet qui doit survivre. Le défaut existait depuis le passage à React 19
  (1.4.5) — React 18 comparait la chaîne et le masquait ; les 1.4.7 et 1.4.9
  l'ont rendu visible en faisant enfin aboutir l'extraction, donc en peuplant
  les articles d'images. Garde-fou :
  `src/components/ReadingPane/ReadingPane.body.test.tsx`.
- **Barre de progression** : `src/lib/readProgress.ts`. La mesure est coalescée
  sur `requestAnimationFrame` — une par image affichée, plus une par événement
  de défilement : chacun lisait `scrollHeight`/`clientHeight` (recalcul de mise
  en page forcé). La barre suit le défilement elle-même (1.12.1,
  `ReadingProgress.tsx`) : son état, tenu par
  le volet, redessinait tout l'article ouvert à chaque image. Un article
  plus court que la fenêtre affiche 100 %, pas 0 % : il est lu dès qu'il est là.
- **Morphing du titre** (1.4.5) : `src/lib/viewTransition.ts`. Le titre de la
  ligne cliquée et celui du volet portent le même `view-transition-name` le
  temps de la transition ; le navigateur anime le passage de l'un à l'autre.
  **Uniquement en 2 panneaux et en grille, sur desktop** : là, la liste est
  remplacée par le volet. En 3 panneaux les deux titres coexistent et se
  disputeraient le nom (le navigateur saute alors la transition) ; sur mobile,
  `MobileStack` garde la liste montée derrière **et** anime déjà la navigation.
  Sans support navigateur, ou sous mouvement réduit, il ne se passe rien.
  `flushSync` est indispensable : sans commit synchrone, le navigateur
  photographie deux fois l'ancien état.
- **Mouvement** (1.4.5) : l'article entre avec un léger déplacement vertical
  **dans le sens de la navigation** — un article situé plus haut dans la liste
  entre par le haut (`data-enter` posé sur l'élément avant le redéclenchement
  de l'animation). Position inconnue (recherche, ouverture directe) : sens par
  défaut, on n'invente pas un mouvement. Le corps porte `reading-body-enter`,
  qui ne joue **qu'au montage** de ce nœud : changer d'article réutilise le
  même élément, et la bascule flux → extraction aussi (elle ne réécrit que le
  contenu). Le seul montage réel qui reste est la sortie du squelette, pour les
  articles dont le flux ne livre rien.
- **Balayage d'un article à l'autre** (mobile et tablette) : le geste
  horizontal fait glisser l'article suivant ou précédent. Pendant le geste, un
  **fantôme** (`swipe-ghost`, un `<div>` DOM construit à la main dans
  `ReadingPane`, hors de React pour qu'aucun rendu ne vienne saccader
  l'animation) porte l'article visé. À l'arrivée, le vrai article est commité
  en `flushSync` **derrière** le fantôme, qui ne se fond qu'ensuite : sans ce
  maintien, le fondu découvrirait un article encore vide.
  **Le geste lit la vitesse du doigt** (1.11.2, `src/lib/swipeGesture.ts`,
  partagé avec le tiroir et la feuille du bas) :
  - **validé** par la distance (20 % de la largeur, comme avant) **ou** par un
    coup vif de 24 px au moins, comptés une fois le sens du geste décidé
    (environ 36 à 44 px de course du doigt en tout ; 0,4 px/ms, mesuré sur
    les 100 dernières ms) ;
    **annulé** si le doigt repart en sens inverse avant de se lever ;
  - **le relâcher dure le temps de finir la course à cette vitesse**, entre 160
    et 300 ms (280 pour un retour), au lieu de 300 ms fixes ; le verrou du geste
    suit cette durée ;
  - **pas de saut** quand le sens est décidé (la course déjà faite est
    retranchée) ;
  - **résistance** au premier et au dernier article, et pour un geste inversé
    après le rendu du fantôme (`rubberBand`) : la page ne part plus dans le
    vide, et un geste inversé ne peut plus ouvrir l'article du mauvais côté ;
  - **un doigt posé pendant le glissement précédent n'est plus perdu** : le
    geste commence au premier mouvement qui suit la fin de l'animation ;
  - **deux doigts rendent le geste au zoom** : `touch-action: pan-y pinch-zoom`
    sur le volet (sans `pinch-zoom`, `pan-y` interdisait aussi le zoom, pourtant
    voulu), et un second doigt annule le balayage en cours ;
  - **mouvement réduit** : l'article change sans glisser.
  Le tiroir (`MobileDrawer`) se ferme de même d'un coup de doigt (ou tiré d'un
  tiers), sans saut, et se relâche en 280 ms. Fermé, il n'a pas d'ombre (elle
  débordait en bande grise au bord gauche de la liste) ; en se fermant, il la
  garde jusqu'à sa sortie. Une fois sorti, il est masqué avec son voile
  (`visibility`) : Safari sur iPhone teinte la bande de l'heure d'après ce qui
  touche le bord de l'écran, et y gardait la couleur du thème d'avant
  (1.12.0). Tant que les Préférences sont ouvertes, la bande garde l'ancienne
  couleur : elle change en les fermant. La ligne balayée
  (`SwipeableArticleRow`) revient en 250 ms et **marque le seuil** : passé
  80 px, l'icône de l'action fait un petit sursaut (`data-armed`). Elle ne lit
  **pas** la vitesse : ce geste écrit, un coup de doigt involontaire ne doit
  rien déclencher.
  **Le fantôme montre ce que le rendu montrera** (`swipeGhost.tsx`, 1.10.0) :
  `dir="auto"` sur le titre, le sens du corps et de chaque bloc comme dans
  l'article (*Sens d'écriture du corps*), mêmes marges que
  l'`<article>`, colonne de lecture limitée de l'appareil, et le
  bouton « Résumer » après les étiquettes (`SummarizePill`, 1.12.1), ou la boîte
  « Résumé IA » en cours quand un résumé automatique partira (`AiSummary`) —
  les vrais composants, dans une racine React à part, inerte, démontée avec le fantôme
  (`removeSwipeGhost`). Sur iPhone, un texte arabe ne se calait à droite
  qu'après le geste et la boîte surgissait à l'arrivée (REG-254). Les étiquettes
  du lecteur et les mots-clés y sont aussi (1.12.0, `ArticleTags`, le composant du volet) :
  elles surgissaient au lâcher et le texte descendait de 45 px. L'icône du flux
  (`FeedFavicon`, selon le réglage) et l'auteur tiré de l'article complet
  (`displayAuthor`) aussi (1.12.1) : le nom du flux se décalait au lâcher.
  **Un geste né dans un bloc qui défile de côté lui revient** (second round,
  `src/lib/horizontalScroller.ts`) : tableau enveloppé, `<pre>`, tout
  élément entre le doigt et le volet dont `overflow-x` est `auto`/`scroll` et
  qui déborde. Le balayage prenait tout geste horizontal et l'annulait
  (`preventDefault`) : au doigt, même un `<pre>` défilant ne défilait pas.
  Seulement **dans le sens où le bloc peut encore défiler** (sens inversé de
  droite à gauche) : arrivé au bout, le geste qui va plus loin redevient un
  balayage. Le bloc porte `overscroll-behavior-x: contain`
  (`ReadingPane.extract.test.tsx`, `horizontalScroller.test.ts`).
- **Tableaux larges et code** (second round, `wrapTables` dans
  `sanitizeHtml.ts`, `.article-scroll-x` dans `index.css`) : un tableau plus
  large que la colonne était coupé à droite, sans défilement
  (`table { width: 100% }` sans enveloppe) — à 320 px, 398 px de tableau dans
  288. Chaque tableau extérieur est enveloppé d'un bloc qui défile de côté ;
  le tableau garde au moins la largeur de la colonne. Le `<code>` en ligne
  d'un paragraphe se coupe quand il déborderait (`overflow-wrap: break-word`),
  pas celui d'un `<pre>`, qui défile. Dans une cellule de tableau, il ne se
  coupe pas (`white-space: nowrap`) : c'est le tableau qui défile
  (`inlineCodeWrap.test.ts`).
  **Un mot trop long ailleurs** (1.10.0) : `.article-content`
  porte `overflow-wrap: break-word`, hérité par paragraphes, listes, liens et
  citations. Une adresse de 110 caractères sans trait d'union sortait de la
  colonne de lecture limitée (et d'un téléphone de 375 px) et le volet la
  rognait. Mesuré dans Chrome contre la feuille construite : adresse en
  paragraphe, lien et liste à 384 px, 661 px avant, dans la colonne après ;
  tableau `Option | Description` à 288 px inchangé (414 px, défile, code sur
  une ligne) ; `<pre>` inchangé (défile). Garde-fou : `inlineCodeWrap.test.ts`.
  ⚠️ **Pas `overflow-wrap: anywhere`** (première version de ce correctif, relecture
  du second round) : `anywhere` réduit la largeur min-content, et un tableau
  qui contient du code se tassait dans la colonne au lieu de défiler.
  `break-word` seul ne suffit pas non plus pour une option de ligne de
  commande : le texte se coupe toujours après un trait d'union. Mesuré dans
  Chrome sans interface contre la feuille construite, colonne de 288 px,
  tableau `Option | Description` avec `--experimental-network-imports` :
  `anywhere`, pas de défilement et code sur 5 lignes ; `break-word`, pas de
  défilement et 4 lignes ; avec `nowrap` en cellule, l'enveloppe défile
  (400 px dans 288) et le code tient sur une ligne. Un petit tableau ne
  défile pas, et le code d'un paragraphe reste dans la colonne.
  Un bloc `<pre><code>` dans une cellule garde ses retours à la ligne (1.12.0 :
  le `nowrap` de la cellule mettait toutes ses lignes bout à bout).
  **Au clavier** (1.12.0, `inSidewaysScroller`) : quand le focus est dans un
  tableau ou un `<pre>` qui déborde, ← et → le font défiler, au lieu d'ouvrir
  un article ; ↑, ↓ et les lettres gardent leur raccourci. Tab atteint un tel
  bloc dans Chrome ; dans Safari, ce n'est pas vérifié.
- **Listes** (1.12.0, `markLists` de `src/lib/articleLists.ts`,
  `.article-content :is(ul, ol)` dans `index.css`) : puces et numéros du
  navigateur (rond, cercle, carré selon le niveau, à droite en arabe). La
  remise à zéro de Tailwind les ôtait : l'ordre d'un classement, « voir
  l'étape 4 » et le numéro d'une note se perdaient. `start`, `reversed`,
  `value` et `type` (a, A, i, I) sont suivis ; un `type` passe de la liste à
  ses entrées, parce que `list-style: revert` l'annule sur la liste. Un numéro
  de trois chiffres ou plus élargit le retrait (`data-digits`).
  **Sans marque**, parce qu'elle ferait double emploi (`no-marker`) :
  - le sommaire de la page (une liste à puces dont chaque entrée n'est qu'un
    lien vers une ancre de l'article ; un sommaire numéroté garde ses numéros) ;
  - une liste à puces dont chaque entrée porte une image ou une vidéo (galerie,
    cartes), et toute liste dans un `<nav>` ;
  - des numéros déjà tapés qui se suivent (dans une liste d'une seule entrée,
    « 10-year bonds » n'en est pas un), une puce, un tiret ou un émoji déjà
    tapé en tête de chaque entrée ;
  - dans une liste à puces, une entrée vide, une case à cocher, une entrée qui
    n'est qu'une sous-liste ; et la seule entrée visible quand les autres sont
    vides (« Jay Peters » ou « Share: » chez The Verge, boutons vidés).
  Une liste de liens vers d'autres pages prend des puces : choix du mainteneur.
  Une entrée écrite dans l'autre sens que sa liste (« iPhone 17 Pro » dans un
  article arabe) a sa marque de son côté, dans la colonne (`:dir()`). Même
  règle pour le flux, l'article complet, la traduction et le fantôme.
- **Publications de Reddit** (1.12.0, `markPhotoTables`, `.photo-table`) : le
  flux met la photo et le texte dans les deux cases d'un tableau d'une ligne.
  L'image, bornée en %, ne réservait aucune largeur : 0 px à côté d'une longue
  adresse ou de code, un timbre sinon, à toutes les largeurs. Ce tableau précis
  (une ligne, deux `td`, une seule image liée et rien d'autre dans la première,
  du texte dans la seconde) s'empile : la photo au-dessus, à la largeur de la
  colonne (358 px à 390, contre 0 à 187), le texte dessous. Il n'a pas
  d'enveloppe qui défile ; un tableau de données du texte garde la sienne. Une
  icône liée à côté d'un texte passe aussi au-dessus. Pas touchés : tableaux à
  plusieurs lignes, image non liée, galerie d'une ligne.
- **Quand le fantôme s'efface** : câblé dans `ReadingPane.tsx`. On regarde les
  **trois premières** images du corps ; si elles sont déjà `complete` — ou si
  l'article venait du cache d'extraits — le fondu part tout de suite, sinon on
  attend leur `load`/`error`, avec un délai de garde de 1,5 s pour qu'aucun
  fantôme ne reste collé à l'écran. **Piège** : attendre le *décodage*
  (`HTMLImageElement.decode()`) plutôt que le chargement a été essayé pendant
  le cycle 1.4.10 et retiré avant publication — le fantôme restait bien plus
  longtemps sur iPhone, et le balayage paraissait bloqué.
- **Partager / copier le lien** (1.4.5) : `navigator.share()` là où l'API
  existe, sinon le presse-papiers avec un toast de confirmation. Le volet ne
  proposait que « ouvrir l'original » : dans la PWA iOS installée, envoyer un
  article à quelqu'un obligeait à l'ouvrir d'abord dans Safari. Un partage
  **annulé par l'utilisateur** (`AbortError`) n'affiche rien — ce n'est pas un
  échec.
- **Images** : `max-height: 80vh` avec `width: auto`. Sans plafond, une
  infographie verticale — courante en tech et en sécurité — occupait trois
  écrans et coupait la lecture en deux.
  **Exception, les images très hautes** (1.12.0, issue #46) : sous ce
  plafond, une image beaucoup plus haute que large rétrécissait en largeur
  dans la même proportion ; l'infographie de 300 × 5000 de l'issue sortait à
  43 px de large dans une colonne de 700, illisible. Une image au moins
  **2,5 fois plus haute que large** perd le plafond (classe `tall-image`,
  `src/lib/tallImage.ts`) : elle garde sa largeur naturelle, bornée à la
  colonne, jamais agrandie, et se lit en défilant, comme sur le site
  d'origine. Choix du mainteneur : la version simple, sans visionneuse ni
  zoom au clic. Le seuil laisse plafonnés les photos (paysage, portrait 2:3
  et 3:4, story 9:16) et les captures de téléphone (9:19,5 à 9:21, 2,33 au
  plus). Décision avant le chargement d'après les attributs `width`/`height`
  (en pixels seulement, pas `100%`), sinon la mesure du réchauffage — la
  même source que la place réservée, et la largeur annoncée borne la boîte
  (`--tall-w`) pour qu'elle ne prenne pas toute la colonne en attendant
  l'image ; puis les dimensions naturelles au chargement (écoute `load` en
  capture sur le corps, images différées comprises), dans les deux sens. Le
  fantôme du balayage fait de même. Jamais dans une carte de lien ni une
  façade vidéo, qui ont leur propre mise en page.
- **Largeur de colonne : aucune limite** — décision de l'utilisateur, prise à
  l'essai. La revue d'interface proposait un plafond, jugeant qu'en mode Focus
  sur un grand écran le texte s'étalait trop. Deux versions ont été livrées
  (44em fixe, puis un réglage à quatre valeurs) et les deux ont été rejetées :
  la colonne suit la largeur disponible du volet, qui est déjà bornée par la
  disposition. **Ne pas réintroduire de plafond sans nouvel élément.**
- **Piège majeur** : le profil DOMPurify `html: true` **retire `<iframe>` et
  `<svg>`**, silencieusement. Une icône SVG dans le HTML d'un article ressort
  vide — dessiner ces icônes en CSS. Ne **pas** élargir le profil : le HTML des
  articles vient de sources non fiables. Il retire aussi `<math>` : voir la
  ligne suivante.
- **Formules mathématiques en texte** (1.12.1, `src/lib/mathText.ts`) : une
  formule MathML s'écrit en texte simple **avant** l'assainissement, qui passe
  ensuite dessus comme sur le reste. Avant, DOMPurify l'effaçait avec son
  contenu : « Soit β = 0,2 le pas » s'affichait « Soit  le pas ».
  - **Forme** : indices et exposants en `<sub>` et `<sup>`, fraction
    `(a + b)/(2c)`, racine `√(x + 1)`, `(√x)²`, matrice `[a, b; c, d]`, équations
    alignées une par ligne, accents posés sur leur lettre. Le tout dans un
    `<bdi class="math-text" dir="ltr">`, qui garde son sens dans un article
    arabe et ne compte pas dans le calcul du sens de l'article. Une formule en
    bloc passe à la ligne si du texte la touche. Une longue formule se coupe en
    fin de ligne.
  - **Sécurité** : rien de la formule n'est recopié, ni balise ni attribut ; la
    sortie n'est faite que de texte, `<sub>`, `<sup>` et `<br>`. Profondeur (60)
    et nombre de nœuds (200 000 par document) bornés, comme la longueur d'une
    formule (20 000 caractères, sans les blancs) : au-delà, le texte seul, en entier. Le coût suit
    la taille de l'article : l'aperçu se calcule au chargement de la liste.
  - **Une seule fois** : le LaTeX d'une `<annotation>` ne reste que si la
    formule n'a que lui. FreshRSS retire la balise et laisse ce LaTeX à nu : il
    part s'il a les mêmes lettres et chiffres, dans le même ordre, ou des
    commandes sans un seul mot étranger à la formule. Quand la page montre la
    formule en image (Wikipédia), c'est l'image qui reste, sauf en texte seul.
    Le rendu visuel de KaTeX et de MathJax 2 part aussi : il est `aria-hidden`
    (FreshRSS le garde ; il renomme `class`), n'est fait que de `<span>` ou de
    `<nobr>`, et a exactement les lettres et chiffres de la formule, dans le même
    ordre sauf là où le rendu empile (fraction, racine, bornes).
  - ⚠️ **Dans le doute, les deux restent** : un mot, un lien ou un appel de note
    à côté d'une formule n'est jamais retiré, une phrase avalée par une formule
    jamais refermée non plus. Un agrégateur qui retire `aria-hidden` laisse donc
    voir les formules en double.
  - **Partout** : `displayedHtml` (volet, balayage, traduction), les trois
    assainisseurs et `sanitizeExtracted` (copies hors ligne) par `mathAsHtml` ;
    recherche, aperçu de la liste, durée et résumé par `mathAsPlain`, qui écrit
    `x_i` et `10^6`. Une formule seule dans son bloc ne part pas en traduction.
  - Tests : `src/lib/mathText.test.ts`.
- **Barre d'action (desktop) personnalisable** (1.9.0) : chacun des douze
  boutons se masque depuis Préférences → Mise en page ; sans aucun bouton,
  la barre disparaît et la progression passe en liseré en haut. Voir
  « Barres personnalisables sur desktop ».
- **Un bouton éteint est gris, un bouton allumé se voit sans sa couleur**
  (1.12.1) : Favori et Plus tard étaient jaune et violet, contour compris, même
  éteints, et passaient pour allumés. Éteints, ils ont l'aspect de leurs voisins
  (`ActionBtn`) ; allumés, leur couleur, un contour et une icône **pleine**.
  L'horloge pleine (`src/components/ReadLaterIcon.tsx`) sert aussi à la barre du
  bas (téléphone, tablette), aux lignes et aux cartes de la liste : seule
  l'étoile s'y remplissait.
- **Barre d'action (desktop) — libellés insécables, repli en icônes mesuré**
  : les libellés des boutons (Non lu, Favori, Plus tard, Étiquettes, Article
  complet, Ouvrir l'original, Partager, Résumer, Traduire) ne se coupent jamais
  (`white-space: nowrap`, classe `.toolbar-label`). Quand la barre manque de
  place, ils disparaissent visuellement mais restent dans l'arbre
  d'accessibilité (technique `sr-only`) plutôt que de passer sur deux lignes.
  **Le repli est mesuré, pas deviné** : `src/hooks/useToolbarFold.ts`, dans un
  `useLayoutEffect` (relancé quand un libellé change, au `ResizeObserver` de la
  barre et à `resize` de la fenêtre), compare `scrollWidth` et `clientWidth` de
  la barre et écrit `data-fold` dessus **en deux étapes** : `"0"` tout tient ;
  `"1"` la barre déborde, les libellés **secondaires** (`.toolbar-label-secondary`
  : Étiquettes, Partager / Copier le lien, Ouvrir l'original) passent en icônes ; `"2"`
  ça déborde encore, **tous** les libellés passent en icônes (règles
  `.reading-toolbar[data-fold="1"] .toolbar-label-secondary` et
  `[data-fold="2"] .toolbar-label`). Non lu, Favori, Article complet, Résumer
  et Traduire gardent donc leur texte le plus longtemps. **Piège** : les seuils
  de largeur fixes qui précédaient (1000px, puis 1080 et 1180px avec
  `.has-translate` / `.has-summarize`) étaient posés sur une mesure du français
  et ont échoué deux fois — une autre langue, un compteur d'étiquettes ou un
  bouton de plus les rendait faux ; ils ont été supprimés, ne pas les
  réintroduire. `data-fold` est posé **impérativement**, jamais par le JSX ni
  par un état : React n'a aucun rendu à refaire (pas de boucle de mesure) et ne
  l'écrase pas ; la mesure est stable parce que la largeur de la barre ne
  dépend pas de son contenu (pleine largeur, `overflow-x: auto`). Sans
  `ResizeObserver` (jsdom) le hook se contente de la mesure initiale. Reste une
  **requête de conteneur** pour le second palier compact : le conteneur
  (`container-type`, nommé `reading-toolbar`) est posé sur `.reading-pane`, le
  PARENT de la barre — une règle ne peut pas interroger la taille de l'élément
  qu'elle stylise — et à **560px** le rembourrage et les icônes sont resserrés
  en plus (classe `.toolbar-icon-btn`), sinon les icônes seules débordaient
  encore à 320px de volet (plancher mesuré ~260px). `overflow-x: auto` sur la
  barre reste le filet de sécurité si même les icônes ne tiennent pas. **Aucune
  largeur ne s'anime dans cette barre** (1.12.0, `transition-property`) : le
  palier de 560px change le rembourrage, et une mesure prise au début de son
  animation gardait des libellés de trop, l'iPad tourné vers le paysage.
- **Focus de lecture** et **taille du texte** sont déjà icônes seules dans
  cette barre (pas de libellé à coucher) ; ils rétrécissent quand même dans le
  repli compact (classe `.toolbar-icon-btn`) pour tenir dans le même budget.

### Résumés et traductions par IA
Un panneau repliable « Résumé IA », en tête du volet de lecture, envoie le
texte de l'article à un fournisseur de modèle de langage et affiche le résumé
au-dessus de l'article. Le résumé et l'article entier se **traduisent** vers une
langue cible à la demande ; l'article, aussi automatiquement par flux ou
catégorie.
**Éteint d'origine** : tant que l'admin n'a pas activé la fonctionnalité
(Préférences → IA → Fournisseurs), rien n'est visible pour un utilisateur, pas
même la section ; l'admin la voit toujours. Spec :
`docs/superpowers/specs/2026-10-15-ai-summaries-design.md` (résumés et
traductions ; révision de la traduction au §17) ; plans, dans
`docs/superpowers/plans/` : `2026-10-15-ai-summaries-core.md` (plan 1),
`2026-10-20-ai-summaries-user.md` (plan 2), `2026-10-20-ai-translation.md`
(plan 3). Demandé dans la discussion #22. Ce cycle livre le socle (plan 1) ;
le bloc utilisateur « Résumés » avec la longueur visée, les choix de
fournisseur par flux et catégorie et le bloc « Mes clés » (plan 2) ; la
traduction du résumé et de l'article, le bloc « Traduction », le résumé et la
traduction automatiques par flux ou catégorie et le raccourci `t` (plan 3).

- **Où** : serveur `server/ai/` — `text.ts` (HTML → texte, comptage de mots),
  `errors.ts` (`AiError` : `auth` / `quota` / `technical` / `refused`),
  `lang.ts`, `prompts.ts` (`PROMPT_VERSION`), `store.ts` (fournisseurs, clés,
  usage, cache), `providers.ts` (adaptateurs), `resolve.ts` (disponibilité et
  résolution, pures), `attempt.ts` (boucle commune cache → échéance → plafond
  → appel → repli, `runWithFallback`), `inflight.ts` (générations en cours
  partagées), `summarize.ts` et `translate.ts` (orchestration),
  `languages.ts` (langues cibles), `script.ts` (écriture d'un texte contre la
  langue annoncée par le modèle) ; routes
  `server/routes/ai.ts` (utilisateur) et `server/routes/adminAi.ts` (admin).
  Client `src/stores/aiStore.ts`, `src/components/ReadingPane/AiSummary.tsx`,
  traduction de l'article `ReadingPane/useArticleTranslation.ts` (état, lots)
  et `src/lib/articleSegments.ts` (découpage), menu de traduction
  `ReadingPane/TranslateMenu.tsx`, langues `src/lib/aiLanguages.ts`, étages de
  fournisseur `src/lib/aiRouting.ts`, « Réessayer avec… » `src/lib/aiRetry.ts`,
  automatismes `src/lib/aiAuto.ts`, sens d'écriture du résumé
  `src/lib/textDirection.ts`, nettoyage du markdown `src/lib/summaryMarkdown.ts` ;
  réglages IA (repli du panneau, longueur, langue et fournisseur de
  traduction, choix par flux et catégorie) dans `src/stores/uiStore.ts`,
  couleurs `ai-bg` / `ai-border` dans `src/stores/themeStore.ts`,
  `src/components/Preferences/AiTab.tsx` (compose les blocs de
  `Preferences/ai/`), `src/lib/aiPayload.ts` (HTML allégé avant envoi),
  `src/lib/aiErrorKey.ts` (réponse d'erreur → message). Tests :
  `server/ai/*.test.ts`, `server/test/ai.test.ts`, `server/backup.test.ts`,
  `src/stores/aiStore.test.ts`,
  `src/lib/{aiPayload,aiErrorKey,aiLanguages,aiRouting,aiRetry,aiAuto,articleSegments}.test.ts`,
  `ReadingPane/{AiSummary,ReadingPane.ai,TranslateMenu,useArticleTranslation}.test.tsx`,
  `ReadingPane/aiPending.test.ts`,
  `Preferences/{AiTab,Preferences.ai}.test.tsx`. Traductions : famille `ai`.
  `aiStore` oublie la configuration IA quand le compte s'en va
  (`onSessionLeft` de `authStore.ts` : `backendToken` passe d'une valeur à
  `null`, y compris sur un 401, ou au jeton d'un **autre** utilisateur posé
  sans déconnexion par un retour SSO ; le même utilisateur reconnecté avec un
  nouveau jeton garde tout, 1.11.3) : le compte suivant sur le même navigateur
  ne doit voir ni les fournisseurs ni la disponibilité du précédent.
  `instapaperStore` suit la même règle, et les boutons Connecter/Déconnecter
  d'Instapaper ignorent une réponse revenue après un changement de compte
  (`sessionGuard`). `load()` est appelé à la
  connexion (`prefsSync.ts`) et **à chaque affichage de la section IA des
  préférences** (`AiTab`, à chaque passage de `active` à vrai, jamais pendant
  qu'elle est masquée) — sans quoi la ligne de consommation du jour restait
  figée à la valeur du démarrage. Un `load()` qui échoue **garde la
  configuration déjà chargée** ; seul un premier chargement raté (aucune
  configuration encore) retombe sur « éteint » : un rechargement perdu ne doit
  pas faire disparaître l'IA d'une session qui l'avait. Ce premier échec **est
  retenté** au retour du réseau (`online`) ou quand l'app revient au premier
  plan (`visibilitychange`), jusqu'à une réponse (`armRetry`, 2026-10-23) :
  une PWA démarrée sur un réseau instable perdait l'IA pour toute la session. **Une réponse
  n'appartient qu'à la session qui l'a demandée** : `load()` relève
  `backendToken` avant l'attente et ignore sa réponse (réussite ou échec) si le
  jeton a changé ou est nul — sinon un chargement parti avant la déconnexion
  revenait après `reset()` et rendait au compte suivant les fournisseurs du
  précédent. Le jeton ne change qu'à la connexion et à la déconnexion.
- **Deux adaptateurs, jamais plus** : `anthropic` (Messages API) et `openai`
  (`/v1/chat/completions`), qui couvre OpenAI, Ollama, LM Studio, Mistral,
  Groq, DeepSeek, Grok, OpenRouter. **Pas Gemini en direct** : sa couche
  compatible vit sous `/v1beta/openai/…`, inatteignable avec la convention
  `{baseUrl}/v1/…` ; il passe par OpenRouter, comme tout service sans point
  d'accès compatible OpenAI sous `/v1`. Ajouter un fournisseur = l'admin
  saisit un nom, un type, une URL de base, un modèle et éventuellement une
  clé. L'URL de base doit être une URL `http(s)` analysable avec un hôte
  (`new URL()`, `http://` seul → 400) ; elle est **normalisée** à
  l'enregistrement (`normalizeBaseUrl`, `store.ts`) : barres finales retirées,
  puis un `/v1` final — coller `http://ollama:11434/v1/` depuis une doc donne
  `http://ollama:11434`, sans quoi l'appel partirait vers `/v1/v1/…`. Une aide
  sous le champ le dit (`ai.admin.baseUrlHint`).
- **Corps des requêtes** : `anthropic` envoie `max_tokens` (exigé, 4096 ; 8192
  pour un lot de traduction ; 16 pour le bouton de test) ; `openai` **n'envoie pas** `max_tokens` — les
  modèles de raisonnement d'OpenAI le refusent (ils attendent
  `max_completion_tokens`) : la longueur est tenue par la consigne, et le
  plafond par défaut du fournisseur s'applique, bouton de test compris. Ollama
  l'honorerait (son point d'accès compatible OpenAI le traduit en
  `num_predict`) mais reçoit le même corps, par simplicité. L'adresse de l'API est celle du fournisseur
  (`https://api.example.com`), ou `http://10.0.0.5:11434` pour un Ollama local.
- **Clés** : chiffrées en base (`server/crypto.ts`, comme les jetons FreshRSS),
  jamais renvoyées par l'API (`hasAdminKey` / `hasUserKey`) et rédigées (`***`)
  dans le détail d'une erreur du fournisseur — détail d'abord **sorti de son
  enveloppe JSON** (`errorDetail` : `error.message` d'OpenAI et d'Anthropic,
  `error` en chaîne d'Ollama, `message` de Mistral, sinon le corps brut), pour
  qu'on lise « You have no credits remaining » et non `{ "error": { …` —
  **avant** la coupe à 300
  caractères (couper d'abord laisserait un morceau de clé que la rédaction ne
  reconnaît plus), ainsi que dans le message d'une erreur de transport. Le serveur
  stocke une clé personnelle par utilisateur et fournisseur (`ai_user_keys`) ;
  `PUT /api/ai/keys/:providerId` (corps `{ key }`, chaîne rognée ou `null`/vide
  pour l'effacer, 4096 caractères au plus) répond `{ ok, hasUserKey }` et
  refuse tant que l'IA est éteinte (`404 ai_disabled`) ou que l'admin ne permet
  pas les clés personnelles (`403 user_keys_disabled`), sur un fournisseur
  inconnu (`404 not_found`) ou une clé mal formée (`400 invalid_key`). Le
  bloc « Mes clés » des Préférences la saisit ou l'efface (voir plus bas). Règle « non permises =
  **ignorées, pas effacées** » : tant que `userKeysAllowed` est faux, une clé
  stockée ne sert ni au résumé ni à la traduction et `hasUserKey` vaut `false`
  dans `/config` ;
  elle revient intacte dès que l'admin les repermet. Quand un appel est refusé
  (`auth`) alors qu'il partait avec la clé personnelle, la réponse 502 porte
  `ownKey: true` (l'`AiError` est marquée par `runWithFallback` d'après
  `Availability.own`) et le client dit « votre clé » (`ai.errors.auth`) au lieu
  d'envoyer l'utilisateur vers son admin (`authUser`) — c'est la seule clé qu'il
  peut corriger lui-même. Les 502 et les 422 `ai_refused` portent aussi
  `provider: { id, name }` : le fournisseur dont l'appel a échoué — le DERNIER
  essayé quand le repli en a parcouru plusieurs (`runWithFallback` le pose sur
  l'`AiError` avec `ownKey`, avant chaque `throw`, y compris l'erreur finale).
  Le nom est celui que l'admin a donné : jamais d'URL ni de clé. Absent des
  409 / 429 / 400 / 500 et chaque fois qu'aucun candidat n'a été appelé
  (`no_provider`, `ai_daily_cap`, `not_cached`, échéance dépensée avant tout
  appel). Disponibilité d'un fournisseur
  pour un utilisateur : clé personnelle > clé admin si le fournisseur est
  « partagé » > indisponible (l'interrupteur « Partager cette clé avec les
  utilisateurs » est **éteint** à la création d'un fournisseur : partager une
  clé payante s'allume exprès) ; un
  `openai` **sans aucune clé admin** (Ollama)
  est disponible pour tous. Un **admin** se sert de la clé admin même d'un
  fournisseur non partagé. L'admin peut **effacer** une clé enregistrée : dans
  l'éditeur d'un fournisseur (« Modifier »), un bouton « Effacer la clé »
  (`ai.admin.clearKey`), au bout du champ de la clé, n'apparaît que si
  `hasAdminKey` est vrai. Il ouvre
  un `ConfirmDialog` qui nomme le fournisseur et prévient que les résumés et
  traductions passant par cette clé s'arrêteront jusqu'à ce qu'une nouvelle
  soit saisie (`clearKeyTitle`, `clearKeyWarning`) ; jamais d'effacement sans
  cette confirmation. Confirmer envoie `updateAiProvider(id, { adminKey: null })`
  (`clearKey`, `ai/AdminProviders.tsx`) : la ligne perd sa mention « clé
  enregistrée », la config est rechargée, la liste de modèles affichée est
  fermée (elle venait de l'ancienne clé). Une clé encore en cours de saisie
  dans le champ n'est pas touchée ; en cas d'échec, la clé reste et l'erreur
  d'enregistrement s'affiche. **Une clé est confiée pour un hôte** : changer
  l'adresse (normalisée par `normalizeBaseUrl` — `http://o:11434/v1/` reste la
  même) ou le type d'un fournisseur **efface à l'enregistrement** la clé de
  l'admin (sauf une nouvelle saisie avec le changement) et **toutes les clés
  personnelles des utilisateurs** pour ce fournisseur (`updateProvider`,
  `server/ai/store.ts`, en une transaction). Avant, elles partaient vers le
  nouvel hôte au premier appel (relevé en revue, 2026-10-23 ; décision du
  propriétaire). L'éditeur le dit avant : dès que l'adresse ou le type diffère
  de l'enregistré, le champ de la clé perd « Laisser vide pour conserver »,
  « Effacer la clé » disparaît, et un avertissement en `--danger`
  (`ai.admin.keyMoved`, relié au champ par `aria-describedby`) annonce
  l'effacement et demande la clé du nouvel hôte.
- **Appels sortants** : `fetchUpstream` avec `trustedHosts: [hôte du
  fournisseur]` (même exemption que l'émetteur OIDC : URL fixée par l'admin ;
  un littéral IPv6 est reconnu, crochets retirés), `followRedirects: false`,
  délai 60 s par appel (`TIMEOUT_MS`, lecture du corps comprise : le délai de
  `fetchUpstream` s'arrête aux en-têtes, `callProvider` borne aussi la suite).
  **Corps plafonné à 8 Mio** (1.12.1, `MAX_API_BODY_BYTES`, `server/apiBody.ts`,
  `apiBodyBounds.test.ts`), erreurs et liste des modèles comprises : une
  réponse de 400 Mo arrêtait le serveur entier. Au-delà, la connexion est
  rendue et l'appel échoue en `technical` (« Upstream response too large »),
  avec repli comme toute panne. Un résumé ou un lot traduit pèse quelques
  dizaines de Ko. Les réponses du SSO (découverte, jeton, profil ; 15 s de
  lecture au plus) et d'Instapaper passent par la même lecture ; un refus
  d'échange du SSO n'écrit plus que ses 500 premiers caractères au journal.
  **Échéance unique de la demande de résumé** :
  `SUMMARY_DEADLINE_MS` = 50 s (`attempt.ts`) pour **tous** les candidats, repli compris ; chacun reçoit
  `min(TIMEOUT_MS, reste)` (`AiCall.timeoutMs`), et sous 2 s de reste on n'en
  lance plus — la dernière erreur remonte, ou `technical` « deadline ». Un
  **lot de traduction** a sa propre échéance, proportionnelle au lot (voir
  « Traduction — serveur ») : `runWithFallback` reçoit l'instant limite
  (`deadline`) et le plafond d'un appel (`maxCallMs`, défaut `TIMEOUT_MS`). Les
  candidats s'essaient en série : avec 60 s chacun, un Ollama lent atteignait
  les 60 s de nginx (504 au client) et le serveur appelait ensuite Claude,
  payant, compté et mis en cache, sans personne au bout. Le nginx du conteneur
  accorde **120 s** à `/api/` (`proxy_read_timeout`) ; ⚠️ un **reverse proxy en
  amont** devrait accorder **au moins 120 s** sur `/api/ai`
  (`proxy_read_timeout` et `proxy_send_timeout`, voir le README) : les 60 s
  par défaut de nginx ou de Nginx Proxy Manager ne laissent que dix secondes
  de marge au-dessus de l'échéance de 50 s du résumé, et **coupent** un gros
  lot de traduction, qui peut tenir 110 s. Le navigateur, lui, attend
  **150 s** (`TIMEOUT_AI_MS`, 1.8.0 ; avant, aucun délai) : toujours plus que
  nginx, pour qu'une réponse — fût-ce le 504 d'un proxy — arrive avant qu'il
  abandonne (voir *Proxy*, « Délais du navigateur »). FriRSS **s'y adapte** au lieu de
  l'exiger : la traduction de l'article rejoue un lot coupé en deux moitiés
  (voir « Lot coupé ou réponse inexploitable »), et ne dit « autorisez au moins 120 s
  sur /api/ai » (`ai.errors.proxyTimeout`) que si une moitié est coupée à
  son tour. Une erreur de transport garde **sa cause** dans le message
  (`transportDetail`) : « Ollama: fetch failed (EHOSTUNREACH) », `ENOTFOUND`,
  `UND_ERR_CONNECT_TIMEOUT`, ou « timeout » pour un abandon ; `fetch` seul ne
  dit que « fetch failed », ce qui rendait une coupure entre conteneurs
  indiagnosticable (cause réelle du 2026-10-20 : adresses MAC en double sur le
  réseau Docker). Même chose pour la liste des modèles. Un abandon faute de
  temps (minuteur de l'appel, ou corps pas reçu à temps) est en plus
  **marqué** sur l'erreur (`AiError.timedOut`, pas déduit du texte) ; un code
  de cause comme `UND_ERR_CONNECT_TIMEOUT` n'en est pas un (le réseau a
  échoué, pas le temps accordé).
  Un 3xx est une erreur `technical`, jamais suivi : la clé ne part
  pas vers un hôte que l'admin n'a pas saisi. URL de base illisible →
  `technical`. `/api/ai` partage le seau `FRIRSS_PROXY_RATE_LIMIT` de
  `/api/proxy` : le seau compte les **requêtes HTTP** vers `/api/ai`,
  `/config` comprise, pas les appels sortants — une requête de résumé avec
  repli, ou un lot de traduction avec repli ou avec un rejeu de lot, peut en
  faire plusieurs vers les fournisseurs. Le bouton de test
  (`/api/admin/ai/providers/:id/test`) n'est pas dans le seau, la liste des
  modèles non plus.
- **Liste des modèles** (`listModels`, `providers.ts` ; route
  `POST /api/admin/ai/models`) : le bouton « Lister les modèles », à côté du
  champ « Modèle » de l'éditeur, interroge `GET {baseUrl}/v1/models` avec ce
  qui est **saisi dans le formulaire** (type, URL, clé) : il sert **avant**
  d'enregistrer, contrairement à « Tester ». L'URL saisie est normalisée comme à
  l'enregistrement. Clé : celle saisie prime ; champ vide en modification → le
  serveur reprend la clé enregistrée, **seulement si l'URL normalisée et le
  type n'ont pas changé** — une URL corrigée dans le formulaire ne reçoit
  jamais la clé d'une autre. Même garde que l'appel de résumé (hôte de
  confiance, redirection non suivie, clé masquée), délai **10 s**. Réponse
  toujours 200 : `{ ok: true, models }` (1 000 au plus) ou
  `{ ok: false, kind, message }`. Anthropic : ordre de l'API (le plus récent
  d'abord), pagination `has_more` / `after_id` suivie sur **10 pages au
  plus**. Compatible OpenAI : tri par `created` décroissant puis par nom,
  doublons retirés, et **filtre des familles qui n'écrivent pas de texte**
  (`NOT_TEXT` : embeddings, whisper, tts, dall-e, moderation, transcribe,
  image, realtime, sora, babbage, davinci, ocr) plus `capabilities.completion_chat:
  false` (Mistral). Sur `api.openai.com` seulement, `OPENAI_NOT_CHAT` écarte
  aussi codex, « -pro » (API Responses) et instruct (ancienne API Completions) :
  sur un autre hôte, OpenRouter sert `gemini-2.5-pro` en chat. Constaté le
  2026-10-20 sur une vraie clé : 83 noms listés, dont une vingtaine de ces
  familles. ⚠️ OpenAI ne dit pas quels modèles répondent à
  `/chat/completions` : le filtre est une **heuristique**, une famille nouvelle
  peut passer — « Tester » l'attrape. Côté écran (`ModelList`, `ai/AdminProviders.tsx`) :
  le champ « Modèle » **reste libre**, la liste aide sans contraindre ; nombre
  de modèles, modèle actuel coché en accent (`aria-current`), un clic remplit
  le champ et referme la liste, champ de filtre au-delà de **12** noms,
  « Masquer la liste ». Changer le type, l'URL ou la clé jette la liste (et une
  réponse arrivée après coup est ignorée). Échec : « Clé refusée par le
  fournisseur » (`kind: auth`) ou « Liste indisponible : vérifiez l'URL et la
  clé » ; liste vide : « Aucun modèle trouvé avec cette clé ».
- **Résolution** (`resolve.ts`, pure, testée) : forçage ponctuel (menus
  « Résumer avec… » et « Traduire avec… ») > fournisseur des traductions (étage `translation`,
  envoyé par la seule route de traduction) > fournisseur du flux > de la catégorie > préféré de
  l'utilisateur > défaut admin (`ai_default_provider`) > premier disponible. Un
  étage muet ou indisponible est sauté. Les étages flux / catégorie / préféré
  sont des paramètres de la requête, et le client les envoie avec chaque
  demande depuis les réglages synchronisés de l'utilisateur (`lib/aiRouting.ts`,
  appelé par `handleSummarize` et par les deux traductions) : un étage non
  réglé n'est pas envoyé. L'étage
  « traductions » (`translationProvider`) est le seul à dépendre de l'appel :
  `aiRouting(…, { op: 'translate' })` l'ajoute, un résumé ne le porte jamais
  (`requestAiTranslation` de `api/backend.ts` est le client de la route). Les
  identifiants sont revalidés à l'envoi (`"3"` ou `-1` ne partent pas), la
  catégorie se cherche par clé propre (une catégorie nommée `constructor` ne
  retrouve rien) et c'est la première catégorie du flux qui porte un
  fournisseur qui l'emporte. L'écran de réglage des étages flux et catégorie
  est le bloc « Par flux et catégorie » (Préférences → IA).
- **Repli** (`fallback`, vrai par défaut) : sur erreur `auth` / `quota` /
  `technical` seulement, dans l'ordre de l'admin, **jamais** sur `refused` ni
  sur une erreur marquée `noFallback` (`AiError`, posée seulement sur une
  traduction inexploitable, « segments » : voir « Traduction — serveur »), un
  seul tour ; la réponse dit d'où on vient (`fellBackFrom`). **Y compris
  depuis « Résumer avec X » et « Traduire avec X »** : si le fournisseur
  choisi échoue, le suivant répond et l'en-tête (ou la notice) dit « X
  indisponible » — décision du propriétaire du
  2026-10-20, revenant sur une version qui envoyait la demande forcée avec
  `fallback: false`. Une exception qui
  n'est pas une `AiError` devient `provider_error` (`technical`, repli permis) ;
  seul le journal du serveur en garde trace : nom du fournisseur, nom et
  message de l'erreur — jamais l'objet brut ni les en-têtes.
  **Chaque bascule est journalisée** (`console.warn`, une ligne `AI fallback:`
  avec le fournisseur, le type d'erreur et le message déjà masqué et coupé),
  ainsi que le saut d'un fournisseur plafonné (`quota`, `daily cap reached`) :
  avant le 2026-10-20, une bascule rattrapée ne laissait aucune trace, et des
  coupures réseau vers Ollama passaient vers Claude sans que rien le dise.
  **Quand le repli n'a pas joué, le client le propose à la main** : l'alerte
  d'une erreur qui nomme son fournisseur (`provider.id` du 502 / 422, voir
  « Erreurs ») offre « Réessayer avec {X} » — X est `nextProvider`
  (`lib/aiRetry.ts`, pur, testé) : le premier fournisseur *disponible* qui suit
  le fautif **dans l'ordre de l'admin**, la liste rebouclant sur son début,
  `null` s'il n'y en a pas d'autre. Cela couvre ce que le repli ne rejoue
  jamais (réponse inexploitable `segments`, refus `refused`) et, repli éteint,
  toute panne ; avec le repli allumé, une panne a le plus souvent déjà basculé
  toute seule et l'en-tête le dit — **sauf quand tous les fournisseurs ont
  échoué** : le bouton se montre quand même, et peut nommer un fournisseur déjà
  essayé (`nextProvider` ne connaît que le fautif nommé par l'erreur, pas la
  suite des tentatives du repli). Le clic relance comme « Résumer avec X » /
  « Traduire avec X » (`onSummarize(id)`, `onTranslate({ providerId })`,
  `tr.translate({ providerId })`) : il garde donc le réglage de repli. **Repli
  allumé, une relance forcée sur le suivant repasse donc par le repli** : si ce
  suivant échoue à son tour, la demande peut rebasculer vers celui qui vient
  d'échouer — comportement accepté, pas un défaut à corriger. Une erreur qui ne nomme
  aucun fournisseur (plafond, texte trop long, réseau, aucun fournisseur) n'en
  propose aucun : il n'y a pas de « suivant » à désigner.
- **Plafond** (`ai_daily_cap`, défaut 50, 0 = illimité) : par utilisateur et
  par jour civil, **seulement quand la clé admin paie pour un utilisateur**. Un
  admin en est exempt sur tout fournisseur dont la clé admin paie, partagé ou
  non. Le jour civil suit le fuseau du conteneur (`TZ`). Résumés et lots de
  traduction partagent ce compteur. Un résultat servi par le cache ne consomme
  rien et n'est pas bloqué par le plafond ; une demande rattachée à une
  génération en cours non plus (voir « Demandes partagées, côté serveur »).
  « Régénérer » / « Retraduire » compte comme un appel ordinaire. **Plafond atteint
  sur un candidat payé par l'admin, repli actif** : ce candidat est *sauté* et
  on essaie le suivant non payé par l'admin (clé personnelle, Ollama sans clé) ;
  `ai_daily_cap` (429) n'est levé que s'il n'en reste aucun. Repli coupé : 429
  tout de suite. Le corps du 429 porte `cap` et `resetAt` (ISO du prochain
  minuit local du serveur, `nextUsageReset`). **Réservation avant l'appel** :
  `bumpUsage` incrémente et rend le compte d'un seul geste (SQLite
  `RETURNING`) ; au-delà du plafond la place est rendue (`refundUsage`, jamais
  sous zéro) et le candidat est plafonné ; un appel qui échoue rend aussi la
  sienne (un appel raté n'est pas payé). ⚠️ L'ancien contrôle lisait le compteur
  avant l'appel et l'incrémentait après : N requêtes simultanées passaient
  toutes, et le plafond se dépassait de N−1.
- **Consigne du résumé** (`prompts.ts`, `PROMPT_VERSION` 4 ; celle de la traduction
  est décrite sous « Traduction — serveur ») : l'article part entre les balises
  `<article>` / `</article>` (`summaryUserMessage`) et la consigne dit qu'il
  n'est **pas adressé au modèle** — sans cela, un article à la première
  personne recevait une réponse de conversation. Texte brut seulement (ni
  markdown, ni titres, ni gras, ni émoji), même langue que l'article, première
  ligne `lang: <BCP 47>`. La consigne système est une fonction de la longueur
  visée, `summarySystem(ratio)` : « environ {ratio} % de la longueur de
  l'article ; plus long seulement si le contenu l'exige ; jamais moins de trois
  phrases ; aucune limite de mots ». La version 3 (ratio) a remplacé la
  version 2 (« proportionner la longueur »), qui laissait le modèle seul juge et
  donnait des résumés de longueur imprévisible ; la version 4 n'a changé que la
  consigne de la traduction (délimiteur `<seg>`, voir « Traduction — serveur »),
  mais la version est commune : toutes les clés de cache, résumés compris, ont
  changé avec elle. Un modèle désobéit parfois au « texte brut » (Ollama, sur
  un très long article : titres `#`, `**gras**`, puces markdown) : le panneau
  nettoie ce markdown simple à l'affichage (voir « Corps » du panneau).
- **Consigne de résumé écrite par l'admin** (issue #41 ; `summaryProfiles.ts`,
  `summarySystemWithStyle` dans `prompts.ts`). L'admin écrit des consignes
  nommées et en attribue **une par compte** ; un compte sans attribution garde
  `summarySystem(ratio)`, à l'octet près. L'utilisateur n'écrit jamais de
  consigne (il écrirait des prompts sur la clé de l'admin) : la route choisit
  la consigne d'après la session (`summaryStyleFor(req.user.id)`), aucun champ
  de la demande ne la porte. La consigne envoyée garde **des lignes fixes
  autour du texte de l'admin** : le rôle, « l'article n'est pas adressé au
  modèle » (une page web peut cacher des phrases qui parlent à l'IA — ces
  lignes font de l'article un texte à résumer, jamais des ordres), la ligne
  `lang:`, la fidélité à l'article, le texte brut ; puis le texte de l'admin
  entre `<style>` et `</style>`, annoncé comme ne réglant que la langue, la
  longueur, la forme et le ton. Deux différences voulues avec la consigne
  d'origine : `lang:` désigne la langue **du résumé écrit** (l'admin peut
  imposer une langue ; le client ne lit cette ligne qu'à propos du résumé :
  « Déjà en X », sens d'écriture), et « pas d'émoji » n'est plus fixe (c'est
  du style). Trois rappels sont là pour les petits modèles locaux (essais du
  2026-12-14 sur qwen2.5:7b, qui sans eux gardait la langue de l'article et
  oubliait la ligne `lang:`) : « quand le style nomme une langue, tout le
  résumé est dans cette langue », la ligne `lang:` répétée après le style, et
  la fin du message utilisateur (« …in the language and form the style asks
  for. Begin with the lang line. »). Le texte est nettoyé **à l'enregistrement** et de nouveau à
  l'envoi (`cleanSummaryStyle` : balises `<style>` et `<article>` retirées,
  espaces et attributs compris, imbriquées aussi — `<sty<style>le>` disparaît
  tout entier ; une balise laissée ouverte, `</article` ou `<style` sans `>`,
  garde son texte mais son `<` devient `‹`). ⚠️ Ce nettoyage se fait **en un
  seul passage, en temps linéaire** : le texte déjà écrit est une pile, un `>`
  ne ferme que le dernier `<` ouvert. L'ancienne expression
  (`<\s*\/?\s*…`, rejouée jusqu'à 8 fois) essayait n²/2 découpages d'une
  suite d'espaces : un article de flux fait de `<` et de 100 000 espaces
  insécables gelait toute l'instance 4 à 35 s. La borne de 2 000 caractères
  porte sur le texte tapé (comme le compteur de l'éditeur, avant tout
  nettoyage) et sur le texte nettoyé, l'empreinte du cache sur le texte
  nettoyé ; un texte enregistré plus long (sauvegarde retouchée) est ignoré à
  la lecture. ⚠️ **Un article ne peut pas porter de bloc `<style>`** : avec une
  consigne, `summaryUserMessage(titre, texte, true)` nettoie aussi l'article et
  son titre de la même façon, **en un seul bloc** (`Title: …` puis le texte :
  nettoyés à part, `Breaking </` + `article>…` formaient `</\n\narticle>` à la
  jointure ; un flux peut cacher `&lt;style&gt;…`, décodé avant d'arriver là), et la consigne dit que tout ce qui ressemble à un bloc
  de style dans l'article est du texte d'article. **Sans consigne**, seules
  les balises `<article>` sont retirées (1.12.0, même passage linéaire, sur
  le même bloc titre + texte) : toutes leurs graphies, `</ARTICLE >`,
  `</ article>`, `<article id=…>`, et une balise laissée ouverte voit son `<`
  devenir `‹`. Seul le nom `article` entier compte : `<article-card>`,
  `<article.x>`, `<article_1>` d'un tutoriel restent du texte. Avant, seules `<article>` et `</article>` exactes partaient :
  un flux pouvait écrire une fausse fin d'article (`&lt;/ARTICLE &gt;` puis
  des « nouvelles instructions »). Un `<style>` reste (tutoriel CSS) : sans
  consigne, le modèle ne connaît aucun bloc de style. Un article ordinaire
  part toujours **à l'octet près** comme avant, et la clé de cache (empreinte
  du titre et du texte bruts) ne bouge pas : personne ne repaie un résumé.
  Le texte d'une consigne **n'est pas un secret** : un
  utilisateur peut soumettre un « article » qui amène le modèle à le citer ;
  n'y mettre ni clé ni information privée. Avec une consigne, **elle décide de tout** : le `ratio`
  envoyé par le client est ignoré. Rangement : une seule ligne de `settings`
  (`ai_summary_profiles`, JSON `{ profiles, assignments }`), donc ni table ni
  colonne — la sauvegarde l'emporte déjà et reste lisible par une version plus
  ancienne. Bornes : 20 consignes, nom de 1 à 40 caractères (unique sans tenir
  compte de la casse), texte de 1 à 2 000. **Un nom ne porte que des
  caractères visibles** (1.12.0, `invalid_name_chars`) : refusés, les
  caractères de contrôle (`\n`, tabulation, échappements ANSI), les
  séparateurs de ligne et les caractères de format — espace de largeur nulle,
  contrôles bidi (`abc\u202Egnp.exe` s'afficherait « abcexe.png »), trait
  d'union conditionnel — ainsi qu'un nom fait seulement d'invisibles (un
  remplissage hangul `ㅤ`). Restent permis les liants ZWJ/ZWNJ (émojis
  composés, persan) et les étiquettes d'un drapeau derrière 🏴. **Le doublon
  se juge sur ce qui se voit** : NFC, casse, invisibles ignorés, blancs
  réduits à une espace — `SEC consigne` + ZWJ, `SEC  consigne` ou une espace
  insécable sont `duplicate_name`. Un nom déjà enregistré n'est pas revalidé
  tant qu'on ne le change pas : l'éditeur le renvoie avec le texte, et un nom
  identique une fois rogné est gardé tel quel. La lecture ne lève jamais : valeur
  illisible, attribution vers une consigne ou un compte disparus = consigne
  d'origine (un résumé n'échoue pas à cause d'un réglage abîmé). Pas de
  consigne libre pour la **traduction** : son format de réponse est strict.
  Routes, admin seulement (`adminAi.ts`) : lecture, création, modification,
  suppression et attribution ; codes d'erreur `invalid_name`,
  `invalid_name_chars`, `duplicate_name`, `invalid_text`, `too_many_profiles`, `unknown_user`,
  `unknown_profile` (400) et `not_found` (404), rien d'écrit sur un refus.
  Supprimer une consigne retire ses attributions ; supprimer un compte retire
  la sienne. `GET /api/ai/config` rend à chacun un booléen
  `summaryStyleFixed` (sa longueur de résumé est fixée par une consigne) —
  ni le nom ni le texte de la consigne ne partent vers un non-admin.
- **Cache** : clé = article + opération + fournisseur + **modèle** (changer de
  modèle ne resert pas le résumé de l'ancien) + langue cible (`-` pour un
  résumé, la cible pour une traduction) + **longueur visée** (segment
  `r<ratio>` : deux réglages sont deux résumés, deux appels) + version de
  consigne (`PROMPT_VERSION`) **+ sha1 (16 hex) du titre et du texte nettoyé**.
  Pour un compte auquel l'admin a attribué une consigne de résumé, le segment
  de la longueur devient `p<sha1 du texte de la consigne, 12 hex>` : deux
  comptes sur la même consigne partagent leurs résumés, renommer une consigne
  ne refait rien, modifier son texte donne de nouvelles clés (les anciennes
  expirent seules). Sans consigne, la clé est celle d'avant : la mise à jour
  ne fait refaire aucun résumé.
  Cette composition est celle du résumé : une traduction porte `-` à la place
  de la longueur visée et hache `[scope, segments]` du lot (voir « Traduction
  — serveur »). Le hash existe parce que l'`articleId` vient du client : sans
  lui, un utilisateur pourrait lire ou empoisonner le résumé d'un autre ; deux
  contenus (ou deux titres, le titre fait partie du prompt) pour le même
  identifiant donnent deux entrées. Redis si `REDIS_URL` (30 jours), sinon
  table `ai_cache` purgée au-delà de 10 000 lignes, les plus anciennes d'abord
  (`created_at`, puis `rowid` pour départager une même seconde). Une panne du
  cache n'empêche ni de lire ni d'écrire le résultat ; une valeur Redis
  illisible est une absence. « Régénérer » / « Retraduire » ne lit pas le
  cache et y **remplace** l'entrée (voir plus bas).
- **Demandes partagées, côté serveur** (`inflight.ts`, résumé et traduction) :
  une demande identique à une génération **en cours** se rattache à sa
  promesse au lieu de rappeler le modèle — deux onglets, deux appareils ou un
  double clic du même compte ne paient qu'un appel. Clé : compte + opération +
  article + hash du contenu (comme la clé de cache) + longueur visée (résumé)
  ou langue cible (traduction) + **tout le routage** (forçage, étages flux,
  catégorie, préféré, traduction, défaut admin) et le réglage de repli — plus
  large que « le fournisseur forcé » seul : deux demandes qui pourraient
  résoudre deux fournisseurs différents ne se partagent jamais. Deux comptes
  ne se partagent rien. Le rattaché **ne réserve aucune unité** du plafond
  (le premier l'a déjà réservée) et reçoit la même réponse avec
  `fromCache: true` : **« depuis le cache » couvre aussi « partagé avec une
  génération en cours »** (seul l'en-tête du résumé l'affiche ; la traduction,
  du résumé comme de l'article, ne montre pas `fromCache`). Un échec rejette
  tous les rattachés, rien n'est mis
  en cache ; l'entrée disparaît dès que la génération se règle. La table est
  en mémoire, propre au processus. S'ajoute au partage du navigateur
  (`aiPending.ts`), qui évite déjà la seconde requête HTTP dans un même onglet.
- **Régénérer / Retraduire** (1.7.0) : champ `regenerate` des deux routes
  (`POST /api/ai/summary`, `POST /api/ai/translate`), booléen strict — absent
  ou `false` = demande ordinaire, toute autre valeur (`"yes"`, `1`, `null`) →
  400 `invalid_body`. Avec `regenerate: true`, le serveur **ne lit pas le
  cache** (`skipCacheRead` de `runWithFallback`) et **ne se rattache à aucune
  génération en cours** : il appelle le modèle, compte **une unité** du
  plafond comme un appel ordinaire (une par lot pour la traduction), et écrit
  le résultat sous la même clé de cache — il **remplace** l'ancien, que la
  demande ordinaire suivante ne reverra plus. ⚠️ Le cache est **commun à
  tous les comptes** (sa clé ne porte pas l'utilisateur, seulement l'article,
  le fournisseur, le modèle, la longueur visée ou la langue, et le hash du
  contenu) : une régénération remplace l'entrée que **tous** les comptes
  lisent pour ce même article, fournisseur, modèle et longueur visée (ou
  langue cible). Une régénération ne s'inscrit
  pas non plus dans la table des générations en cours : une demande ordinaire
  arrivée pendant ce temps lit le cache (l'ancien résultat, s'il y est) ou
  appelle à son tour. Le repli joue comme pour toute demande. Côté client :
  - **Seulement chez un fournisseur encore disponible.** Les deux entrées ne
    paraissent que si le fournisseur qui a produit ce qui est affiché figure
    parmi les fournisseurs `available` de l'utilisateur
    (`providers.some(p => p.available && p.id === providerId)`, avec le
    `providerId` du résumé, ou de la traduction). Sinon la résolution du
    serveur, faute de pouvoir forcer un fournisseur absent, en choisirait un
    autre — peut-être payant — sans que le statut dise « X indisponible » :
    toute bascule doit se voir (règle du propriétaire). Pas d'entrée plutôt
    qu'une bascule muette.
  - **« Régénérer »** (`ai.regenerate`), **dernier** du menu « Résumer avec… »
    (popover bureau et feuille tactile), sous un filet — le menu n'existe
    qu'avec un résumé affiché. Il relance le résumé chez le fournisseur qui
    l'a écrit (`provider` = `providerId` du résumé affiché, repli inchangé)
    avec `regenerate: true` ; une traduction affichée est oubliée à l'arrivée
    du nouveau résumé, comme après « Résumer avec X ».
  - **« Retraduire »** (`ai.retranslate`), **dernier** de `TranslateMenu`
    (résumé et article), sous un filet, **seulement quand une traduction est
    affichée** (`onRetranslate`, que le volet ne passe qu'alors : pour
    l'article, état `done` et `showing === 'translation'`). Il relance la
    traduction courante — même langue, même fournisseur (`providerId` de la
    traduction affichée, celui du dernier lot pour l'article) — avec
    `regenerate: true` ; pour l'article, `translate(choix, { regenerate:
    true })` saute la remontrée sans requête de la traduction tenue, et
    chaque lot part avec le champ. **Pour le résumé comme pour l'article, la
    traduction tenue reste à l'écran** pendant la demande (l'action dit
    « Traduction… », désactivée) **et après un échec**, l'alerte s'y
    ajoutant ; « Texte source » reste possible. Pour l'article, c'est la
    règle existante ; pour le résumé, `handleTranslateSummary` garde l'état
    affiché (statut `loading` puis `error`, le texte conservé) seulement
    quand `regenerate` est posé — une traduction ordinaire vers une autre
    langue repart toujours de rien.
  - Ce sont des `menuitem` (une action, pas un choix : jamais `aria-checked`)
    sur ordinateur, des rangées de feuille (`sheet-row`, 48 px) au doigt, dans
    le même portail que leur menu. En **dernier** : le premier élément
    focalisé à l'ouverture ne change pas, et le filtre des langues reste collé
    à leur liste.
  - Les demandes partagées du navigateur ont une **clé à part** pour une
    régénération (`summaryRequestKey`, `summaryTranslationKey`,
    `articleBatchKey` d'`aiPending.ts`, préfixe `regen:`) : elle ne se
    rattache jamais à une demande ordinaire en cours, qui pourrait servir le
    cache qu'on veut remplacer ; deux régénérations identiques en vol se
    partagent. La clé d'un résumé porte aussi **ce qui est résumé** : la
    longueur visée et une empreinte (FNV-1a, avec la longueur) du texte
    envoyé — sans elles, le résumé de l'aperçu du flux encore en vol se
    rattachait à la demande faite après l'extraction et s'affichait sur
    l'article complet.
  - Aucun raccourci, aucune entrée de palette, aucun texte libre vers le
    modèle : c'est une dépense explicite d'un clic (décision du propriétaire).
- **Langue** : le résumé est dans la langue de l'article ; le modèle rend
  `lang: <code>` en première ligne, retirée et conservée (`lang.ts`) : c'est
  elle qui dit si le résumé est déjà dans la langue cible, auquel cas
  « Traduire » répond « Déjà en {langue} » sans rien envoyer (voir « Traduire
  le résumé »), et c'est elle qui donne au panneau la langue et le sens
  d'écriture du texte. **Elle n'est pas crue sur parole** (1.9.0) :
  `summarize.ts` la remplace par `null` (inconnue) quand l'écriture du résumé
  ne peut pas être celle de la langue annoncée (`plausibleLang` de
  `script.ts`, voir la garde sous « Traduction — serveur ») — un résumé persan
  annoncé `lang: fr` aurait sinon répondu « Déjà en français » sans appel, et
  se serait affiché de gauche à droite. Le cache garde ce que le modèle a dit :
  la garde joue aussi à la relecture.
- **Entrée** (`POST /api/ai/summary`) : `articleId` ≤ 512 caractères, `title`
  tronqué à 500, `html` ≤ 200 Ko, `regenerate` absent ou booléen, sinon 400
  `invalid_body` ; `ratio` entier de
  5 à 50, sinon 20 — **jamais** un 400 pour ce champ, c'est un réglage de
  confort (un client plus ancien ne l'envoie pas) ; le texte est ensuite
  borné à 200 000 caractères. La conversion HTML → texte (`text.ts`) est
  **linéaire** même sur une entrée hostile : 200 Ko d'espaces, de `<` ou de
  `<a` bloquaient la boucle d'événements 16 à 21 s avec les premiers motifs
  (`[^>]*` rebalayait la fin du texte depuis chaque `<`). Les balises s'arrêtent
  à `[^<>]`, `<script>` / `<style>` / `<noscript>` sont retirés par un balayage
  qui ne cherche qu'une fois une fermante absente ; des tests le gardent, qui
  comparent le coût de 200 Ko d'un coup à celui du même volume en 32 morceaux.
  Moins de **40 mots** (`article_too_short`) → 400 avant tout appel. Le comptage utilise `Intl.Segmenter` (mots réels,
  `isWordLike`) : un article en chinois ou en japonais, sans espaces, n'est pas
  rejeté comme trop court. IA éteinte → 404 `ai_disabled`.
- **Erreurs** : `stop_reason: refusal` (Anthropic) / `finish_reason:
  content_filter` (OpenAI) = `refused`, 422, pas de repli. Plafond 429
  `ai_daily_cap`, aucun fournisseur 409 `no_provider`, tout le reste 502
  `ai_failed` avec le `kind` (le détail reste dans le journal serveur). Le
  volet traduit statut / `error` / `kind` en message par `aiErrorKey`
  (`src/lib/aiErrorKey.ts`, pur, testé) et ne devine jamais une cause de plus :
  429 `ai_daily_cap` → plafond, **chiffré** quand le corps porte `cap` et
  `resetAt` (spec §9) : `aiErrorMessage` (même module) rend
  `ai.errors.capDetail`, « Limite quotidienne d'appels IA atteinte (50 sur 50).
  Nouvelle journée à 00:00. » (« appels IA » et non « résumés » : le compteur
  est commun aux résumés et aux traductions) — l'heure de `resetAt` en
  `Intl.DateTimeFormat` court, langue de l'interface, fuseau du navigateur ; un
  champ absent ou illisible retombe sur `ai.errors.cap`, sans chiffre inventé ;
  **429 sans `ai_daily_cap`** (le seau du proxy)
  → « trop de requêtes, réessayez dans une minute » ; 400 `invalid_body` →
  « article trop long » ; trop court, refusé, aucun fournisseur ; `kind: auth`
  → « vérifiez la clé dans Préférences › IA » pour un **admin**, « prévenez
  votre administrateur » pour un utilisateur (`authUser`, rôle lu dans
  `useAuthStore`) ; `kind: quota` → « quota ou crédits épuisés chez le
  fournisseur », sans « réessayez plus tard » : un compte sans crédits ne se
  rétablit pas en attendant *(corrigé le 2026-10-20, même cause que le message
  de « Tester »)* ; la traduction ajoute deux codes : 400 `invalid_lang` →
  `ai.errors.invalidLang` (« langue non proposée ») et 502 `ai_failed` avec
  `detail: 'segments'` (lot rendu inexploitable) → `ai.errors.segments` (« Le
  fournisseur n'a pas rendu une traduction exploitable (texte recopié ou
  coupé). Réessayez, ou choisissez un autre fournisseur via « Traduire
  avec… ». » : le message dit quoi faire, puisque ce cas ne replie jamais
  vers un autre fournisseur), lu
  **avant** le `kind` : ce n'est ni la clé ni le quota ; 502 `ai_failed`
  avec `detail: 'deadline'` (le temps a manqué ; `isAiDeadline`) garde le
  message neutre de l'opération — la traduction de l'article a déjà rejoué le
  lot coupé en deux ; une traduction coupée par un reverse proxy en amont
  (`isUpstreamCut`, avec la durée de la requête : `elapsedMs`) →
  `ai.errors.proxyTimeout` ; sinon « le résumé a
  échoué, réessayez » (neutre : la cause n'est pas connue).
  Avec `{ op: 'translate' }`, refus, `invalid_body` et repli neutre parlent de
  traduction (`translateRefused`, `translateTooLong`, `translateFailed`) ; le
  chemin du résumé ne change pas.
  Un « Résumer avec… » raté **garde le résumé déjà affiché**, l'erreur sous
  lui (`AiSummary` affiche `result` aussi en statut `error`).
- **Traduction — serveur** (`translate.ts`, route `POST /api/ai/translate`) :
  corps `{ articleId, scope: 'summary' | 'article', targetLang, segments,
  provider?, translationProvider?, feedProvider?, categoryProvider?,
  preferredProvider?, fallback?, regenerate?, cacheOnly? }` → `{ segments, lang, same, providerId,
  providerName, model, fromCache, fellBackFrom? }`. **Une requête = un lot = un
  appel** : c'est le client qui découpe en lots (≈ 1 200 mots, 200 000
  octets, 120 segments au plus) et les envoie en série. Format **strict** en entrée comme en sortie, chaque segment
  entre `<seg n="N">…</seg>` numérotés depuis 0 (`translateUserMessage`, qui
  retire d'un segment toute balise `<seg…>` ou `</seg>` — `seg` n'est pas un
  élément HTML, un article n'en porte donc aucune de légitime ; les autres
  balises en ligne restent entières, et un texte barré arrive déjà en `<del>`,
  voir le ⚠️ ci-dessous) ; la consigne
  (`translateSystem(cible)`) demande une traduction fidèle, sans résumé ni
  commentaire, les balises en ligne et les liens **tels quels**, seul le texte
  traduit, et une première ligne `lang: <code source>`. `parseTranslation` coupe
  chaque segment de son marqueur au **dernier** `</seg>` avant le marqueur
  suivant — pas au marqueur suivant, sinon ce que le modèle écrit après une
  fermante (« Hope this helps! », une clôture de bloc de code, une note entre
  deux segments) partait dans l'article. Le texte avant le premier marqueur
  est ignoré, une réponse entourée d'un bloc ```` ``` ```` est déballée avant
  de lire `lang:`. L'ancienne forme `<s n="N">…</s>` n'est **pas** lue : elle
  est partie avec `PROMPT_VERSION` 4, qui change toutes les clés de cache
  (résumés compris), donc aucune réponse en cache ne la porte plus.
  ⚠️ **Jamais `<s>` / `</s>` — ni aucune chaîne qu'un tokenizer traite comme
  jeton spécial — comme délimiteur dans un prompt.** `</s>` est la chaîne de
  fin de séquence de la famille Llama/Qwen : le modèle qui l'écrit émet son
  jeton de fin et s'arrête. Mesuré hors de l'app sur Ollama qwen2.5:7b avec
  la consigne exacte : arrêt après le **premier** segment (65 jetons de
  sortie, `finish_reason: stop`), ou dérive (segments en double, glissement
  vers le chinois) ; avec `<seg>`, 31/31 segments sur un lot de 1 200 mots,
  17/17 à 600, 4/4 à 150, bien formés. Toutes les « réponses inexploitables »
  observées avant ce changement avaient cette cause. Un test
  (`prompts.test.ts`) refuse toute balise `<s>` / `</s>` dans la consigne et
  l'enveloppe. Le cas d'un article qui porte un vrai texte barré (`<s>…</s>`,
  gardé par le sanitiseur) est fermé **côté client** : `strikeToDel` réécrit
  `<s>` / `</s>` en `<del>` / `</del>` avant l'envoi, donc aucun segment ne
  porte plus de `</s>` et le modèle n'a rien à réécrire (« Traduction de
  l'article »). Le serveur, lui, ne réécrit rien : un autre client qui
  enverrait un `<s>` le ferait passer tel quel. Un numéro absent, en double ou hors bornes, ou un segment sans
  `</seg>`, invalide **le lot entier**, **rejoué une fois** sur le même
  fournisseur si l'échéance laisse au moins 2 s (`MIN_CALL_MS`), sinon
  `AiError('technical', 'segments')` marquée `noFallback` : **pas de repli**
  vers le candidat suivant (`runWithFallback` la lève aussitôt, rend la
  réservation du plafond, et seule la ligne `AI translate failed: technical
  segments` est journalisée, aucune `AI fallback:`), et la route répond 502
  `ai_failed` avec `detail: 'segments'` ; le client rejoue alors le lot coupé
  en deux (voir « Lot coupé ou réponse inexploitable »). Raison : un Ollama
  local au contexte trop court **tronque** sa réponse sur un gros lot (et le
  délimiteur `</s>`, avant `<seg>`, la coupait plus souvent encore), et le
  repli envoyait le lot au fournisseur suivant — Claude, payant — sans que
  personne l'ait choisi (trois lots payés en un seul essai). Les vraies pannes
  (réseau, erreur HTTP, échéance) gardent le repli. **Un écho est aussi une
  réponse inexploitable** (`isEcho` de `text.ts`) : des segments au bon
  format, mais recopiés de la source, alors que la langue source annoncée est
  **connue** et **n'est pas** la cible. Écho = au moins **80 %** des segments
  *significatifs* (≥ 4 mots, `segmentWordCount`) identiques à l'entrée, à la
  casse, aux espaces et aux balises près ; un segment plus court (nom propre,
  URL, légende) n'est pas jugé, un lot sans segment significatif n'est jamais
  un écho, et un seul segment identique sur beaucoup (adresse, extrait de
  code) ne fait pas basculer le lot. Même chemin que le format cassé : rejeu
  une fois, puis `segments` sans repli, **rien en cache**. Une langue inconnue
  ne permet rien de conclure (le lot passe) ; égale à la cible, c'est la règle
  `same` ci-dessous qui joue. Raison : sur « Retraduire », un 7b local
  (Ollama qwen2.5) a renvoyé l'anglais tel quel avec `lang: en` ; FriRSS
  l'affichait « Traduit en français », le mettait en cache et le servait
  ensuite. La cause principale était le délimiteur `</s>` (⚠️ ci-dessus),
  corrigé ; le garde reste, un modèle peut encore recopier sa source.
  **Limite assumée** : seule une copie est reconnue. Une **reformulation dans
  la langue source** (vu une fois avec Ollama sur un article arabe : titre et
  premier lot réécrits en arabe, le reste en français) passe le garde, est mise
  en cache et annoncée traduite ; FriRSS ne vérifie pas la langue du texte
  rendu. « Retraduire » corrige. Source déjà
  dans la cible : le modèle répond `lang: <code>` puis `same`, le serveur rend
  `{ segments: [], same: true }` et le **met en cache** tel quel (coût
  d'entrée seul, une fois). Une langue source **annoncée égale à la cible**
  (`sameLanguage` de `languages.ts`, même règle que le client — un test de
  parité le vérifie : sous-étiquette principale, région ignorée, `zh-Hant` et
  `zh-Hans` distingués) vaut aussi `same`, **même si le modèle a traduit
  quand même** : les petits modèles (Ollama) ignorent la consigne et
  traduisaient du français en français. L'appel est alors fait et payé une
  fois (sortie comprise), puis le `same` est mis en cache comme un vrai.
  **Garde de vraisemblance** (1.9.0) : ces deux « déjà dans la cible »
  ne sont acceptés que si **l'écriture du lot** est compatible avec la langue
  cible (`textFitsLanguage` de `script.ts`), d'après `Intl.Locale#maximize()`
  (`fr` → latin, `uk` → cyrillique, `ja` → kanji et kana, `ko` → hangul et
  hanja ; une sous-étiquette d'écriture l'emporte ; `sr`, `bs`, `uz`, `az`,
  `kk`, `ku`, `pa`, `tk` acceptent leurs deux écritures). Le texte visible
  (balises, attributs et entités retirés) se compte en **mots**, pas en
  lettres : un idéogramme ou un kana vaut un mot, toute autre suite de lettres
  aussi. Cible en latin : au moins la moitié des mots dans son écriture. Autre
  cible : les mots latins (emprunts, noms de produits) sont mis à part, au
  moins la moitié des autres sont dans son écriture, et celle-ci fait au moins
  10 % du texte. ⚠️ Compter les lettres (première version) donnait cinq voix
  à « Docker » contre une à « 镜 » : un texte technique chinois, japonais ou
  coréen mêlé de noms de produits était refusé comme « pas dans la langue
  cible », et le même texte passait pour du français (relecture 1.9.0).
  Sans lettre, ou langue sans écriture connue, rien ne se
  conclut : accepté. Raison : sur un résumé persan, Ollama répondait
  `lang: fr` et « Traduire » affichait « Déjà en français. », mis en cache
  30 jours. Refusé : un `same` est une **réponse inexploitable** (rejeu une
  fois, le message utilisateur complété de `translateNotSameHint` — « les
  segments ne sont pas en {cible}, traduis-les » —, sinon `segments` sans
  repli, **rien en cache**) ; des segments annoncés « déjà dans la cible »
  sont servis **comme une traduction**, langue source `null` (celle annoncée
  est fausse), sauf s'ils recopient la source (écho : inexploitable). Limite
  assumée : la garde juge l'écriture, pas la langue — un texte espagnol
  annoncé français, ou du japonais tout en kanji annoncé chinois, passe.
  **La garde est relue à la lecture du cache** (troisième round,
  `acceptCached` de `runWithFallback`) : un « déjà dans la cible » écrit
  avant elle — la table `ai_cache` de SQLite n'expire pas, elle n'est purgée
  qu'au-delà de 10 000 lignes — restait servi indéfiniment. Une entrée
  refusée est traitée comme absente : l'appel part, et sa réponse la
  remplace sous la même clé ; un rejeu `cacheOnly` rend `not_cached`.
  Cache : une entrée par lot, clé `op: translate` +
  fournisseur + modèle + **langue cible** + article + sha1 (16 hex) du scope et
  des segments du lot ; la valeur (`AiCacheValue`) porte le lot en JSON dans
  `text` et la langue source dans `lang`. Plafond : **une unité par requête**
  (le rejeu d'une réponse inexploitable ne compte pas double), réservée
  avant, rendue si la requête échoue ; un article de quatre lots compte
  quatre. Un lot **coupé en deux** faute de temps (côté client, voir
  « Traduction de l'article ») compte **une unité par moitié** — l'appel
  abandonné est rendu —, donc un article de quatre lots dont un rejoué
  compte cinq. ⚠️ Rendre l'unité ne rend pas l'argent : un fournisseur payant
  peut facturer l'appel que FriRSS a abandonné (jetons déjà produits). Anthropic reçoit `maxTokens: 8192`,
  OpenAI rien. **Échéance proportionnelle au lot** (`translateDeadlineMs`) :
  30 s + 75 ms par mot du lot (`TRANSLATE_DEADLINE_BASE_MS`,
  `TRANSLATE_DEADLINE_PER_WORD_MS`), plafonnée à **110 s**
  (`TRANSLATE_DEADLINE_MAX_MS`) — 300 mots : 52,5 s ; 1 200 mots : 110 s.
  La traduction d'un résumé (un segment d'une centaine de mots) a donc
  environ 40 s : un lot court a **moins** que les 50 s du résumé, et c'est
  voulu — l'échéance suit le travail.
  Le plafond garde 10 s de marge sous les 120 s que le nginx du conteneur
  accorde à `/api/`. Les mots se comptent comme les compte le client qui
  découpe les lots (`segmentWordCount` de `text.ts`, copie de `wordCount` :
  une paire de caractères vaut un mot en chinois, japonais, coréen et thaï ;
  test de parité dans `articleSegments.test.ts`). Le premier candidat peut
  prendre l'échéance **entière**, au-delà des 60 s de `TIMEOUT_MS` ; le
  suivant reçoit ce qui reste, et sous 2 s plus rien ne part ; le rejeu d'une
  réponse inexploitable est borné par la même échéance. Raison : la sortie
  d'une traduction est aussi longue que son entrée, et les 50 s du résumé
  coupaient un lot de 1 200 mots sur un Ollama local (502 « timeout », et
  aucun repli : l'échéance était dépensée). **Rien n'est propre à un
  fournisseur ni réglable**. Un lot coupé faute de temps répond 502
  `ai_failed` avec `detail: 'deadline'` (appel marqué `timedOut`, ou échéance
  dépensée avant tout appel) ; le client le rejoue alors coupé en deux (voir
  « Traduction de l'article »). Bornes :
  `articleId` ≤ 512 caractères, `segments` tableau de 1 à 1 000 chaînes non
  vides totalisant ≤ 200 000 octets (sans borne sur le nombre, des centaines
  de milliers de segments d'un octet, chacun enveloppé dans `<seg n="…">`,
  gonflaient le prompt pour une seule unité du plafond), `scope` connu,
  `regenerate` et `cacheOnly` absents ou booléens, sinon 400 `invalid_body`
  (les deux à `true` ensemble aussi : relire sans cache et ne lire que le
  cache se contredisent) ; `targetLang` hors des 28 langues de `languages.ts` (`AI_LANGUAGES`, ni `ru`
  ni `he`) → 400 `invalid_lang`. Les autres erreurs sont celles du résumé
  (même fonction `sendAiError`) : 404 `ai_disabled`, 429 `ai_daily_cap` avec
  `cap` / `resetAt`, 409 `no_provider`, 422 `ai_refused` (avec `provider`),
  502 avec `kind`, `provider` et `ownKey`.
  **`cacheOnly: true`** (rejeu d'une traduction déjà montrée) : le serveur ne
  lit que son cache (`Attempt.cacheOnly` de `runWithFallback`, pour chaque
  candidat dans l'ordre du repli). **Garantie, tenue côté serveur et non par
  la bonne conduite du client : aucun appel au fournisseur, aucune unité du
  plafond** — la sortie `not_cached` précède la réservation, l'échéance et
  l'appel, donc ni un plafond atteint ni une échéance dépensée ne changent la
  réponse. Une entrée trouvée répond comme tout succès du cache
  (`fromCache: true`). Aucune entrée pour aucun candidat → **404
  `{ error: 'not_cached' }`**, traité dans la route avant `sendAiError` (une
  absence que le client attend, pas une panne : rien dans le journal, pas de 502).
  Le rejeu **ne passe pas par la génération partagée** (`shareInflight`) : il
  n'en crée pas et ne s'y rattache pas — un rejeu qui se rattacherait à un
  vrai appel en cours le ferait répondre `not_cached`, et un vrai appel qui se
  rattacherait à un rejeu hériterait de ce refus. Tests : `attempt.test.ts`,
  `translate.test.ts`, `server/test/ai.test.ts`.
- **Administration** : `PUT /api/admin/ai/settings` valide **tout avant
  d'écrire** (un 400 ne laisse aucune écriture partielle) ; booléens stricts
  (`=== true`), `dailyCap` entier ≥ 0, `defaultProvider` nombre ou `null` d'un
  fournisseur existant. `PUT …/providers/order` exige **exactement** l'ensemble
  des identifiants existants. Un champ fourni mais vide est un 400 pour `name`,
  `type`, `baseUrl` et `model`, jamais un effacement silencieux ; en revanche
  `adminKey: ''` (comme `null`) est accepté et **efface** la clé. Supprimer le fournisseur par défaut vide
  `ai_default_provider`. `POST …/providers/:id/test` répond **200** avec
  `{ ok:false, kind, message }` en cas d'échec (message ≤ 200 caractères) : un
  test raté n'est pas une erreur HTTP. L'écran en tire **un message par cause**
  (`testFailKey`, `ai/AdminProviders.tsx`) : `auth` → « Échec : clé refusée par le
  fournisseur », `quota` (402 / 429) → « Échec : quota ou crédits épuisés chez
  le fournisseur », tout le reste (technique, refus, réseau) → « Échec du test »,
  sans hypothèse. Le détail du fournisseur suit sur sa propre ligne. *(Jusqu'au
  2026-10-20, tout échec disait « vérifiez l'URL, le modèle et la clé » — y
  compris une clé OpenAI sans crédits, dont l'URL, le modèle et la clé étaient
  justes.)* ⚠️ Un abonnement ChatGPT ne donne **aucun** crédit d'API : une clé
  d'un compte sans crédits prépayés liste les modèles mais répond 429 à tout appel.
  Enregistrer le fournisseur ou effacer sa clé **oublie** le résultat, même
  celui d'un test encore en route : « clé refusée » restait à côté
  d'« Enregistré » (1.12.1). Un réglage du bloc refusé par le serveur revient
  seul en arrière, sans toucher à ceux changés entre-temps. Test :
  `ai/AdminProviders.stale.test.tsx`.
- **Interface — Préférences** : section **« IA »** (un mot, comme les autres)
  des Préférences. **Pour l'admin seul, le bloc « Fournisseurs » ouvre la
  section** (voir plus bas). Viennent ensuite, pour tous (admin compris), le
  bloc **« Résumés »**, qui porte un curseur « Longueur du résumé »
  (`type="range"`, 5 à 50 %, pas de 5, valeur
  affichée à droite et annoncée par `aria-valuetext`, formatée par la langue —
  « 20 % » en français, « 20% » en anglais — via `Intl.NumberFormat`, sans clé
  de traduction) et son aide « Jamais moins de trois phrases » ; pour un
  non-admin, la ligne d'introduction (`ai.userIntro`) y sert de texte d'aide.
  Quand l'admin a attribué une **consigne de résumé** au compte
  (`summaryStyleFixed` de `/api/ai/config`), la consigne décide de la
  longueur : le curseur est désactivé, le pourcentage disparaît et l'aide
  devient « Fixée par la consigne de l'admin. » (`ai.ratioFixedHint`). La
  valeur réglée est gardée et reprend si la consigne est retirée.
  Sous le curseur, dans cet ordre : **« Fournisseur préféré »** (`<select>`
  natif ; l'option vide est « Par défaut (X) », X étant ce que la résolution
  prendra vraiment sans préféré : le défaut de l'admin s'il est **disponible
  pour ce lecteur**, sinon le premier disponible dans l'ordre de l'admin —
  nommer un défaut hors de sa portée annonçait un fournisseur qui ne servirait
  jamais ; « Automatique » quand aucun n'est disponible ; un fournisseur sans clé utilisable
  est grisé « (clé requise) » ; un choix qui désigne un fournisseur supprimé
  reste affiché « Fournisseur supprimé » au lieu de retomber en silence sur le
  défaut — `ProviderOptions`, dans `ai/shared.tsx`, et le menu de fournisseur du bloc
  « Par flux et catégorie » suivent la même règle, `providerChoices`) ; **« Repli automatique »**
  (interrupteur, **activé** par défaut ; deux aides, toujours affichées et
  toutes deux liées à l'interrupteur : la première dit qu'une panne
  (injoignable, clé refusée, quota, délai) passe au suivant et que l'en-tête le
  dit, la seconde (`fallbackManualHint`) que ni une réponse inexploitable ni
  un refus ne basculent seuls — l'article propose alors « Réessayer avec… » —
  et que, réglage éteint, c'est vrai de toute panne) ; **« Résumé automatique à l'ouverture »** (interrupteur, **éteint**
  par défaut ; il vaut « partout », et son aide le dit : « sauf réglage
  contraire par flux ou catégorie ») — l'allumer ouvre une confirmation de coût
  (chaque résumé est un appel facturable au fournisseur de l'utilisateur ; un
  modèle local ne coûte rien), et **Annuler le laisse éteint** ; l'éteindre ne
  demande jamais rien. Cette boîte (`AutoSummaryConfirm`, dans `ai/shared.tsx`)
  est la même que celle des choix « Résumer » de « Par flux et
  catégorie » et ne s'ouvre qu'**une fois par compte** : la confirmer, ici ou
  là, pose `aiAutoSummaryConfirmed`, après quoi rallumer le global (ou un
  « Résumer ») s'applique directement, sans boîte ; puis **« Traduire le
  résumé automatiquement »** (interrupteur, **éteint** par défaut,
  `aiAutoSummaryTranslate`, aide `ai.user.summaryTranslateHint` : un résumé
  dans une autre langue est traduit dès qu'il s'affiche, un court appel de
  plus ; toujours le cas pour un article traduit automatiquement ; réglable
  par flux et catégorie) — **sans confirmation** : il ne traduit qu'un résumé
  déjà demandé, quelques phrases ; puis **« Bouton « Résumer » dans
  l'article »** (interrupteur, **allumé** par défaut, `aiPanelAlways` ;
  « Panneau Résumé IA toujours visible » avant la 1.12.1, même clé, même
  valeur gardée ; son aide dit qu'éteint, « Résumer » passe dans la barre
  d'outils (dans la feuille « … » sur smartphone — la touche `s` et la palette,
  elles, ne se trouvent que sur ordinateur) et que le réglage se refait par flux
  et catégorie plus bas) : il ne coûte rien, donc aucune confirmation ;
  enfin la ligne **« Appels IA payés par l'instance aujourd'hui : N sur M »**
  (résumés et traductions, un seul compteur ; N relu à chaque ouverture de la
  section, voir `aiStore` plus haut),
  affichée seulement pour un **non-admin**, avec un plafond journalier
  **> 0** et au moins un fournisseur `available` + clé admin + partagé + sans
  clé personnelle (sinon le plafond ne le concerne pas). Les trois réglages
  (`aiPreferredProvider`, `aiFallback`, `aiAutoSummary`) vivent dans
  `useUiStore` et se synchronisent, tout comme la visibilité du panneau
  (voir « Interface — panneau ») : `aiPanelAlways`, `aiCategoryPanel`
  (`{ nom: true | false }`, normalisé par `normalizeAiCategoryBooleans` : ici
  « faux » est une valeur, pas l'absence) et `feedSettings[id].aiPanel`. Ces
  trois-là ne coûtent rien, mais `aiCategoryPanel` et les `aiPanel` de flux
  suivent **la même règle que les choix de coût** : la déconnexion
  (`forgetAiAccountChoices`) vide `aiCategoryPanel` et retire `aiPanel` de
  chaque flux (`AI_FEED_KEYS`), et `applyServerPrefs` les vide quand des
  préférences serveur non vides n'ont pas la clé. Seul `aiPanelAlways`
  diffère : la déconnexion le **laisse**, et `applyServerPrefs` le force à
  **vrai** (et non à faux comme `aiAutoSummary`) — un compte d'avant le
  réglage retrouve le panneau qu'il a toujours eu — ; `ToggleSwitch` accepte `describedBy` pour
  relier chaque interrupteur à son aide. **Aucun choix IA qui engage un coût
  ne s'hérite d'un autre compte** : `aiAutoSummary`, les deux confirmations
  de coût, le fournisseur préféré (`aiPreferredProvider`) et celui de la
  traduction (`aiTranslationProvider`), la traduction automatique du résumé
  (`aiAutoSummaryTranslate`), les automatismes par catégorie (`aiCategoryAutoTranslate`,
  `aiCategoryAutoSummary`, `aiCategoryAutoSummaryTranslate`, `{ nom: true | false }` comme `aiCategoryPanel` et
  normalisés de même par `normalizeAiCategoryBooleans` — un `{ nom: true }`
  d'avant, quand seul `true` existait, reste valable), les fournisseurs par catégorie
  (`aiCategoryProviders`) et, dans `feedSettings`, les réglages IA par flux
  (`aiAutoTranslate`, `aiAutoSummary`, `aiAutoSummaryTranslate`, `aiProvider`). Ils vivent aussi dans
  le localStorage, que la déconnexion ne vide pas. Deux gardes, pour
  qu'aucun compte n'en hérite sans avoir vu l'avertissement de coût. **La
  déconnexion les remet à zéro**, comme l'arrivée d'un autre compte sans
  déconnexion (`onSessionLeft`, abonnement de `aiStore.ts` à
  `useAuthStore` : résumé automatique, traduction automatique du résumé et
  confirmations éteints, puis
  `forgetAiAccountChoices` de `uiStore.ts`, qui remet les deux fournisseurs
  globaux à `null` (« par défaut », « même que le résumé »), vide les tables
  par catégorie et retire les clés IA de chaque flux — les autres réglages du
  flux restent, une entrée vidée disparaît : `withoutAiFeedOverrides`) ; le
  compte qui part garde ses valeurs serveur, car le jeton est déjà nul et
  `stopSync()` annule l'envoi différé. Un **compte neuf** (préférences serveur
  vides) pousse l'état local au serveur : cette remise à zéro le protège, et
  depuis la 1.12.0 le retour de tous les réglages à l'usine après un autre
  compte (« Amorçage », *Préférences serveur*). Et **`applyServerPrefs` les force à éteint** quand des
  préférences serveur non vides n'ont pas la clé (compte qui ne l'a jamais
  réglée ; même tri que `confirmMarkAllRead`) : `aiAutoSummary`,
  `aiAutoSummaryTranslate` et les confirmations à faux, les deux fournisseurs
  globaux à `null`, les tables par catégorie à `{}` ; sans
  `feedSettings`, les réglages IA par flux tombent et le reste demeure —
  quand le serveur porte `feedSettings`, sa valeur l'emporte entièrement.
  Seules la langue cible (`aiTranslationLanguage`) et le repli
  (`aiFallback`) restent sur un navigateur partagé, et c'est voulu : une
  langue et un interrupteur de sécurité n'engagent aucun coût par
  eux-mêmes.
  Sous « Résumés », pour tous, le bloc **« Traduction »**
  (`ai/TranslationBlock.tsx`) : deux `<select>` natifs. **« Langue cible »** :
  en tête « Langue de l'interface (X) » (valeur `'ui'`, X étant la langue que
  `targetLanguage` tire de la langue d'interface — `en` pour une langue hors
  liste), puis les 28 langues de `AI_LANGUAGES`, **nommées par
  `Intl.DisplayNames` dans la langue d'interface** (aucune clé de traduction)
  et triées par ce nom. **« Fournisseur »** : « Même que le résumé » (valeur
  vide, `null`), puis `ProviderOptions` (clé requise grisée, fournisseur
  supprimé gardé visible). Préférences synchronisées `aiTranslationLanguage`
  et `aiTranslationProvider`. Pas d'interrupteur global « tout traduire » : il
  traduirait aussi les flux déjà dans la langue cible ; la traduction
  automatique ne se règle que par flux ou catégorie.
  Tout en haut, avant « Résumés » (ordre pour l'admin : « Fournisseurs »,
  « Résumés », « Traduction », « Par flux et catégorie », « Mes clés » ; pour
  un utilisateur, les quatre derniers seuls), le bloc « Fournisseurs »,
  réservé à l'admin (`AiTab.tsx` le rend en premier enfant ; détail
  ci-dessous). La section n'est montée que pour un admin ou quand l'IA est
  activée.
- **Interface — « Fournisseurs »** (`ai/AdminProviders.tsx`, admin seul ;
  refait le 2026-10-22 sur « ce n'est pas très joli, ni pratique ») :
  - **Titre et interrupteur** « Activer l'IA » sur la même ligne ; à 320 px
    l'interrupteur passe dessous, aligné à droite (`flex-wrap`, `ml-auto`).
  - **Liste bordée, une ligne par fournisseur** (séparateurs
    `--panel-border`, pas une carte par ligne). Grille de deux colonnes : à
    gauche le nom (`font-semibold`, coupé, nom complet en `title`), suivi du
    badge **« par défaut »** (`ai.admin.defaultBadge`, `text-[11px]`, fond
    `--accent-glow`, texte `--accent`) sur le seul fournisseur par défaut, puis
    le modèle (coupé, `title`) et « · clé enregistrée » en accent **hors de la
    coupe** (à 320 px, quand la mention suivait un texte tronqué, elle n'était
    jamais visible) ; à droite l'**étiquette de type** courte (`TypeTag` :
    « Compatible OpenAI » / « Anthropic », `ai.admin.type{Openai,Anthropic}Short`,
    contour fin, coupée au-delà de 8 rem sous 640 px, 10 au-dessus) — l'intitulé long, avec ses
    exemples, reste celui du choix de l'éditeur — puis les actions
    **« Tester »**, **« Modifier »** et **« ⋯ »**. Sous 640 px (`sm`), trois
    lignes : nom + étiquette, modèle + clé, puis les trois boutons alignés à
    droite, 44 px au format mobile (`prefs-tap-btn`). Noms accessibles :
    « Tester — X », « Modifier — X », « Plus d'actions — X »
    (`aria-haspopup` `menu`, ou `dialog` au doigt ; `aria-expanded`).
  - **Menu « ⋯ »** : `Popover` du volet de lecture **par portail** sous
    `<body>` à la souris (`role="menu"`, flèches, Échap), `BottomSheet` titrée
    du nom au doigt (`useBreakpoint() !== 'desktop'`), comme « Résumer
    avec… ». Entrées : **Monter**, **Descendre**, **Définir par défaut**
    (`saveSettings({ defaultProvider })`), un séparateur, **Supprimer** (en
    `--danger`, « Supprimer — X », ouvre la confirmation existante). Les
    actions impossibles — monter le premier, descendre le dernier, redéfinir
    le défaut — restent visibles en `aria-disabled` (focalisables, les flèches
    passent dessus) ; sur le défaut, l'entrée se lit « Fournisseur par
    défaut », cochée en accent. Toute action ferme le menu et **rend le focus
    au bouton « ⋯ »**, y compris après un déplacement (un nœud déplacé dans le
    DOM perd le focus : un `useLayoutEffect` sur la liste le lui rend). Le
    menu d'un fournisseur supprimé ne reste pas ouvert.
    ⚠️ **Le menu, la feuille et la confirmation vivent sous `<body>` mais les
    événements React remontent à travers les portails** : la fermeture de
    Préférences au clic dehors ne se déclenche donc que si la cible est le
    **fond lui-même** (`e.target === e.currentTarget`), jamais sur « toute cible
    hors du panneau » — sans quoi un clic dans le menu fermait tout le panneau
    (Supprimer n'atteignait jamais sa confirmation). Test :
    `Preferences.portal.test.tsx`.
  - **Après une suppression, le focus** va au « ⋯ » de la ligne qui prend la
    place, de la précédente si c'était la dernière, au bouton « Ajouter »
    s'il n'en reste aucune (à « Fermer » si l'éditeur est ouvert), seulement
    s'il est perdu (`src/lib/focusWhenLost.ts`) : il tombait sur la page et
    Tab repartait du choix du thème. **« Champs obligatoires »** disparaît dès
    la saisie ; un échec d'enregistrement reste affiché, lui, jusqu'à la
    prochaine action. `ai/AdminProviders.focus.test.tsx`.
  - **Plus de liste déroulante « Fournisseur par défaut »** (ni d'option
    « Aucun ») : le badge montre le défaut, le menu le change. Supprimer le
    fournisseur par défaut retire le badge ; on ne revient plus à « aucun
    défaut » depuis l'écran (le serveur résout alors dans l'ordre de la liste).
  - **Résultat d'un test** sous sa ligne, inchangé, précédé d'une pastille ●
    (accent si réussi, `--danger` si échec, gris pendant le test).
  - **Éditeur** sous la liste (« + Ajouter un fournisseur » quand il est
    fermé), cadre `--panel-border`, `role="group"` nommé par son titre
    « Nouveau fournisseur » / « Modifier X » (`ai.admin.newTitle`,
    `ai.admin.editTitle` — le nom enregistré, pas celui en cours de saisie).
    Champs sur **une seule colonne** (Nom, Type, URL de base, Modèle +
    « Lister les modèles », puis la liste des modèles) : la colonne de contenu
    de Préférences fait 462 px au plus, et deux colonnes (point de rupture
    `sm:` sur la fenêtre, puis envisagée en requête de conteneur) rognaient le
    sélecteur de type et faisaient passer « Lister les modèles » à la ligne. La clé sur sa propre ligne, avec
    « Effacer la clé » au bout du champ si une clé est enregistrée. « Partager
    cette clé avec les utilisateurs » est une ligne à interrupteur
    (`ToggleSwitch`), comme les autres réglages. En bas, « Enregistrer »
    (accent), « Fermer », puis « Enregistré ». Après un enregistrement,
    l'éditeur **reste ouvert** (clé effacée du champ) pour tester aussitôt.
    « Enregistrer » est **désactivé pendant la requête** (un double-clic
    créait deux fournisseurs) ; un enregistrement lent ne ramène pas l'éditeur
    sur son fournisseur si l'admin en a ouvert un autre entre-temps
    (`editSeq`, avancé aussi par « Fermer ») ; ce qui est tapé pendant la
    requête est gardé, et « Enregistré » ne s'affiche que si rien n'a changé
    depuis le clic (`draftRef`) — puis disparaît dès que le formulaire change.
    Le plafond quotidien s'enregistre en quittant le champ, sur Entrée, ou
    quand la section disparaît avec la session encore ouverte (Échap ferme les
    Préférences sans `blur`). La
    clé est envoyée sans les espaces qui l'entourent (client et serveur) ;
    des espaces seuls ne remplacent pas la clé enregistrée.
  - **Réglages du bloc**, à plat sous l'éditeur, sans repli :
    l'interrupteur « Les utilisateurs peuvent saisir leur propre clé » et le
    « Plafond quotidien par utilisateur ». Interrupteur éteint, la route des
    clés répond `403 user_keys_disabled` et le bloc « Mes clés » disparaît
    chez les utilisateurs.
- **Interface — « Consignes de résumé »** (`ai/SummaryInstructions.tsx`,
  admin seul, sous « Fournisseurs » ; issue #41). L'admin y écrit comment les
  résumés doivent être rédigés, puis choisit qui utilise quelle consigne.
  - **Liste bordée, une ligne par consigne** : le nom (coupé, entier au
    survol), « Utilisée par N comptes » ou « Utilisée par aucun compte »,
    « Modifier » et « Supprimer ». Supprimer se confirme, et la confirmation
    dit combien de comptes reviennent à la consigne de FriRSS.
  - **« Nouvelle consigne »** ouvre l'éditeur prérempli avec le texte
    d'origine (`defaultText`, rendu par le serveur). À 20 consignes, le
    bouton est désactivé et une ligne dit pourquoi.
  - **Éditeur** : nom (40 caractères), zone de texte avec compteur
    (« 1 240 / 2 000 », formaté par la langue ; pas de `maxLength`, un texte
    collé trop long serait coupé sans rien dire : le compteur passe en rouge
    et « Enregistrer » attend), « Reprendre le texte d'origine » (ne fait que
    remplir la zone de texte). Trois aides : ce que l'admin décide (langue,
    longueur, forme, ton, dans la langue qu'il veut) ; **« Ce que vous ne
    pouvez pas changer »** — FriRSS garde ses règles autour du texte, parce
    qu'une page web peut cacher des phrases adressées à l'IA ; et, pour une
    consigne déjà utilisée, que modifier le texte fait refaire les résumés.
    Un nom déjà pris est dit en clair, un nom à caractère invisible ou de
    contrôle aussi ; la saisie reste. Un second clic sur
    « Enregistrer » ne crée pas une seconde consigne.
    Une réponse lente ne ferme que l'éditeur qui l'a demandée : une autre
    consigne ouverte entre-temps garde sa saisie, et un échec s'affiche alors
    en tête du bloc (1.12.1).
  - **« Qui utilise quelle consigne »** : une ligne par compte (tous, dans
    l'ordre de l'onglet Administration ; un compte désactivé est marqué), avec
    une liste déroulante « Consigne de FriRSS » + les consignes. Le choix
    s'enregistre aussitôt ; s'il échoue, la liste revient à l'ancienne valeur
    et l'erreur s'affiche. Cette partie n'apparaît qu'avec au moins une
    consigne.
  - Après chaque écriture, la configuration IA est rechargée : si l'admin
    s'est attribué une consigne, son curseur « Longueur du résumé » se grise
    sans recharger la page. Pour essayer une consigne, l'admin se l'attribue
    et utilise « Régénérer » sur un article.
  - Chargement raté : un message, ni liste vide ni bouton trompeurs.
  - **Focus** : fermer l'éditeur le rend au bouton qui l'a ouvert (« Nouvelle
    consigne », démonté pendant l'édition, le reprend à sa réapparition) ;
    supprimer une consigne le rend au bouton d'ajout. Sans cela il tombait sur
    la page, et Échap ne fermait plus les Préférences.
  - Une attribution ne met à jour que la ligne de son compte (deux réponses
    revenues dans le désordre remettaient l'ancienne valeur d'un autre) ; son
    erreur s'affiche au-dessus de la liste des comptes, pas en tête du bloc.
- **Interface — « Mes clés »** (`ai/KeysBlock.tsx`, sous « Par flux et
  catégorie », pour tous, admin compris) : **rendu seulement si
  `config.userKeysAllowed`** (réglage admin « Les utilisateurs peuvent saisir
  leur propre clé », dans « Fournisseurs »), sinon rien, pas même le titre.
  Un titre, une aide (« votre clé sert à vos résumés et traductions et
  passe avant celle de l'administrateur ; elle n'est jamais réaffichée »), puis
  une ligne par fournisseur de `config.providers` : son nom, son état (« clé
  enregistrée » en accent, ou « aucune clé »), un champ `type="password"`
  `autoComplete="new-password"`, **toujours vide**, et « Enregistrer »
  (désactivé tant que le champ est vide) ; « Effacer » (en rouge) n'existe que
  si une clé est enregistrée. Chaque ligne (`KeyRow`) porte son propre champ,
  sa propre requête et son propre message : enregistrer une ligne ne vide pas
  les autres, et ses boutons sont désactivés pendant son envoi. Appel :
  `setAiUserKey(id, clé)` ou `(id, null)` ; au succès, champ vidé, `load()` du
  `useAiStore` (l'état « clé enregistrée » et la disponibilité des
  fournisseurs suivent) et un bref `role="status"` (« Clé enregistrée. » /
  « Clé effacée. ») ; à l'échec, `role="alert"` « Enregistrement impossible.
  Réessayez. » et le champ **garde** ce qui a été tapé pour un nouvel essai.
  ⚠️ **La clé tapée ne sort jamais de l'état local de la ligne** : elle n'est
  relue d'aucune route, ni répétée dans un message ni laissée dans le DOM après
  l'enregistrement. Si l'admin retire la permission, les clés déjà stockées sont
  **ignorées, pas supprimées** (règle du serveur ci-dessus) : le bloc disparaît
  et elles reviennent intactes dès qu'il la rend. Mobile : nom et état sur une
  ligne qui passe à la ligne, champ pleine largeur, boutons dessous (tient à
  320 px), cibles de 44 pt.
- **Interface — « Par flux et catégorie »** (`ai/RoutingBlock.tsx`, boutons
  dans `ai/RoutingControls.tsx`, juste sous « Traduction », pour tous,
  admin compris) : le fournisseur et les quatre automatismes, réglés par
  catégorie et par flux. **Tout se voit d'un coup, tout se change en un clic**
  (1.12.1) : chaque catégorie et chaque flux a son nom et son IA sur une
  ligne, et dessous quatre boutons qui portent leur **mot** : « Résumer »,
  « Traduire », « Résumé FR », « Bouton » (`SettingToggle`, `role="switch"`).
  Une phrase dit comment les lire (`ai.routing.hint`), et « Que fait chaque
  bouton ? » (`ai.routing.help`, un `<details>` replié) ce que fait chacun
  (`keySummary`, `keyTranslate`, `keySummaryTranslate`, `keyPanel`,
  `keyProvider`) ; la bulle d'un bouton dit sa valeur, d'où elle vient, et ce
  qu'il fait.
  **Pourquoi** : de 1.8.0 à 1.12.0, une matrice d'icônes demandait une légende
  de dix lignes et prenait la place des noms (37 px pour « La Gazette du Lac »
  sur un ordinateur). Une version intermédiaire, jamais publiée, montrait un
  seul réglage à la fois : les noms tenaient, mais plus la vue d'ensemble.
  **Aspects** : allumé, vert avec une **coche** ; éteint, gris. **Couleur
  pleine et demi-gras** : réglé sur cette ligne (`data-own`). **Couleur pâle** :
  la ligne suit ce qui est au-dessus — la catégorie pour un flux, les réglages
  généraux pour une catégorie ou un flux sans catégorie. Contraste d'au moins
  4,5:1 dans les six thèmes livrés.
  **Un clic** inverse ce qui est montré. S'il ramène à ce que donne
  « au-dessus », la valeur propre est retirée et la ligne **suit de nouveau** ;
  sinon elle est écrite. On ne peut donc plus fixer une valeur égale à celle du
  dessus ; une telle valeur déjà enregistrée est gardée et montrée comme réglée.
  Un flux rangé dans **deux catégories** peut suivre l'autre que celle affichée
  au-dessus (un « Oui » l'emporte sur un « Non ») : une ligne sous ses boutons
  la nomme, « Traduire — Oui (par Culture) » (`byCategoryOn` / `byCategoryOff`,
  `decidingCategory` de `lib/aiAuto.ts`).
  **« Résumé FR » suit aussi « Traduire »** : sur une ligne dont l'article est
  traduit automatiquement (catégorie à `true`, ou `autoFor('translate')` pour un
  flux), le volet de lecture traduit le résumé quoi que dise ce réglage. Le
  bouton est donc allumé, pâle, même par-dessus un « Non » propre
  (`withTranslate`) ; un clic n'écrit rien et l'explique dans un message,
  « Résumé FR — Oui (par « Traduire ») » (`viaTranslate`, `aria-disabled`). Le
  « Non » enregistré reste gardé et reprend si Traduire s'éteint. « FR » est la
  langue cible en code court (`summaryTranslateShort`, `aiTranslationLanguage`
  ou la langue d'interface).
  **IA** (le fournisseur, `ChoicePicker`) : « Par défaut » en gris, ou le nom du
  fournisseur en demi-gras. Le bouton ouvre la liste **par portail** : `Popover`
  (des `menuitemradio`) au format bureau, `BottomSheet` (de simples boutons,
  `aria-current` sur le choix en cours) ailleurs ; le focus revient au bouton à
  la fermeture, choix fait ou non.
  Les choix suivent `providerChoices` (`lib/aiProviderChoices.ts`), **la même
  règle que `ProviderOptions`** : « Par défaut » (retire le réglage), un
  fournisseur sans clé utilisable listé mais **inerte** (`aria-disabled`, pas
  `disabled` : les flèches du popover s'y bloqueraient), « Fournisseur
  supprimé » tant que la valeur enregistrée n'existe plus. Précédence : **flux >
  catégorie > fournisseur préféré** (voir « Résolution »).
  **Groupes** : chaque catégorie et ses flux sont cerclés, 12 px entre groupes,
  dans l'ordre de `groupFeedsByCategory`, **tout replié à l'ouverture** — un flux
  n'est rendu que déplié. La catégorie est une **bande de titre** : fond marqué,
  nom plus grand et gras, boutons plus hauts ; ses flux sont **en retrait**
  dessous, sur le fond de la page. La bande porte le bouton de dépli
  (`aria-expanded`, `aria-controls` tant qu'il est déplié), « N flux » et
  « , N réglés » : les flux qui montrent au moins une valeur propre. Le dernier
  groupe, « Sans catégorie », n'a pas de réglage de groupe. Un flux rangé dans
  deux catégories apparaît sous chacune.
  **Place** : un nom prend jusqu'à quatre lignes (`title` = nom complet). Les
  boutons vont par deux paires : une rangée de quatre, ou deux rangées de deux
  quand les mots ne tiennent pas (320 px, ou une langue aux mots longs). Chacun
  réserve la place de sa coche et de son gras (`data-word`), pour que rien ne
  bouge au clic. Au doigt, 44 px à toucher, tablette à l'horizontale comprise ;
  un bouton n'en montre que 36, le reste déborde autour (`::before`).
  **Données inchangées** : `aiCategoryAutoSummary` / `aiCategoryAutoTranslate` /
  `aiCategoryAutoSummaryTranslate` / `aiCategoryPanel` (`{ nom: true | false }`)
  et `aiCategoryProviders`, `feedSettings[id].aiAutoSummary` / `.aiAutoTranslate`
  / `.aiAutoSummaryTranslate` / `.aiPanel` / `.aiProvider`, tous synchronisés ;
  suivre ce qui est au-dessus retire la valeur. Un fournisseur est relu par
  `normalizeAiProviderId` (une valeur corrompue vaut « par défaut »), un nom de
  catégorie par clé propre (`Object.hasOwn`). Priorité : **flux > catégorie >
  général**, par les mêmes règles que le volet de lecture (`autoFor`,
  `panelFor`, `lib/aiAuto.ts`) : vrai dès qu'une catégorie du flux est
  explicitement vraie, sinon faux dès qu'une est explicitement fausse, sinon le
  général — `aiAutoSummary`, `aiAutoSummaryTranslate`, `aiPanelAlways` ; rien
  pour Traduire, éteint. Éteindre un flux sous une catégorie allumée, ou une
  catégorie sous un réglage général allumé, tient.
  « Résumer » et « Traduire » : chaque article de la ligne est résumé ou traduit
  **à l'ouverture**. « Résumé FR » : le résumé est traduit dès qu'il s'affiche
  (voir « Traduction automatique du résumé » plus bas). « Bouton » (« Panneau » avant) :
  « Résumer » est en haut de l'article ; éteint, il est dans la barre d'outils
  (voir « Interface — panneau »).
  **Confirmations, une fois par compte** : allumer « Traduire » sans
  `aiAutoTranslateConfirmed` ouvre « Traduire automatiquement ? » (« Traduire
  un article entier coûte cinq à quinze fois un résumé, et chaque article de
  ce flux sera traduit à l'ouverture… » ; sur une catégorie, « chaque article
  de tous les flux de cette catégorie », 1.12.1) ;
  « Activer » écrit la valeur **et** pose le drapeau, « Annuler » ne change
  rien. Allumer « Résumer » quand le résumé automatique général est
  éteint et que `aiAutoSummaryConfirmed` est faux ouvre la boîte du général
  (`AutoSummaryConfirm`), avec le même effet. Éteindre et suivre de nouveau ne
  demandent jamais rien, et ni « Bouton » (il ne coûte rien) ni « Résumé FR »
  (un court appel sur un résumé déjà demandé) n'ont de confirmation. Les deux
  drapeaux sont synchronisés. Tests : `AiTab.test.tsx`.
  ⚠️ **Limite connue : une catégorie renommée perd son réglage**,
  puisqu'il est rangé sous son nom ; un flux déplacé dans une autre catégorie
  suit celle-ci.
- **Interface — panneau** (`AiSummary.tsx`) : un panneau sur **toute la largeur
  de la colonne de lecture**, au-dessus de l'article, sur une **surface teintée
  réglable** (`--ai-bg` / `--ai-border`, voir « Apparence et thèmes »),
  **doublée d'un filet d'accent de 3 px à gauche** (`border-left` sur `--accent`,
  bordure et coins arrondis inchangés ailleurs), et dont le **texte du résumé
  est un cran plus petit et plus serré que l'article** (14 px / interligne 1,6,
  `--reading-text`, section en retrait de 4 px) : le propriétaire voulait
  distinguer d'un coup d'œil le texte de la machine de celui de l'article.
  - **Sans résumé : un petit bouton « Résumer » après les étiquettes de
    l'article** (`SummarizePill.tsx`, 1.12.1), à la place du bandeau vide qui
    prenait une ligne au-dessus de chaque article. Étincelle et mot, filet
    d'accent ; seul sur la rangée quand l'article n'a pas d'étiquette. 28 px à
    l'ordinateur ; au doigt, 32 px visibles et 44 px touchables. Désactivé hors
    ligne. Touché, il laisse la place au panneau, à qui il passe le focus. Il
    est rendu (`showSummarizePill`) quand l'IA est utilisable, que `panelFor()`
    répond vrai et que le panneau n'est pas là.
  - **Visibilité du panneau : seulement avec une demande.** Il est
    rendu quand l'IA est utilisable **et** que `showAiPanel` est vrai :
    `aiStatus !== 'idle'` (une demande est partie, a échoué ou a abouti), ou un
    résumé est affiché (`aiResult`), ou un résumé automatique va partir et
    `panelFor()` (`lib/aiAuto.ts`) répond vrai — le bouton ne ferait sinon que
    passer pendant le délai. `panelFor` : le réglage propre du flux (`feedSettings[id].aiPanel`,
    **vrai ou faux explicite**) > les catégories du flux (`aiCategoryPanel` :
    **vrai dès qu'une catégorie est explicitement vraie**, sinon faux dès
    qu'une est explicitement fausse — un bouton voulu quelque part n'est pas
    masqué par une autre catégorie) > `aiPanelAlways` (**vrai** d'origine).
    Éteint et sans demande, l'article n'a **ni bouton ni panneau**, et ce qui lance un résumé ne dépend pas
    de lui (leurs gardes — `aiUsable`, en ligne, article ouvert — ne regardent
    pas le panneau) : la touche `s`, la palette, et un **bouton « Résumer »**
    qui en tient lieu (`showSummarizeBarBtn` : IA utilisable, panneau non
    visible — donc ni réglage allumé pour cet article, ni demande
    en cours, ni résumé —, **ni résumé automatique sur le point de partir**
    pour cet article, sans quoi il clignoterait pendant le délai d'une seconde
    à chaque article ; désactivé hors ligne). Ordinateur : un `action-btn`
    de la barre d'outils, après « Article complet » et avant « Traduire ».
    Tactile : **première rangée de la feuille « … »** (`sheet-row`, étincelle),
    qui ferme la feuille puis lance la demande — la barre du bas n'a pas la
    place d'un bouton de plus (sept `flex-1` à 320 px, ≈ 38 px chacun, sous les
    44 pt), et sans lui un téléphone n'aurait que la palette. Le bouton appelle le même chemin que `s`
    (`expandOnFirstSummary` + `handleSummarize`) et **disparaît dès que la
    demande part** : le panneau apparaît (statut `loading`), avec son résumé ou
    son erreur. Le bouton de la barre, démonté sous le focus, le passe au
    **titre du panneau** (son bouton replier/déplier), au lieu de le laisser
    retomber sur la page — seulement s'il l'avait et que rien d'autre ne l'a
    pris (second round, `ReadingPane.ai.test.tsx`). Au doigt, la rangée
    de la feuille « … » n'est pas concernée : la feuille rend le focus à son
    bouton d'ouverture. Il repart avec l'état à l'article suivant, comme le résumé. Le résumé automatique
    (`autoFor`) est indépendant : il part réglage éteint et le fait
    apparaître de même. Réglé dans Préférences → IA → « Résumés » (global) ;
    le choix « Bouton » de « Par flux et catégorie » le précise pour un
    flux ou une catégorie.
  - **Panneau vide = une seule ligne compacte**, visible seulement en attendant un résumé automatique (voir ci-dessus). Tant qu'il n'y a rien à montrer
    (`empty = !done && !loading && !alertText` : ni résumé, ni demande en cours,
    ni erreur), le panneau se réduit à une ligne : étincelle, titre « Résumé
    IA » (13 px, semi-gras) et l'action « Résumer » à droite. **Pas de ligne de
    statut** (le « Pas encore résumé » d'avant n'apprenait rien et doublait la
    hauteur), des marges serrées : `py-1` des deux côtés au bureau (≈ 40 px) ;
    **au doigt, le titre n'a aucune marge** et le bouton « Résumer » est à
    **32 px** (`h-8 px-3`) avec de l'air autour de lui (`py-1 pr-1` sur son
    conteneur, ≈ 12 px à droite avec les 8 px de la racine) : ≈ 42 px au total,
    la ligne de 48 px étant encore trop haute sur un iPhone à ~320 px. À 34 px
    pile, le bouton touchait le haut, le bas et le bord droit du cadre. La zone de toucher y reste de **44 px**
    grâce à un pseudo-élément transparent du bouton (`relative before:absolute
    before:inset-x-0 before:-inset-y-1.5`) : un `min-h-[44px]` ou du
    rembourrage aurait regrossi la ligne. Dès qu'il y a un corps, le bouton et
    l'en-tête retrouvent leurs 44 px pleins. **Pas de
    corps, pas de chevron, et la partie gauche n'est pas un bouton** (un `div`
    du même gabarit, `HeaderLead`) : il n'y a rien à replier. **La ligne d'aide
    « Cliquez sur « Résumer »… » (`ai.hint`) a été retirée**, dans les dix
    langues — retrait assumé : l'action à droite dit déjà quoi faire. Dès
    qu'une demande part, qu'un résumé arrive ou qu'une erreur s'affiche, le
    panneau redevient ce que décrivent les puces suivantes.
  - **En-tête toujours visible** : à gauche, **un seul bouton** (`aria-expanded`,
    `aria-controls`) qui replie ou déplie (dès qu'il y a quelque chose à
    montrer) — étincelle, titre « Résumé IA »,
    statut en petit dessous (« Résumé en cours… » pendant
    une première demande — replié, c'est tout ce qu'on voit, et « Pas encore
    résumé » y contredisait le bouton —, « Résumé par X », « depuis le cache »
    — aussi quand le serveur a rattaché la demande à une génération en cours —,
    « X indisponible » ; « Pas encore résumé » ne se lit plus que sous une
    erreur sans résumé, déplié), chevron qui tourne. À droite, **hors de ce
    bouton** (un clic dessus ne replie rien) : l'action « Résumer » (pleine,
    couleur d'accent) tant qu'il n'y a pas de résumé — désactivée, avec un
    indicateur qui tourne et « Résumé en cours… », pendant la demande —, puis « Résumer
    avec… » (discret) une fois un résumé affiché. Un seul chevron : celui du
    repli ; les points de suspension de « Résumer avec… » disent déjà qu'un
    choix suit. Le statut **passe à la ligne** au lieu d'être tronqué ; quand la
    place manque (320 px), l'action descend sous le titre, alignée à droite
    (`flex-wrap`), au lieu d'écraser le statut. Sur tablette et smartphone,
    en-tête et action font 44 px.
  - **Corps** (déplié, et seulement avec un résumé, une demande ou une
    erreur) : les paragraphes du résumé (corps 14 px, retours à la ligne
    simples gardés par `whitespace-pre-line` pour les listes à puces),
    chacun avec le `lang` de la langue du texte affiché (celle de la
    traduction, sinon celle du résumé) et le `dir` qui en découle
    (`languageDir` de `src/lib/textDirection.ts` : `rtl` pour l'arabe, le
    persan, l'hébreu, l'ourdou…, ou selon la sous-étiquette d'écriture ; `ltr`
    pour une autre langue connue ; `dir="auto"` sans `lang` quand elle est
    inconnue). Sur les paragraphes, pas sur la `section` : son nom accessible
    est dans la langue de l'interface. Raison (1.9.0) : les résumés
    arabes ou persans s'affichaient de gauche à droite, et `dir="auto"` seul
    ne suffit pas — il suit le premier caractère fort, et un résumé persan qui
    commence par « iPhone » partait de gauche à droite. Le texte passe d'abord
    par `stripSummaryMarkdown` (`src/lib/summaryMarkdown.ts`), qui retire le
    markdown simple qu'un modèle rend malgré la consigne : marques de titre
    `#` en début de ligne, `**gras**` (par paires), puces `-` / `*` en début
    de ligne rendues « • » ; un tiret de phrase, `#hashtag`, `5 * 3` ou
    `-12 °C` ne bougent pas (chaque marque exige le début de ligne et
    l'espace). Le texte envoyé à la traduction reste celui du modèle ; la
    traduction est nettoyée de même à l'affichage. Le corps est
    **sans mesure bornée** (l'ancien `max-w-[68ch]` est parti) ; pendant une
    première demande, trois barres d'attente (pulsation coupée par
    `prefers-reduced-motion`) ; sinon l'erreur. Replié, le corps reste monté,
    `hidden` et vide : `aria-controls` ne pointe jamais dans le vide (panneau
    vide, il n'y a ni corps ni `aria-controls`). L'erreur est un
    `role="alert"` ; replié, elle prend la place du statut sous le titre —
    sans cela un échec ne laisserait aucune trace. Sous le message, quand le
    serveur a nommé le fournisseur fautif (`errorProviderId`, ou
    `translation.errorProviderId` pour l'alerte de traduction, le résumé
    primant) et qu'il en reste un autre de disponible : un bouton discret
    « Réessayer avec {X} » (bordure `--danger`, 44 px au doigt, grisé hors
    ligne), **hors** de l'alerte — son texte ne se mêle pas à ce qu'elle
    annonce ; voir « Repli ». Le résumé reste affiché pendant une nouvelle
    demande et après un échec.
  - **Annonces** : une région `role="status" aria-live="polite"`, invisible
    (`sr-only`) et **toujours montée**, ne contient qu'une ligne — « Résumé par
    X, depuis le cache, Y indisponible, traduit par Z » : les résultats et
    leurs bascules, jamais « Traduction en cours » — qui change à l'arrivée
    d'un résumé, panneau replié compris. Ses morceaux, comme ceux du statut
    visible et du bandeau de traduction, sont joints par `ai.separator`
    (« , », virgule pleine chasse « ， » en chinois). Le corps n'y est **pas** : il y était, et déplier ou replier
    faisait relire tout le résumé. L'alerte d'erreur est hors de la région :
    les deux ne s'imbriquent jamais.
  - **Mémoire du repli** : globale (pas par article) et synchronisée
    (`aiPanelCollapsed`). Qui replie le panneau le retrouve replié sur l'article
    suivant et sur ses autres appareils — **mais elle ne joue que dès qu'une
    demande part** (une première demande, un résumé, une erreur) : un article
    sans rien à montrer garde l'en-tête seul, replié ou non, et la valeur
    attend (le résumé qui arrive se montre replié si l'utilisateur l'avait
    replié). Un résumé qui arrive panneau replié **ne
    le rouvre pas** : le statut passe à « Résumé par X ». Seule exception : le
    **tout premier** « Résumer » lancé panneau replié le déplie, une fois par
    appareil (`aiPanelAutoExpanded`, local), sinon on demanderait un résumé sans
    jamais le voir.
  - Le menu « Résumer avec… » ne liste que les fournisseurs disponibles ; c'est
    un popover en portail sur le format ordinateur (Échap, Tab, flèches, clic
    extérieur ; le focus revient au déclencheur) et une feuille du bas sur les
    formats tablette et smartphone (`useBreakpoint() !== 'desktop'`, le format
    est forçable manuellement : ce n'est pas la détection du tactile). Le
    popover vit dans `ReadingPane/Popover.tsx`, partagé avec le menu de
    traduction. Il se termine par « Régénérer » (voir « Régénérer /
    Retraduire »).
  - **Traduire le résumé** : à côté de « Résumer avec… », un **bouton scindé**
    cerclé du filet du panneau — « Traduire » (vers la langue cible : réglage
    `aiTranslationLanguage`, ou `targetLanguage()` de la langue d'interface pour
    `ui`) et un chevron (`aria-haspopup`, libellé « Options de traduction »).
    L'action « Traduire » est là dès qu'un résumé est affiché et qu'un
    fournisseur est disponible — jamais pendant une demande de résumé, et
    **même quand le résumé est déjà dans la langue cible** (il ne
    paraît ni ne disparaît plus selon la langue du texte). Dans ce cas
    (`sameLanguage(result.lang, cible)`), `handleTranslateSummary` ne lance
    rien : un toast « Déjà en {langue}. », **sans appel** ni unité du plafond.
    `result.lang` est déjà passé par la garde de vraisemblance du serveur
    (voir « Langue ») : une langue que l'écriture du résumé dément arrive
    `null`, et « Traduire » part. Est court-circuité tout appel **sans langue choisie** et sans traduction
    affichée, donc aussi « Traduire avec X », qui n'envoie qu'un fournisseur :
    sur un résumé déjà dans la langue cible, il dit « Déjà en {langue} » sans
    appel. « Traduire en… » (une langue explicite) et « Retraduire » partent
    toujours. Tant qu'une
    traduction est affichée, la même place montre « Texte source », quelle que
    soit la cible. Pendant la traduction, l'action est désactivée
    avec « Traduction… » et le statut ajoute « Traduction… » — replié, c'est la
    seule trace. Le chevron ouvre `TranslateMenu.tsx` : un champ « Filtrer les
    langues » au-delà de 12 langues, comme la liste des modèles, posé
    **au-dessus** du `role="menu"` (un champ de saisie n'en est pas un enfant
    permis), puis « Traduire en… » (la langue courante en tête, puis les 27
    autres triées par leur nom `Intl.DisplayNames` dans la langue d'interface ;
    liste bornée en hauteur pour que la seconde section reste en vue) et
    « Traduire avec… » (fournisseurs `available`). Chaque section est un
    `role="group"` de `menuitemradio`, le choix courant en `aria-checked` (la
    coche visible est décorative) ; quand une traduction est affichée, un
    `menuitem` « Retraduire » suit les deux sections (voir « Régénérer /
    Retraduire »). Popover en portail sur ordinateur, feuille
    du bas sur tablette et smartphone (`aria-current` sur le choix courant),
    comme « Résumer avec… ». Clavier, sur ordinateur (`Popover.tsx`, option
    `header`) : le focus part dans le filtre, Flèche bas entre dans la liste,
    Flèche haut depuis le premier élément y revient, Tab passe du filtre à la
    liste et retour au lieu de fermer, Échap ferme. Le Popover se ferme quand
    la fenêtre change de taille, **sauf** sur un écran tactile (`(pointer:
    coarse)`) quand seule la hauteur change pendant la saisie dans son
    champ : c'est le clavier virtuel. Sur ordinateur, une fenêtre raccourcie
    ferme toujours le menu. Sur une
    tablette Android tenue à l'horizontale (disposition bureau, donc le
    Popover et non la feuille), le focus posé dans le filtre ouvrait le
    clavier, qui raccourcissait la fenêtre, et le menu se refermait aussitôt
    ouvert (`Popover.resize.test.tsx`). Il ne recouvre **jamais son bouton**
    (`placeBeside`, `lib/clampToViewport.ts`) : dessous s'il y tient, sinon
    au-dessus, sinon du côté le plus grand, où il défile (le champ de filtre
    reste en vue). Avant, il remontait par-dessus son bouton près du bas de
    l'écran, et le second clic d'un double-clic y choisissait une ligne sans
    rien montrer (`Popover.place.test.tsx`). « Traduire avec X »
    vise la langue de la traduction affichée (sinon la cible) et **garde le
    réglage de repli**, comme « Résumer avec X ». Traduit, le corps montre la
    traduction **en texte** : le résumé part comme un segment HTML (le format
    de `/api/ai/translate`), donc chaque segment rendu passe par `plainText()`
    (sanitiseur puis `textContent`) — sans quoi un `&amp;` ou un `<em>` du
    modèle s'affichait tel quel. Le statut ajoute « traduit en {langue} par Y » (et « X
    indisponible » si le repli a joué), la région vivante l'annonce, et
    « Traduire » devient **« Texte source »**, qui rend le résumé d'origine
    sans requête. Une traduction qui arrive panneau replié ne le déplie pas.
    Si le serveur répond `same` (la langue détectée du résumé était fausse ou
    absente, ou c'est un choix explicite vers sa propre langue), le panneau
    revient au résumé d'origine (une traduction affichée
    disparaît) et un toast bref dit « Déjà en {langue}. ».
    Un échec s'affiche en alerte sous le résumé, qui reste (après un
    « Retraduire » raté, sous la traduction, qui reste aussi), avec le bouton
    « Réessayer avec… » du panneau quand le fournisseur fautif est connu
    (`aiTranslation.errorProviderId`, que « Retraduire » raté garde lui
    aussi). Ce bouton rejoue **la même demande, langue comprise** : la langue
    qui a échoué est gardée avec le fournisseur (`aiTranslation.errorLang`) et
    repart dans `onTranslate({ lang, providerId })` — un « Traduire en
    allemand » raté se réessaie en allemand, pas dans la langue cible par
    défaut. Les messages qui
    nomment l'opération ont leur variante (`aiErrorKey(…, { op: 'translate'
    })`) : sans cause connue, « La traduction a échoué. Réessayez. » ; refus,
    « Le fournisseur a refusé de traduire cet article. » ; `invalid_body`,
    « Texte trop long pour être traduit. ». La traduction est oubliée au
    changement d'article et à l'arrivée d'un autre résumé ; une réponse
    arrivée après coup est ignorée (`aiTranslationSeq`). Les demandes en vol
    sont partagées comme celles du résumé (`aiPending.ts`, clé : compte,
    article, texte du résumé, langue, fournisseur forcé, et `regen:` devant
    pour « Retraduire ») : revenir sur
    l'article pendant la traduction ne la paie pas deux fois.
  - L'action est **désactivée hors ligne** (`useOnlineStatus`, qui suit les
    événements `online` / `offline`) — « Traduire » et son chevron aussi ;
    « Texte source », qui n'appelle rien, reste disponible ; le panneau est **absent** quand l'IA est
    éteinte ou qu'aucun fournisseur n'est disponible pour cet utilisateur
    (`providers.some(p => p.available)`) : il ne ferait que répondre « aucun
    fournisseur ».
- **Traduction de l'article** (`src/components/ReadingPane/useArticleTranslation.ts`,
  câblée dans `ReadingPane.tsx` ; découpage `src/lib/articleSegments.ts`) :
  - **Ce qui est traduit** : le titre (segment 0) et le corps **affiché**
    (`displayedHtml` : extrait ou flux, image d'en-tête réinjectée), découpé
    en segments par `segmentArticle`. Le titre part en texte brut ; chaque
    **bloc** passe au **sanitiseur avant de partir** ; un segment vide ou sans
    lettre (titre vide, bloc vidé par le sanitiseur) ne part pas.
    **Texte barré** : `strikeToDel` (`articleSegments.ts`, pur, linéaire)
    réécrit `<s …>` / `</s>` en `<del …>` / `</del>` (attributs gardés, casse
    ignorée) sur les segments **envoyés**, titre compris — `</s>` est la chaîne
    de fin de séquence des tokeniseurs Llama/Qwen (« Traduction — serveur »,
    ⚠️). Le rendu est identique, et la traduction **garde `<del>`** : `apply`
    ne reconvertit pas (assumé, rien à y gagner).
    ⚠️ Piège : une vidéo (`<iframe>`) posée **dans** un bloc de texte est
    retirée par ce passage au sanitiseur ; le bloc traduit la perd (la façade
    vidéo de tête, hors du corps, ne change pas).
  - **Coût au rendu** : le découpage et le sanitiseur par bloc coûtent
    plusieurs fois la chaîne d'affichage du corps (33–65 ms mesurés sur un
    article de 150 paragraphes, contre 6–11 ms pour `buildArticleBody`), et
    le volet s'ouvre à chaque article. Ils ne tournent donc **qu'à la
    demande**, dans `translate()` (et seulement IA utilisable et en ligne),
    une fois par corps. Au rendu, seuls un hash FNV-1a et une estimation
    (`hasReadableText` : une lettre hors balises, scripts, styles,
    commentaires et entités) — c'est elle qui donne `canTranslate`. ⚠️ Elle
    est écrite en **un seul passage**, l'index ne reculant jamais : la
    première version, en expressions régulières sur le corps entier, était
    quadratique sur du HTML malformé (100 Ko de `<` : 5 s ; 160 Ko de
    `<script ` non fermés : 1,7 s), et ce HTML vient des flux. Ne pas y
    remettre de regex globale ; les tests de durée la gardent. Une exception
    du découpage finit en erreur affichée. Si le
    découpage ne trouve finalement rien (texte seulement dans un `<pre>`),
    rien ne part et `canTranslate` repasse à faux pour ce corps. Le HTML traduit est rebâti par `apply` (sortie du
    modèle passée à `sanitizeTranslation`, `sanitizeHtml.ts` : la configuration
    ordinaire, plus **ni `<style>`, ni `style`, ni `class`, ni formulaire**
    — `form`, `input`, `button`, `select`, `textarea` —, ni `<dialog>` (un
    `<dialog open>` posait une boîte opaque sur l'article) ; leur texte reste,
    sauf celui d'un `<style>`. Campagne de la 1.11.5 : le corps est injecté
    sans enveloppe isolée, et une feuille de style rendue par le modèle
    masquait la barre latérale de l'app, une `class` Tailwind (`fixed inset-0`)
    ou un `style` posait un voile, un formulaire un faux champ de mot de passe.
    Le corps non traduit n'en porte jamais — FreshRSS les retire des flux,
    Readability de l'article complet — donc une traduction fidèle n'y perd
    rien ; une couleur que le modèle ajouterait s'en va. Les façades vidéo
    sont posées après, par `buildArticleBody`, leur bouton reste), puis
    **repasse par `buildArticleBody`** comme
    l'original : façades vidéo, sanitiseur, images différées, sens des blocs
    et du corps (celui de la traduction, pas de la source). Le
    corps affiché est `showing === 'translation' ? traduit : source`, dans le
    même `bodyProp` mémoïsé (identité stable) ; le `<h1>` montre le titre
    traduit (rendu en texte). La pastille « x min » reste celle de la source.
  - **Lots** : `batchSegments` (≈ 1 200 mots, ≤ 200 000 octets, ≤ 120
    segments — un grand tableau ou une longue liste de cellules de deux mots
    tenait sous 1 200 mots, mais ses centaines de marqueurs `<seg n="N">`
    tronquaient la réponse, rejouée puis en échec à chaque essai), envoyés **en
    série**, une requête `POST /api/ai/translate` (`scope: 'article'`) par
    lot. Le numéro de lot ne part pas au serveur : il sert la notice. Une
    erreur à **n'importe quel** lot donne une erreur et rien n'est remplacé —
    si une traduction était déjà affichée (« Traduire en → allemand » par-dessus
    du français), elle **reste**, déjà payée, et l'alerte s'y ajoute ;
    `same` au premier lot arrête tout (« Déjà en {langue}. ») ; un lot suivant
    `same` (article mêlé) garde ses segments d'origine. Un segment à lui seul
    plus lourd que 200 000 octets n'entre dans aucun lot et reste dans la
    source : la traduction est alors **partielle**, et la notice compte les
    lots envoyés sur ceux qu'il aurait fallu (un par segment écarté).
  - **Lot coupé ou réponse inexploitable** : chaque lot a une échéance serveur
    proportionnelle à sa longueur (30 s + 75 ms par mot, plafond 110 s ; voir
    « Traduction — serveur »). Trois signaux, et eux seuls (`lib/aiErrorKey.ts`,
    testés par `worthSplitting`) : le serveur répond 502 `ai_failed` avec
    `detail: 'deadline'` (`isAiDeadline`, échéance serveur) ; le serveur
    répond 502 `ai_failed` avec `detail: 'segments'` (`isAiMalformed` :
    réponse inexploitable après le rejeu serveur — format cassé ou **écho**
    de la source —, que le serveur ne fait plus passer au fournisseur
    suivant) ; ou un **reverse proxy en amont** a coupé la requête
    (`isUpstreamCut`) — **après au moins 30 s d'attente**
    (`UPSTREAM_CUT_MIN_MS` ; la durée de la requête est posée sur son erreur,
    `elapsedMs`), un 502 ou 504 dont le corps n'est pas celui du serveur
    FriRSS (`{ error: 'ai_failed', … }`), ou plus aucune réponse. Rapide, ce
    n'est pas une coupure : un 502 de la page nginx quand le backend est
    arrêté, ou une erreur réseau immédiate, suit le chemin d'erreur normal
    (« La traduction a échoué. Réessayez. »), sans rejeu en moitiés. Quand le lot porte plus d'un segment, il est **rejoué une fois,
    coupé en deux** — moitiés en
    série, **dans la même demande partagée que le lot** (clé du rang `b`,
    voir « Demandes partagées ») : revenir sur l'article pendant une moitié
    s'y rattache au lieu de renvoyer le lot entier. **Avant toute découpe,
    une réponse perdue est redemandée entière une fois** (coupure amont ou
    plus aucune réponse, hors « Retraduire » et rejeu du cache) : le serveur,
    qui ne voit pas la coupure, a continué — fini, le même lot sort de son
    cache ; en cours, la demande se rattache à la génération
    (`shareInflight`). C'est gratuit, et ça vaut aussi pour un téléphone mis
    en arrière-plan ou un réseau qui change, qu'on prenait pour un proxy et
    qu'on coupait en deux moitiés payées (relevé en revue, 2026-10-23). Ce
    n'est qu'au second échec que le lot est coupé. « Retraduire » ignore
    cache et partage : il serait payé deux fois, il garde la découpe directe.
    La moitié suivante ne
    part que si un appelant rattaché est encore courant (`wanted()` de
    `aiPending.ts`, qui interroge le `stillCurrent` de chacun) ; chaque
    appelant n'applique la réponse que si sa propre boucle l'est encore. Une
    première moitié du premier lot déjà dans la langue arrête tout (`same`),
    comme un premier lot ; une moitié `same` plus loin garde ses segments
    d'origine. Une moitié qui échoue à son tour (échéance, coupure ou réponse
    inexploitable) échoue comme n'importe quel lot (pas de seconde découpe) ;
    un lot d'un seul segment échoue aussitôt ; les autres erreurs ne sont
    jamais rejouées. Après une réponse inexploitable, d'une moitié ou d'un lot
    d'un seul segment, le message est `ai.errors.segments` (« Le fournisseur
    n'a pas rendu une traduction exploitable. Réessayez. »), rien n'est
    remplacé. La traduction d'un **résumé** (un seul segment) n'est jamais
    coupée : elle affiche ce message directement. Un
    lot déjà réussi ne repart jamais. La notice garde le compte des lots
    d'origine (« Lot 1 sur 2… » pendant les deux moitiés du premier). Le
    message d'erreur reste le neutre « La traduction a échoué. Réessayez. »
    après une échéance serveur ; après une **coupure amont** d'une moitié, ou
    d'un lot d'un seul segment, c'est `ai.errors.proxyTimeout` : « Le serveur
    intermédiaire a coupé la réponse avant la fin : autorisez au moins 120 s
    sur /api/ai (voir la documentation). » — seulement quand un 502 / 504
    étranger est **arrivé** ; quand **aucune réponse** n'est arrivée (erreur
    axios sans `response`, option `noResponse` d'`aiErrorKey` — un échec
    local, sans statut lui non plus, n'en est pas un), c'est
    `ai.errors.connectionLost` : « La connexion a été interrompue pendant la
    traduction. Réessayez : ce qui a déjà été traduit revient du cache, sans
    nouvel appel. » Ce qui a coupé, on ne le voit pas : rien n'est deviné.
    Traduction seulement, le résumé garde son message. Coût : chaque moitié compte une unité du plafond
    (l'appel abandonné est rendu), donc un article de quatre lots dont un
    rejoué en compte cinq ; et un fournisseur payant peut facturer l'appel
    abandonné. ⚠️ Une coupure **amont** coûte davantage : le serveur FriRSS
    n'en sait rien, il termine l'appel du lot entier (payé, compté, mis en
    cache sous la clé du lot entier) pendant que les deux moitiés partent ;
    sur un Ollama local, elles attendent même derrière lui. Régler le proxy
    reste donc la vraie correction ; le rejeu évite seulement l'échec. Rien
    n'est propre à un fournisseur ni réglable.
  - **Bouton** : dans la barre d'outils, après « Article complet », présent
    quand le panneau IA l'est (`aiUsable`). Quand le panneau est masqué par
    réglage (voir « Interface — panneau »), un bouton **« Résumer »** (étincelle
    du panneau) s'insère juste avant lui — après « Article complet » — sur
    ordinateur (`action-btn`) ; sur tactile c'est la première rangée de la
    feuille « … », pas un bouton de la barre du bas. Ordinateur : bouton scindé
    `action-btn` (« Traduire » — court, comme le bouton du panneau, le
    contexte de la barre dit déjà qu'il s'agit de l'article —, accent quand la
    traduction est affichée et qu'il devient « Texte source ») + chevron accolé (« Options de
    traduction de l'article », distinct du chevron du résumé) qui ouvre
    `TranslateMenu`. Les deux moitiés sont dans `.action-split`, qui retire le
    soulèvement au survol (elles se décollaient). Tactile : un `BarBtn` dans la
    barre du bas — un appui = l'action, un **appui long** (`useLongPress`)
    ouvre le menu en feuille ; la feuille « … » gagne « Traduire en… » et
    « Traduire avec… », qui la ferment et ouvrent le même menu (le chemin
    visible sans appui long). Le bouton principal **remontre** une traduction
    déjà tenue sans requête **seulement si sa langue est la cible** : après
    « Traduire en → allemand » puis « Texte source », il envoie une nouvelle
    demande dans la langue cible. « Texte source » efface aussi la mémoire par
    appareil de l'article (voir plus bas). Pendant une demande, **même par-dessus une
    traduction affichée**, il dit « Traduction… » et est inerte (`aria-disabled`,
    focalisable : il garde le focus ; voir plus bas) (sinon il
    restait « Texte source » et la vue rebasculait à l'arrivée des lots). Le
    menu suit les règles du résumé
    (« Traduire avec X » garde la langue affichée et le réglage de repli).
    Après un choix comme à la fermeture, le focus revient à l'ouvreur : le
    chevron (sur ordinateur, et celui du résumé partout) ; au doigt, l'élément
    qui l'avait à l'ouverture s'il est encore là, sinon le bouton de la barre
    — jamais le chevron de la barre d'outils, qui n'y est pas rendu. Pendant
    la demande qui suit, ce chevron, le bouton « Traduire » de la barre
    d'outils et celui de la barre du bas sont **inertes mais focalisables** (`aria-disabled`, pas `disabled`) : un navigateur
    retire le focus d'un bouton qui devient `disabled`, et il tombait sur la
    page, même pour une langue servie par le cache (campagne 1.11.5-r3,
    anomalie 14). Hors ligne ou sans rien à traduire, ils restent `disabled`. Le
    raccourci `t` et la palette lancent la même action, sans jamais revenir au
    texte source (voir « Raccourcis clavier et palette » plus bas).
  - **Notice et mention** — le bandeau au-dessus du corps (gabarit de l'avis
    d'extraction, sur les trois formats, dans une région `role="status"`
    toujours montée) ne sert plus que pour ce qui doit se voir : « Lot {n} sur
    {m}… » pendant l'attente (« Traduction… » pour un seul lot), « Déjà en
    {langue}. » (sauf après une traduction automatique, qui le tait), et une
    traduction **qui n'a pas été toute simple** — « Traduit en {langue} par Y »
    + « , X indisponible » si un lot a basculé (une bascule doit se voir,
    décision du 2026-10-20 ; Y = fournisseur du **dernier** lot, spec §17.3,
    même si c'est un lot antérieur qui a basculé), « Traduit en partie ({n}
    lots sur {m}) » sous la précédente. Une traduction réussie sans incident n'a
    **plus de bandeau** : la ligne de métadonnées (bureau **et** compacte,
    `translatedChipFor` dans `ReadingPane.tsx`) porte une puce « Traduit par Y »
    (`ai.translation.by`, icône `TranslateIcon` 12 px, `--reading-meta` sur
    `--list-active` avec un filet `--panel-border`), tant que la traduction est
    affichée ; elle disparaît avec « Texte source ». Sur ordinateur elle suit la
    date, avant la puce du temps de lecture, et **ne se tronque jamais** : c'est
    la ligne d'auteur (souvent une adresse e-mail) qui s'abrège (`min-w-0
    truncate`, `title` = l'auteur entier). En variante compacte elle a **sa
    propre ligne**, sous celle de source et date et sur toute la largeur — à côté
    d'elles, à 320 px, elle ne laissait que 69 px à la colonne de gauche et
    coupait la date — et ne se tronque que si elle dépasse cette ligne. `title`
    porte son texte entier dans les deux variantes. Elle est hors de la région
    vivante : pour que la fin d'une traduction ne soit pas muette au lecteur
    d'écran, la région garde une ligne `sr-only` « Traduit en {langue} par Y »
    (`ai.translation.done`) dès qu'une traduction est affichée sans bandeau
    visible (comme `AiSummary` pour les résumés). Les erreurs (mêmes messages que
    la traduction du résumé, `op: 'translate'`) sont une **alerte** à part,
    gabarit de l'erreur d'extraction ; ce qui était affiché le reste (la
    source, ou la traduction précédente). Quand le serveur a nommé le
    fournisseur fautif (`errorProvider` du hook, posé aussi sur une
    traduction tenue que « Traduire en… » a laissée en alerte, effacé à la
    demande suivante) et qu'un autre est disponible, l'alerte porte le bouton
    « Réessayer avec {X} » → `tr.translate({ lang: tr.errorLang, providerId })`
    (44 px au doigt, grisé hors ligne). Il rejoue **la même demande, langue
    comprise** : le hook garde la langue qui a échoué (`errorLang`, posée avec
    `errorProvider`, effacée à la demande suivante) parce que la traduction
    tenue peut être dans une autre — un « Traduire en allemand » raté se
    réessaie en allemand, et un « Traduire en espagnol » raté par-dessus une
    traduction allemande se réessaie en espagnol, l'allemande restant à l'écran
    jusqu'à ce que l'espagnole réussisse. Le bouton est rendu **sous** l'alerte, pas dedans, pour que la région `role="alert"` ne
    lise que le message (comme `AiSummary`). Le bandeau (quand il y en a un)
    et la puce disparaissent quand on revient au texte source. L'avis d'extraction et la
    notice de traduction peuvent se montrer ensemble (extraction d'abord,
    traduction dessous) ; de même les deux alertes — assumé, pas arbitré.
  - **Langue du texte** (WCAG 3.1.2) : traduit, le corps et le titre portent
    `lang` = la langue de la traduction (étiquette BCP 47 de `AI_LANGUAGES`,
    `zh-Hant` compris), pour qu'un lecteur d'écran prenne la bonne voix ; une
    traduction partielle (la fin reste dans la langue d'origine) ne le pose
    que sur le titre. L'original : l'**article complet** affiché porte la
    langue que sa page déclare (`<html lang>`, lue par Readability), rendue
    par l'extraction dans le champ `lang` (serveur et repli navigateur) ;
    seule une étiquette BCP 47 bien formée passe (`languageTag`, syntaxe
    stricte, 35 caractères au plus, `und`/`mul`/`mis`/`zxx` écartés ;
    « english », « en_US » ou « fr, en » ne donnent rien), vérifiée par le
    serveur, puis par le client à la réception et au rendu (la copie vient
    d'IndexedDB). Une déclaration que le texte **dément nettement** est
    écartée, sans rien mettre à la place (`declaredLanguageContradicted`,
    `readingBody.ts`) : un gabarit figé sur `lang="en"` au-dessus d'un billet
    français ne fait plus lire le billet en voix anglaise. Démentie seulement
    pour une langue des mots-outils (en, fr, de, es, it, nl, pt, pl) quand le
    texte est d'une autre écriture, ou que ses mots-outils désignent
    nettement une autre langue (5 au moins, 1,5 fois plus que la suivante) ;
    un texte court ou mêlé, ou une autre langue déclarée (`ja`, `sv`…), la
    laisse telle quelle. Le contenu RSS, l'extrait automatique écarté au profit du flux
    et le titre (celui de FreshRSS) n'en portent pas : FreshRSS ne donne
    pas la langue, et rien n'est deviné (ils héritent de `<html lang>`, la
    langue de l'interface). Ce champ ne change ni le HTML ni le texte
    extraits : `EXTRACT_VERSION` n'a pas bougé, un extrait gardé avant lui
    (cache Redis, 24 h ; IndexedDB) se lit simplement sans `lang` et le
    prend à sa prochaine revalidation, même à texte inchangé. Traduit, c'est
    la langue de la traduction qui compte, jamais celle de la page ; « Texte
    source » retire celle de la traduction (titre compris), et l'article
    complet reprend celle de sa page. Dans le
    corps traduit comme dans l'article complet, la façade YouTube (`facadeMarkup`) porte `lang` = la
    langue de l'interface, celle de ses libellés « Lire la vidéo » / « Ouvrir
    sur YouTube ».
  - **Rien à traduire** (aucun texte de corps) : bouton désactivé, infobulle
    « Rien à traduire dans cet article. » ; au doigt, où une infobulle ne se
    voit pas, la même phrase est écrite sous les deux rangées désactivées de
    la feuille « … » (`aria-describedby`). **Hors ligne** : bouton, chevron et
    rangées désactivés ; une traduction affichée reste, et « Texte source »
    reste possible.
  - **Corps changé** : la traduction est liée au hash (FNV-1a) du titre et du
    corps. Extraction arrivée, « Article complet » basculé ou autre article →
    retour à `idle` et à la source, sans retraduction (la mémoire par appareil
    ci-dessous, liée au même hash, ne rejoue pas non plus un corps changé). La boucle de lots en
    cours s'arrête (plus aucun lot ne part, les réponses en vol sont
    ignorées, séquence `stillCurrent`) dans quatre cas : autre article, corps
    changé, **volet démonté** (retour sur tablette, fermeture en deux
    colonnes : le volet disparaît dans le même rendu que l'article) et
    **compte changé** (jeton ou utilisateur différent de celui qui a lancé la
    boucle — déconnexion, autre connexion : rien n'est écrit, aucun lot ne
    part avec le jeton du compte suivant). Le lot déjà en vol, lui, est payé
    et gardé par le cache serveur.
  - **Demandes partagées** : chaque lot passe par `sharedTranslationRequest`
    (`articleBatchKey` — clé : `article`, compte, article, langue, fournisseur
    forcé, hash du corps, rang du lot, `regen:` devant pour « Retraduire »,
    `cache:` devant pour le rejeu de la mémoire par appareil, qui ne rejoint
    donc jamais une vraie demande ni n'est rejoint par elle ;
    un lot rejoué en deux moitiés reste **une seule**
    demande partagée) : revenir sur l'article et relancer reprend le lot en
    vol — moitiés comprises — au lieu de le repayer ; le cache serveur sert les lots déjà traduits,
    et un lot identique demandé depuis un autre onglet pendant qu'il court se
    rattache côté serveur (« Demandes partagées, côté serveur »).
  - **Mémoire par appareil** : une traduction d'article **affichée** est
    rejouée au retour sur l'article, au lieu de retomber sur la source.
    `lib/aiShownTranslations.ts` garde, sous `frirss_aiShown:<compte>` dans le
    `localStorage` de l'appareil, par article : langue, fournisseur de la
    traduction affichée (celui du dernier lot), hash du corps et date — jamais
    le texte. 200 articles au plus par compte, les plus anciens évincés ; tout
    accès au stockage est sous `try/catch` (stockage refusé = on oublie).
    Elle s'écrit quand la traduction s'affiche (fin de la boucle de lots,
    « Traduire » qui remontre la traduction tenue) et se
    rafraîchit à chaque rejeu réussi. Au changement d'article ou de corps,
    `useArticleTranslation` rappelle l'entrée (même hash seulement) et lance
    `translate({ lang, providerId }, { cacheOnly: true })`. **Passage à la
    traduction automatique** (`ReadingPane`) : le rejeu pose `loading` avant que
    le minuteur de 1 s ne parte, et ce rendu efface le minuteur ; si le rejeu
    réussit, l'article est déjà traduit et rien ne part. S'il finit `idle` (404,
    409, 5xx, `same`), le minuteur se **réarme** : sur un flux dont la
    traduction automatique est allumée, une traduction **payante** part donc 1 s
    après un rejeu raté — assumé (le réglage est opt-in, elle serait partie de
    toute façon). **Garantie : un rejeu ne peut rien coûter.** Chaque lot part
    avec `cacheOnly: true` (le serveur ne lit que son cache : 404 `not_cached`
    sans entrée, jamais d'appel au fournisseur ni d'unité du plafond),
    fournisseur forcé à celui mémorisé pour retomber sur la même clé de cache.
    **Lot coupé en deux : rejoué depuis ses deux moitiés en cache.** Un lot payé
    que la boucle avait rejoué en deux moitiés (délai, réponse inexploitable,
    coupure amont) n'est en cache que sous ses moitiés ; sur un 404
    `not_cached` d'un lot de 2 segments ou plus, le rejeu demande les deux
    moitiés (même coupe `ceil(n/2)` que le chemin payant), elles aussi en
    `cacheOnly`, et les recolle (`joinHalves`) — jamais plus loin que cette
    coupe. Les autres codes sur le lot entier (409, 5xx, réseau) ne coupent
    pas. Un fournisseur mémorisé qui a disparu ne donne pas de 409 : le serveur
    retombe sur le routage normal (404 `not_cached`, ou une entrée de cache
    d'un autre fournisseur) ; le 409 `no_provider` n'arrive que si plus aucun
    fournisseur n'est disponible. Tout échec qui reste (lot d'un seul segment,
    moitié absente du cache, 5xx, réseau), comme un `same`, laisse l'article en source, **sans notice ni erreur**, et
    efface la mémoire. Les oublis, en tout : « Texte source » (`showSource`),
    cache absent, fournisseur disparu, `same`, toute autre erreur du rejeu, et
    un hash différent (corps changé : l'entrée reste mais n'est pas rejouée,
    puis est écrasée à la prochaine traduction affichée). Pendant le rejeu
    l'état est `loading` (notice « Traduction… »). Piège : un test qui monte le
    volet doit vider le `localStorage` entre deux cas, la mémoire se fait
    passer pour une traduction demandée.
- **Résumé automatique à l'ouverture** : la règle est celle du flux, sinon
  de ses catégories (une allumée l'emporte ; sinon une éteinte éteint, même
  sous un global allumé), sinon de l'interrupteur global (`aiAutoSummary`,
  Préférences → IA → « Résumés », **éteint d'origine**, avertissement de coût
  à l'activation) — `autoFor('summary', …)` de `lib/aiAuto.ts`, réglée dans
  « Par flux et catégorie » ; un flux éteint l'est même sous un global ou une
  catégorie allumés. `ReadingPane.tsx` appelle
  `handleSummarize(undefined, { auto: true })` quand un article est resté
  affiché **une seconde** (`AUTO_SUMMARY_DELAY_MS`), **une
  seule fois par visite** (`autoSummarisedId`, posé au départ réel de la
  demande et remis à zéro avec le résumé à chaque changement d'article). Le
  délai porte la règle de la spec (§8, « annulée si l'article change ») : une
  fois partie, une demande ne s'annule plus — changer d'article n'en jette que
  la réponse, l'appel au fournisseur est facturé et compté dans le plafond.
  Sans lui, parcourir la liste à la flèche ou au balayage envoyait un appel par
  article survolé, et A → B → A avant la première réponse en envoyait deux pour
  A. Le minuteur vit dans l'effet de déclenchement et son nettoyage l'annule :
  changement d'article, démontage, ou n'importe quelle garde qui bascule —
  aucune requête n'est partie ; tout changement de ses dépendances (l'article
  marqué lu ou favori, par exemple) relance la seconde. Revenir plus tard sur
  un article relance la demande : si la première réponse était arrivée, le
  cache serveur la sert sans appeler le fournisseur ; si elle était encore en
  route, la **même** demande est reprise, sans second appel :
  `ReadingPane/aiPending.ts` garde au niveau du module les demandes en vol, par
  compte, article et fournisseur forcé, et les oublie dès qu'elles se règlent
  (réussite ou échec). Vaut aussi pour « Résumer », le raccourci et la palette.
  Deux onglets ou deux appareils, eux, envoient deux requêtes : c'est le
  serveur qui les regroupe en un seul appel (« Demandes partagées, côté
  serveur »). Condition :
  règle allumée pour ce flux, IA utilisable (`aiUsable`), **en ligne**, statut `idle`. Jamais
  hors ligne : l'effet attend simplement le retour du réseau, tant que l'article
  reste affiché. **Si l'extraction automatique s'applique à ce flux**
  (`effectiveAutoExtract`, article avec URL), il **attend qu'elle ait abouti ou
  échoué** pour CET article — l'état `extractFor`, posé dans le même lot que
  `extractedContent` / `extractError`, dit à qui ils appartiennent, car au rendu
  qui suit un changement d'article ils sont encore ceux du précédent (calcul
  `autoSettled`, partagé avec la traduction automatique). Échec d'extraction, ou
  extrait trop court pour être montré (garde de `extractWorthShowing`) : le
  texte du flux est résumé — toujours le texte affiché, `displayedHtml`. **Une demande du lecteur attend aussi l'extrait**
  (2026-10-23) : « Résumer » (bouton, touche, palette, « Résumer avec X ») et
  « Traduire » (bouton, touche `t`, palette, « Traduire en… / avec… ») faits
  pendant l'extraction (`waitingForBody` = extraction en cours, ou demandée —
  `extractAskedFor`, posé dès le clic, avant la lecture du cache local — ou
  automatique, et pas encore réglée pour cet article : `extractFor` ;
  `extractAskedFor` est oublié en changeant d'article sauf si son extraction
  tourne encore — ratée ou évincée du cache pendant qu'on lisait ailleurs,
  elle faisait attendre pour toujours au retour) sont mis
  de côté, **une place par sorte** (`deferredSummary`, `deferredTranslate` :
  un résumé et une traduction peuvent attendre ensemble ; une seule place
  perdait le premier et figeait son « Résumé… ») — panneau sur « Résumé… »,
  bouton sur « Traduction… » désactivé (`translateQueued`), et la palette ne
  propose ni l'un ni l'autre pendant ce temps — puis rejoués une fois, avec
  les fonctions du rendu courant, quand l'extrait arrive (ou échoue). Les
  automatismes (résumé, traduction) attendent de même un « Article complet »
  cliqué à la main (`waitingForBody` dans leurs effets). « Contenu RSS »
  après un extrait ne fait rien attendre (une première version, sur
  `!autoSettled`, faisait attendre toute demande pour toujours). Partis sur
  l'aperçu du flux, ils donnaient un résumé du chapô ou une traduction jetée à
  l'arrivée de l'extrait : un appel perdu. Changer d'article abandonne les
  demandes en attente. Un article **trop court** (`400 article_too_short`)
  ne dit rien et remet le statut à `idle` (personne n'a rien demandé) ; toute
  autre erreur s'affiche comme pour un clic. Un **panneau replié reste replié** :
  la seule ouverture automatique est celle de la première demande manuelle (bouton, raccourci ou palette : `expandOnFirstSummary`, voir ci-dessous). La
  préparation hors-ligne n'ouvre aucun article dans le volet, elle ne peut donc
  pas déclencher de résumé. Test : `ReadingPane.ai.test.tsx` (« automatic
  summary on open »). Piège : l'appartenance est portée par un **état**, pas par
  `lastExtractedId` — cette référence avance dès l'effet de remise à zéro
  (article suivant déjà en mémoire) alors que `extractedContent` reste celui du
  précédent jusqu'au rendu suivant : la comparer à l'état appariait l'extrait
  de A à l'id de B, et le serveur le gardait en cache sous B. `settled` et
  `handleSummarize` comparent donc `extractFor` à l'article courant. Second
  piège, sur la même référence : elle restait sur A quand on passait à un
  article B sans extrait en mémoire, et au retour sur A l'effet de remise à
  zéro sortait en tête (« déjà extrait ») — ni extrait affiché, ni extraction
  relancée, et le résumé automatique, qui attend l'extraction, ne partait
  jamais. La branche « rien en mémoire pour ce nouvel article » remet donc
  `lastExtractedId` à `null` : le prochain passage sur A repart de la mémoire
  ou relance l'extraction.
- **Traduction automatique à l'ouverture** : règle `autoFor('translate', …)`
  — le flux, sinon ses catégories (même départage que le résumé) ; **pas de réglage global**, éteinte
  sans réglage (choix « Traduire » de « Par flux et catégorie », avec
  leur confirmation de coût). Même forme que le résumé automatique et
  indépendante de lui (les deux peuvent partir sur le même article) : second
  effet de `ReadingPane.tsx`, après `useArticleTranslation`, qui appelle
  `translate(undefined, { automatic: true })` quand l'article est resté
  affiché **une seconde** (`AUTO_SUMMARY_DELAY_MS`), **une fois par visite**
  (`autoTranslatedId`, posé au départ et remis à zéro à chaque changement
  d'article), IA utilisable, **en ligne**, traduction `idle`. Elle **attend
  l'extraction** quand celle-ci s'applique (`autoSettled`) : la traduction est
  liée au hash du corps, et partir sur l'aperçu du flux la ferait jeter à
  l'arrivée de l'extrait — c'est donc l'extrait qui est traduit. Vers la
  langue cible des préférences, fournisseur routé (`aiRouting`, `op:
  'translate'`). **Rien à traduire** (`canTranslate` faux) : rien ne part et
  rien ne s'affiche. **Déjà dans la langue** (`same`) : la demande est marquée
  `automatic` dans l'état du hook et le volet **tait** « Déjà en … » — personne
  n'a rien demandé ; un clic ensuite le dit. **Erreur** : affichée dans
  l'alerte, comme pour un clic — une bascule ou un échec chez un fournisseur
  payant doit se voir ; de même la mention « Traduit par X » d'une
  réussite (puce des métadonnées, voir « Notice et mention »). Test : `ReadingPane.ai.test.tsx` (« déclencheurs automatiques par
  flux et catégorie »).
- **Traduction automatique du résumé** (2026-10-23) : le résumé est écrit
  dans la langue de l'article ; il est traduit **dès qu'il s'affiche**
  (automatique ou demandé, `aiStatus` `done`) quand la ligne le demande —
  `autoFor('summaryTranslate', …)` : flux > catégories >
  `aiAutoSummaryTranslate`, réglage « Résumé FR » et interrupteur
  « Traduire le résumé automatiquement » — **ou quand l'article lui-même est
  traduit automatiquement** (`autoTranslate`) : un résumé anglais au-dessus
  d'un article traduit en français n'aurait pas de sens (décision du
  propriétaire). Effet de `ReadingPane.tsx` qui appelle
  `handleTranslateSummary(undefined, { automatic: true })` : même chemin
  que le bouton « Traduire » du panneau (langue cible, `aiRouting` `op:
  'translate'`, repli, cache, demandes partagées). **Seulement le résumé de
  l'article ouvert** (`aiResultFor`, posé avec le résultat) : au premier
  rendu après un changement d'article, `aiResult` est encore celui de
  l'article quitté — sans cette garde, il partait traduire pour le nouvel
  article (appel non demandé, texte de l'un affiché sur l'autre ; relevé en
  revue, 2026-10-23). **Une fois par résumé
  reçu** (`autoSummaryTranslatedFor`, la référence du résultat) : « Texte
  source » ne relance rien, un nouveau résumé (« Résumer avec X »,
  « Régénérer ») est traduit à son tour. Pas de délai — le résumé a déjà
  attendu le sien, ou a été demandé. Déjà dans la langue cible
  (`sameLanguage`) : rien ne part ; une réponse `same` : rien ne s'affiche —
  `automatic` tait les « Déjà en … ». Une erreur s'affiche, comme pour un clic.
- **Raccourcis clavier et palette** : deux actions configurables,
  **`summarize`** (touche **`s`** par défaut, « Résumer l'article (IA) ») et
  **`translate`** (touche **`t`**, « Traduire l'article (IA) »), réassignables
  comme les autres (Préférences → Clavier ; libellés
  `preferences.shortcuts.summarize` / `.translate`). `useKeyboardNav.ts` ne
  fait `preventDefault` et ne diffuse l'événement de fenêtre
  `frirss:ai-summarize` ou `frirss:ai-translate` (même mécanisme que
  `frirss:open-search`) que si l'IA est **utilisable** (`aiUsable`, sélecteur
  de `aiStore.ts` : fonction allumée ET un fournisseur `available`) et qu'un
  article est ouvert, et **jamais** avec ⌘, Ctrl ou Alt enfoncé (⌘S / Ctrl+S
  reste « Enregistrer », ⌘T / Ctrl+T « nouvel onglet », au lieu d'envoyer un
  appel peut-être payant) ni sur une répétition de touche maintenue
  (`e.repeat`, qui renverrait une demande à chaque répétition) ; dans tous ces
  cas la touche passe, intacte, au navigateur. Cette garde est **une seule
  condition** partagée par les deux raccourcis IA, et ne vaut que pour eux. En
  amont, communes à tous les raccourcis : rien ne part d'un `<select>` qui a
  le focus ni tant qu'une boîte est ouverte (Préférences comprises, derrière
  lesquelles le volet reste monté) — voir « Raccourcis clavier ». C'est
  `ReadingPane.tsx` qui répond — il détient l'état et la requête.
  - **Résumer** : sous les mêmes gardes que le bouton (IA utilisable, **en
    ligne**, article ouvert ; `handleSummarize` ignore déjà une demande en
    cours pour cet article), il appelle `expandOnFirstSummary()` puis
    `handleSummarize()`. Il **ne fait rien quand un résumé est déjà affiché**
    (`aiResult`) : après « Résumer avec X », la touche le remplaçait par celui
    du fournisseur routé, peut-être au prix d'un nouvel appel payant ; changer
    de fournisseur reste l'affaire du menu « Résumer avec… ».
    `expandOnFirstSummary` (`ReadingPane/aiPanelExpand.ts`, partagée avec le
    bouton « Résumer ») porte la règle « une fois par appareil, déplier un
    panneau replié » ; elle vit dans un module à part parce qu'un fichier de
    composant ne doit exporter que des composants
    (`react-refresh/only-export-components`).
  - **Traduire l'article** : sous les mêmes gardes que le bouton « Traduire »
    de la barre d'outils (IA utilisable, **en ligne**, du texte à traduire —
    `canTranslate` —, aucune traduction en cours), il appelle `translate()` de
    `useArticleTranslation`, comme le bouton : une traduction tenue dans la
    langue cible, cachée par « Texte source », est **remontrée sans requête**.
    Il **ne fait rien quand la traduction est affichée** : la touche ne fait
    qu'une chose et ne revient jamais au texte source — c'est le bouton qui
    bascule. Changer de langue ou de fournisseur reste l'affaire du menu
    « Traduire en… / avec… ».
  - **Palette** (⌘K) : les mêmes commandes, `action:aiSummarize` et
    `action:aiTranslate`, avec les mêmes libellés, seulement quand un article
    est ouvert et que l'IA est utilisable ; en choisir une referme la palette
    puis diffuse le même événement, qui suit donc la même règle.
  - Les deux raccourcis sont **masqués** de la barre du bas (contexte lecture
    seulement) et de l'aide-mémoire `?` tant que l'IA est éteinte ou
    inutilisable (`AI_SHORTCUTS`, `uiStore.ts`) : un raccourci pour une
    fonction absente n'est que du bruit. Préférences → Clavier les liste
    toujours, pour qu'on puisse les réassigner. Aucune touche en dur ne s'y
    oppose : `s` et `t` ne sont utilisées nulle part ailleurs dans
    l'application, et `t` nu n'est une touche ni du navigateur ni du système.
  - Piège : `shortcuts` ne fusionnait pas les défauts — un objet enregistré
    (localStorage) ou synchronisé **avant** l'ajout de `summarize` ou de
    `translate` l'aurait perdu, donc sans touche ; `withDefaultShortcuts()`
    (`uiStore.ts`) ajoute les actions manquantes au chargement **et** dans
    `applyServerPrefs` — avec leur touche par défaut, ou sans touche si elle
    est déjà prise par une autre action de l'utilisateur. Tests : `useKeyboardNav.summarize.test.tsx`
    (les deux touches), `CommandPalette.test.tsx`, `ShortcutBar.test.tsx`,
    `ShortcutHelp.test.tsx`, `ReadingPane.ai.test.tsx` (« summarize event »,
    « translate event »), `uiStore.test.ts`.
- **Réglages** (utilisateur, synchronisés, `UI_SYNC_KEYS`) :
  `aiPanelCollapsed` (booléen, défaut `false` ; seul un `true` explicite
  replie) et `aiSummaryRatio` (pour cent, défaut 20 ; normalisé par
  `normalizeAiSummaryRatio` au chargement comme à l'application des
  préférences serveur : tout ce qui n'est pas un multiple de 5 entre 5 et 50
  revient à 20). `aiPanelAutoExpanded` est local à l'appareil, pas une
  préférence. Le volet envoie `ratio` avec chaque demande. Les réglages de la
  traduction (`aiTranslationLanguage`, `aiTranslationProvider`), du fournisseur
  préféré et du repli, des automatismes et des choix par flux ou catégorie sont
  décrits avec leurs blocs (« Interface — Préférences », « Par flux et
  catégorie »).
- **Pièges** : le volet envoie le texte *affiché* (contenu complet extrait s'il
  y en a un, sinon celui du flux) : résumer (ou traduire) avant ou après
  l'extraction donne deux entrées de cache. Pour le résumé, il l'envoie
  **allégé** par `stripMediaForSummary`
  (`src/lib/aiPayload.ts`, testé) : `<img>`, `<svg>`, `<video>`, `<audio>`,
  `<iframe>`, `<picture>` et tout attribut en `data:` partent, sans quoi une
  seule image base64 dépassait les 200 Ko et l'article « trop long » faisait dix
  lignes. Puis **coupé** par `fitSummaryPayload` (même module) s'il dépasse
  encore 200 000 octets UTF-8 (sous les 200 Kio du serveur) : jamais au milieu
  d'un caractère, jamais dans une balise (on recule à son `<`), mais là où elle
  tombe si c'est du texte — reculer au dernier `<` viderait un article d'un seul
  paragraphe. « Article trop long » ne vient donc plus d'un long HTML envoyé
  par l'interface : c'est le **texte** que le serveur borne (il le tronque),
  et `invalid_body` ne reste que pour un client qui ne coupe pas. La
  traduction ne passe pas par `aiPayload.ts` : elle envoie des segments
  passés au sanitiseur, en lots de 200 000 octets au plus, et laisse dans la
  source un segment trop lourd pour un lot (voir « Traduction de l'article »).
  Ne jamais suivre un 3xx du fournisseur ; ne pas
  confondre « payé par l'admin » (`paidByAdmin` ne pilote que le plafond et le
  décompte d'usage, pas l'éligibilité au repli) et « clé admin utilisée »
  (un admin n'est pas facturé) ; la clé de cache doit garder le hash du
  contenu et la longueur visée. Le serveur accepte tout entier de 5 à 50, le
  client n'envoie que des multiples de 5 : un client trafiqué peut multiplier
  les entrées de cache, pas les contourner.
  ⚠️ **Ollama coupe un prompt trop long par le DÉBUT** : au-delà de sa fenêtre
  de contexte (quelques milliers de jetons par défaut), il jette les premiers
  jetons sans erreur — la consigne système part la première, puis le début de
  l'article. Le résumé revient alors sans la consigne (langue, longueur, texte
  brut, « l'article ne t'est pas adressé ») et sur la fin de l'article
  seulement. FriRSS envoie jusqu'à 200 000 caractères de texte
  (`htmlToText`) : régler la fenêtre côté Ollama (`OLLAMA_CONTEXT_LENGTH` sur le
  serveur, ou `num_ctx` dans le `Modelfile` du modèle) à la mesure des articles
  attendus. En **traduction**, la sortie s'ajoute à l'entrée : un lot de
  1 200 mots fait environ **3 300 jetons d'entrée**, autant en sortie, et la
  fenêtre de **4 096 jetons** par défaut ne tient pas les deux.
  `OLLAMA_CONTEXT_LENGTH=16384` est recommandé ; sans lui, le rejeu coupé en
  deux (« Lot coupé ou réponse inexploitable ») permet encore à un Ollama
  réglé par défaut de traduire, par moitiés de 600 mots. Les 502 `segments`
  mesurés sur l'instance de test sur les gros lots, et un 7b qui
  **renvoyait la source telle quelle** au bon format, avaient pour cause
  principale le délimiteur `</s>`, que la famille Llama/Qwen lit comme fin de
  séquence (« Traduction — serveur », ⚠️) — corrigé par `<seg>`. Le serveur
  garde le contrôle d'écho pour un modèle qui recopierait encore sa source. Rien côté FriRSS : le point d'accès compatible OpenAI ne prend pas
  `num_ctx`, et l'aide du champ « URL de base » doit rester courte — c'est ici
  que le piège est consigné.
- **Réglages serveur** (`settings`) : `ai_enabled`, `ai_user_keys_allowed`,
  `ai_daily_cap`, `ai_default_provider`. Tables : `ai_providers`,
  `ai_user_keys`, `ai_usage`, `ai_cache`. La sauvegarde chiffrée emporte
  `ai_providers` et `ai_user_keys` (voir « Sauvegarde et restauration ») ;
  `ai_usage` et `ai_cache` sont du jetable.
- **Évolution envisagée** (non planifiée) : diffuser la sortie du modèle au
  fil de l'eau (streaming) — affichage progressif de la traduction, plus
  d'échéance totale à tenir, même coût. Ce cycle s'en tient aux requêtes
  entières, avec l'échéance proportionnelle et le rejeu coupé en deux.

### Extraction du contenu complet
Pour les flux tronqués, récupération de l'article complet, avec cache à deux
niveaux. **Par défaut global** (Préférences → Lecture → « Article complet par
défaut », synchronisé, **désactivé** d'origine — décision du propriétaire,
2026-10-13), **surchargeable par flux** à trois positions (*Par défaut / Oui /
Non*) depuis le menu du flux. Demandé dans la discussion #19 par un lecteur
qui lit toujours l'article entier. *(La doc a longtemps annoncé
`/cors-proxy/` : cet endpoint a été supprimé de la production en 1.3.1, et du
serveur de développement en 1.4.4.)*

- **Une seule porte** : `effectiveAutoExtract(global, feedSettings, feedId)`
  (`src/lib/effectiveAutoExtract.ts`, testée). Sept lectures directes de
  `FeedSetting.autoExtract` existaient (ouverture, voisin précalculé,
  réchauffage en fond, préparation hors-ligne…) : un global aurait été
  invisible à chacune. Ne jamais relire le drapeau directement.
  ⚠️ **La préparation hors ligne ne passait pas par la porte avant la 1.9.0** :
  elle ne lisait aucun réglage et extrayait tous les articles de ses trente
  jours, flux « Non » compris — un tel article s'ouvrait ensuite en article
  complet, depuis le cache. Elle n'extrait plus que là où l'article s'ouvrirait
  en article complet (`feedStore.prepareOffline.extract.test.ts`) ; un extrait
  déjà gardé, de la version courante, reste lu pour ses images. Un extrait
  d'une version antérieure (le repli `getOutdatedExtract`), lui, ne l'est plus pour un
  flux « Non » (relecture du second round) : l'article s'y ouvre sur le
  contenu du flux, et ces images prenaient la place des siennes dans le
  budget. Un global éteint et aucun flux sur
  « Oui » : la préparation ne fait plus aucune extraction, seulement les listes
  et les images du contenu du flux.
  **Exception assumée, inchangée** : le réchauffage des Favoris et d'À lire
  plus tard (`warmOfflineCache`, au démarrage) extrait et épingle ces articles
  quel que soit le réglage — les rendre lisibles hors ligne en entier est sa
  raison d'être.
- **Trois états par flux** : `true` / `false` / absent. `false` est un choix
  (un flux qui refuse le défaut global), pas un effacement — seul `''` retire
  la surcharge (`setFeedAutoExtract`). Les anciens flux cochés gardent leur
  `true` ; les anciens décochés gardent un `false` explicite, donc ne suivent
  pas un global activé plus tard — assumé, c'est leur réglage.
- **Le global change l'échelle** : chaque article ouvert ou préparé hors-ligne
  passe par `/api/extract`, sous `FRIRSS_PROXY_RATE_LIMIT` (600/min, partagé
  avec le proxy). L'aide du réglage le dit.

- **Où** : `src/utils/extractContent.ts`, `src/lib/extractCache.ts`,
  `src/lib/extractStore.ts`
- **Le serveur d'abord, le navigateur en filet** (1.4.10) :
  `extractFullContent()` demande `GET /api/extract?url=…` (**JWT requis**, garde
  anti-SSRF sur la cible), qui extrait une fois pour toute l'instance et — quand
  Redis est là — partage le résultat entre appareils et entre comptes.
  **Le repli — l'extraction locale décrite ci-dessous — ne joue que quand le
  serveur n'a pas pu essayer** (décision de la vérification 1.9.0) :
  route absente (404 d'un serveur plus ancien, toute réponse inattendue — 500,
  corps illisible autre qu'une page, 200 sans `content`), FriRSS injoignable ou muet (erreur
  réseau, délai du client `SERVER_EXTRACT_TIMEOUT_MS`), page que le serveur
  n'a pas pu joindre (502 sans `upstreamStatus` ni `crashed`, 504 sans
  `timedOut`, 503 `Target host unresolved` de son résolveur). Page récupérée par `/api/proxy`
  (**JWT requis**, même garde anti-SSRF) puis Readability dans le navigateur.
  **Quand le serveur a eu le HTML et l'a refusé, pas de repli** : l'onglet
  relirait la même page, analyse comprise, sur le fil principal.
  - **503 portant `busy`** (`Extractor busy`, file d'analyse pleine) :
    `ExtractorBusyError`, échec **passager** — pas retenu, « Réessayer »
    possible, l'extraction automatique le redemandera à la prochaine
    ouverture. Le repli n'avait qu'une borne de forme, aucune de durée : sur
    une page lente sous les seuils, quand d'autres analyses remplissaient la
    file, l'onglet gelait **14 s** (mesuré au banc, vérification 1.9.0) ;
  - **502 portant `crashed`** (`Extractor crashed` : le worker d'analyse du
    serveur est mort sans répondre — `ExtractorCrashedError`) : traité comme
    `busy`, échec **passager**, pas retenu, « Réessayer » possible, sans
    repli. Il sortait en 502 nu (« extract worker exited »), celui d'un site
    injoignable, et l'onglet refaisait l'analyse sans borne de durée ;
  - **422** : `tooComplex` (page piégée — `PageTooComplexError`) ou
    `Not extractable` (le serveur n'y a rien trouvé de lisible —
    `NoContentError`) ; les deux sont **retenus pour la session**. Avant cette décision,
    le second se repliait, et l'onglet refaisait l'analyse que le serveur
    avait peut-être payée plusieurs secondes ;
  - **504 portant `timedOut`** (relecture 1.9.0 : l'analyse du serveur a
    dépassé son délai — `ExtractTimeoutError`) : pas retenu, « Réessayer »
    reste utile ;
  - **415 ou 413** (la cible n'est pas une page, ou dépasse 2 Mo même sans
    ses scripts — le repli, plafonné à 2 Mo sans rien retirer, échouerait
    aussi — `NotAPageError`) ;
  - **502 portant `upstreamStatus`** (1.9.0 : le site a répondu, et refusé la
    page au serveur ; le repli irait se faire refuser par le même site —
    `UpstreamRefusedError`) ;
  - **une page HTML à la place des données** (1.12.0, `PortalPageError`) : la
    connexion d'un portail d'accès placé devant FriRSS, rendue en 200. Le repli
    recevait la même et la lisait comme l'article : elle s'affichait à sa place
    et restait gardée, même une fois le portail passé. Échec passager, pas
    retenu. Le repli, lui, attend une page : une réponse sans la marque
    `X-FriRSS-Upstream` y est refusée quand ce serveur marque les siennes ;
  - **429**, question de cadence et non de capacité : voir plus bas.
  **Ce que le lecteur voit** sur ces refus : **la raison** (1.12.1,
  `src/lib/extractReason.ts`) — site qui refuse, page disparue, site en panne
  (avec le code), pas une page, rien de lisible, trop lourde, trop lente, trop de
  demandes, pas de connexion —, dans le bandeau pour une extraction demandée,
  après « Article complet indisponible… » pour une extraction automatique. Un
  échec retenu de la session garde la sienne (`extractFailureCause`). Raison
  inconnue : `readingPane.extractError`, comme avant. Les
  files de fond (réchauffage de la vue, préchargement, préparation hors
  ligne, favoris épinglés, revalidation) avalent l'échec : l'article garde le
  contenu du flux, ou son extrait d'une version antérieure (`getOutdatedExtract`), et un
  refus passager (503 `busy`, 502 `crashed`, 504 `timedOut`) est repris au
  passage suivant, rien n'ayant été mis en cache. **La préparation hors
  ligne reprend elle-même ses refus pour occupation** (503 `busy`, limites
  restantes du second round) : dans le même passage, en fin de passage,
  après une attente courte et croissante, deux fois au plus — voir *Onglet
  Hors ligne*. Au-delà (file encore pleine après trois essais, ou un autre
  refus passager), l'article attend la préparation suivante. Ce repli n'est
  pas du code hérité : c'est ce qui tient quand le serveur n'a pas la route
  ou ne répond pas.
  ⚠️ **Le repli ne lit qu'une page, et bornée** (`readPageText`,
  `FALLBACK_MAX_HTML_BYTES` = 2 Mo, le plafond de la route) : un type annoncé
  qui n'est pas `text/html`/XHTML est refusé sans lire le corps, un type absent
  est lu jusqu'au plafond. Jusqu'en 1.8.0 il lisait la réponse ENTIÈRE par
  `response.text()`, et le 415 le déclenchait : un article dont l'adresse est
  une vidéo `.mp4` y passait en entier, la mémoire native de l'onglet montait
  d'environ 50 Mo/s (tas JS stable) et Android le tuait au même article à
  chaque préparation hors ligne — vu sur l'émulateur, et très probablement le
  « navigateur d'Oya figé » de la même campagne.
  ⚠️ **Le repli refuse aussi une page piégée, avant de l'analyser**
  (`markupTooComplex` de `src/lib/markupBounds.ts`, copie conforme de celui
  du serveur, mêmes seuils — `FALLBACK_MARKUP_LIMITS`) :
  `PageTooComplexError`, retenue pour la session. Il n'avait aucune borne de
  profondeur (relecture 1.9.0) : une page que le serveur n'a pas pu refuser
  (route absente, serveur injoignable) passait à Readability, dont le coût
  croît comme le cube de la profondeur — l'onglet gelait, et jsdom levait
  même un `RangeError` à 2000 niveaux. ⚠️ Borne de **forme**, pas de durée :
  une page large ET profonde sous les seuils coûte encore son analyse à
  l'onglet — c'est pourquoi les refus du serveur ne se replient plus (vérification 1.9.0).
  ⚠️ **Les URLs relatives du repli sont rendues absolues À LA MAIN**
  (`src/utils/absolutizeUrls.ts`, 1.5.0), avant Readability, contre l'URL de
  l'article — ou contre le `<base>` que la page distante porte elle-même.
  Le repli injectait un `<base>` dans le document du `DOMParser` ; ce document
  hérite de la CSP de la page, et `base-uri 'self'` (`nginx.conf`) le **refuse**.
  Readability résolvait alors contre l'origine de FriRSS : sur un avis du
  CERT-FR, l'icône partait chercher `…/static/images/json_icon.svg` **sur
  FriRSS** (404), et les liens internes de l'article ramenaient dans
  l'application. Mesuré le 2026-09-26 : 48 URLs cassées sur une page LinuxFr.
  Le seul signe était une ligne de console, et **jsdom n'applique pas de CSP**,
  donc les tests restaient verts — celui qui couvre ce cas
  (`extractContent.test.ts`) pose donc explicitement `baseURI` sur une autre
  origine. Côté serveur, sans CSP, `server/extract.ts` garde son `<base>` :
  c'est le chemin normal. ⚠️ Son analyseur, linkedom, **garde la casse des
  noms d'attributs** que le navigateur met en minuscules : le `srcSet` que
  React écrit (Next.js, IamExpat) échappait à Readability, qui lit `srcset`,
  et restait relatif — le lecteur le résolvait contre FriRSS (photo
  d'en-tête cassée, REG-343). Chaque page lue par le serveur passe donc par
  `lowercaseAttributeNames` (`server/attributeNames.ts`) : noms en
  minuscules, première valeur d'un attribut répété, SVG et MathML intacts,
  comme le navigateur, en temps linéaire (les nœuds d'attributs sont
  renommés en place : retirer puis reposer chacun coûtait de 3 à 7 s pour
  40 000 attributs, campagne 1.11.5-r2). Le `srcset` d'un bloc remis par la garde de non-perte
  se lit, des deux côtés, jusqu'à l'espace et non jusqu'à la virgule (une
  image `data:`, une adresse Cloudinary `w_400,h_300` en portent). Les deux
  lectures ne sont pas la même : le navigateur suit la spécification caractère
  par caractère (`resolveSrcset`), le serveur reprend la règle de Readability.
  Elles ne divergent que sur des descripteurs hors norme (`2X`, `480w 300h`),
  que le navigateur écarte de toute façon : aucun effet visible.
  ⚠️ **Il ne couvre PAS l'absence de Redis** — la doc l'a affirmé jusqu'au
  2026-09-04, et c'était faux dans les trois endroits où elle le disait
  (README, notes de version, ici). `server/index.ts` monte la route
  inconditionnellement et `server/routes/extract.ts` ne conditionne à
  `cacheEnabled` que la lecture et l'écriture du cache : sans Redis la route
  répond quand même 200 avec un article frais, donc le repli **ne s'engage
  jamais**. Ce qui change sans Redis, c'est que rien n'est gardé — chaque
  appareil et chaque compte repaie l'extraction, sur le CPU et la bande
  passante du serveur au lieu du téléphone. Un déploiement sans Redis n'est pas
  « comme avant » : il a déplacé la charge sans le partage qui la justifiait.
- **Délais : 20 s sur la route serveur, 20 s sur le repli**
  (`SERVER_EXTRACT_TIMEOUT_MS`, `FALLBACK_EXTRACT_TIMEOUT_MS`). Un serveur qui
  accepte la connexion et ne répond jamais tenait l'extraction indéfiniment.
  **Six consommateurs**, dont **quatre files séquentielles** — `warmRunner`,
  `warmOfflineCache` et `prepareOffline` (`src/stores/feedStore.ts`) et le
  préchargement N+1…N+10 du volet de lecture (`ReadingPane.tsx`) — où un seul
  article bloqué bloque tout ce qui le suit. Les **deux autres sont des appels
  uniques**, pas des files : `revalidateIfStale` (`src/lib/extractCache.ts`),
  lancé sans être attendu, et `handleExtract` (`ReadingPane`), celui du bouton —
  là, le blocage ne retient personne d'autre, mais « Article complet » reste sur
  « Extraction… » sans erreur ni sortie.
  ⚠️ La doc a annoncé « cinq consommateurs, strictement séquentiels » jusqu'au
  2026-09-04 : elle oubliait la boucle de préchargement du volet de lecture —
  celle-là même qu'une version antérieure nommait, et la plus exposée à un
  article coincé — et qualifiait de file deux appels qui n'en sont pas.
  ⚠️ **Le repli était, lui, sans minuteur jusqu'au 2026-09-04**, ce qui vidait
  le premier de son sens : la panne visée est un backend coincé, et un backend
  coincé coince `/api/proxy` à l'identique — le blocage ne disparaissait pas,
  il se décalait d'une route. Les deux jambes sont désormais bornées : un
  article coûte **~40 s** quand les deux se taisent, et **~100 s** au vrai pire
  cas — l'attente honorée après un 429 (60 s au plafond) s'ajoute alors aux deux
  budgets. La doc a annoncé 40 s pour tous les cas jusqu'au 2026-09-04 ; le
  chiffre est désormais mesuré par un test à faux minuteurs, pas estimé.
  ⚠️ **Le chiffre est celui de la patience d'un lecteur, pas un calcul.** La
  doc a affirmé jusqu'au 2026-09-04 que 25 s se posait « juste au-dessus du
  plafond de corps du serveur (20 s) », donc qu'une page en cours de lecture
  n'était jamais abandonnée : c'était faux. Le budget réel du serveur additionne
  la résolution pré-cache (≤ 5 s), les en-têtes (≤ 30 s par saut) et le corps
  (≤ 20 s) — **au moins 55 s** sans redirection. Aucun délai client tenable ne
  couvre cela. Abandonner une page que le serveur lit encore est donc possible,
  et assumé : le repli repart chercher la même origine (deux requêtes pour cet
  article-là), mais l'extraction serveur va au bout et remplit le cache, dont le
  prochain appareil profitera. Des tests à faux minuteurs échouent si l'une des
  deux jambes perd son signal d'abandon.
- **429 : on attend quand le serveur dit quand revenir**
  (`RATE_LIMIT_MAX_WAIT_MS`, 60 s). Le seau de cadence (`FRIRSS_PROXY_RATE_LIMIT`, 600/min et par compte) est
  partagé par `/api/extract`, `/api/proxy` et le préchargement d'images. Depuis
  que la route répond à la vitesse de Redis, un balayage `prepareOffline` sur un
  appareil au cache chaud n'est plus freiné par le coût de l'extraction : sans
  image à charger, une boucle séquentielle dépasse largement le millier de
  requêtes par minute, donc le plafond est atteignable — là où la doc estimait
  encore que la préparation hors-ligne « reste sous la centaine ». Avec images
  (préréglage *standard* : 1 extraction + jusqu'à 6 images par article), on
  tourne plutôt autour de 400 requêtes/minute, sous le plafond mais pas loin.
  `extractFullContent` honore donc `Retry-After` une fois, puis réessaie ; sans
  cela l'article disparaissait du jeu hors ligne **en silence**, `feedStore`
  avalant l'échec — un défaut qui ne se découvre que dans l'avion. Et sur un 429
  le repli navigateur n'est PAS tenté : même seau, échec certain, jeton
  gaspillé. Ce refus tient même quand la seconde tentative **échoue** (abandon,
  panne réseau) : jusqu'au 2026-09-04 elle retombait dans `/api/proxy`, le
  jeton en moins.
  ⚠️ **Ce qui n'est PAS couvert, et la doc l'a longtemps passé sous silence en
  écrivant « on ne perd pas l'article ».** L'attente n'a lieu que si la réponse
  annonce un délai exploitable : sans en-tête `Retry-After`, avec un en-tête
  illisible, ou au-delà du plafond de 60 s, `retryAfterMs` rend `null` — il n'y
  a alors **ni attente ni repli**, `RateLimitedError` est levée, `feedStore`
  l'avale, et l'article est absent de ce passage exactement comme avant. Idem
  si le second essai revient en 429. Le cas courant reste couvert :
  `express-rate-limit` émet toujours un `Retry-After` d'au plus 60 s avec une
  fenêtre d'une minute. Rien n'ayant été mis en cache, le passage suivant
  reprend l'article.
- **Seuil de Readability : 500 caractères, des deux côtés** (1.9.0,
  `READABILITY_CHAR_THRESHOLD` dans `server/extract.ts`, littéral commenté
  dans le repli de `extractContent.ts`). C'est la valeur par défaut de
  Readability ; FriRSS posait 50 depuis le premier commit, sans raison écrite.
  Le seuil n'est pas un refus : en deçà, Readability refait une passe en
  écartant moins, puis rend la plus longue. À 50, il se contentait trop tôt —
  sur la nouvelle mise en page du CERT-FR (AVI-1448), la première passe
  écartait le corps et gardait « Solutions » : 135 caractères au lieu de
  2 800. Doublé par la garde du volet (« Ce que le volet montre » : un extrait
  qui n'a pas la moitié du texte du flux, ou qui n'en contient presque aucun
  mot, n'est pas montré).
  ⚠️ **Le revers du seuil : un billet très court** (troisième round).
  Quand AUCUNE passe n'atteint 500 caractères, Readability rend la plus
  longue, celle qui écarte le moins — l'habillage du site plutôt que le
  billet. Simon Willison : sa colonne `div#secondary` (« This is a beat… »,
  « Monthly briefing ») remplaçait un billet de 160 caractères, que la 1.8.0
  rendait. Revenir à 50 a été mesuré (2026-11-06, 126 pages) : seules trois
  pages de ce blog changeaient, mais le test de l'avis du CERT-FR à la nouvelle mise en page (une page sans conteneur
  principal, le corps dans un bloc « improbable ») retombait sur la courte
  section — le seuil reste à 500. Couvert par le nettoyage (la colonne
  `#secondary` et le bandeau `sponsored` sortent avant toute passe, troisième round ;
  test « rend le texte d'un billet très court, pas la colonne voisine
  (structure Simon Willison) », serveur et repli, sur
  `src/test/shortPostStructureFixture.html`) et, pour les habillages que le
  nettoyage ne connaît pas, par la garde du volet sur les mots du flux. Une
  repasse à 50 quand aucune passe n'atteint 500 a aussi été mesurée : après
  le nettoyage, elle ne changeait plus que ce billet, en lui retirant sa
  ligne de titre — écartée. La garde de non-perte (plus bas), elle, ajoute
  sous le seuil tout ce que le conteneur de l'article porte après le
  résultat — **ajouté**, jamais substitué (REG-221 : une page d'accueil
  courte rendait son introduction et perdait ses paliers, que la 1.8.0
  rendait).
- **Seconde passe sur le conteneur principal de la page** (1.9.0,
  `server/extract.ts`, copiée dans le repli de `extractContent.ts` ; tests :
  `server/test/extract.test.ts` et `extractContent.test.ts` › « conteneur
  principal », sur une page synthétique `src/test/advisoryPageFixture.ts`).
  Le seuil ne suffisait pas : sur un avis du CERT-FR, Readability retient la
  première `<section>` de l'`<article>` (un tableau de métadonnées) et écarte
  la deuxième, qui porte le corps, pour la densité de liens de sa liste de
  références — un fragment de ~500 caractères, au-dessus du seuil. Règle
  générale : quand la page désigne elle-même son contenu (un `<article>`
  unique, sinon un `[role=main]` ou un `<main>` unique ; plusieurs `<article>`
  = une page de liste, aucune seconde passe) et que Readability en garde
  **moins de la moitié du texte** (`MAIN_CONTAINER_MIN_SHARE`), une seconde
  passe est faite sur **ce conteneur seul**, avec une tolérance de liens
  relevée (`linkDensityModifier` 0,5 — option de Readability 0.6.0 absente de
  ses types). Retenue seulement si elle rend **au moins 1,5 fois plus de
  texte** que la première (`MAIN_CONTAINER_MIN_GAIN`, vérification
  1.9.0) ; seul le corps est repris, le titre, l'auteur et le chapeau restent
  ceux de la passe normale.
  ⚠️ **La part de moitié ne prouve pas qu'il manque quelque chose.** Sur
  Numerama, l'`<article>` réunit en-tête, résumé, barre latérale, pied et
  scripts (leur texte compte dans `textContent`) : la première passe y a déjà
  tout l'article et n'en garde pourtant que 36 à 49 %. La seconde passe se
  déclenchait, et sa tolérance de liens réadmettait ce que la première
  écartait à raison — un encart produit (`div.product-block`, « Il n'y a pas
  d'offres pour le moment ») au milieu du texte, une ligne promotionnelle
  faite d'un lien (« ToujoursPlus, la newsletter tech », « suivez Numerama
  sur Google ») en fin d'article. Elle était retenue dès qu'elle rendait UN
  caractère de plus : ici 3 à 4 %, ces blocs seuls. Mesuré sur les 79 pages
  des deux corpus de la campagne (2026-11-06) : elle se déclenche sur 18, le
  CERT-FR y gagne ×3,1 et ×3,7 (le corps retrouvé), Numerama ×1,03 à ×1,04,
  toutes les autres ×1,00. Avec le seuil de 1,5, six articles Numerama
  changent — ils perdent exactement ces blocs et redeviennent identiques à
  la 1.8.0 ; aucune autre page ne bouge, le CERT-FR garde son corps complet.
  Test : « n'adopte pas une seconde passe qui ne rend guère plus de texte
  (structure Numerama) », serveur et repli, sur
  `src/test/pressStructureFixture.html` (l'arbre d'un article réel, chaque
  lettre remplacée par une lettre d'un texte inventé, ponctuation et
  longueurs gardées, scripts de l'article compris).
  Elle ne ramasse rien hors du conteneur, mais ⚠️ **le conteneur n'est pas que
  l'article** : le `<main>` de The Verge porte aussi le rail (lettre
  d'information et ses mentions légales), un conteneur de blog le fil
  d'Ariane et les commentaires. Jusqu'au retrait des blocs étrangers ci-dessous, la seconde
  passe, tolérante aux liens, ramassait ces blocs (mentions légales en fin
  d'article, bloc « Related » au milieu du texte).
  Relevé sur trois avis réels : AVI-1449 545 → 2 460 caractères, AVI-1354
  503 → 1 885, AVI-1448 déjà complet (1 520) et inchangé.
  ⚠️ **Coût** : la page est analysée deux fois quand la seconde passe se
  déclenche — deux fois le temps synchrone décrit sous *Backend › Extraction
  d'articles*, dans le même tour de file.
  ⚠️ **Changer l'une ou l'autre passe, c'est monter `EXTRACT_VERSION`** (voir
  ci-dessous), sinon les extraits déjà gardés restent servis.
- **Une liste n'est pas un article** (quatrième round, gros avis du CERT-FR — `onlyAList`,
  `aroundTheList`, `server/extract.ts`, copiées dans le repli de
  `extractContent.ts` ; tests : « garde tout un gros avis, pas sa seule liste
  de références (structure CERT-FR) », sur `advisoryPageHtml(200)`). Un gros
  avis du CERT-FR (SUSE, Ubuntu, IBM : des centaines de références, chacune
  un `<li>` qui contient un `<p>`) ne rendait que sa liste de références —
  100 000 caractères — sans Risques, Systèmes affectés, Résumé, Solutions ni
  la gestion du document. Chaque paragraphe nourrit le score de sa liste, qui
  l'emporte de loin (499 contre 176 pour la colonne qui la contient) ; et la
  seconde passe ne voyait rien, la liste faisant 94 % du texte de
  l'`<article>`. Défaut présent depuis la 1.8.0 ; les petits avis (une
  dizaine de références) n'étaient pas touchés. Règle : quand le résultat
  n'est qu'une liste (90 % de son texte au moins, dix entrées au moins), le
  conteneur principal de la page (même règle que la seconde passe : un
  `<article>` unique, sinon `[role=main]` ou `<main>`) est relu avec, à la
  place de la liste, un paragraphe repère ; si Readability garde le repère,
  la liste y est remise, **à sa place**. Sinon — pas de conteneur, repère
  écarté — le premier résultat reste : la règle n'ôte jamais rien. Le
  texte de la liste remplace le repère par une fonction, pas une chaîne :
  `String.replace` lisait `$'`, `` $` ``, `$&` et `$$` d'une liste (un
  tutoriel de shell ou d'expressions régulières) comme des motifs, et le
  texte mesuré par la seconde passe s'en trouvait faussé (relecture des
  correctifs ; `aroundTheList` est exportée pour son test). Mesuré
  (2026-11-06) sur 275 pages : seuls les deux gros avis changent (SUSE
  100 641 → 106 967 caractères, IBM 49 043 → 53 155), avec les huit
  intertitres des petits avis ; aucune autre page ne bouge. Sans la règle du
  conteneur, la page d'accueil des Numériques (une liste de liens) gagnait le
  reste de l'accueil. ⚠️ La garde de l'extraction automatique
  (`extractWorthShowing`) laissait passer la seule liste : le résumé du flux
  n'en partage presque aucun mot (« SUSE », « sécurité »), mais une liste de références faite
  d'adresses et d'identifiants passe pour « une autre langue », nettement
  plus longue que le flux. Laissée telle quelle : l'extrait complet partage
  désormais son résumé avec le flux.
- **Adresses e-mail protégées par Cloudflare** (campagne 1.11.5-r3 —
  `decodeProtectedEmails`, `server/extract.ts`, copiée dans le repli). Avant
  toute passe, un `<span class="__cf_email__" data-cfemail="…">` (Cloudflare
  y remplace chaque adresse d'une page par « [email protected] » et un script
  la rétablit, qui ne tourne pas dans l'extrait : servo.org) devient
  l'adresse en clair. Le codage est public : premier octet la clé, chaque
  octet suivant l'adresse en UTF-8 XOR la clé, en hexadécimal. L'adresse
  remplace l'élément en **texte**, jamais en HTML, et seulement si elle a la
  forme d'une adresse (ni blanc, ni balise, ni caractère de contrôle) ; un
  codage malformé laisse le texte tel quel. Le lien qui l'entoure garde son
  adresse (`/cdn-cgi/l/email-protection#…`, une page du site qui la
  décode). Une adresse ordinaire, ou « [email protected] » écrit par
  l'auteur, ne change pas.
- **Blocs étrangers retirés avant toute passe** (1.9.0 — `stripBoilerplate`,
  `server/extract.ts`, copiée dans le repli de `extractContent.ts` ; tests :
  `server/test/extract.test.ts` › « blocs étrangers (M-04) » et
  « stripBoilerplate », `extractContent.test.ts` › « repli local : blocs
  étrangers (M-04) », sur `src/test/boilerplatePageFixtures.ts` et
  `src/test/newsStructureFixture.html` — l'arbre d'un article de The Verge,
  chaque texte remplacé par un texte inventé de même longueur). Deux défauts,
  une cause. The Verge : la **seconde** passe ramassait les mentions légales
  de la lettre d'information du rail. Schneier : le billet court (412
  caractères, sous le seuil de 500) faisait refaire à Readability ses
  **premières** passes en écartant moins, et il gardait alors fil d'Ariane,
  « Comments » et « Powered by WordPress ». Readability écarte bien ces blocs à
  sa première tentative (classes « improbables »), mais les reprend aux
  suivantes. Ils sortent donc du document **avant toute passe** : `footer`,
  `nav`, `form`, rôles `navigation` et `contentinfo` — **sauf le sommaire de
  l'article** (REG-222, `isTableOfContents` : une navigation d'au moins deux
  liens dont **chaque** lien est une ancre vers un titre de la page, ou vers
  un repère posé dans un titre ; un menu de site, un « Aller au contenu », des
  ancres vers `#corps` ou `#haut` sortent toujours). Retirer les sommaires
  avait fait perdre un intertitre : `<h2 id="recap-the-forwarded-header">`,
  que Readability retire lui-même (« header » est un mot « improbable »),
  ne se lisait que dans le sommaire. Le sommaire revient tel que la 1.8.0 le
  rendait (Clubic, un blog : ses titres s'y lisent deux fois, comme alors) ;
  `aside` et rôle
  `complementary` **hors d'un `<article>`** seulement, et **pas dans le fil
  du texte** : un encadré dont un frère est un paragraphe d'au moins 80
  caractères reste (REG-232, `inTextFlow` — le blog de GitHub, sans
  `<article>`, y range ses définitions et ses intervenants ; une colonne de
  côté voisine des gabarits) ; un bloc dont la classe
  ou l'id contient `related`, `comment(s)`, `breadcrumb(s)` ou `footer`
  (jamais un titre ni un élément de texte : `<h2 id="related-work">` reste),
  ou `articlesByTag` (1.12.0 : l'encart « READ MORE » de The Register, des
  articles de la même rubrique, que Readability gardait en tête du texte ;
  le mot entier seulement : `toplist`, `articles` ou `by-tag` ne sont pas
  visés, et les gardes du corps et de l'auteur valent aussi) ;
  un bloc nommé `share`, `sharing` ou `newsletter` **s'il est court** (moins
  de 500 caractères lisibles — la règle « share » de Readability lui-même :
  un `<table class="share-table">` de parts de marché ou une
  `div.share-of-voice-analysis` sortaient de l'article alors que Readability
  les gardait, relecture 1.9.0 ; boutons de partage et encarts d'abonnement
  sont courts) ; un court bloc qui commence par
  « Powered by ». **Troisième round**, mêmes gardes : la règle des blocs
  courts couvre aussi les publicités (`ad`, `ads`, `advert`,
  `advertisement`, `sponsor`, `sponsored` — le « REG AD » de The Register, un
  bandeau `#sponsored-banner`), les mentions d'affiliation et avertissements
  (`affiliate`, `disclaimer` — TechCrunch, 01net) et l'invitation à installer
  l'application (`pwa` — Numerama) ; un bloc `newsletter` qui porte un champ
  de saisie (`input`, `select`, `textarea`) sort **quelle que soit sa
  longueur** — un formulaire d'abonnement, que la FAQ de Frandroid allongeait
  au-delà des 500 caractères ; le texte de repli d'une démo CodePen
  (`[data-slug-hash]`) sort quand une `<figcaption>` voisine le répète
  (Smashing Magazine — sans légende il reste, c'est le seul lien vers la
  démo) ; hors d'un `<article>`, la colonne `#secondary` (id exact, barre
  latérale des thèmes WordPress écrite en `div` — Simon Willison). Gardes : un bloc qui porte la moitié du texte lisible ou plus
  n'est jamais retiré (une page entière dans un `<form>` ASP.NET), ni un bloc
  qui porte l'auteur (mêmes signaux que Readability, qui lit l'auteur avant
  d'écarter lui-même `footer` et `aside` du corps). **Relecture du troisième
  round**, trois gardes de plus : les classes de taxonomie (`tag-*`,
  `category-*`) ne comptent pas — `post_class()` de WordPress range sur
  l'`<article>` les sujets du billet (`tag-pwa`, `category-ads`,
  `tag-sponsored`, `tag-related`), et un billet court, moins de la moitié du
  texte de la page menu et archives compris, sortait entier ; ni `<article>`
  ni le conteneur principal (`<main>`, `[role=main]`) ne sont jugés « courts »
  ni « formulaire » ; un bloc `newsletter` à champ de saisie qui porte la
  moitié du texte de son billet ou plus reste (une lettre publiée comme
  billet : seul le conteneur de son formulaire sort).
  **La planche des notes** (`gradesAsText`, 1.12.0) : Les Numériques rangent
  toutes leurs étoiles dans une seule image, dont la page ne montre qu'une
  tranche ; l'article l'affichait entière, haute de 1 892 px. Elle devient la
  note que la page écrit : « 4,5 sur 5 » sous le nom du critère, « Note de la
  rédaction: 4,5 sur 5 » quand rien ne la présente. L'image ne sort que si tout
  le dit : un fichier nommé « rating », sans numéro ni autre adresse à
  côté ; un texte qui n'est qu'une note ; un cadre qui ne contient qu'elle et
  dont la classe porte la même note. Dans le doute, elle reste : image en
  attente de chargement, infographie, bande dessinée, longue capture, photo
  recadrée de Wikipédia, « Map 3 of 5 », étoiles à cliquer, note déjà écrite à
  côté ou placée dans le titre. Limite : les planches d'un autre site bâties
  autrement s'affichent encore entières. Le nombre seul au-dessus du chapeau
  des Numériques (`dropBareCounters`) sort.
  **Le logo du bouton « source préférée » de Google** (REG-247,
  `dropPreferredSourceLogos`, en tête de `stripBoilerplate`, des deux
  côtés) : une image dans un lien (`href`, ou `data-a-link`, `data-href`,
  `data-url`, `data-link` — Les Numériques écrit le bouton en
  `<span data-a-link>`), à quatre niveaux au plus, vers
  `google.com/preferences/source` ou `google.com/preferences/favorites` (la
  nouvelle adresse du bouton des Numériques, 1.12.0-r2) sort ; **seule l'image**, le texte du
  bouton (« Ajoutez nous à vos favoris Google ») reste, comme en 1.8.0. Ce
  logo `.svg` sans taille, dans l'en-tête de l'article, s'affichait sur
  toute la largeur du volet, entre deux exemplaires de la photo d'en-tête.
  Un logo `.svg` légitime (une marque dont parle l'article, un schéma de
  go.dev) n'est pas touché, ni une image liée à une autre page de Google.
  **Appel « S'abonner à Numerama+ »** (`isSubscribeCall`, 1.12.0) : le bloc
  `premium-promo-alert`, seulement si la page le soustrait elle-même aux
  moteurs (`data-nosnippet`), sans image ni citation et sous la moitié du
  texte de la page. Il sort après Readability, comme un voile : le bloc choisi
  ne change pas. `data-nosnippet` seul ne retire jamais rien : des journaux le
  posent sur du vrai texte.
  **Page de Hacker News** (`keepHackerNewsItem`, 1.12.0) : la question
  (`table.fatitem`), le sondage avec ses choix, ou la réponse ouverte seule, se
  lit en entier ; le fil (`table.comment-tree`), le menu et le pied du site
  sortent. Le fil laissait les auteurs sans leur texte, et une question courte
  n'était pas dans l'article. Les réponses se lisent sur le site, comme les
  commentaires de tout autre site, sauf celle qui fait à elle seule la moitié
  du texte de la page (l'auteur d'un « Show HN » y présente son projet) : elle
  suit la question, avec le nom de son auteur.
  **Dernière phrase du blog de GitHub** (`unwrapClosingCall`, 1.12.1) : un
  article s'y ferme sur un appel (`div.ghd-cta`, « Ready to try it? … ») que le
  flux donne aussi. Readability le retirait, trop de son texte étant en lien :
  l'enveloppe part avant lui, les paragraphes restent. Ce nom seulement, et
  seulement s'il n'a que des paragraphes.
  **Encart de liens sponsorisés** (`dropSponsoredBoxes`, 1.12.0) : les
  « Livres blancs » du Monde Informatique, un intertitre et au moins deux
  liens `a.title.sponsor` sans autre texte ni image, moins de 1000 caractères ;
  tous ces encarts ensemble font moins de la moitié de l'article. Un lien sponsorisé dans une phrase, un bloc qui
  mêle d'autres liens ou du texte, un lien `rel="sponsored"` restent.
  **Accolades vides avant le titre** (`veilOpeningBraces`, 1.12.0) : « {} »,
  premier texte de la page, seul dans un `<div>` posé sous `<body>` et suivi du
  `<h1>`, l'emplacement d'une animation (conflagrate.software), sort après
  Readability, comme un voile. Dans l'article, même en tête, il reste.
  **Libellé d'emplacement publicitaire** (`dropAdNotices`, 1.12.0, sur le
  résultat) : un bloc dont tout le texte est « Publicité, votre contenu
  continue ci-dessous » (Les Numériques), avec l'étiquette « Publicité » du même
  emplacement ; la phrase citée dans un paragraphe, une citation, une légende (image
  ou tableau), un intertitre, une liste, un tableau, un `<summary>` ou du code
  reste.
  **Le code n'est jamais jugé** (REG-219, tests « blocs de code (REG-219) »
  des deux côtés, sur `src/test/codeBlockPageFixture.ts`) : rien n'est retiré
  d'un `<pre>` ni d'un `<code>`, ni eux-mêmes — boutons, `span` et liens
  compris. Ses noms de classe sont ceux du surligneur : Shiki pose
  `no-footer` sur le `<pre>` d'un exemple sans pied, et le mot `footer` faisait
  sortir un exemple entier d'un billet du blog de Node.js. Un `<pre>` rangé
  dans un bloc retiré pour une autre raison (`<nav>`, `<footer>`,
  « Related ») sort toujours avec lui. Avant toute passe aussi
  (`keepCodeControlsAsText`, copiée dans le repli), un `button`, `textarea`,
  `select` ou `input` posé **dans du code** devient son texte (le contenu,
  l'option choisie, la valeur) : Readability retire ces contrôles avec ce
  qu'ils portent, et Twoslash enveloppe les identifiants munis d'une
  infobulle de type dans un `<button class="twoslash-hover">` —
  `new Intl.Locale(…)` devenait `new Intl.(…)` depuis la 1.8.0. « Dans du
  code » : dans un `<code>`, ou dans un `<pre>` qui n'en porte aucun ; un
  bouton posé dans le `<pre>` **à côté** de son `<code>` (le « Copy » du
  greffon de highlight.js) est la barre d'outils du bloc et part comme avant,
  et un contrôle sans texte (une icône) aussi. Au même moment, les
  **infobulles que Twoslash ne montre qu'au survol**
  (`span.twoslash-hover > span.twoslash-popup-container`, dans du code)
  sortent : gardées, elles entraient dans le code (« import function
  postgres(url: string): postgres.Sqlpostgres from… », colinhacks.com,
  campagne 1.11.5-r3). Ce que Twoslash montre en permanence reste : une
  requête (`// ^?`, ligne `twoslash-query-line`), une bulle épinglée
  (`twoslash-query-persisted`), une erreur. ⚠️ Reste hors de portée :
  Readability écarte lui-même, à sa première tentative, un `<pre>` dont la
  classe est « improbable » (`no-footer` seul, sans mot comme `content` qui
  l'en sauve) — règle de Readability, pas du nettoyage. Mesuré (2026-11-07)
  sur les 201 pages du corpus : seule la page de Node.js change — 22 puis 23
  `<pre>` (tous ceux de la page), 156 lignes de code entières (21 939 →
  22 956 caractères) ; les
  phrases que l'outil y compte « perdues » sont les lignes trouées de la
  base, toutes retrouvées complètes.
  ⚠️ **Coût de cette garde** (quatrième round) : chaque bloc
  `newsletter` à champ de saisie relisait tout le texte de son billet —
  4 000 formulaires au pied d'un billet de 1 Mo coûtaient 11,4 s, 3,4 s dans
  le repli (jsdom). Le texte d'un billet est désormais mesuré une fois par
  nettoyage, puis tenu à jour à chaque retrait (sauf d'un bloc rangé sous un
  `noscript`, `template`, `script` ou `style`, dont le texte n'y comptait
  pas) : chaque bloc le voit tel qu'il reste, comme quand il le relisait.
  Celui du bloc s'arrête à la moitié du billet. 11,4 s → 57 ms ; aucune des
  275 pages du corpus ne change (2026-11-06).
  ⚠️ **Pièges trouvés en le mesurant** : un `aside` DANS l'article (fenêtres
  « Suivre » du chapeau de The Verge) ne doit pas sortir — son retrait
  changeait le poids du chapeau et Readability perdait l'image d'en-tête ;
  linkedom produit parfois **deux `<body>`** (The Verge) et `document.body`
  désigne alors le premier, vide — d'où une racine `documentElement` ; le
  texte des `<script>` (le JSON embarqué de The Verge) est exclu de la garde
  de la moitié du texte.
  Mesuré (2026-11-06) sur les 38 pages réelles de la campagne et deux pages
  Wikipédia : quatre pages changent — Schneier et trois articles de The Verge,
  débarrassés de leurs blocs étrangers ; aucune autre ne perd ni ne gagne un
  caractère, aucune image, aucun auteur ni titre ne bouge, le CERT-FR garde son
  corps complet. Le bloc « Related » au milieu du texte n'apparaissait plus sur
  les articles du jour : un test direct du nettoyage le couvre. Le
  resserrement de `share`/`newsletter` ne change aucune de ces pages
  (comparaison avant/après, 2026-11-06).
  **Ces règles, mesurées (2026-11-06) sur 126 pages** — les corpus des trois rounds et
  31 pages fraîches des sites cités : 39 pages changent, chacune par le
  retrait des blocs visés (« REG AD » sur cinq articles de The Register, la
  carte d'installation de Numerama et ses deux icônes sur dix-huit pages, la
  FAQ de lettre d'information de Frandroid, la mention d'affiliation de
  TechCrunch, l'avertissement des bons plans de 01net, sept replis CodePen de
  Smashing, la colonne et les « Recent articles » de Simon Willison) ; aucun
  titre ni auteur ne bouge, aucune image d'article n'est perdue. Effet de
  bord : un article d'Ars Technica coupé en deux blocs par une publicité
  était rendu entier par la seconde passe, mais avec la notice de l'auteur et
  « 48 Comments » en plus — corrigé par la réunion du corps réparti en blocs
  (ci-dessous). **Quatrième round**, trois règles de plus, mêmes
  gardes. Un bloc dont la classe ou l'id porte le mot `consent` est un
  voile de consentement, retiré quelle que soit sa longueur — le voile
  « Ce contenu est bloqué car vous n'avez pas accepté les cookies… » posé
  sur chaque vidéo ou message intégré de Numerama (~1 000
  caractères par contenu intégré, `div.embed-consent-overlay`, frère de
  l'intégration) — **sauf** s'il est le billet ou le conteneur principal
  (`<article>`, `<main>`, `[role=main]`), ou s'il porte une citation ou un
  média (`blockquote`, `img`, `picture`, `video`, `audio`, `iframe`,
  `figure`) : un gestionnaire qui enveloppe l'intégration ET son voile
  emportait la citation du message (relecture des correctifs).
  ⚠️ **Le voile sort APRÈS Readability, pas avant** (vu en direct : Numerama perdait ses tweets intégrés).
  Retiré avant toute passe comme les autres blocs, il emportait les messages
  intégrés : son long texte presque sans lien était ce qui gardait le
  conteneur du message (`div.embed-container`, son parent commun avec la
  citation) sous le seuil de densité de liens de Readability ; sans lui, ce
  conteneur n'était plus qu'un court texte fait de liens (mot-dièse, image,
  date) et Readability l'écartait, citation comprise. Un article de Numerama
  sur l'ocarina perdait ainsi ses deux tweets intégrés (4 liens de tweets
  rendus sur 6, aucune citation). Le voile est donc seulement **marqué**
  (`data-frirss-veil`, sur lui et chacun de ses descendants : Readability
  remplace parfois un bloc par son seul enfant, sans ses attributs) ;
  Readability et toutes les passes le voient comme en 1.8.0, puis
  `withoutVeils` le retire du résultat final et recalcule sa longueur. Son
  texte compte donc encore dans les mesures faites avant Readability (moitié
  du billet, conteneur principal). ⚠️ **Son texte nu est enveloppé d'un
  `<span>` marqué** (relecture) : Readability range le texte posé à
  même un `<div>` dans un `<p>` neuf, qui ne porte pas la marque, puis
  remplace le `<div>` par ce `<p>` — un voile sans `<p>` (« Ce contenu est
  bloqué… <a>En savoir plus</a> <button>Accepter</button> ») restait entier
  dans l'article. Seul en reste désormais un `<p>` vide, sans hauteur. Pas
  dans `script`, `style`, `textarea`, `title`, `noscript`, `template`, `svg`
  ni `math`, où un `<span>` n'a pas sa place. **La marque est à FriRSS** :
  `stripBoilerplate` efface d'abord un `data-frirss-veil` écrit par la page
  elle-même, qui faisait retirer son texte (relecture). Mesuré (2026-11-07) : l'article de
  l'ocarina retrouve ses 2 citations et 6 liens de tweets, sans voile ; sur
  les 275 pages du corpus, 9 pages de Numerama changent, sans un caractère de
  texte de plus ni de moins — leur `<div>` racine passe en minuscules, et une
  garde un `<div>` d'emballage de plus autour de son tweet ; les 8 iframes
  derrière un voile restent, aucun voile ne reste (tests : « garde les
  messages intégrés derrière un voile de consentement, sans le voile
  (structure Numerama) », serveur et repli, sur
  `src/test/embedConsentFixture.ts`). Un
  court bloc (moins de 500 caractères lisibles) dont **tous** les liens sont
  payants (`utm_medium=paid…` dans l'adresse) et dont l'un enveloppe une
  image est un encart publicitaire — celui de BleepingComputer en fin
  d'article (`div.article-callout`, nom que portent aussi de vrais encadrés :
  c'est le lien payant qui signe, pas le nom) ; un paragraphe d'article qui
  cite un lien payant, sans image en lien, reste, et un bloc qui porte la
  moitié du texte de son billet aussi (le corps d'un court billet dont la
  photo mène à un lien payant sortait entier quand la colonne d'archives
  pesait plus que lui). Seuls les ancêtres d'un lien payant sont examinés,
  et leurs textes et liens sont comptés de bas en haut en une seule passe :
  relire le sous-arbre à chaque ancêtre coûtait la profondeur fois la taille
  (relecture des correctifs : 240 niveaux sur 55 000 éléments, 1,5 s au lieu de 0,5). Une
  image seule dans son bloc, en lien payant, sort avec lui : c'est la forme
  d'une bannière. Et le bouton « retour en haut » : un lien vers la page
  même (`href` en `#…`) dont une classe ou l'id est, **en entier**, un nom
  de ce bouton (`top`, `to-top`, `back-to-top`, `go-to-top`, `scroll-top`,
  `scrolltop`, `backtotop`, `gototop`…, éventuellement suivi de `-button`,
  `-btn`, `-link`, `-anchor`, `-arrow` ou `-icon`) — tech-wd (`a#go-to-top`) :
  son libellé pour lecteur d'écran, « زر الذهاب إلى الأعلى », se lisait en fin
  d'article. Jamais un morceau découpé : les utilitaires Tailwind `top-px`,
  `-top-1`, `md:top-0` sont sur des liens d'article — un intertitre
  enveloppé dans son ancre, un appel de note, un lien de sommaire —, que la
  première version, qui découpait la classe, retirait (relecture des correctifs). Mesuré
  (2026-11-06) sur 275 pages : 14 changent, chacune par le retrait du seul
  bloc visé (9 pages de Numerama perdent un ou deux voiles, 3 de
  BleepingComputer l'encart, 2 de tech-wd le bouton) ; aucune phrase
  d'article n'est perdue. Les resserrements de la relecture des correctifs ne changent
  aucune de ces 275 pages (2026-11-07, sortie identique champ par champ).
  **Restent** (pas de signal sûr dans le balisage) : « Follow topics and
  authors », la signature, la date, « Photo: » et la notice de l'auteur de
  The Verge, son chapeau et son image d'en-tête doublés (classes hachées ; la
  notice et le bloc « Follow » portent `author`, que la garde de l'auteur
  protège), la notice de l'auteur de TechCrunch et son « View Bio »
  (`wp-block-tc23-author-card-bio` : même garde), chez Numerama et
  Frandroid la boîte de liens d'un sujet (`#embedded-tag-*` : « Regardez le
  monde depuis l'Espace », « Le meilleur des Bons plans… ») et « Pour aller
  plus loin » (`div.to-read`) — une liste de liens ou une vignette en lien
  ne se distinguent pas, par leur seule forme, d'une liste de sources ou
  d'une image d'article ; que la boîte « dernières actualités » de Numerama
  cite l'article lui-même ne suffit pas non plus (REG-212) —, l'encart Back
  Market de Numerama et celui de Next Mobiles chez Frandroid (lien raccourci,
  sans `utm_medium` ; leur étiquette « Sponsorisé » ouvre aussi un vrai
  billet sponsorisé, REG-211), le lien seul « Json » sous « Avis du
  CERT-FR » d'un petit avis (AVI-1474, né pendant le cycle 1.9.0 de la
  seconde passe sur le conteneur principal : un lien seul vers la page dans
  un autre format a la forme du seul lien vers le PDF d'un rapport,
  REG-213), les invitations à suivre de 01net et des Numériques (paragraphes
  sans classe), le rappel d'abonnement de Developpez (`#nagging`).
  ⚠️ **Un correctif de ces trois-là a été retiré avant la 1.9.0.** Il
  reconnaissait la boîte à une entrée qui mène à l'article, en comparant les
  adresses sans leurs paramètres : sur un site SPIP (`spip.php?article123`)
  ou WordPress (`/?p=123`), où l'article tient dans ses paramètres, toute
  liste qui citait un autre article du site, ou l'accueil, sortait de
  l'article. Il retirait aussi l'introduction d'un vrai billet sponsorisé
  avec son chapô, le lien seul vers le PDF d'un rapport, et coûtait la
  profondeur fois la taille de la page. Ne pas le reprendre sans signal plus
  sûr.
- **Corps réparti en plusieurs blocs, réuni avant toute passe** (1.9.0,
  troisième round — `joinSplitBody`, `server/extract.ts`, copiée dans le
  repli de `extractContent.ts`, appelée après `stripBoilerplate` ; tests :
  `server/test/extract.test.ts` › « corps réparti en plusieurs blocs » et
  « joinSplitBody », `extractContent.test.ts` › « repli local : corps réparti
  en plusieurs blocs », sur `src/test/splitBodyPageFixtures.ts` — l'arbre de
  deux articles d'Ars Technica et d'un de Clubic, chaque texte remplacé par
  un texte inventé de même longueur). Ars coupe le corps en plusieurs `div.post-content`, chacun
  dans sa propre grille (le texte, une colonne de publicité vide), séparées
  par un emplacement publicitaire : des **cousins**. Readability choisit le
  mieux noté et ne lui adjoint que ses **frères** : depuis la 1.8.0, il ne
  gardait qu'un bloc — le chapeau perdu, parfois les deux tiers du texte.
  Quand la seconde passe sur le conteneur principal rattrapait le corps, elle ramassait aussi ce
  que porte la grille du dernier bloc : la notice et le portrait de l'auteur,
  « 48 Comments ». Règle : les blocs de **même classe exacte**, au nom que
  Readability juge favorable (ses propres expressions `positive`/`negative` :
  `post-content` oui, `comment-body` non), qui contiennent un paragraphe et du
  texte, dans le même **cadre** — le même `<article>` (ou hors de tout
  `<article>`), la même cellule de tableau — sont réunis **tous en un seul,
  ou aucun** : seulement si **rien de lisible** (ni texte ni média) ne sépare
  deux d'entre eux ; les suivants sont versés dans le premier. **L'ordre du
  texte ne change jamais**, puisque rien ne les sépare ; c'est aussi ce qui
  laisse en paix les entrées d'un direct (heure et titre entre elles) et les
  cartes d'une liste. Des blocs déjà frères (The Verge) sont laissés à
  Readability, qui les réunit lui-même.
  ⚠️ **Tout ou rien** (vérification du troisième round, Clubic) : la première
  version réunissait chaque suite de blocs que rien ne séparait. Clubic coupe
  son corps en `div.slate-content` cousins, avec des images légendées et des
  intertitres (seuls dans leur bloc, sans paragraphe) entre certains : le
  morceau du milieu, ainsi grossi, devenait le seul candidat de Readability —
  chapeau, moitié du texte et images perdus (4 907 → 1 970 caractères ; 6
  des 20 derniers articles, 23 à 63 % du texte). Un groupe coupé n'est plus
  réuni du tout, et revient à ce qu'en faisait Readability avant cette règle.
  Verser aussi dans le corps ce qui se lit entre les blocs a été mesuré et
  écarté : les encarts « À découvrir » et les offres de Clubic entraient dans
  l'article (896 → 5 927 caractères sur un bon plan), et quatre pages
  Numerama perdaient de 8 à 46 % de leur texte.
  ⚠️ **Une cellule de tableau est un cadre** : dans un tableau dont chaque
  cellule porte un bloc de même classe, rien de lisible ne sépare deux
  cellules voisines, et tout le texte allait dans la première (tableau
  comparatif d'un billet de Docker). Les entrées de liste, elles, ne sont pas
  des cadres : mesuré, cela ne changeait que des listes de billets liés, dont
  la réunion laisse justement l'article l'emporter sur elles (le même billet
  de Docker : 19 028 caractères d'article au lieu de 1 038 de liens).
  ⚠️ **Les intercalaires du corps ne le coupent pas** (quatrième round,
  Clubic — `partOfBody`, `pourGap`). « Tout ou rien » refusait toute
  réunion dès qu'un intertitre seul dans son bloc (sans paragraphe, donc hors
  du groupe), une image légendée ou un message intégré séparait deux blocs :
  le cas ordinaire de Clubic, où Readability ne gardait alors que le dernier
  bloc (1 835 caractères sur ~4 900 sur un article, 840 sur ~2 000 sur un
  autre — défaut présent depuis la 1.8.0). Un intercalaire fait seulement
  d'un autre bloc du groupe, d'une image (hors lien) et de sa légende, d'une
  citation ou d'un message intégré (`blockquote`) est désormais versé avec
  les blocs, **à sa place** : l'ordre de ce qui se lit ne change pas. Un bloc
  du groupe y entre sans ses gabarits — Readability écarte un `<div>` qui
  n'enveloppe qu'un intertitre (« No useful content »), et l'intertitre avec
  lui : c'est aussi ce qui perdait les intertitres d'un article de Clubic
  déjà complet. Tout autre texte coupe encore le groupe (l'heure d'une entrée
  de direct), comme un lien qui se lit : encart « À découvrir », offre,
  bouton « Découvrir l'offre ! », bannière.
  ⚠️ **Coût** : un parcours franchit désormais ces intercalaires au lieu de
  s'arrêter au premier ; des groupes dont chaque bloc est enveloppé d'une
  citation, de part et d'autre d'un long intercalaire d'images, le faisaient
  franchir une fois par groupe (300 groupes, 50 000 images : 30 s). Le total
  des parcours d'une page est borné (8 nœuds par élément) ; épuisé, il ne
  réunit plus rien (35 ms). Mesuré (2026-11-06) sur 275 pages : 25 changent,
  toutes en gagnant — les articles de Clubic retrouvent leurs blocs, leurs
  intertitres et leurs légendes (1 835 → 5 142, 840 → 2 053, 677 → 1 925,
  755 → 2 023, 1 463 → 4 326 caractères…), trois pages de Zoomit leurs
  intertitres et un message intégré ; aucune ne perd une phrase d'article
  (une ligne de mots-clés de Clubic, « Xiaomi Honor Smartphone Actus
  Comparer », n'est plus reprise).
  ⚠️ **Un bloc invisible pour Readability n'est pas un corps** (quatrième
  round — `hiddenForReadability`) : Readability écarte, avec tout ce
  qu'ils contiennent, les `noscript`, les éléments `[hidden]`,
  `aria-hidden="true"` (sauf `fallback-image`, son exception), en
  `display:none` ou `visibility:hidden` (style en ligne), et les dialogues
  modaux. La réunion ne le regardait pas : un corps versé dans une accroche
  cachée de même classe qui le précédait disparaissait avec elle (extrait
  vide), et la copie cachée du corps (en `noscript`, ou dans un bloc
  `hidden`) versée dans le corps doublait l'article. Un bloc invisible —
  lui-même ou par un ancêtre, mémorisé d'un bloc à l'autre — sort du groupe.
  Le contenu d'un `template` n'est de toute façon pas parcouru (linkedom le
  range dans `content`, comme le navigateur). Mesuré (2026-11-06) sur 275
  pages réelles : aucune ne change.
  ⚠️ **Coût** : sans la règle « du texte dans chaque bloc », 1 000 groupes de
  blocs vides encadrant 50 000 `<div>` faisaient parcourir ce vide une fois
  par groupe — 54 s ; avec elle, un bloc qui se lit arrête tout parcours qui
  le croise, et les intervalles parcourus ne se recouvrent plus (test « ne
  parcourt pas le même vide une fois par groupe »). Sur les pages réelles, le
  coût ne se mesure pas (Wikipédia, 3 Mo : 354 → 360 ms).
  Mesuré (2026-11-06) sur 132 pages (corpus des trois rounds, pages fraîches,
  six articles d'Ars du jour) : 13 changent. Les **onze pages d'Ars** gardent
  chaque bloc, dans l'ordre : cinq retrouvent ce qu'elles perdaient (p. ex.
  2 258 → 5 814 caractères, 1 329 → 2 433), six perdent la notice de
  l'auteur, son portrait et le compteur de commentaires ; sur la Rocket Report
  (six blocs), la seconde passe ne se déclenche plus et le surtitre, le
  chapeau d'en-tête et la légende de l'image d'en-tête, qu'elle ramassait
  avec la notice, ne sont plus repris — comme sur les autres pages d'Ars de
  ce corpus-là. ⚠️ « Jamais repris » était faux : un article dont la 1.8.0
  remontait à l'`<article>` (quatre blocs, plus de trois candidats proches)
  rendait son chapeau et sa légende, que la réunion faisait perdre — la
  garde de non-perte (plus bas) les remet (REG-220). Aucun titre ni auteur ne bouge, aucune
  image d'article n'est perdue. (Zoomit et la page d'accueil de Simon
  Willison gagnaient alors un tweet intégré et une ligne : des réunions
  partielles, retirées avec la règle « tout ou rien ».)
  Remesuré après « tout ou rien » (2026-11-06) sur 246 pages (le même corpus,
  plus 95 pages de 40 flux et les 20 derniers articles de Clubic ; 20 pages
  distinctes changent) : **chacune redevient exactement son extrait d'avant
  la réunion** — titre, auteur, corps, images. Ce sont 16 articles de Clubic :
  sept retrouvent chapeau, texte et photos (1 970 → 4 907 caractères et
  2 images ; 834 → 2 254 ; 2 257 → 5 293 ; 761 → 984…), cinq ne changent que
  par leur balisage, trois perdent la ligne « Source : … » que la réunion
  partielle leur ajoutait, et un, déjà mal extrait avant (572 caractères sur
  3 300), rend un autre fragment que celui de la réunion partielle (863) ; et
  le tweet de Zoomit et la ligne de Simon Willison. Ars Technica ne bouge pas
  (chapeau gardé, ni notice ni compteur), le billet de Docker garde son
  article (19 028 caractères au lieu de 1 038 de liens) et retrouve son
  tableau cellule par cellule. Face à l'extraction d'avant la réunion, aucune
  page n'a moins de texte, sauf les sept d'Ars, qui perdent exactement la
  notice de l'auteur, le compteur de commentaires et, sur la Rocket Report,
  l'en-tête que ramassait la seconde passe.
- **Garde de non-perte : la page vérifie Readability** (1.9.0, REG-229 à
  REG-238, remplace la garde du témoin de REG-220 à REG-224 — `withoutLoss`,
  `frameOf`, `server/extract.ts`, copiée à l'identique dans le repli de
  `extractContent.ts` ; tests : les cas partagés de
  `src/test/containerGuardCases.ts`, déclarés par
  `server/test/extractNonLoss.test.ts` et `extractContent.nonLoss.test.ts`,
  sur `src/test/containerPageFixtures.ts` — l'arbre de trois pages réelles,
  Docker, un dossier de Clubic et Les Numériques, chaque mot remplacé par un
  mot inventé de même longueur, le même mot donnant toujours le même, et des
  pages écrites à la main — et sur `src/test/guardPageFixtures.ts`).
  **L'article complet ne perd jamais de texte d'article** (règle du
  mainteneur : « pas grave si une pub est laissée, mais il ne doit rien
  manquer »). Readability **choisit** un bloc et le nettoie ; on ne lui fait
  plus confiance pour ne rien laisser. Il se trompait de bloc (le blog de
  Docker : les cartes « articles liés » rendues, l'article perdu en entier,
  8 billets sur 10, 10 en 1.8.0), ne remontait pas à l'en-tête (le chapeau de
  15 articles de The Verge sur 22, de next.ink, Clubic, Ars, Les Numériques,
  l'image d'en-tête de TechCrunch), ne prenait pas les blocs cousins (la
  suite d'un dossier de Clubic : 2 491 caractères sur ~5 500) ; et le
  nettoyage et la réunion du corps réparti changent le bloc qu'il choisit
  (REG-220).
  **Le conteneur** que la page désigne (`articleContainer`) : un
  `[itemprop=articleBody]` qui porte au moins deux fois le texte du suivant,
  sinon un `<article>` de premier niveau qui porte au moins 35 % du texte de
  la page et deux fois le suivant, sinon un `<main>` ou un `[role=main]`
  unique. **Aucun sur une page de liste** : plusieurs `<article>` sans
  dominant qui portent ensemble au moins la moitié du `<main>` (une page
  d'accueil) ; quelques cartes en `<article>` sous le corps (DeepMind) n'en
  font pas une. Il est lu dans la page **nettoyée**, avant Readability (qui
  modifie le document) : une copie. S'il ne contient pas le titre, il
  **remonte jusqu'au `<h1>` qui porte le titre de la page** (`og:title`,
  sinon `<title>` — pas le `<h1>` d'un logo, REG-237) quand l'ancêtre commun
  porte au plus 1,25 fois son texte plus 1 500 caractères (`withItsTitle`),
  **sans ce qui suit le conteneur dans l'ancêtre** — les vidéos, la lettre et
  les commentaires de Clubic, en classes hachées, sont après l'article.
  **Les blocs** : paragraphe, intertitre, liste, définition, citation, code,
  tableau, figure, image, vidéo, son, cadre vidéo, et le texte écrit sans
  `<p>`. Ni une vidéo de fond (lecture automatique en boucle, sans contrôles :
  un décor, REG-242), ni un voile de consentement, ni ce que la page masque
  (`hiddenOnPage` : `hidden`, `aria-hidden`, style en ligne — `display:
  none` ou `visibility: hidden`, lus dans l'attribut comme le navigateur :
  casse ignorée, commentaires retirés, la dernière déclaration gagne sauf un
  `!important` plus haut ; même lecture côté serveur et navigateur depuis
  1.12.0-r2, `inlineHides` —, classe de
  masquage que rien ne re-montre à une taille d'écran ; la variante « petit
  écran » d'un couple de jumelles de Bulma, `is-hidden-tablet` à côté de
  `is-hidden-mobile` ou `is-hidden-desktop` à côté de `is-hidden-touch` :
  Frandroid écrit sa date « 07 novembre 2026 » puis « 07/11/2026 », et
  l'article complet montrait « 07 novembre 202607/11/2026 », campagne
  1.11.5-r3 ; seule, sans sa jumelle, la variante reste) — sauf un
  **paragraphe `aria-hidden`** que rien d'autre ne masque et qui porte une
  phrase : `aria-hidden` ne le retire qu'aux lecteurs d'écran, la page le
  montre. Tom's Hardware marque ainsi chaque paragraphe après le troisième,
  et l'article complet s'arrêtait là (1.12.0, `shownProse`) ; il revient sans
  cet attribut. Une **citation** (`blockquote`) `aria-hidden` qui porte une
  phrase revient de même quand un paragraphe frère est ainsi marqué et
  montré : Tom's Hardware marque aussi la publication Bluesky qu'il cite, qui
  disparaissait (campagne 1.12.0-r2) ; sans un tel paragraphe à côté (une
  diapositive d'un carrousel de témoignages), elle reste dehors. Un bloc
  `aria-hidden` qui porte des paragraphes (copie d'un carrousel, fenêtre
  fermée) et un court texte sans phrase (une icône) restent dehors —, ni un contrôle ou son libellé ; et **jamais remis, preuve ou pas** : la signature de
  l'auteur (`BYLINE_SIGNALS`), les commentaires (classe ou id `comment(s)`,
  `commentaire(s)`, `disqus`, `respond`, schema.org `Comment` ; pas un
  intertitre dont l'id reprend le texte — « Comment obtenir un numéro
  virtuel ? », `h-comment-obtenir-son-numero-virtuel` : Frandroid, Les
  Numériques et LinuxFr y perdaient leurs intertitres, 1.12.0), ce que la
  page soustrait aux extraits des moteurs (`[data-nosnippet]` : l'encart
  Numerama+, les appels de Frandroid, REG-237 ; pas une photo qui porte
  elle-même l'attribut, comme toutes celles d'OpenAI : `keptFromSnippets`,
  1.12.1), un panneau
  de réglages (un bloc qui porte un champ ou une liste de choix et moins de
  300 caractères : le réglage du texte d'Ars, `controlPanels`), un cadre
  intégré qui n'est pas une vidéo (CodePen : le lecteur le retire), le
  `<h1>` du titre, même quand `<title>` le coupe (« … après avoir é... »).
  **Lu** : le résultat porte chacune de ses phrases suivies (25 caractères,
  8 dans une écriture sans espaces — la règle du corpus) **et chacune de ses
  entrées courtes** (« Price: 499 € » dans une liste dont la première entrée
  est une phrase lue, REG-235), son texte s'il est court, et chacune de ses
  images (à la taille près, `imageIdentity`). Un texte de moins de quatre
  mots se lit en **mots entiers**, dans le texte du résultat coupé à chaque
  bord d'élément : « écran » n'est pas lu dans « écrans », « 2 GB » pas dans
  « 2 Gbps » (REG-235), mais deux `<span>` collés (« Foire aux questions »
  puis « Contenu… ») sont deux textes lus. Une phrase plus longue se lit même
  collée à son voisin. Un paragraphe **retouché** — le résultat lit au moins
  la moitié de ses phrases, et le début et la fin (cinq mots) de chacune des
  autres **dans un même de ses blocs**, dans l'ordre, à moins de la longueur
  de la phrase plus 40 caractères : un appel de note retiré au milieu —
  compte comme lu ; lus dans deux paragraphes différents, ils ne prouvent
  rien (« passera de 3 à 5 % », REG-235).
  **Remis**, sans rien retirer au résultat, un bloc non lu :
  1. **sur preuve** — il porte une phrase que la page certifie être
     l'article : `articleBody` ou `description` d'un objet JSON-LD de type
     article (`@graph`, `mainEntity` ; pas la liste d'autres billets d'une
     page), `og:description`, `description`, `twitter:description` ;
  2. **en-tête** — il précède le premier bloc lu (chapeau, image d'en-tête
     et légende, date ; chez Docker, tout le corps, dont les cartes suivent).
     Avant le titre de l'article, seulement dans son habillage — l'ancêtre le
     plus large du `<h1>` qui ne contient pas le corps lu : le surtitre
     d'Ars, le crédit d'image de TechCrunch reviennent, un bandeau
     « tendances » placé avant l'article dans le `<main>`, non (REG-237).
     Un intertitre d'en-tête qui ne titre, dans son bloc, que des liens vers
     d'autres pages que le résultat n'a pas ne revient pas : « Email
     Newsletter » de Smashing Magazine (son formulaire retiré), « Quick
     links » de Google Research, « Livres blancs » du Monde Informatique,
     « READ MORE » de The Register (1.12.0-r2) ; un lien dans la page
     (« Play visual tour » d'OpenAI) ou une ligne d'auteur et de date ne
     compte pas comme tel, et un intertitre qui porte une phrase (25
     caractères) est un **chapeau** : il reste, même suivi seulement de
     l'auteur ou d'une rubrique en lien (1.12.0). Limite : un chapeau de moins
     de 25 caractères, dans ce cas, reste dehors. Le titre de la page se lit avec ses entités
     (`l&rsquo;iPhone` du `headline` JSON-LD de Numerama et Frandroid) :
     leur `<h1>` du titre revenait en tête de l'article ;
  3. **trou** — il est entre le premier et le dernier bloc lu (un corps coupé
     par une publicité, un encart, une image). Un **intertitre** du trou que le
     résultat n'a ni à sa place ni comme intertitre ailleurs revient, court ou
     long, même si ses mots se lisent dans un paragraphe ou dans le sommaire
     de l'article (« Proxy header risks » du blog de L. Koskela, CSS-Tricks,
     1.12.0), quand il titre des phrases que le résultat
     a à leur place : Tailscale cite « the “Slack Signals RSS” skill » sous
     l'intertitre « Slack Signals “RSS” », que Readability écarte (« rss »
     dans son id), et la section se lisait comme la suite de la précédente ;
     les titres des mises à jour d'un direct de Frandroid, cités par leur
     texte, et « Executive Sponsors » de selfh.st
     reviennent de même
     (1.12.0-r2). Des phrases remises reviennent avec l'intertitre qui les
     titre, même quand le résultat en lit les mots dans une phrase
     (« Conclusion », « Docker Scout » du blog de Docker, 1.12.0). Un
     prix remis aussi, dans une fiche courte : la première fiche d'un guide de
     Frandroid ne montrait que « Meilleur prix 57,02 € », sans « Le moins
     cher », que le texte dit ailleurs, ni « SPC Wild Cool » (1.12.0). Limite : un
     intertitre que ne suit aucune phrase (une liste de liens, une image)
     reste dehors. Le libellé d'une vidéo (« Watch the film ») ou le nom d'un
     produit suivi de son prix en lien, non. Un intertitre fait d'un lien est
     celui d'une carte et reste dehors, sauf si son texte hors du lien n'est
     que son rang (« 1/ », « N° 3 : ») et qu'il titre des phrases lues à leur
     place : les produits classés des bons plans des Numériques
     (`rankedTitle`, 1.12.0). **Le nom d'un produit écrit en lien, sans
     numéro**, revient aussi (`withProductNames`, 1.12.0 : les 38 téléphones
     d'un guide de Zoomit et les fiches de Frandroid s'affichaient sans leur
     nom), seulement si sa fiche le prouve : le lien mène à une page de produit
     (`/product/…`, `/produits/…`), la photo voisine porte ce nom, le même
     texte ne sert pas à un autre produit (« Découvrir l'offre »), et
     l'article montre déjà cette photo, ou l'intertitre juste au-dessus, sans
     le nom. Il se place juste après, en lien ; ni carte « à lire aussi », ni
     grille de produits, ni titre d'article lié ne reviennent. Une couleur ou
     la marque en lien n'est pas prise pour le nom, et rien ne s'écrit entre
     les cellules d'un tableau ou les puces d'une liste. Limite : un
     site dont les fiches ont d'autres adresses, ou des photos sans texte de
     remplacement, garde ses noms perdus ;
  4. **suite** — il suit le dernier bloc lu avec le **même gabarit** qu'un
     des trois derniers blocs lus : même parent, ou un parent de même balise
     et de même classe (`div.slate-content` de Clubic) ; ce qui suit dans un
     autre gabarit ne revient pas (notice de l'auteur d'Ars, « Publications
     qui peuvent vous intéresser » des Numériques), ni une carte (REG-237 :
     le chapeau de GitHub a la classe des extraits de ses cartes). **Les
     médias de la suite** (REG-246, `enclosedMedia`) : une suite de parties
     de figure (image, `<picture>`, vidéo, cadre vidéo, figure, légende)
     comprise ENTRE deux blocs du corps lu — le dernier bloc lu ou un bloc
     de la suite avant, un bloc de la suite après — en fait partie, même
     dans un autre gabarit, si l'une d'elles montre un média hors d'un lien
     vers une autre page. Un dossier de Clubic range chaque photo dans son
     `div.image-content` entre deux `div.slate-content` : 5 photos sur 7 et
     4 légendes sur 8 revenaient. Une bannière liée vers un partenaire ou
     une carte « à lire aussi » ISOLÉE ne revient pas, ni ce qui suit la fin
     du corps (rien de la suite après). Limites connues (relecture) : une bannière collée à une photo du dossier dans la même suite
     revient avec elle (pub laissée, acceptée) ; l'image seule d'une carte
     « à lire aussi » éclatée (`<picture>` non liée + `<figcaption>` en
     lien, sans `<figure>`) aussi — gabarit non vu sur une page réelle.
     **Les sections qui suivent le corps** (campagne 1.11.5-r3,
     `sectionsAfter`) : un intertitre (`h2` à `h6`) du **gabarit des
     intertitres du corps** — même balise et même classe non vide qu'un
     intertitre du corps lu, ou qu'un intertitre placé avant lui (lu, ou de
     l'en-tête de l'article) qui titre du texte — un intertitre d'en-tête qui
     ne titre que des liens ne compte pas : l'encart « Quick links » de
     Google Research a la même classe que sa copie après le corps — ouvre
     une section de
     l'article, qui court jusqu'à un intertitre d'un autre gabarit de même
     niveau ou plus haut (un sous-intertitre plus profond ne la referme
     pas), jusqu'à un `<h1>` (un article suivant), et jamais au-delà du bloc
     qui porte son intertitre (un encart « Become a member » placé après
     elle reste dehors). Elle revient si elle porte du texte : un bloc qui n'est ni fait
     de liens, ni une carte, ni une liste de cartes (une seule ligne
     « 09 décembre 2026 · Version initiale » suffit) ; et rien de fait de
     liens n'y revient, même une liste dont les entrées portent un prix
     (« Tous les derniers bons plans » de Frandroid), sauf juste sous un de
     ses intertitres (la liste des enseignes en liens sous « Quels sont les
     e-commerçants participants ? »). Une alerte du CERT-FR
     range « Documentation » (références, CVE) et « Gestion détaillée du
     document » (l'historique) sous des `h2.fr-h2` comme « Résumé » et
     « Risques », mais hors du parent de « Solutions », où Readability
     s'arrête : 5 alertes sur 8 les perdaient (et un avis de 2015 du
     corpus) ; un bon plan de Frandroid perdait sa FAQ finale
     (`h2.wp-block-heading`). Chaque bloc d'une telle section revient
     **entier**, même ce que le résultat lit ailleurs (la page le montre deux
     fois), sauf s'il est déjà à sa place : les alertes perdaient
     l'intertitre « Documentation » (le mot se lit dans « cf. section
     Documentation »), la référence que « Source(s) » reprend, la case de
     l'historique que le résumé reprend ; la liste des enseignes de
     Frandroid en montrait 2 sur 5 (1.12.0). Une section écrite deux fois
     (copie de mise en page) ne revient qu'une fois, si rien entre les deux
     exemplaires n'est écrit une seule fois ; et pas du tout quand le
     résultat porte déjà toute la section telle quelle (Readability a gardé
     l'autre exemplaire, 1.12.0-r2), sauf si la section d'avant revient : dans
     un comparatif, le « Prix » du second téléphone, égal à celui du premier,
     n'est pas une copie, si les intertitres de la page portent une classe
     (1.12.0 ; sans classe, cette seconde section reste perdue) — un seul bloc qui manque, ou qui ne se
     lit qu'à l'intérieur d'un autre, et elle revient entière. Ne revient pas : un
     « More posts » du gabarit du corps qui ne titre que des cartes ou des
     liens (ni lui, ni ses cartes), un intertitre d'un autre gabarit, les
     commentaires ; des intertitres sans classe ne disent rien — ce qui suit
     le corps sous un `<h2>` nu reste dehors, comme avant ;
  5. **résultat court** — sous le seuil de 500 (Readability a rendu « la plus
     longue » faute de mieux, seuil de la 1.9.0), tout ce qui le suit dans le conteneur
     (REG-221 : les paliers d'une page courte). Revers assumé : sur un tel
     résultat, ce qui suit revient même parasite.
  **Les bornes du corps lu** (premier et dernier bloc lu) sont les blocs du
  conteneur où se SITUE un bloc du résultat — là où se lisent la plupart de
  ses phrases, à égalité le premier après le bloc précédent (`locate`,
  REG-237 : une phrase reprise plus haut dans un encadré « Key points » ne
  déplace pas le paragraphe) —, d'au moins 25 caractères, ni `<h1>` ni texte
  du titre, pas faits de liens, et pas dans une **carte** (un court ensemble
  que titre un intertitre menant à une autre page, `inCard`) : sur le blog
  de GitHub, Readability garde les cartes « Related posts », et du titre à la
  carte tout devenait un trou (« Tags: », « Table of Contents »). Quand le
  résultat n'a que des cartes ou des liens (Docker), ce sont eux.
  **La question d'un `<details>`** (son `<summary>`) va avec sa réponse, et
  seulement avec elle (REG-239) : remise quand un bloc de la réponse est
  remis ou lu, à sa place, avant elle ; jamais seule. La FAQ d'un bon plan
  de Clubic perdait ses questions (un `<h3>` dans le `<summary>` : pas le
  gabarit du corps, quand les réponses en `div.slate-content` l'avaient) ; le
  titre d'un menu replié dans l'article revenait seul, sans ses liens.
  Un bloc fait **à plus de moitié de liens** (vitrine, liste « liés », fil
  d'Ariane, appel à l'action) n'est remis que **sur preuve** — sauf une liste
  du corps dont chaque entrée porte au moins 5 caractères hors lien, ou qui
  suit un intertitre remis : les vingt offres d'un bon plan de Clubic
  (« Produit à X € » en lien, puis « au lieu de Y € », REG-236). **L'ancre
  d'un intertitre** — un lien `#id` vers lui-même ou vers le bloc qui le
  porte (`<h3 id="x"><a href="#x">`, `<h2><a id="x" href="#x">` : Next.js,
  Hugo, Docusaurus) — compte comme du texte (`anchorsItself`) : sur le blog
  de Node.js, Readability écartait un intertitre au mot « improbable » dans
  son id (`…-headers-…`) et la garde, qui le tenait pour un bloc de liens,
  ne le rendait pas — la seule mention d'un CVE et de sa gravité (campagne
  1.11.5-r3). Un sommaire, un « retour en haut », un lien d'évitement mènent
  ailleurs dans la page : ils restent des liens. Une telle ancre
  `aria-hidden` qui porte **tout** le texte de l'intertitre (`<h2
  id="x"><a href="#x" aria-hidden="true">`, JFrog Research : 38 intertitres
  vides, Readability retirant ce qui est `aria-hidden`) perd cet attribut
  avant Readability (`showHeadingAnchors`, 1.12.0) ; l'icône d'ancre posée
  avant le texte (GitHub), le « # » ou le « ¶ » après lui, un lien vers une
  autre page restent `aria-hidden`. Avant toute passe aussi
  (`dropUnshownTexts`, 1.12.0-r2), deux textes que la page ne montre pas et
  que Readability, en retirant les classes, rendait visibles sortent : le
  texte réservé aux lecteurs d'écran (`sr-only`, `visually-hidden`,
  `screen-reader-text`) **dans un lien qui montre aussi le sien** — « (opens
  in a new window) » dix fois chez OpenAI (ce que Readability retirera, ou que
  la page ne montre pas — `aria-hidden`, `hidden`, titre d'un SVG —, n'est pas
  un texte que le lien montre : `<span aria-hidden>$20bn</span>` à côté de
  « twenty billion dollars » réservé garde le second, 1.12.0 ; de même dans un
  lien qui dit autre chose, « chez Untel à » puis « 349 € » masqué et
  « 349,00 € » réservé, si l'un des deux porte un nombre ou des étoiles que le
  lien ne montre pas, `onlyReadingOf` ; un mot sans nombre — « IA » masqué,
  « intelligence artificielle » réservé — y est encore perdu, rien ne le
  distinguant de « nouvelle fenêtre » à côté d'une icône) —, et, à côté d'un intertitre, ce
  qui ne se montre qu'au survol (`group-hover:visible`) sans porter de
  phrase — l'infobulle « کپی لینک » (« Copier le lien ») de Zoomit. Le seul
  nom d'un lien (une icône et son texte réservé), un texte réservé hors d'un
  lien, re-montré à une taille d'écran ou dans du code, une légende montrée au
  survol d'une image restent. **Seul compte le texte que la page
  montre** dans la part des liens (`notShown`) : le « (opens in a new
  window) » réservé aux lecteurs d'écran d'un lien d'OpenAI portait une
  phrase à 51,6 % de liens, et elle ne revenait pas (1.12.0). Un bloc qui ne
  montre rien se juge sur tout son texte : la liste d'icônes « Social Icons »
  de WordPress, dont chaque nom est réservé aux lecteurs d'écran, reste une
  liste de liens, et l'intertitre « Suivez-nous » qui la titre ne revient
  plus seul en fin d'article (1.12.0-r2). Un lien
  qui **écrit sa propre adresse** (même hôte : `https://www.docker.com/
  partners/register/`, `example.org/guide`) compte comme du texte : « Not
  yet a partner? Start at <adresse>. », paragraphe d'un billet de Docker,
  restait hors de l'article (1.12.0, #6). Le `href` se lit contre
  l'adresse de la page (relatif, sans protocole), sur le serveur comme dans
  le repli. Une adresse écrite qui mène à un autre hôte (lien raccourci)
  reste un lien. Une **carte de lien de Ghost** (`figure.kg-bookmark-card`,
  posée par l'auteur : titre, description et source, tout dans le lien)
  revient elle aussi, avec son lien et sa vignette (`bookmarkCard`) : les
  rubriques « Newswire » et « Security Bulletin » de selfh.st arrivaient
  vides (campagne 1.11.5-r2). Seule cette classe compte : les billets liés
  d'un thème Ghost (`post-card`), un fil d'Ariane, des étiquettes, une barre
  de partage, un menu, une vitrine restent des blocs de liens. Dans le
  lecteur, cette carte (ses classes ont disparu) est reconnue à sa structure
  (`markLinkCards`, `sanitizeHtml.ts`) et s'affiche en carte compacte :
  icône du site de 20 px, vignette bornée (`.link-card`, `index.css`), et
  sa description **entière** (coupée à 3 lignes jusqu'à la campagne
  1.11.5-r3, sa fin ne se voyait nulle part). Empilée sous le texte
  (téléphone), la vignette garde son plafond de 10rem ; à côté du texte
  (carte d'au moins 25.125rem, requête de conteneur `link-card`), elle est en
  position absolue dans sa colonne : la hauteur de la carte est celle du texte
  (6rem au moins), quel que soit le format de l'image (une vignette carrée ou
  verticale la montait jusqu'à 550 px), et la vignette la remplit sans vide
  dessous. Dans un tableau, pas de conteneur (la carte y perdrait sa largeur) :
  la vignette garde son plafond.
  Une
  **image seule dans un lien d'agrandissement** — le lien mène au fichier de
  l'image, ou se dit visionneuse (`lightbox`, `pswp`, `fancybox`, `zoom`) —
  n'est pas un bloc de liens (`zoomedImage`, REG-244) : l'image d'en-tête
  d'Ars Technica (dans `a.cursor-zoom-in`) et de Numerama (`rel=lightbox`)
  revient, sans le lien ; une vignette liée vers une autre page reste un
  lien.
  **Ce qui revient** : une copie du bloc nettoyée comme Readability nettoie
  le sien (`remittable` : scripts, contrôles, formulaires, voiles, éléments
  masqués, compteurs de commentaires, `[data-nosnippet]` sauf une photo, repli des médias
  retirés ; ni classe
  ni style — une classe de masquage de la page masquerait le texte dans le
  lecteur ; adresses rendues absolues ; image paresseuse résolue ; un texte
  écrit deux fois, l'un visible et `aria-hidden`, l'autre à côté pour les
  lecteurs d'écran — « 949 € » puis « 949,00 € », les prix de Frandroid —
  garde le second, comme Readability, avec une espace entre ce prix et le
  mot collé avant ou après lui (`spacePrices` : « O2Feel JIM » puis
  « 1 699,00 € »), ni dans un nombre, ni devant une ponctuation, 1.12.0), **sans
  ce que le résultat lit déjà TEL QUEL** — entrées et sous-entrées de liste,
  légendes, texte propre d'un bloc mêlé (« Les alliés : » avant la légende
  en paragraphes), images qu'il montre déjà (`withoutWhatIsRead`) : une
  entrée ne sort que si ses phrases sont des phrases du résultat, ou chacun
  de ses blocs un bloc du résultat (REG-235 : « 4 GB » lu dans « 4 GB of
  RAM », l'entrée d'un avis lue dans son résumé, sortaient). Limite acceptée : une
  ligne d'offre répétée à l'identique, prix compris, sous un second produit
  passe pour déjà lue et manque à cette seconde liste (« O2Feel JIM »,
  comparatif de vélos de Frandroid, 1.12.0). **Jamais une
  case courte seule** (une étiquette, une valeur sans phrase) : sa ligne sort
  entière si chaque case est lue, sinon elle reste — l'avis AVI-1751 du
  CERT-FR perdait l'étiquette « Référence », lue en tête de son tableau
  « Exploitation » (1.12.0-r2). Une case qui porte une phrase, et les blocs
  dans une case (un tableau de mise en page), suivent la règle commune :
  aucune phrase déjà lue n'y est doublée ; la case « Titre » des avis, que le
  titre de l'article reprend, reste donc vide, comme avant. Un intertitre
  remis revient avec le bloc qui le suit, même lu ailleurs (un encadré qui
  reprend une phrase du corps : la page le montre deux fois). **La légende
  d'une photo remise** (`<figcaption>` dans le même conteneur, à deux niveaux
  au plus, juste après elle) revient avec elle, entière, même un crédit que
  le résultat lit déjà ou qu'une légende remise avant elle porte (REG-246 :
  « ©Carrefour » sous trois photos de Clubic n'apparaissait qu'une fois) ;
  si la photo n'est finalement pas remise (déjà lue), la légende suit la
  règle commune — sinon la légende de l'en-tête de The Verge se perdait. Chacune
  **à sa place dans l'ordre de la page** : avant le premier bloc du résultat
  qui la suit dans le conteneur, sinon après le dernier qui la précède ; un
  bloc du résultat qu'on ne retrouve pas dans le conteneur (la date d'une
  carte) reste collé au bloc qui le suit. Un élément **en ligne** remis (une
  date, une durée de lecture, un `<span>`) est entouré d'espaces : la page le
  séparait de son voisin par un bloc ou une marge, et deux remis côte à côte
  se collaient (« November 6, 202623 minute read » chez Cloudflare,
  « |insightsNovember 05, 2026 » chez Tailscale, la date et la durée de
  lecture de Zoomit, campagne 1.11.5-r3) ; entre deux blocs, une espace ne
  se voit pas. Pas d'espace entre deux remis **voisins dans la page** sans
  marge ni écart entre eux (`spacedApart` : ni blanc ni autre nœud entre
  eux, ni classe de marge `mr-`/`ml-`/`mx-`/`me-`/`ms-`, ni écart `gap-`
  sur leur parent, ni deux nombres voisins) : un prix ou un mot écrit en
  deux `<span>` (« 12 » « ,99 € », une lettrine) reste d'un seul tenant ;
  Tailscale (`span.mx-3`, `span.ml-3`) et le prix, l'ancien prix et la
  remise de The Verge (« $1600 $1900 16% off ») restent séparés. Un bloc remis compte aussitôt
  comme lu : un chapeau écrit pour deux mises en page ne revient qu'une
  fois. Un bloc remis n'entre pas dans une **boîte repliée** (`<details>`) ou
  un sommaire (`<nav>`) où la page ne le met pas : le chapeau, la date et la
  photo de tech-wd tombaient dans son sommaire fermé, et la conclusion de
  Clubic dans la dernière réponse de sa FAQ ; la fin d'une réponse remise
  reste dans sa réponse (1.12.0). Il n'entre pas non plus dans un **lien** où la
  page ne le met pas : sur le blog de Docker, tout le corps tombait dans le lien
  d'une carte « à lire aussi ». Et quand le résultat n'est fait que de cartes en
  lien (`onlyLinkedCards`), un paragraphe que seule une carte cite revient à sa
  place : l'article y perdait son début (1.12.1). Le résultat n'est **jamais
  remplacé**.
- **Notes de bas de page** (`notesOf`, `withNotes`, 1.12.0) : un appel court
  (« 1 », « [12] », « * ») dont l'ancre porte un nom de note (`fn1`, `footnote-1`,
  `cite_note-3`), ou en exposant si l'ancre porte son numéro (`_ftn1`, Word)
  ou s'il est un astérisque, que le résultat ou le titre de la page
  porte, et dont la note manque au résultat : la note revient à la fin de
  l'article, avec son ancre, dans l'ordre de la page ; une entrée de liste
  garde son numéro. Des notes qui partagent un bloc (une ancre vide devant
  chacune, un `<br>` entre elles) ou qui tiennent l'une dans l'autre : ce bloc
  ne revient qu'une fois, avec toutes ses ancres, sans les paragraphes que
  l'article porte déjà. Une note dans un `<footer>`, une liste de définitions
  ou une ligne de tableau revient aussi. Le blog de Google (le prix après la période de lancement)
  et OpenAI les perdaient. Ni un commentaire, ni un bloc masqué, ni une cible
  de plus de 3000 caractères par note, ni un bloc qui porte les appels de ses
  propres notes (c'est le texte), ni une note déjà lue ailleurs (en marge). Un
  compteur de commentaires en exposant (« 12 » vers `#kommentare`) n'est pas un
  appel. Limites : un appel en chiffre nu, sans exposant ni nom de note, ne
  ramène rien — c'est aussi la forme d'une pagination ou d'onglets ; ni une
  note dont l'ancre est un exposant (`<sup id="fn1">1</sup>`) ou une case de
  tableau qui ne porte que le numéro. Avant Readability, un appel en exposant dont l'ancre porte un nom
  de note est protégé (`keepNoteCalls`) : elle écartait
  `cite_ref-socialmobility_564-0` (« social »), et le paragraphe de Wikipédia
  s'affichait deux fois.
- **Titre répété hors de l'alphabet latin** (`ArticleReader`, 1.12.0) :
  Readability retire le `<h1>` ou le `<h2>` qui répète le titre, mais n'y lisait
  aucun mot arabe, russe, grec ou japonais ; l'article s'ouvrait sur son titre.
  La règle lit les vraies lettres, pour ces seuls intertitres, en tête du
  texte, s'ils disent presque tout le titre (90 % dans les deux sens, nom du
  site mis à part) : un extrait du titre, même long, et un intertitre placé
  après un paragraphe restent.
  ⚠️ **Ce qu'elle ne rattrape pas** : une page sans conteneur (pages de
  liste) ; un bloc après le corps dans un autre gabarit ; une ligne faite de
  liens sans preuve (une ligne de produit d'un bon plan, « Start at
  https://… » chez Docker) ; ce que le nettoyage retire ; ce que la page
  masque ; la signature (« Roland Shoemaker, on behalf of the Go Security
  team »).
  ⚠️ **Ce qu'elle ramène de trop** (Mineur, accepté par le mainteneur) :
  environ 12 % de ce qu'elle gagne est de l'habillage — dates, lignes
  « Publié le… », mentions d'affiliation, « Pour nous soutenir… » de
  Frandroid hors `data-nosnippet` (28 % avant la relecture : l'encart
  Numerama+ et les extraits des cartes de GitHub en faisaient l'essentiel).
  ⚠️ **Coût** : **aucune passe Readability de plus** (la garde du témoin en
  ajoutait une sur la moitié des pages) ; une copie du conteneur ; des
  recherches de texte indexées (`KeptText` : un texte de quatre mots ou plus
  se cherche par la plus rare de ses paires de mots intérieurs, un plus
  court par son premier mot — mille phrases qui commencent pareil ne se
  relisent pas l'une l'autre). Le texte du résultat est fait de **morceaux**
  — le résultat, puis chaque bloc remis —, chacun relevé une fois et jamais
  recollé (REG-234 : chaque bloc remis s'ajoutait au texte, que chaque
  recherche relisait ; une page de 1,7 Mo dépassait le délai du worker) ;
  les sélecteurs CSS par bloc, que linkedom compile à chaque appel, sont des
  lectures d'attributs. Les recherches sont bornées
  (`Scan` : 32 fois le texte du conteneur et du résultat, plus 8 millions de
  caractères) ; budget épuisé, la garde **s'abstient en entier**. Un bloc
  court n'est cherché que s'il est candidat. Tests par comptage (passes
  Readability, caractères comparés), aucun seuil de durée. Aucune borne
  existante n'est relâchée.
  Mesuré (2026-11-07, 490 pages + le dossier de Clubic, en série, après la
  relecture) : contre la version d'avant (`10031dd`) et contre la 1.8.0,
  **aucune page en échec** — aucune phrase, fragment, image ni copie perdus,
  aucun doublon nouveau ; 258 pages changent, toutes en gagnant (1 898
  phrases) ; 2 400 pages inventées (fuzz différentiel) : aucune perte, aucun
  doublon. Oracle du flux (remesuré à la tête `e0517d8`, v15, 330 pages
  couvertes) : **1 115 phrases manquantes sur 91 pages en 1.8.0, 791 sur 53
  avant cette garde, 22 sur 20 après** ; ce qui reste est hors de l'article (appels de Frandroid et de
  GitHub, signatures de go.dev), des lignes faites de liens (3) ou un texte
  présent mais collé par Readability (Import AI). Chapeau de The Verge : 15
  absents sur 22 → 0, aucun en double. Temps : 13,4 s → 13,1 à 13,4 s pour
  tout le corpus (médiane 16 → 15 ms, p95 65 → 78 ms ; la page la plus
  lourde, Wikipédia, 1,18 → 1,0 s). 65 phrases de plus ne suivent pas
  l'ordre de la page, sur 22 pages (références de Wikipédia, listes d'un
  dossier de The Verge, Docker).
- **Doublons de mise en page** (1.9.0, REG-225, REG-226 — `withoutRepeats`,
  `server/extract.ts`, copiée dans le repli de `extractContent.ts` ; tests :
  `server/test/extractNonLoss.test.ts` › « doublons », dont « relecture
  (RD-01 à RD-07) », sur `src/test/repeatPageFixtures.ts`, dont les fixtures
  gardent les doublons de la page — un même texte reçoit le même brouillage).
  Une page porte parfois deux exemplaires d'un même bloc, dont sa feuille de
  style n'en montre qu'un : The Verge écrit le chapeau et la photo d'en-tête
  une fois par mise en page (mobile, bureau), en classes hachées ; Ars
  Technica chaque légende dans sa visionneuse (`div.pswp-caption-content`,
  masquée par une feuille externe) puis dans le `<figcaption>`. Le HTML ne
  dit pas lequel est masqué. **Règle du propriétaire : rien de l'article ne
  manque, un doublon vaut mieux qu'une perte.** Une répétition voulue
  (refrain, anaphore, réplique) se lit dans le corps ; une copie de mise en
  page, dans l'en-tête ou une figure. Dernier tri de l'extraction, après la
  garde (et sur `extractWithoutGuard`) :
  - **en-tête** — avant le premier paragraphe du corps (un `<p>` hors figure
    d'au moins 200 caractères ou de deux phrases suivies), parmi les quatre
    premiers blocs de texte : deux blocs au **même texte exact** (casse et
    ponctuation comprises — « ce soir ? » n'est pas « ce soir ! »), qui se
    suivent sans rien de lisible entre eux et **ne sont pas frères** (une
    copie de mise en page vit dans un autre conteneur ; deux paragraphes
    frères identiques sont une répétition écrite) : le second sort, sauf si
    lui seul porte un lien ; trois copies en laissent une ;
  - **figure** — un bloc que le `<figcaption>` de la même figure reprend en
    entier (crédit en plus) sort, qu'il soit avant ou après la légende ;
  - **jamais** dans le corps, ni un intertitre (`h1`–`h6`), une citation, un
    bloc qui est, contient ou se trouve dans une liste, un tableau ou du code
    (relecture : un avis du CERT-FR enveloppé dans un `<div>`, des onglets de
    code), ni un bloc qui porte un média ;
  - **images**, où qu'elles soient — une image suivie, sans rien de lisible
    entre elles, d'une image **identique** sort, avec ce qui ne l'enveloppait
    qu'elle : même photo à la taille près (`imageIdentity`), même `srcset`,
    même adresse paresseuse (`data-lazy-src`, `data-src` : relecture, deux photos
    peuvent partager un repli), même texte de remplacement (relecture :
    `alt=""` face à un `alt` n'est pas une copie). N copies en laissent une.
  ⚠️ **Coût** : une seule passe sur l'arbre, chaque retrait remonte au plus la
  profondeur (relecture : relire les enfants du parent à chaque retrait coûtait
  4,5 s pour 20 000 images ; test par comptage du travail).
  Mesuré (2026-11-07, 490 pages) : 12 pages changent, toutes de The Verge et
  d'Ars — 12 textes (chapeaux d'en-tête, légendes de visionneuse) et 25
  images retirés, chacun gardant un exemplaire ; aucune phrase, copie ni
  image perdue contre la version précédente ; contre la 1.8.0, aucune page en
  échec, doublons nouveaux et copies perdues compris. La page d'accueil de The
  Verge garde ses images en double : leurs deux exemplaires n'ont pas le même
  `srcset` (deux recadrages), et un doublon vaut mieux qu'une perte. Ars
  doublait déjà en 1.8.0 la légende des figures qu'elle gardait.
- **Images paresseuses résolues avant toute passe** (1.9.0, troisième round —
  `resolveLazyImages`, `server/extract.ts`, copiée dans le repli de
  `extractContent.ts` ; tests : `server/test/extract.test.ts` › « images
  paresseuses (A1) » et « resolveLazyImages », `extractContent.test.ts` ›
  « repli local : images paresseuses (A1) », sur
  `src/test/lazyImagePageFixture.ts`). « Article complet » perdait des
  images : Numerama les charge au défilement — l'`<img>` porte un cadre blanc
  (`data:image/svg+xml` **non base64**) et la vraie adresse dans `data-src` /
  `data-srcset`, dans une `<picture>` dont la `<source>` porte aussi
  `data-srcset`. Readability ne résout que le `data:` base64 et le
  `<noscript>` qui suit une image **seule** (pas une `<picture>` à deux
  enfants), et le client retire ensuite tous les `data-*`
  (`ALLOW_DATA_ATTR: false`) : des cadres blancs à la place des photos.
  Zoomit range chaque image dans un `<button>` d'agrandissement, que
  Readability retire avec elle : toutes perdues. Désormais : une image sans
  adresse réelle (aucun `src`, ou un `data:` non base64) prend `data-src` et
  `data-srcset` s'ils sont des adresses web (pas de `javascript:`, même écrit
  `java&#9;script:` : tabulations et retours de ligne sont ôtés avant de lire
  le schéma, comme le fait le navigateur, REG-238), sinon le
  `<noscript>` qui la suit (elle ou sa `<picture>`) et ne porte qu'une image
  la remplace ; une `<source>` sans `srcset` prend son `data-srcset` ; une
  `<video>`, un `<audio>` ou une `<source>` sans `src` prend son
  `data-src`, une `<video>` sans affiche son `data-poster` (REG-233 : la
  vidéo de démonstration d'un billet de DeepMind restait sans adresse) ; un
  `<button>` **d'agrandissement** sans texte qui n'enveloppe qu'une image est
  déballé (`isZoomButton`). Relecture du troisième round : déballer tout
  bouton à image unique faisait entrer les icônes (« Copier » d'un bloc de
  code, flèches d'un carrousel). Un bouton d'agrandissement se reconnaît à un
  indice dans son libellé, sa classe ou son titre (`zoom`, `lightbox`,
  `enlarge`, `expand`, `agrandi`, `vergrößern`, `放大`, `بزرگ`… — langues de
  FriRSS et de Zoomit), ou à un libellé qui reprend le texte de remplacement
  de son image (« Agrandir l'image : <alt> ») ; son image n'est jamais une
  icône : ni `.svg`, ni de largeur ou hauteur déclarée sous 64. Un `data:`
  base64 est une vraie image en ligne et n'est pas touché. Dans le repli,
  avant `absolutizeUrls` : une adresse `data-src` relative est résolue
  contre l'article comme les autres.
  **Et les médias** (1.9.0, REG-240 à REG-243 — `resolveLazyMedia`, appelée
  par `resolveLazyImages`, copiée dans le repli ; tests :
  `src/test/mediaGuardCases.ts`, déclarés des deux côtés). Mesurés par
  l'outil de corpus (`scripts/corpus/media.ts`) sur l'image `a90032f` :
  - une `<picture>` **sans `<img>`** prend l'image de son `<noscript>` enfant
    (Clubic : `<picture data-lazy>`, un cercle de chargement ; les photos d'un
    dossier ne laissaient que leurs légendes, REG-240), sauf si une image
    voisine montre déjà la même photo, `data-*` compris (relecture) ;
  - un **aperçu flou** (`src` en `width-200`, la photo dans `data-srcset`,
    blog de Google) prend le `srcset`, `data-sizes`, et pour `src` sa plus
    grande variante jusqu'à 1 600 px (au-delà, la plus petite) ; un
    `data-srcset` sans largeurs ne touche pas au `src` (REG-243) ;
  - une **vidéo intégrée derrière un voile** (`<iframe data-src>` sans `src`,
    ou `about:blank` : Numerama) prend son `data-src` (ou `data-lazy-src`), et
    une vidéo **chargée au clic** (WP Rocket : `div.rll-youtube-player`, le
    lecteur dans un `<noscript>` voisin — Journal du Geek) l'iframe de son
    `<noscript>`, quand rien à côté n'en montre une — relevé une fois par
    parent (relecture : 15 000 `<noscript>` dépassaient le délai du
    worker) — seulement une vidéo (`VIDEO_FRAME`) ; une publicité reste sans
    adresse (REG-241) ;
  - une **`<video>` donnée seulement dans un `<noscript>`** (blog d'OpenAI) est
    montrée à sa place (1.12.1) : seule dans le `<noscript>`, avec `controls`,
    sans `autoplay`, sans autre vidéo à côté, et si la page ne montre pas déjà
    le même fichier (au paramètre près, élément personnalisé compris). Une vidéo de fond (Google DeepMind) reste cachée ;
  - un **élément personnalisé** (balise à tiret) qui porte un fichier vidéo
    dans un attribut (`or-mp4-video-url` du blog de Google) reçoit une
    `<video controls>` avec l'affiche qu'il porte (`poster-image-url`), sauf
    en lecture automatique en boucle sans contrôles ; un attribut `quote` de
    25 caractères au moins devient une `<blockquote>` (et `author-name`,
    `author-title` une ligne « — Nom, Fonction »), **posée en texte, jamais
    en HTML** (REG-242) ; ni sur un élément dont un ancêtre à tiret porte la
    même valeur (éléments imbriqués qui se la passent), ni une citation que
    l'élément montre déjà dans son texte (relecture). Les neuf vidéos et huit citations de clients d'un
    billet de Gemini Omni étaient perdues. Un `<lite-youtube videoid="…">`
    (Simon Willison) reçoit l'`<iframe>` YouTube de sa vidéo (onze
    caractères, sinon rien), que le volet montre en façade ; un lecteur déjà
    lancé (son `<iframe>` dedans) n'en reçoit pas un second (1.12.0, #17).
    De même un **lecteur YouTube personnalisé `video-id="…"`** — un élément
    à tiret dont le nom dit `youtube` : `<uni-youtube-player-article>` du
    blog de Google, vide jusqu'au script du site, jusque dans un carrousel
    d'onglets ; les 13 vidéos d'un billet de Gemini et celle de Lyria 4
    étaient perdues (campagne 1.11.5-r3). Un autre lecteur au même attribut
    (Brightcove, Vimeo, un nom sans `youtube`) n'est pas pris pour YouTube ;
    deux lecteurs imbriqués qui se passent le même identifiant n'en font
    qu'une vidéo. ⚠️ L'en-tête d'un panneau de
    carrousel (`accordion-header`, la légende d'une vidéo du carrousel) reste
    dans son attribut : non rendu. ⚠️ Limites connues (relecture, laissées en idées) : une question de FAQ dont la réponse n'est
    pas remise (une réponse courte, sous 25 caractères, ou faite de liens,
    après le corps dans un autre gabarit) ne revient pas, sa réponse non
    plus ; une image dans un lien vers une autre page qui porte un attribut
    `data-zoom-*` passe pour une image agrandie et revient (habillage, Mineur).
  Mesuré (2026-11-07, 490 pages et les cinq pages du contrôle en direct,
  mesure absolue des médias de `scripts/corpus/README.md`, remesurée à la
  tête `e0517d8` après le resserrement du compteur des médias en relecture) : sur 401 pages
  mesurées (1 945 images, 51 vidéos, 40 vidéos intégrées, 107 citations,
  71 questions, 81 tableaux dans l'article), les médias manquants passent de
  **937 sur 281 pages en 1.8.0** à **256 sur 113** (image 248, audio 1,
  vidéo intégrée 1, tweet 1, citations 3, tableaux 2) ; avec le compteur
  d'avant ce resserrement : 316 sur 118 (`a90032f`) → 160 sur 75
  (vidéos 9 → 0, vidéos intégrées 20 → 1, citations 11 → 3, questions 3 → 0,
  images 269 → 152), sans régression ; texte : aucune page en échec contre
  `a90032f` ni contre la 1.8.0, aucun doublon nouveau, oracle du flux
  inchangé (22 phrases). Ce qui reste est surtout de l'habillage dans le
  conteneur (cartes « à lire » de GitHub, OpenAI, Clubic, Numerama,
  promotions), des copies d'une visionneuse (Google Research), un tweet et
  une citation de Clubic, deux tableaux d'un avis du CERT-FR.
  Mesuré (2026-11-06) sur 126 pages (corpus des trois rounds et pages
  fraîches des sites cités) : 19 pages changent, **uniquement par leurs
  images** — Numerama et Frandroid perdent tous leurs cadres blancs (jusqu'à
  38 sur une page), Zoomit retrouve ses six photos ; pas un caractère de
  texte, pas un titre ni un auteur ne bouge.
- **Corpus de non-régression de l'extraction** (1.9.0 — `scripts/corpus/`,
  hors image) : `capture.mts` enregistre des pages réelles avec le contenu
  de leur flux ; `compare.mts` passe chaque page par deux versions de
  `server/extract.ts` et relève les phrases, fragments, images et copies
  perdus, les doublons nouveaux, l'écart à l'oracle du flux et les médias de
  l'article manquants (`--oracle-strict`, `--media-strict`) ; code 1 bloque le
  commit. Les retraits voulus (parasites vérifiés un par un) vivent dans un
  `accepted.json` à côté du corpus, jamais dans le dépôt. Lancé sur le banc
  par `frt corpus [refresh]` contre la dernière release et le commit
  précédent. Méthode : `scripts/corpus/README.md` ; règle : `docs/TESTING.md`
  › « Corriger sans en casser d'autres ».
- **Version de l'extraction** (1.9.0 — `server/extractVersion.ts` et
  `src/lib/extractVersion.ts`, même valeur vérifiée par
  `server/test/cache.test.ts`). À monter à chaque changement du résultat de
  l'extraction pour une même page. **28** depuis la 1.12.0 (détail de 20 à 28 dans
  `server/extractVersion.ts` ; 20 : paragraphe
  `aria-hidden` montré, ancre `aria-hidden` d'un intertitre, texte réservé
  aux lecteurs d'écran hors de la part des liens, sections remises
  entières) ; 19 depuis la campagne 1.11.5-r3 (les
  vidéos d'un lecteur YouTube `video-id`, les sections qui suivent le corps
  sous un intertitre du corps, l'ancre d'un intertitre, les infobulles
  Twoslash, les adresses protégées par Cloudflare, les éléments d'en-tête
  remis côte à côte) ; 16 à 18 : voir `server/extractVersion.ts` ; 15 avait
  accompagné REG-246 : les photos et
  légendes rangées entre deux blocs de la suite du corps, la légende d'une
  photo remise avec elle (REG-246), le logo du bouton « source préférée »
  de Google retiré (REG-247) ; 14 avait accompagné REG-239 : les médias de
  l'article (questions d'un `<details>`, `<picture>` sans `<img>`, vidéo
  derrière un voile, vidéos et citations d'éléments personnalisés, aperçu
  flou, image dans un lien d'agrandissement — REG-239 à REG-244) ; 13 avait
  accompagné REG-229 : la page vérifie
  Readability (garde de non-perte), l'encadré dans le fil du texte reste
  (REG-232), la vidéo paresseuse prend son adresse (REG-233) ; 12 avait
  accompagné les doublons de mise en page (REG-225, REG-226), 11 la garde du
  témoin et le sommaire de l'article (REG-220 à REG-222), 10 REG-219 : rien n'est
  retiré d'un `<pre>` ni d'un `<code>`, et un contrôle posé dans du code
  devient son texte (un exemple perdu et des identifiants troués sur le blog
  de Node.js) ; 9 avait accompagné la relecture des
  correctifs du quatrième round : document complété comme le ferait le
  navigateur, règles du voile, du bouton « retour en haut » et de
  l'encart payant resserrées, voile de consentement retiré
  après Readability (vu en direct : les extraits v8 de Numerama avaient perdu leurs
  tweets intégrés) — l'instance de développement, qui servait des extraits
  v8, les refait ; 8 avait accompagné le quatrième round, rien
  n'ayant été déployé entre ses correctifs : blocs invisibles pour
  Readability écartés de la réunion du corps réparti (extraits v7
  vides ou doublés), intercalaires du corps réunis avec lui (Clubic
  réduit à son dernier bloc), liste de références remise dans son avis
  (gros avis du CERT-FR), voile de consentement, encart payant et
  bouton « retour en haut » retirés ; 7 avait accompagné la réunion
  « tout ou rien » du corps réparti, cellules de tableau comprises
  (extraits v6 de Clubic réduits à un morceau du milieu) ; 6 avait accompagné
  la réunion du corps réparti en blocs (Ars Technica), les termes de
  taxonomie ignorés et les seuls boutons d'agrandissement déballés (suite du
  troisième round : extraits v5 sans chapeau, avec notice d'auteur ou
  icônes) ; 5
  avait accompagné les images paresseuses et les nouvelles familles de
  blocs étrangers, 4 le gain minimal de la seconde passe (encart
  produit, ligne promotionnelle), 3 le retrait des blocs étrangers. Les extraits gardés avant le seuil à 500 et
  la seconde passe (l'avis tronqué) restaient servis : 24 h par Redis, 30 jours
  dans le navigateur, **sans limite** pour un article épinglé.
  - **Serveur** : la version entre dans la clé Redis (`extractKey`), une
    ancienne entrée n'est plus relue et expire avec `CACHE_TTL`.
  - **Navigateur** : chaque extrait IndexedDB porte `extractVersion` (absent
    = 1, tout ce qui précède la 1.9.0). Un extrait d'une version antérieure
    **n'est plus servi en ligne** (`getExtract` rend `undefined`, la mémoire
    n'en est pas réchauffée, `revalidateIfStale` le réextrait même récent) :
    l'appelant réextrait, et `putExtract` le remplace **en gardant son
    épinglage**. Il n'est pas supprimé entre-temps : **hors ligne il reste
    servi** — un ancien extrait vaut mieux qu'aucun article — mais n'est
    jamais promu en mémoire, d'où il serait resservi une fois en ligne
    (`src/lib/extractCache.test.ts`). Pas de purge : elle aurait vidé d'un
    coup la lecture hors ligne des Favoris et d'À lire plus tard.
  - **Réextraction en échec, en ligne : l'ancien extrait est servi** (second
    round 1.9.0, `getOutdatedExtract`). Toute version autre que la
    courante, quel qu'en soit le numéro. Sans ce repli, un favori épinglé
    dont la page ne s'extrait plus s'ouvrait complet hors ligne mais, en
    ligne, sur l'erreur et le contenu du flux. Le volet le montre sans
    message d'échec (`ReadingPane.extract.test.tsx`) ; la préparation hors
    ligne en lit les images — sauf pour un flux réglé « Article complet :
    Non », qui s'ouvre sur le contenu du flux (relecture du second round) —,
    qui sinon partaient au balayage final
    (`feedStore.prepareOffline.extract.test.ts`), et le réchauffage des
    épinglés le réépingle pour la portée. Il n'est toujours pas promu en
    mémoire : l'ouverture suivante repasse par l'extraction (que la mémoire
    des échecs de la session refuse sans réseau, en automatique), puis par
    le même repli.
  - Conséquence assumée : à la première ouverture après une montée de
    version, chaque article déjà extrait est réextrait (le réchauffage des
    épinglés au démarrage le fait aussi), sous la cadence partagée.
- **Une extraction impossible n'est pas redemandée sans fin** (1.9.0,
  `src/lib/extractFailures.ts`, `extractContent.test.ts` › « mémoire des
  échecs ») : sur une chaîne YouTube, une ouverture coûtait 27 `/api/extract`
  en 422 en 25 s, chacun suivi d'un repli `/api/proxy` — ~10 Mo. Trois
  mesures, toutes dans `extractFullContent`, donc valables pour les six
  consommateurs :
  - **une URL YouTube n'est jamais envoyée** (`isExtractableUrl`) :
    `NotExtractableError` sans réseau, même demandée par le lecteur. Le volet
    ne lance pas d'extraction automatique sur une vidéo, ne l'attend pas (pas
    de squelette) et n'affiche aucun échec. ⚠️ La décision passe par
    `articleVideoRef` (`src/lib/youtube.ts`), qui tient à l'**hôte**
    (`youtube.com` et ses sous-domaines, `youtube-nocookie.com`, `youtu.be`)
    puis lit l'identifiant sur l'adresse analysée (chemin de `youtu.be`,
    paramètre `v` de `/watch`, `/embed/`, `/shorts/`, `/v/`, `/live/`) :
    `extractYouTubeId` trouve une adresse YouTube n'importe où dans la chaîne,
    et une redirection `…?to=https://www.youtube.com/watch?v=…` ou un chemin
    contenant `youtu.be/…` passaient pour des vidéos, refusées même au
    réessai (1.9.0). Une page YouTube sans vidéo (chaîne, redirection
    `youtube.com/redirect?q=…`) et une adresse illisible restent
    extractibles. La même fonction décide la façade de tête, le retrait des
    vignettes et le badge vidéo de la carte (voir « Vidéos YouTube
    intégrées ») ;
  - **un échec qui tient à la PAGE est retenu pour la session** (pas une page,
    trop grosse, trop complexe — le 422 `tooComplex` du serveur, ou le refus du repli lui-même —, rien de lisible (le 422 `Not extractable` du serveur, ou le repli), refus **4xx** du site ou du repli hors 408
    et 429 — `isPageRefusal`) : les extractions automatiques et les files de
    fond ne la redemandent plus (`worthAutoExtracting`). Une cadence dépassée,
    un délai (dont celui de l'analyse du serveur, `timedOut`), une file
    d'analyse pleine (503 `busy`), une panne réseau ou un **5xx**, du site comme du proxy, ne sont
    PAS retenus : ils ne disent rien de la page (un 503 passager excluait
    sinon la page de l'automatique jusqu'au rechargement — relecture 1.9.0).
    Ni un **401/403 de `/api/proxy`** : il peut venir de FriRSS lui-même
    (session expirée, cible refusée par la garde), pas de la page ; un refus
    du site arrive, lui, par le 502 de `/api/extract` qui porte son statut. Mémoire en mémoire seulement, bornée à 500 pages
    (`EXTRACT_FAILURES_MAX`) ; un rechargement redonne sa chance à tout ;
  - **la demande du lecteur insiste** (`{ retry: true }` : bouton « Article
    complet », palette, « Réessayer ») et un succès efface l'échec retenu ;
  - **deux demandes simultanées de la même page partagent une requête**
    (réchauffage de la vue, préchargement, ouverture partaient chacun la leur).
- **L'échec d'une extraction AUTOMATIQUE se dit discrètement** (1.9.0, idée
  de campagne, `ReadingPane.extract.test.tsx`) : plus de bandeau rouge en tête de
  l'article, mais une ligne sous l'article, à la couleur des métadonnées —
  « Article complet indisponible : voici le contenu du flux. » — suivie de
  « Réessayer » (`readingPane.extractUnavailable`, `readingPane.retry`).
  « Réessayer » disparaît avec son clic : **le focus passe au volet** (le
  conteneur défilant, `tabIndex={-1}`, plus `<body>`), et **l'échec de la
  nouvelle tentative revient à la même place** (`inlineRetryFor`), annoncé
  (`role="alert"`, texte `readingPane.extractError`) et toujours suivi de
  « Réessayer » — il partait en bandeau rouge tout en haut, loin du clic
  (relecture 1.9.0). **La ligne revenue est ramenée à l'écran** (second
  round) : démontée pendant la tentative, elle reprenait la place que
  la hauteur du contenu lui donnait — au téléphone, souvent dans les 52 px
  couverts par la barre du bas, et seul un lecteur d'écran annonçait l'échec.
  Le volet défile au plus juste (`revealScrollTop`) pour que son bas tombe au
  ras du haut de `.reading-bottombar` (du bas du volet sans barre). Sous
  l'article et pas au-dessus : rien ne saute pendant la lecture, sur aucun
  format. Une extraction demandée par le lecteur garde le bandeau rouge
  (`readingPane.extractError`) : il l'a demandée, l'échec doit se voir. Le
  bandeau est **annoncé** (`role="alert"`, icône `aria-hidden`) et finit par
  « Réessayer » (1.9.0 : sans rôle, rien n'était dit au lecteur
  d'écran, et il fallait retrouver « Article complet » dans la barre).
  Même geste que la ligne discrète : le focus passe au volet, et l'échec de
  la nouvelle tentative revient dans le bandeau, annoncé de nouveau.
  **Demandée au milieu du texte**, le bandeau tombe hors de l'écran : un
  message en bas (`pushToast`, même texte) dit alors l'échec, et lui seul est
  annoncé — le bandeau n'est une alerte que s'il se voit (`extractBoxSeen`).
  La ligne lue reste en place quand le bandeau apparaît ou part au-dessus
  (`keepReadLine`) ; elle descendait de 62 à 82 px. Le message s'en va avec
  une nouvelle tentative ou un autre article. L'extraction automatique n'en a
  pas.
- **L'avis « Article complet »** (bandeau accent au-dessus du corps, desktop
  seulement) ne suit qu'une extraction **demandée** : il se tait quand le
  réglage effectif (`effectiveAutoExtract`, global compris) extrait de
  lui-même, et quand l'extrait n'est pas montré (moins de la moitié du flux).
  ⚠️ Jusqu'en 1.8.0, le volet relisait le drapeau du flux directement — un
  oubli de la migration 1.6.0 : avec le seul réglage global, l'avis suivait
  chaque extraction automatique, et un flux sans contenu n'avait pas de
  squelette en attendant l'extrait (`ReadingPane.extract.test.tsx`). Le
  squelette, lui, tombe dès que l'extraction automatique a échoué.
- **Ce que coûte un repli** : sur un 502 sans `upstreamStatus` ni `crashed`, ou un 504
  sans `timedOut`, le site d'origine est sollicité **deux fois** — une fois
  par le serveur, une fois par le navigateur — et deux jetons quittent le seau
  de cadence partagé. (Sur le 503 `Target host unresolved`, le serveur n'a
  joint personne : le repli est la seule requête.) Un 422 et un 503 `busy`,
  qui coûtaient eux aussi deux récupérations de la page, ne se replient plus
  depuis la vérification 1.9.0. Le « une requête au
  lieu de dix » du README décrit le chemin nominal ; le repli, lui, double le
  trafic vers l'origine pour cet article-là.
- **Piège — le HTML rendu par la route est BRUT.** Le serveur n'assainit rien
  (voir *Extraction d'articles*, côté backend), donc le client applique
  `sanitizeExtracted()` à la réception, avant de rendre la valeur et **avant
  qu'elle n'atteigne IndexedDB** (`putExtract`). Retirer cet appel publie une
  XSS stockée, atteignable depuis n'importe quel flux dont la page d'origine
  porte un `onclick` ou un `onerror`. Un test de
  `src/utils/extractContent.test.ts` échoue si l'étape saute.
- **Extraction de fond** : sur un flux à extraction automatique, la page
  entière est extraite en arrière-plan pour que l'article soit prêt avant
  qu'on l'ouvre. Séquentielle, précédée d'un délai d'installation de deux
  secondes pour ne pas concurrencer le premier rendu, et elle saute ce qui est
  déjà en cache. L'ordonnancement vit dans `src/lib/warmSchedule.ts`.
- **Piège** : seul un changement de VUE (`viewIdentity` : flux, filtre,
  recherche) annule le travail en cours. Un nouvel appel pour la même vue —
  c'est ce que fait le rattrapage de pagination, à chaque retrait de ligne —
  ÉTEND la file du run en cours. Le jeton d'annulation était auparavant
  incrémenté par chaque appel : le run repartait de zéro et repayait ses deux
  secondes sans arrêt, si bien qu'il ne prenait jamais d'avance et que
  l'article suivant arrivait en deux temps, texte puis image.
- **Préchargement en avant (volet de lecture)** : une seconde après l'ouverture
  d'un article, FriRSS prépare la suite de la liste. Deux travaux distincts,
  dans le même effet de `ReadingPane.tsx`, annulables par le même drapeau
  `cancelled` et sans reprise sur échec — le délai d'une seconde fait que
  balayer vite n'envoie rien du tout :
  - **le TEXTE des dix articles suivants** (N+1 … N+10, 1.4.10 — la fenêtre
    était de cinq), sur les seuls flux à extraction automatique,
    **séquentiellement** : une extraction à la fois — `/api/extract`, ou
    `/api/proxy` quand elle se replie, et les deux puisent dans le **même**
    seau de cadence. Ne pas élargir davantage ni paralléliser (voir le piège
    ci-dessous) ;
  - **l'image d'en-tête des dix articles suivants** (1.4.10), deux chargements
    en vol au plus. Le plan et le runner vivent dans `src/lib/heroWarm.ts` ; le
    composant ne fait que le câblage DOM.
- **Pourquoi le réchauffage d'images ne repasse pas par le proxy** : rien ne
  réécrit le `src` des images d'article. Quand un article s'affiche, le
  navigateur va chercher ses images **directement à leur origine** (la CSP
  autorise `img-src … https: http:`) et le service worker les met en cache. Le
  réchauffage fait donc littéralement ce que fera le rendu : `src` affecté sur
  une `new Image()` détachée. Même `destination === 'image'`, même route
  Workbox, **zéro octet par le backend**. C'est ce qui permet une fenêtre de
  dix là où la version proxifiée devait se rationner. Une image déjà présente
  dans `frirss-images` ou `frirss-offline-images` (`caches.match`) est
  sautée : relire un flux ne coûte rien.
- **Bénéfice second** : l'événement `load` donne `naturalWidth`/`naturalHeight`
  gratuitement. `src/lib/imageAspect.ts` les retient (carte bornée à 300
  entrées, éviction de la plus ancienne) et `reserveImgAspect()` s'en sert pour
  réserver la place des images dont le flux **n'annonce pas** les dimensions —
  le cas le plus fréquent, et celui où le texte sautait quand l'image se
  posait. Les attributs `width`/`height` de la balise restent prioritaires, et
  sans mesure utilisable la balise ressort **intacte** : rien n'est deviné.
  Cette réservation profite aussi au fantôme de balayage, qui construit son
  HTML avec la même fonction — l'article N+1 est justement le premier réchauffé.
- **Piège, payé cher** : le cycle 1.4.10 avait d'abord élargi la fenêtre de
  **texte** à dix articles et y avait ajouté le téléchargement des images du
  corps **par le proxy backend** (`cacheImages`). Effet mesuré sur iPhone : à la
  moindre pause dans le balayage, dix extractions plus quatre requêtes d'image
  chacune partaient d'un coup, saturaient le proxy (plafonné par utilisateur et
  par minute, `FRIRSS_PROXY_RATE_LIMIT`, pendant que l'extraction de fond y
  puise déjà), et le balayage suivant attendait derrière la file — 2 à 7 s au
  lieu de ~0,9 s par article. Cette version-là a été retirée. **Ne jamais
  réintroduire de récupération d'image proxifiée dans le volet de lecture** :
  les images ne passent que par le chargement direct décrit ci-dessus. Ce qui
  avait saturé le proxy n'était pas la largeur de la fenêtre de texte (revenue
  à dix, mais séquentielle : une requête par article) — c'étaient les quatre
  requêtes d'image par article qui s'y ajoutaient.
- **Assainissement à part** : `sanitizeExtracted()` est **plus permissif** que
  `sanitizeHtml()` sur un point, et doit l'être — il garde les `<iframe>`, sans
  quoi une vidéo intégrée à un article extrait disparaîtrait avant
  qu'`injectVideoFacades` puisse la voir. La permission est refermée aussitôt
  par `dropNonVideoIframes()` sur les seules vidéos que la façade sait lire.
- **Piège** : le résultat est **archivé tel quel** dans IndexedDB
  (`putExtract`). Ce qui est stocké doit donc correspondre à ce qu'une vue
  affiche : jusqu'à la 1.4.4 le stockage était plus large, et son innocuité ne
  tenait qu'au fait que `ReadingPane` repasse tout par `sanitizeHtml`. Une
  sûreté qui dépend de la vigilance de chaque futur consommateur n'en est pas
  une.

### Vidéos YouTube intégrées
Vignette cliquable (façade) au lieu d'un `<iframe>` chargé d'emblée.

- **Où** : `src/lib/youtube.ts`, `src/lib/articleThumbnail.ts`
- **Spec** : `docs/superpowers/specs/2026-08-19-youtube-facade-design.md`
- **Piège** : la façade doit être posée **avant** l'assainissement — après, il n'y
  a plus d'iframe à remplacer. `src/lib/youtubeFacade.sanitize.test.ts` épingle
  cet invariant.
- **Piège — la façade de tête n'est PAS assainie** (`headFacadeHtml`,
  `ReadingPane.tsx`) : elle est construite depuis l'adresse de l'article, une
  donnée du flux, et injectée telle quelle. Elle n'est sûre que parce
  qu'`articleVideoRef` n'en garde qu'un identifiant d'exactement 11
  caractères `[A-Za-z0-9_-]` et un nombre de secondes. Élargir l'un ou
  l'autre ouvre une injection : `youtube.test.ts` › « ce qui rend la façade
  de tête sûre sans assainissement » le vérifie sur des adresses hostiles
  (1.9.0, troisième round).
- **L'adresse d'un article est une vidéo seulement sur un hôte YouTube**
  (`articleVideoRef`, 1.9.0) : façade de tête du volet, retrait des
  vignettes (`buildArticleBody`), badge ▶ de la carte (`ArticleCard`) et
  refus de l'extraction (`isExtractableUrl`) passent tous par elle. Ils
  appelaient `extractYouTubeId`, qui trouve une adresse YouTube n'importe où
  dans la chaîne : un billet `…/why-youtu.be/abcdefghijk-links-break` ou une
  redirection `…?to=https://www.youtube.com/watch?v=…` recevaient une façade
  sur un faux identifiant et un badge vidéo. `extractYouTubeId` reste
  souple pour les iframes et les liens d'un corps.
- **Une seule passe, dans l'ordre du document** (`injectVideoFacades`, 1.9.0) :
  iframes et liens sont reconnus par la même expression. Jusqu'en 1.8.0, une
  passe sur les iframes précédait une passe sur les liens, et la seconde
  retraitait le lien « Ouvrir sur YouTube » que la première venait de poser
  dans sa façade : une vidéo intégrée en iframe s'affichait en **deux lecteurs
  imbriqués**.
- **Ce qui devient une façade** (1.9.0) : toute iframe YouTube, et un
  lien vers YouTube **seul dans son bloc** dont le texte est vide, une image
  ou l'adresse elle-même — l'hôte du lien décide (`isYouTubeHost`), pas une
  adresse YouTube cachée dans une redirection. « Seul » se lit sur ses deux
  voisins immédiats (`linkStandsForVideo`) : de chaque côté, une balise de
  bloc ouvrante ou fermante (paragraphe, `div`, liste, `figure` et
  `figcaption`, `section`, `article`, `header`, `footer`, `aside`, `main`,
  tableau et cellules, titres, `blockquote`), un `<br>` ou un `<hr>`, ou le
  bord du document. Les enveloppes en ligne (`span`, `strong`, `em`, `b`, `i`,
  `u`, `small`) sont transparentes : retirées avant de chercher la borne, un
  lien enveloppé au milieu d'une phrase reste un lien. La première version
  n'acceptait qu'une ouvrante avant, une fermante après et une poignée de
  blocs : une vraie vidéo, vignette liée, perdait sa façade entre `</p>` et
  `<p>`, après `</figure>`, devant une `<figcaption>`, dans une `<section>`,
  une cellule ou un `<span>`, ou devant un `<hr>` (1.9.0). **Tout
  autre lien reste un lien, avec ses mots.** Jusqu'en 1.8.0, chaque lien vers YouTube devenait une façade :
  « — Nilay Patel, The Vergecast » se lisait « — Ouvrir sur YouTube, The
  Vergecast », en article complet comme en contenu RSS, et deux liens voisins
  vers la même vidéo donnaient deux façades identiques. **Une vidéo, une
  façade** : une seconde iframe de la même vidéo disparaît, un second lien
  reste un lien. Les ids rendus (`videoIds`) ne comptent que les façades : un
  simple lien vers la vidéo d'un article de flux YouTube n'empêche pas la
  façade de tête.
- **Article d'un flux YouTube : une seule vignette** (`dropVideoThumbnails`,
  appelé par `buildArticleBody` avec l'adresse de l'article, 1.9.0). FreshRSS
  met la vignette de la vidéo dans le contenu (`img.enclosure-thumbnail`,
  `i*.ytimg.com/vi/<id>/…`) et le volet pose en tête la façade de la même
  vidéo : l'image apparaissait deux fois. Quand les façades sont actives, les
  vignettes de CETTE vidéo sont retirées du corps avant l'injection des
  façades (dont la propre vignette porte la même URL) ; celles d'une autre
  vidéo restent, et rien n'est retiré façades éteintes — la vignette est alors
  la seule trace de la vidéo.
- **Piège — spécificité CSS** : la vignette vit dans `.article-content`, et
  `.article-content img` pèse 0,1,1 (une classe + un type) contre 0,1,0 pour
  une classe seule. Elle héritait donc de `width:auto; height:auto;
  margin:1em 0` et s'affichait à sa taille **naturelle** — 480×360 pour
  `hqdefault.jpg` — dans une boîte 16:9 plus large qu'elle, découvrant le fond
  `--list-hover` : un rectangle vert sur la droite. Visible uniquement quand la
  colonne de lecture dépasse 480 px, donc sur bureau et jamais sur mobile, ce
  qui explique qu'il ait survécu longtemps. Corrigé par un sélecteur descendant
  (`.yt-facade .yt-facade__thumb`), qui repasse à 0,2,0. **Toute règle posée
  sur `.article-content <balise>` gagnera de la même façon contre le balisage
  que FriRSS injecte lui-même** : y penser avant d'en ajouter une.
- **Piège** : `reserveImgAspect()` ne pose rien sur la vignette. Le
  réchauffage en avant mesure l'image d'en-tête d'un article de flux YouTube,
  qui porte **exactement** l'URL `hqdefault.jpg` que la façade réutilise — la
  mesure existe donc, et un `aspect-ratio` 4:3 se serait posé sur une boîte
  16:9. Sans effet visible (la CSS fixe les deux dimensions), mais un mécanisme
  prévu pour les images d'un flux n'a rien à faire sur notre propre balisage.

### Enregistrer sur Instapaper
Bouton « Enregistrer sur Instapaper » dans le volet de lecture (barre desktop,
juste après « Partager », et feuille « … » au doigt), plus sa commande de
palette. Il n'existe que pour un compte qui a branché son **jeton personnel**
dans Préférences → Compte → Instapaper (discussion #36, cycle 1.11.1). Raccourci
`i` (voir « Raccourcis clavier »).

- **Où** : `server/instapaper.ts` (appels, stockage), `server/routes/instapaper.ts`,
  `src/stores/instapaperStore.ts`, `src/components/Preferences/InstapaperSection.tsx`,
  `src/lib/instapaperErrors.ts`, bouton dans `ReadingPane.tsx`
  (`saveArticleToInstapaper`), registre `toolbarItems.ts` (`instapaper`).
- **Routes** : `GET /api/instapaper` (état : `connected`, `username`, jamais le
  jeton), `PUT /api/instapaper` (`{ token }`, vérifié par `GET /me` chez
  Instapaper AVANT d'être gardé), `DELETE /api/instapaper` (oublie le jeton),
  `POST /api/instapaper/save` (`{ url, title }`, `http(s)` seulement, ≤ 2 048
  caractères ; titre ≤ 500). Même seau que le proxy (`FRIRSS_PROXY_RATE_LIMIT`), sur les deux
  routes qui joignent Instapaper seulement (`PUT`, `POST /save`) : lire l'état et
  « Déconnecter » restent possibles seau épuisé (relecture 1.11.1). Jeton en ASCII
  imprimable seulement (`invalid_token` sinon, affiché comme un jeton refusé) :
  un retour à la ligne collé faisait échouer l'en-tête avant l'envoi, lu
  « Instapaper ne répond pas ». Un envoi en cours grise le bouton et la ligne du
  menu sur **tous** les articles (un seul envoi à la fois). La touche `i` n'est
  prise qu'en ligne, sur un article à adresse web.
- **Marqueurs de suivi retirés** (`stripTracking`, `server/instapaper.ts`) : avant l'envoi,
  l'adresse perd ses `utm_*` et une courte liste d'identifiants de clic (`fbclid`,
  `gclid`, `msclkid`, `mc_cid`…), pour que le site d'origine n'apprenne pas que
  le lecteur vient d'un flux. Le reste de l'adresse est gardé tel quel (pas de
  réencodage) ; `ref`, `id`, `p` ne sont jamais touchés, sans quoi le lien
  enregistré pourrait ne plus mener à l'article.
- **Tout passe par le serveur** : le navigateur ne parle qu'à FriRSS, la CSP
  (`connect-src 'self'`) l'interdirait de toute façon. Instapaper reçoit
  l'adresse et le titre de l'article, et l'IP du serveur ; rien d'autre. Le
  site d'Instapaper charge Google Tag Manager et Sentry : aucun lien ni script
  de leur site dans FriRSS, en dehors du lien de la page de création
  d'application dans les Préférences (onglet séparé, geste de l'utilisateur).
- **Hôte figé** (`INSTAPAPER_API`, `https://www.instapaper.com/api/2`), et
  `redirect: 'error'` : une 3xx n'emmène pas l'en-tête `Authorization` ailleurs.
  Délai de 10 s.
- **Le jeton, jamais le mot de passe** : les conditions de l'API interdisent de
  stocker le mot de passe (la Simple API v1 est donc exclue), et un jeton se
  révoque sur instapaper.com. L'utilisateur crée une application « Owner Only »
  sur son propre compte (un titre suffit) puis « Generate access token » :
  aucun identifiant d'application FriRSS n'est publié dans le dépôt (Instapaper
  coupe les clés publiées). La connexion OAuth 2 « en un bouton » est
  impossible en auto-hébergé (adresse de retour publique fixe et revue humaine).
- **Stockage** : table `instapaper_accounts` (`user_id`, `token` chiffré comme
  `servers.freshrss_token`, `username` pour l'affichage), à part des
  préférences parce que `GET /api/preferences` renvoie tout au navigateur.
  Supprimée avec le compte (`ON DELETE CASCADE`), emportée par la sauvegarde
  (table optionnelle, comme `ai_user_keys`).
- **Erreurs** : `token_invalid` (422), `rate_limited` (429), `rejected` (422,
  Instapaper refuse l'article, site exclu par exemple), `forbidden` (403,
  application suspendue), `unreachable` (502), `not_connected` (409),
  `invalid_url` (400). **Jamais 401** : l'intercepteur du client lirait un 401
  comme une session FriRSS morte. Le bandeau d'erreur propose « Préférences »
  quand le remède est d'y reconnecter le jeton.
- **Piège — un clic, un article** : les conditions de l'API interdisent tout
  ajout automatique (depuis un flux, une règle). Ne pas brancher ce bouton sur
  un automatisme ni ajouter de route par lot.
- **Piège — pas le logo d'Instapaper** : leurs conditions interdisent de
  laisser croire à un partenariat. Icône générique (boîte de réception).
- **Textes** : famille `instapaper` dans les dix locales, libellé de barre
  `preferences.toolbars.items.instapaper`.
- **Tests** : `server/test/instapaper.test.ts` (routes, chiffrement, jeton jamais
  rendu, cascade), `server/backup.test.ts` (aller-retour du jeton).

---

## Abonnements

Ajout d'un flux par URL avec choix de la catégorie, renommage, suppression.

### Catégories (Préférences → Flux)
Renommer, supprimer, et déplacer un flux d'une catégorie à l'autre.

- **Où** : `src/lib/feedCategories.ts` (regroupement et validation, testés),
  `src/components/Preferences/CategoryList.tsx`, `feedStore`
  (`renameCategory`, `deleteCategory`, `moveFeedToCategory`)
- **Une catégorie n'est pas un objet stocké** : la liste des abonnements ne
  l'expose que **portée par ses flux** (`subscription.categories`). La liste
  de gestion est donc déduite des flux, et **une catégorie vide n'y figure
  pas**. En créer une se fait en y déplaçant son premier flux, ce que le
  sélecteur propose sous « nouvelle catégorie ». Même limite du modèle Google
  Reader que pour les catégories d'articles sauvegardés. FreshRSS garde
  pourtant des catégories vides (sa catégorie par défaut, souvent « Sans
  catégorie ») : `tag/list` les annonce avec le type `folder`, et
  `loadLabels` les retient dans `folderIds` — elles ne sont jamais proposées
  comme étiquettes, et leur nom reste pris (1.9.0). Le volet ne les montre pas
  non plus en pastille ni dans le compte « Étiquettes (n) » : un article lu
  avant que sa catégorie perde son dernier flux la porte encore (1.11.0,
  `userLabelsOf`).
- **Un seul espace de noms pour étiquettes et catégories** (1.9.0,
  `src/lib/labelNames.ts`) : pour l'API, les deux s'écrivent
  `user/-/label/<nom>`, et FreshRSS répond « OK » sans rien faire quand le nom
  est pris (`rename-tag` cherche même une **catégorie** de ce nom en premier :
  renommer une étiquette homonyme renommait la catégorie). Renommer une
  catégorie vers le nom d'une autre catégorie (vide comprise) ou d'une
  étiquette est donc refusé **avant l'envoi**, motif sous le champ
  (`NameRefusal`, `preferences.labels.nameIsCategory` / `nameIsLabel`),
  bouton grisé et Entrée sans effet ; « Catégorie renommée » s'affichait sans
  que rien ne change. Une « nouvelle catégorie » au nom d'une catégorie
  existante, autrement capitalisée ou vide, n'est pas un refus : le flux y va,
  sous son nom exact ; au nom d'une étiquette, elle est refusée (le store la
  refuse aussi, `moveFeedToCategory`). La comparaison ignore la casse et les
  espaces autour.
- **Le résultat est vérifié** : après `rename-tag`, les abonnements relus
  doivent porter le nouveau nom et plus l'ancien, sinon c'est un échec. Une
  relecture impossible (liste inchangée) laisse foi à la réponse.
- **La vue affichée suit** (1.9.0) : renommer la catégorie ouverte fait passer
  la vue sous son nouveau nom et la recharge (filtre et article ouvert
  gardés) ; la supprimer ramène à l'accueil, au même filtre. La vue restait
  sur l'ancien identifiant : une liste vide. Même règle pour les étiquettes.
- **Le focus revient au bouton « Supprimer »** : les boutons de la ligne
  restent pendant la boîte de confirmation, donc Échap ou Annuler rend le
  focus à celui qui l'a ouverte (il tombait sur `<body>`).
- **Le focus suit la ligne après « Renommer » et « Déplacer vers… »**
  (1.12.0) : renommer change l'identifiant de la catégorie, et un flux
  déplacé part dans une catégorie repliée ; leurs boutons disparaissaient
  sous le focus, qui tombait sur `<body>` (Tab repartait de « Thème »).
  Renommée, le focus va au bouton Renommer de la catégorie sous son nouveau
  nom ; refusée, au champ resté ouvert ; Annuler ou Échap, au bouton
  Renommer. Un flux déplacé laisse le focus à l'en-tête de sa catégorie de
  départ, sinon (catégorie vidée, donc disparue) à celui de la catégorie
  d'arrivée ; refusé, à son propre sélecteur. ⚠️ **Jamais au sélecteur d'un
  flux voisin** : sous Windows et Linux, ↑/↓ sur un sélecteur fermé change la
  valeur aussitôt, et les flux partaient l'un après l'autre, une écriture
  FreshRSS par touche (relecture 1.12.0). Une catégorie supprimée laisse le
  focus à l'en-tête de la suivante, de la précédente, sinon de « Sans
  catégorie », où ses flux sont passés ; refusée, la boîte le rend à
  « Supprimer ». Seulement si le focus est perdu (`src/lib/focusWhenLost.ts`).
  Test : `CategoryList.focus.test.tsx`.
- **Abandonner une saisie** (1.12.1) : « Nouvelle catégorie » a un bouton
  Annuler, comme Renommer (seul Échap en sortait, rien au doigt) ; le focus
  revient au sélecteur du flux. Rouvrir l'un ou l'autre repart d'un champ
  propre, sans le nom abandonné. Deux Entrée rapides n'envoient qu'une demande.
  À 320 px, les deux boutons passent sous le champ : mesuré contre la feuille
  construite, dans les dix langues, rien ne déborde.
- **Supprimer une catégorie ne supprime aucun flux** : ils se retrouvent sans
  catégorie. La confirmation le dit **avant**, avec le nombre de flux
  concernés — c'est la question que pose toute suppression de catégorie, et y
  répondre après coup est trop tard.
- **Les trois actions rechargent les abonnements** au lieu de rapiécer l'état
  local : le serveur est seul à savoir ce qui reste après un renommage ou une
  suppression. `moveFeedToCategory` n'envoie que `a=` (ajouter à la catégorie),
  ce qui vaut déplacement parce que FreshRSS n'accorde qu'une catégorie par
  flux — mais on recharge derrière plutôt que de le supposer.
  **La liste ouverte, elle, attend la lecture suivante** : sortir un flux de la
  catégorie affichée y laisse ses articles jusqu'au retour sur l'onglet ou au
  prochain chargement, comme en ranger un dedans n'annonce que ses arrivées
  (bandeau). La recharger ferait perdre la position de lecture.
- **Pas de « retirer d'une catégorie »** : cela demanderait le paramètre `r=`,
  que `editFeed` n'envoie pas. Un flux sans catégorie apparaît dans le groupe
  « Sans catégorie », qui n'est ni renommable ni supprimable.
- **La barre oblique est refusée** dans un nom : l'identifiant est
  `user/-/label/<nom>`, et une barre à l'intérieur se lirait comme une
  imbrication. Le refus est dit sous le champ (`categories.noSlash`, 1.9.0) :
  le bouton se grisait sans explication.
- **Piège** : les actions de ligne (renommer / supprimer) sont révélées au
  survol par `group-hover`. **La classe `group` doit être sur la ligne**, sans
  quoi elles n'ont aucun parent à survoler et restent invisibles pour toujours.
  Écrit une première fois sans elle.

- **Où** : `src/components/Sidebar/AddFeedDialog.tsx`, `feedStore` (`addFeed`, `renameFeed`, `removeFeed`)
- **Une erreur d'« Ajouter un flux » parle de l'adresse essayée** (1.11.2,
  campagne m5) : taper une autre adresse l'efface ; changer le titre ou la
  catégorie la laisse. Elle restait affichée sous le motif suivant (doublon,
  adresse invalide). `AddFeedDialog.checks.test.tsx`.
- **Renommer un flux renomme aussi sa source sur les cartes** (troisième
  round 1.9.0, `feedStore.renameFeed.test.ts`) : la barre latérale et le titre
  de la vue suivaient, mais les cartes déjà chargées, l'article ouvert et les
  résultats de recherche affichés gardaient l'ancien nom jusqu'au
  rechargement. Suivent aussi les vues en mémoire de la portée (le retour sur
  une vue les peint avant sa relecture) et les listes gardées hors ligne du
  flux et de l'accueil (`feedListKeys`, les mêmes qu'un geste atteint). Les
  listes hors ligne de catégorie et le corpus d'une recherche déjà balayée ne
  suivent pas : la relecture suivante les remet à jour. La portée est relevée
  **avant** l'appel : réglé après une bascule de serveur, le renommage ne
  touche rien de l'affichage du nouveau serveur, où `feed/12` désigne un autre
  flux — il renommait celui-là dans la barre latérale.
- **Après « Se désabonner », le focus passe au flux voisin** (1.12.0) : la
  ligne partait avec son bouton, et le focus tombait sur la page. Il va au
  flux suivant de la même catégorie, au précédent, sinon à la catégorie (ou,
  vidée, à sa voisine) ; voisins relevés avant l'appel. Refusé, le menu le
  rend à la ligne (`Sidebar.focusFollow.test.tsx`).
- **Se désabonner retire le flux de partout** (1.8.0, `feedStore.scope.test.ts`) :
  ses articles de la liste affichée, son compteur, le cache mémoire et
  l'instantané de la barre latérale gardé pour le hors ligne ; s'il était
  ouvert, la vue d'accueil se recharge. Ses articles restaient affichés sous
  « Tous les flux », avec son compte. Les **listes hors ligne de la portée**
  aussi (`listsWithoutSource('7@1|', 'feed/12')` : les listes du flux sont
  supprimées, ses articles retirés des autres — `withoutSource`) : un accueil
  rechargé hors ligne réaffichait ses articles. Portée et clé de l'instantané
  sont relevées **avant** l'appel : après une bascule de serveur pendant
  l'attente, `feed/12` désigne un autre flux, que le reste retirait de la
  barre latérale du nouveau serveur ; l'état affiché (celui du nouveau
  serveur) n'est alors pas touché, mais l'instantané et les listes hors ligne
  de l'**ancien** sont nettoyés, sous la portée et la clé relevées avant
  l'appel — de retour hors ligne sur lui, l'accueil réaffichait le flux. Le
  nettoyage des listes ne parcourt que les clés de la portée
  (`IDBKeyRange.bound(prefix, prefix + '\uffff')`) : il parcourait toute la
  table, toutes portées confondues, dans une transaction en écriture qui
  retenait les lectures hors ligne (`offlineStore.range.test.ts`).
  **Les nombres affichés sont relus tout de suite** (1.12.0,
  `feedStore.removeFeedCounts.test.ts`) : non-lus d'étiquette, non-lus et
  totaux de Favoris et d'« À lire plus tard » comptaient encore les articles
  du flux jusqu'au relevé suivant. Un relevé part après le désabonnement,
  seulement si l'un de ces nombres est affiché ; en échec, les derniers restent.
  **La suite de la liste affichée est recalée** (`continuationAfterRemoval`,
  `src/lib/removedFeedContinuation.ts`) : elle désigne le dernier article
  envoyé, et jusqu'à la 1.31.0 FreshRSS jette toujours le premier article de la
  page suivante (corrigé en 1.31.1 : seulement si c'est bien la borne).
  Si cet article était au flux retiré, « Charger la suite » sautait le premier
  non-lu jamais montré (corrigé en 1.12.0, campagne r2, anomalie 16). La
  borne passe au dernier article resté encore dans la vue (non lu sous Non
  lus) ; sans lui, la vue se relit depuis le début. ⚠️ **Limite connue** : les
  suites composées (tri par publication, vue des étiquettes) ne sont pas
  réécrites. Leur borne est un article gardé en réserve, jamais affiché (tri
  par publication), ou la suite propre à chaque étiquette : si elle
  appartenait au flux retiré, « Charger la suite » peut encore sauter un
  non-lu après un désabonnement fait depuis une vue qui contenait le flux.
  L'article revient au rechargement de la vue.
- **Pas de fermeture au clic sur le fond**, ni pour « Ajouter un flux » ni
  pour « Ajouter un serveur » (`AddServerDialog`, qui la permettait jusqu'en
  1.8.0 et perdait l'adresse, l'identifiant et le mot de passe saisis) :
  Annuler ou Échap ferment. Test : `AddServerDialog.test.tsx`.
- **Annuler « Ajouter un serveur » pendant la connexion** (1.12.1), par
  Annuler, Échap ou en fermant les Préférences : aucun serveur n'est créé.
  Si sa création était déjà partie, il apparaît dans la liste, sans que FriRSS
  bascule dessus. Avant, il était créé et ouvert malgré l'annulation. Test :
  `ServerList.cancelAdd.test.tsx`.
- **« Ajouter un serveur » s'affiche sous `<body>`** (portail), comme les autres
  boîtes. Rendue dans le corps des Préférences (`isolate`), elle passait sous le
  menu des sections, sur ordinateur et tablette couchée : un clic dans la moitié
  droite du mot de passe ouvrait « IA », et la fenêtre disparaissait. Le Retour
  d'Android la ferme aussi, sans fermer les Préférences. Test :
  `AddServerDialog.test.tsx`.
- **Clic extérieur des menus = `pointerdown`**, partout (menu des étiquettes
  du volet de lecture, gestion des serveurs, couleurs d'étiquettes depuis la
  1.8.0) : iOS n'émet pas `mousedown` pour un tap hors d'un élément
  cliquable, et ces trois menus restaient ouverts sur iPad.
- **Rendue par portail sous `<body>`** (1.8.0) : ouverte depuis la barre
  latérale, donc dans le tiroir mobile (`fixed` + `transform` +
  `overflow: hidden`), elle s'y ancrait et y était rognée. Test :
  `AddFeedDialog.portal.test.tsx`.
- **Focus** (1.8.0) : le champ URL le prend à l'ouverture (`autoFocus`), et
  il revient au déclencheur à la fermeture — relevé au premier rendu, car
  dans un effet `autoFocus` l'a déjà déplacé. Boîte modale, elle laissait le
  focus derrière elle, sur « Ajouter un flux ».
- **Nom d'une nouvelle catégorie : les règles de Préférences** (1.9.0,
  `src/lib/addFeedCheck.ts` › `newCategoryChoice`) : « / » et le nom d'une
  étiquette (casse comprise) sont refusés, motif sous le champ
  (`NameRefusal`, `aria-invalid`, `aria-describedby`) et « Ajouter » grisé ;
  le nom d'une catégorie existante à la casse près — vide comprise — n'est
  pas un refus, le flux y va sous son nom exact. La boîte n'en appliquait
  aucune : « / » passait, une étiquette finissait en « Erreur lors de l'ajout
  du flux », « tech » créait une catégorie à côté de « Tech ». Avec « Tech »
  et « tech » côte à côte, le nom tapé exactement l'emporte. `addFeed` fait
  le même contrôle avant tout envoi (il renvoie `false` sans appel), **pour
  une catégorie nouvelle seulement** : une catégorie existante choisie dans
  la liste (son id est dans `categoryIds`/`folderIds`) part telle quelle —
  la première version appliquait les règles à toutes, et « Actu/Suisse »,
  créée dans FreshRSS, ne recevait plus aucun flux (erreur générique), « tech »
  choisie dans la liste partait dans « Tech » (relecture du troisième round). Choisir
  « Nouvelle catégorie… » sans taper de nom grise aussi « Ajouter » :
  le flux partait en silence sans catégorie. Tests :
  `addFeedCheck.test.ts`, `AddFeedDialog.checks.test.tsx`,
  `feedStore.labelNames.test.ts`.
- **Motif d'un échec** (1.11.2, `src/lib/addFeedError.ts`) : la boîte n'avait
  qu'un message, « Erreur lors de l'ajout du flux ». `addFeed` retient le motif
  dans `feedStore.addFeedError` (remis à `null` au succès) et la boîte le dit :
  **adresse refusée par FreshRSS** (400 — FreshRSS ne dit pas pourquoi, le
  message invite donc à vérifier que l'adresse mène à un flux RSS ou Atom),
  **FreshRSS injoignable** (aucune réponse, 502, 503, 504), **plafond de
  requêtes** (429) ; tout autre cas garde le message général. Même règle que
  `scanError.ts` : dire ce que la réponse établit, jamais plus. Chaînes :
  `addFeed.errorRefused`, `addFeed.errorUnreachable`, `addFeed.errorRateLimited`.
- **Flux déjà abonné reconnu sur place** (1.9.0, `subscribedFeed`) : une
  adresse égale à celle d'un abonnement — hôte sans casse, port par défaut,
  fragment et barre finale ignorés, `http` et `https` confondus ; chemin et
  requête comparés tels quels — affiche sous le champ « Ce flux est déjà dans
  vos abonnements : « Nom » » (`addFeed.alreadySubscribed`, région
  `aria-live`) et grise « Ajouter ». Le doublon ne se disait que par l'erreur
  générique, après l'aller-retour. Une adresse de **site** dont FreshRSS
  découvrirait un flux déjà suivi n'est pas reconnue : seul le serveur le sait.
- **Note** : la découverte automatique du flux depuis l'URL d'un site est assurée
  par FreshRSS, pas par FriRSS.

---

### Importer ou exporter les flux (Préférences → Flux)
Dernier bloc de la page : deux boutons et la liste des flux en OPML, pour
changer de lecteur ou en garder une copie.

- **Où** : `src/components/Preferences/OpmlBlock.tsx`, `src/lib/opml.ts`
  (lecture du fichier, nom de l'export), `exportOpml` / `importOpml`
  (`src/api/feeds.ts`), `reloadAfterImport` (`feedStore`).
- **C'est FreshRSS qui écrit et lit le fichier** : `subscription/export` et
  `subscription/import` de `greader.php`. Le fichier part octet pour octet, en
  `application/xml` : le proxy ne signe que les formulaires, un `T` ajouté
  casserait le XML, et FreshRSS n'en demande pas ici
  (`server/test/proxyOpml.test.ts`). Rien à ouvrir dans le proxy.
- **L'export est lu en `blob`** : en texte, `isHtmlPage` prenait ce XML
  (`<?xml…`) pour la page d'un portail. Fichier `frirss-feeds-AAAA-MM-JJ.opml`.
  Une phrase du bloc prévient : des adresses de flux portent une clé privée.
- **Avant l'import** : 1 Mio au plus (FreshRSS coupe au-delà **sans le dire**),
  racine `opml`, au moins un `xmlUrl`. Un fichier qui déclare des entités est
  refusé avant l'analyse. Puis une question (`ConfirmDialog`) : combien de flux,
  combien sont déjà là (adresse exacte, comme FreshRSS), sur quel serveur s'il y
  en a plusieurs. Un flux déjà là garde sa catégorie, mais FreshRSS lui donne le
  nom écrit dans le fichier.
- **Le résultat se lit dans les abonnements, pas dans la réponse** : FreshRSS
  répond 400 dès qu'un seul flux est refusé, les autres ajoutés quand même ; et
  il va chercher les articles avant de répondre, ce qui dépasse souvent le délai
  du proxy (30 s par saut, donc 504) alors que les flux sont là. Le message dit
  le nombre réellement arrivé, ou qu'il faut regarder la liste dans quelques
  minutes. C'est un bandeau de l'application : il paraît même Préférences
  fermées. Serveur changé pendant l'import : aucun nombre n'est annoncé.
- Tests : `OpmlBlock.test.tsx`, `opml.test.ts`, `feeds.opml.test.ts`.

## Étiquettes et articles sauvegardés

Étiquettes avec couleur, imbrication `Parent/Enfant`, héritage de couleur,
compteurs, réordonnancement.

Les **catégories d'articles sauvegardés** sont des étiquettes préfixées
(`À lire plus tard/Nom`). Le modèle Google Reader n'a pas d'étiquette vide : les
noms créés par l'utilisateur vivent dans les préférences synchronisées
(`savedCategoryNames`) et deviennent une vraie étiquette au premier article rangé.
Renommer ou supprimer l'étiquette dans les Préférences met ce nom à jour
(`followSavedCategory`, 1.12.1) : l'ancien restait dans la barre latérale.

- **Trouver une étiquette en tapant** : dans la liste « Étiquettes » d'un article
  (`LabelPicker.tsx`), le champ est au-dessus et sert à trouver comme à créer.
  Il réduit la liste sans casse ni accents (`normalizeForSearch`), au milieu du
  nom, groupe compris. Entrée ou « + » crée ce qui est écrit, ou coche
  l'étiquette du même nom. Rien trouvé : la liste dit que l'étiquette n'existe
  pas et que « + » la crée (sauf nom de catégorie, refusé sous le champ). À la
  souris, le champ a le focus à l'ouverture ; au doigt, non (le clavier
  s'ouvrirait). La liste garde sa hauteur pendant la frappe ; sur téléphone,
  la feuille se pose au-dessus du clavier (`BottomSheet`).
  Refermée, elle oublie ce qui était écrit. Test : `LabelPicker.test.tsx`.
- **Où** : `src/lib/savedCategories.ts`, `src/utils/labels.ts`, `src/components/Preferences/LabelsTab.tsx`,
  `src/lib/labelNames.ts` (noms pris), `src/components/Preferences/useLabelEdits.ts`
  (renommer et supprimer, avec la couleur, l'ordre et la catégorie enregistrée qui
  suivent : pour les Préférences et le menu de la barre latérale)
- **Un nom pris est refusé, et dit** (1.9.0) : étiquettes et catégories
  partagent un espace de noms (voir « Catégories » ci-dessus). Renommer une
  étiquette vers le nom d'une autre ou d'une catégorie (vide comprise) est
  refusé avant l'envoi, motif sous le champ, champ laissé ouvert ; la sortir
  de son groupe (« Déplacer », glisser) vers un nom pris l'est aussi, par un
  message — la couleur partait jusque-là vers un nom que rien ne portait. Dans
  le menu Étiquettes du volet, un nom de catégorie est refusé de même, et le
  nom d'une étiquette existante, quelle que soit sa casse, pose celle-ci
  (sans jamais la retirer). La palette ne propose pas de « créer » une
  étiquette au nom d'une catégorie. Après `rename-tag`, la liste relue doit
  porter le nouveau nom et plus l'ancien : FreshRSS dit « OK » même quand il
  n'a rien renommé. Les articles ne changent d'étiquette qu'après cette
  vérification.
  **« À lire plus tard » est pris lui aussi** (1.12.1), même s'il n'est pas dans
  la liste des étiquettes : un flux « déplacé » vers une catégorie de ce nom ne
  bougeait pas, et l'écran annonçait le déplacement. Ses groupes
  (`À lire plus tard/Nom`) restent des étiquettes ordinaires.
- **Une catégorie vide n'est jamais une étiquette** (1.9.0) : `tag/list`
  la donne en `folder` ; elle apparaissait (« Sans catégorie » en double), se
  cochait, et rien n'était enregistré. `userLabels` écarte tout `folder`, et
  par prudence tout nom porté par un flux (serveur sans type).
- **La vue affichée suit** (1.9.0) : renommer l'étiquette ouverte fait passer
  la vue sous son nouveau nom et la recharge ; la supprimer (Préférences ou
  croix de la barre latérale) ramène à l'accueil, au même filtre. La liste
  restait sur l'ancienne, qui paraissait vide. Ceci vaut pour un renommage
  fait ici : un renommage fait sur un autre appareil arrive au retour sur
  l'onglet (voir « Ce qui tient les articles à jour »), dans la barre
  latérale et les menus, mais la vue ouverte sur l'ancien nom n'est pas
  déplacée.
- **Sélecteur de couleur** (`LabelColorPicker`, `LabelsTab.tsx`) : rendu par
  portail sous `<body>` depuis la 1.9.0 (`role="dialog"` nommé « Choisir la
  couleur : <étiquette> ») ; à l'ouverture le focus entre sur la nuance
  choisie, sinon la première, et Tab boucle dans le sélecteur ; Échap le
  ferme seul et rend le focus à son bouton (voir « Accessibilité »). Son contenu,
  `LabelColorPalette.tsx`, sert aussi au menu d'une étiquette.
  Test : `labelColorPicker.test.tsx`.
- **Renommer une étiquette enfant garde son parent** (1.9.0) : le champ montre
  la feuille (`Tuto` pour `Tech/Tuto`), mais le nom contrôlé et envoyé est
  `Tech/<saisie>` (`fullName` dans `LabelRow`). Avant, la feuille seule
  partait et l'étiquette sortait de son groupe. Le contrôle des noms porte sur
  ce qui part réellement. Test : `LabelsTab.renameChild.test.tsx`.
- **Le focus suit l'étiquette renommée ou déplacée** (1.12.0) : sa ligne
  revient sous un autre identifiant, parfois dans un autre groupe, et le focus
  tombait sur `<body>`. Il va au bouton Renommer (ou Déplacer) de l'étiquette
  sous son nouvel identifiant ; un refus, Annuler, Échap ou un nom inchangé le
  rendent au même bouton de la ligne. Un glisser-déposer ne déplace pas le
  focus. Seulement si le focus est perdu (`src/lib/focusWhenLost.ts`). Test :
  `LabelsTab.focus.test.tsx`.
- **Renommée ou déplacée, une étiquette garde sa place dans l'ordre
  personnalisé** (1.12.0, `followRename`, dans `useLabelEdits.ts`) : l'ordre retenait l'ancien
  identifiant, et elle partait en bas de la liste. Le nouveau prend sa place,
  comme pour la couleur, dans l'ordre tel qu'il est après l'envoi. Rien n'est
  écrit si l'étiquette n'était pas dans l'ordre, ou si le renommage est
  refusé. Un renommage fait dans FreshRSS même n'est pas suivi : rien ne dit
  à FriRSS quel nom en a remplacé un autre. Test :
  `LabelsTab.renameOrder.test.tsx`.
- **Un nom quelconque est accepté** (1.12.0) : une étiquette ou une catégorie
  nommée comme une propriété de JavaScript (« constructor », « toString »)
  remplaçait toute l'application par un message d'erreur. Tests :
  `labels.test.ts`, `LabelSection.oddNames.test.tsx`,
  `uiStore.oddCategoryNames.test.ts`.
- **Dans la barre latérale** (`SavedCategoryList`, `FilterItem` de
  `Sidebar.tsx`) : la croix qui supprime une catégorie est révélée au survol
  et **n'existe pas au toucher** (`[@media(hover:none)]:hidden`, 1.8.0) :
  invisible mais cliquable, un tap sur le bord droit de la ligne supprimait
  l'étiquette sur le serveur sans confirmation. Au toucher, un **appui long**
  sur la ligne pose la même question (1.12.1), même pour une catégorie vide, que
  Préférences › Étiquettes ne liste pas. Le chevron de la section
  repliée reste visible sans survol (il disparaissait : plus moyen de
  rouvrir).
- **« Nouvelle catégorie » est un « + » sur la ligne** (1.12.1) de
  Favoris et d'À lire plus tard ; elle prenait avant une ligne permanente dans
  chaque section. Le « + » (`.sidebar-row-add`) se tient entre le nom et les
  comptes, qui restent dans la colonne des autres lignes. **Au repos, il ne
  coupe jamais le nom plus qu'en 1.12.0** : il est visible si le nom lui laisse
  la place, sinon il n'apparaît qu'au survol de la ligne, au clavier, et au
  doigt quand la section est ouverte. Sans JavaScript : `.sidebar-row-slot`
  contient une copie invisible du nom puis le « + », qui passe à la ligne
  suivante, coupée, s'il ne tient pas ; caché, il ne prend aucun clic, mais Tab
  et les lecteurs d'écran l'atteignent. Au doigt, sa zone fait 44 × 44 sans
  mordre sur le compte. Il déplie la section et ouvre le champ, comme le clic droit sur la ligne. Entrée crée, Échap renonce, et le
  focus revient au « + ». La ligne entière, « + » compris, reçoit toujours un
  article glissé. **Sans catégorie, plus de chevron** : il ne dépliait que
  cette ligne. Test : `Sidebar.addCategory.test.tsx`.
- **Spec** : `docs/superpowers/specs/2026-08-20-saved-categories-design.md`
- **Piège** : le préfixe est littéral et **en français** (`À lire plus tard/…`)
  quelle que soit la langue de l'interface, par cohérence avec l'identifiant déjà
  en dur pour cette étiquette.

### Compteurs de Favoris, d'À lire plus tard et des étiquettes
Quatre réglages **indépendants** dans **Préférences › Étiquettes** : deux pour
les étiquettes, deux pour Favoris et À lire plus tard, ces derniers visibles
même sans aucune étiquette (1.9.0, en réponse à l'issue #29).

**Les étiquettes** (1.9.1, suite de l'issue #29 : la demande portait sur
elles, la 1.9.0 n'avait répondu que pour les deux listes) :

- **« Afficher le total des étiquettes »** (activé par défaut ; c'est l'ancien
  « Afficher le nombre d'articles », clé `showLabelCounts` inchangée) : le
  badge gris historique, relevé par identifiants sans filtre, donc **lus
  compris** et plafonné à **9999** (`COUNT_CAP`, `src/api/feeds.ts`).
  ⚠️ Jusqu'en 1.9.0 le plafond était 1000 : une étiquette de plus de mille
  articles affichait 1000 (vu sur la capture de l'issue). FreshRSS passe `n`
  tel quel à la requête, sans borne (vérifié en 1.30.4).
  **Relevé** avec la liste complète des étiquettes (`loadLabels`, puis
  `loadLabelCounts`), pas au relevé périodique, et **après un désabonnement**
  (1.12.0, `removeFeed`) : FreshRSS supprime les articles du flux, que le total
  comptait sinon jusqu'au rechargement. **Étiquette posée ou ôtée** : la sienne
  seule se recompte (1.12.1, `loadLabelCounts([id])`, ajoutée aux autres nombres) ;
  il partait une demande par étiquette à chaque geste.
  Test : `feedStore.labelOneCount.test.ts`.
- **« Étiquettes sous les flux »** (1.12.1, désactivé par défaut, clé
  `labelsAfterFeeds`, synchronisée ; Préférences → Étiquettes) : la section passe
  après les catégories. Beaucoup d'étiquettes remplissaient le premier écran du
  tiroir au téléphone. Test : `Sidebar.labelsPlace.test.tsx`.
- **« Afficher les non-lus des étiquettes »** (désactivé par défaut, clé
  `showLabelUnread`) : le nombre d'articles non lus portant l'étiquette, avec
  la **pastille des flux** (`UnreadBadge`). Un groupe additionne ses enfants ;
  une étiquette parente montre le sien. **Source : `unread-count`**, que
  `syncCounts` lit déjà chaque minute — FreshRSS y liste chaque étiquette
  avec ses non-lus **depuis la 1.26** (`listTags(precounts: true)` dans
  `p/api/greader.php`), donc aucune requête de plus, et le chiffre vit dans
  `unreadCounts` sous l'identifiant de l'étiquette, comme un flux.
  ⚠️ **Un serveur d'avant la 1.26 ne rend pas les étiquettes : rien ne
  s'affiche, et Préférences › Étiquettes le dit** (« Les non-lus des
  étiquettes demandent FreshRSS 1.26 ou plus : ce serveur ne les fournit
  pas », `preferences.labels.unreadNeedsFreshRss`), sous l'interrupteur, qui
  reste manipulable. Le support est jugé par `labelUnreadFromServer` sur les
  **identifiants de la dernière réponse `unread-count`** (`serverCountIds`,
  module de `feedStore`), jamais sur `unreadCounts` : vrai dès qu'une
  étiquette y figure (FreshRSS les liste toutes, zéro compris), faux si des
  étiquettes existent et qu'aucune n'y est, `null` tant qu'aucune étiquette
  n'est connue (`feedStore.labelUnreadServer`, recalculé par
  `loadSubscriptions`, `syncCounts` et `loadLabels`, remis à `null` au
  changement de serveur). La sidebar n'affiche les non-lus d'une étiquette que
  si le réglage est allumé **et** le support vrai.
  ⚠️ **Pourquoi pas un relevé de repli par identifiants.** Il a été écrit le
  10.11 (une requête `xt` par étiquette au démarrage) puis retiré le 11.11
  sur relecture : `updateCount` crée la clé d'une étiquette au premier ✓,
  même réglage éteint, et le repli ne relevait que les étiquettes **sans**
  clé — une étiquette touchée avant l'allumage, ou après un relevé de
  démarrage échoué, affichait 0 ou 1 pour toute la session. Décision du
  propriétaire : demander la mise à jour de FreshRSS, « c'est le plus
  simple ». Même raison pour juger le support sur la réponse serveur et non
  sur `unreadCounts`.
- **Tenue entre deux relevés** : `updateCount` ajuste chaque étiquette de
  l'article au ✓ et à l'ouverture (et la rend sur refus) ; poser ou retirer
  une étiquette sur un **non-lu** compte ou décompte
  (`afterLabelMembershipChange`, un refus annule). « Tout lu » dans la vue
  d'une étiquette met son compte à 0 (`newCounts[selectedFeed.id] = 0`).
- **Les deux ensemble** : les non-lus d'abord, puis le total, rapprochés
  (`gap-1.5`, `LabelCounts` dans `Sidebar.tsx`) — la même paire que
  Favoris. Une étiquette sans non-lu ne porte pas de pastille, comme un flux.
- **Où** : `src/lib/labelUnread.ts` (helpers purs, testés),
  `feedStore.labelUnreadServer`, `uiStore.showLabelUnread` (sauvegardé,
  synchronisé), `LabelsTab.tsx`, `LabelSection` / `LabelCounts` de
  `Sidebar.tsx`.
- **Tests** : `src/lib/labelUnread.test.ts`,
  `src/stores/feedStore.labelUnread.test.ts`,
  `src/components/Sidebar/LabelBadge.unread.test.tsx`,
  `src/components/Preferences/LabelsTab.labelUnread.test.tsx`, `uiStore.test.ts`.

**Favoris et À lire plus tard** (1.9.0) :

- **« Afficher le total des Favoris et d'À lire plus tard »** (activé par
  défaut) : le chiffre historique, dans sa pastille colorée d'origine
  (`SpecialBadge`, `--sidebar-star` / `--sidebar-readlater`). Relevé par
  identifiants (`getStreamItemCount`, plafond **9999** depuis la 1.9.1,
  1000 avant, le même que les non-lus) ; un échec **garde la dernière valeur**.
  **Relevé seulement quand le réglage est allumé** (1.9.1) : il partait chaque
  minute même éteint — deux réponses de 9999 identifiants pour un chiffre
  que personne ne voyait ; l'allumage relance le relevé depuis la sidebar
  (`specialTotalsTurnedOn`, même détecteur que les non-lus). ⚠️ Jusqu'en 1.8 : une page
  `stream/contents` à `n=200`, donc plafonnée à 200 et remise à 0 sur échec —
  au-delà de 200 favoris, la paire se lisait « 300 non lus · 200 », et chaque
  relevé téléchargeait 400 articles complets pour n'en garder que le nombre
  (1.9.0, `feedStore.specialUnread.test.ts`).
- **« Afficher les non-lus des Favoris et d'À lire plus tard »** (désactivé par
  défaut) : le nombre d'articles non lus de chaque liste, avec la **pastille des
  flux** (`UnreadBadge` : forme, couleurs, animation, « N non lus » pour un
  lecteur d'écran). Relevé par identifiants seulement
  (`getStreamItemCount(…, { excludeRead: true })`, `xt=…/read`, plafond `COUNT_CAP`),
  et **seulement quand le réglage est allumé** ; allumer le réglage (ici ou sur
  un autre appareil) relance le relevé depuis la sidebar — à l'allumage
  seulement, pas à chaque montage de la barre (`b`, sortie du mode Focus la
  remontent : quatre requêtes chaque fois jusqu'en 1.8). La dernière valeur
  vue vit hors du composant (`createTurnOnDetector`,
  `src/lib/turnOnDetector.ts`, 1.9.0) ; le démarrage est servi par
  `loadSubscriptions`, et `syncCounts` relève chaque minute.
- **Les deux ensemble** : les non-lus d'abord, puis le total, rapprochés
  (`gap-1.5`) pour se lire comme une paire.

- **Où** : `src/lib/specialUnread.ts` (calculs purs, testés),
  `feedStore.specialUnread` / `loadSpecialUnread`, `uiStore.showSpecialTotals` /
  `showSpecialUnread` (synchronisés, sauvegardés), `SpecialCountsToggles` dans
  `LabelsTab.tsx`, `FilterItem` de `Sidebar.tsx`
- **Tenue entre deux relevés** : chaque geste sur UN article ajuste le chiffre
  tout de suite et l'annulation sur refus le rend — ✓ et ouverture d'un article
  (`afterReadChange`), étoile et « plus tard » (`afterMembershipChange` : seul un
  non-lu compte). Les **marquages en masse** ne savent pas quels favoris ils ont
  touchés : « tout lu » relance le relevé après l'accord du serveur, les plages
  et l'annulation de « tout lu » passent par `syncCounts`, qui le relance.
- ⚠️ **Un relevé est écarté** s'il a pu lire l'état d'avant un geste : écriture
  locale pendant son vol, ou écriture déjà en vol à son départ (`writeEpoch` /
  `readWritesInFlight` pour les ✓, `specialEpoch` / `specialWritesInFlight`
  pour l'étoile et « plus tard », séparés pour ne pas priver la pastille
  « nouveaux articles » d'un relevé). Un échec réseau **garde la dernière
  valeur** : hors ligne, un 0 mentirait.
- **Changer de vue n'écarte pas le relevé** (1.12.0) : le chargement d'une vue
  fait avancer `countsEpoch` (garde des arrivées), pas `writeEpoch`, qui ne
  compte que les écritures. Avec « passer au suivant », le saut qui suit
  « tout lu » écartait le relevé lancé juste avant, et Favoris / À lire plus
  tard restaient faux jusqu'au relevé suivant (~60 s).
- **Premier relevé écarté** (démarrage, serveur changé) : le store n'a encore
  qu'un 0 d'attente, rien à protéger. Le relevé est refait dès que plus aucune
  écriture n'est en vol (`redoSpecialWhenSettled`, appelé au règlement de chaque
  ✓, étoile ou « plus tard »), 10 fois au plus, jusqu'à ce qu'un relevé
  aboutisse (`specialUnreadKnown`) ; une relance ne part que pour la session et
  le serveur du relevé écarté. Sans cela,
  un lien `/?article=` vers un article non lu (ouvert et marqué lu au démarrage)
  laissait « À lire plus tard » à 0 jusqu'au relevé suivant (1.12.0).
- **Tests** : `src/lib/specialUnread.test.ts`, `src/lib/turnOnDetector.test.ts`,
  `src/stores/feedStore.specialUnread.test.ts`, `src/stores/feedStore.specialUnreadFirst.test.ts`,
  `src/components/Sidebar/FilterItem.badges.test.tsx`,
  `src/components/Preferences/LabelsTab.specialCounts.test.tsx`, `uiStore.test.ts`.

---

## Relève des flux

Le bouton **Rafraîchir** demande à FreshRSS d'aller réellement chercher les
nouveaux articles, puis sonde le travail en cours et remplit la liste au fil de
l'eau. Sans jeton configuré, il se contente d'une relecture — le comportement
d'origine.

### Ce qui tient les articles à jour sans toucher au bouton

Question récurrente du support (discussion #14) : **FriRSS ne collecte jamais de
lui-même.** La chaîne tient en trois temps, et le cache n'en fait pas partie.

1. **FreshRSS collecte**, par sa propre planification — `CRON_MIN` sur l'image
   LinuxServer, `app/actualize_script.php` en tâche planifiée ailleurs. Sans
   elle, aucun nouvel article n'entre : côté FriRSS, seul le bouton Rafraîchir
   déclenche une relève, et il faut la demander.
2. **FriRSS constate**, toutes les **60 secondes** (`App.tsx`, valeur en dur,
   pas un réglage) : `syncCounts()` relit les compteurs de non-lus, et les
   hausses des flux de la vue affichée alimentent le bandeau « nouveaux
   articles ». Un retour sur l'onglet ajoute un `silentRefresh()` : compteurs,
   première page de la vue, et — depuis le second round 1.9.0 —
   abonnements et étiquettes, une requête chacun (`rereadStructure`). Avant,
   seuls le démarrage et « Rafraîchir » les relisaient : une étiquette
   renommée sur un autre appareil gardait ici son ancien nom, et la reposer
   recréait l'ancienne. Les comptes d'étiquettes ne sont redemandés que pour
   une étiquette nouvelle (`loadLabels({ newCountsOnly })`), sans quoi chaque
   retour coûtait une requête par étiquette. **Le menu « Étiquettes » de
   l'article relit aussi la liste à chaque ouverture** (une requête, comptes
   pour les seules nouvelles ; `LabelPicker.tsx`, `LabelMenu.test.tsx`) : un appareil resté
   affiché, sans retour sur l'onglet, proposait une étiquette supprimée
   ailleurs, et la cocher la recréait sur FreshRSS sans un mot. Reste ouvert
   le cas d'un menu laissé affiché pendant que l'autre appareil supprime.
   **La dernière lecture partie gagne** (`labelsReadSeq`) : la lecture de
   l'ouverture, lente, répondait après celle d'une création faite depuis le
   menu et retirait la nouvelle étiquette de la liste ; une réponse dépassée
   n'écrit plus rien, ni la liste ni le drapeau d'échec. **Une suppression
   faite ici périme aussi les lectures en route** (1.12.0) : lue avant, la
   liste ramenait l'étiquette supprimée ; elle est relue au relevé suivant.
   **Une lecture des étiquettes en échec est refaite au relevé suivant**
   (`labelsReadFailed`, `feedStore.labelsRetry.test.ts`) : un démarrage freiné
   (429 du proxy sur `tag/list`) laissait la barre latérale sans étiquettes
   jusqu'au retour sur l'onglet ou à un rechargement. Seulement après un
   échec : une lecture réussie n'ajoute aucune requête au relevé. Le sondage d'un relevé en cours
   passe par `silentRefresh` toutes les 3 s : il ne relit ni l'un ni l'autre
   (`loadSubscriptions` le fait à la fin du relevé). Le tirer-pour-rafraîchir
   mobile, qui passe par le même chemin, relit aussi. Une vue ouverte sur une
   étiquette renommée ailleurs ne suit pas le nouveau nom (seul un renommage
   fait ici la suit, `followRenamedView`). **Les articles affichés, si**
   (1.12.0, `dropGoneLabels`, `feedStore.labelsGone.test.ts`) : une étiquette
   connue que la liste relue ne porte plus quitte l'article ouvert et les
   lignes de la liste, où un appui sur l'ancien nom le recréait sur FreshRSS.
   Le nouveau nom vient à la réouverture de l'article. Rien n'est retiré sur
   une réponse vide ou en échec, pour un nom devenu celui d'une catégorie, ni
   pour une étiquette posée ici et pas encore reçue par FreshRSS.
   La liste ne se recharge jamais d'elle-même.
   Depuis la relecture du second round (`feedStore.silentStructure.test.ts`) :
   **la première page n'attend que les compteurs**, plus les deux requêtes de
   structure en série — elles tournent à côté, et `silentRefresh` ne rend la
   main qu'une fois tout terminé. **Une mutation locale de la structure
   terminée pendant la relecture la périme** (`structureGeneration` : se
   désabonner, renommer ou déplacer un flux, en ajouter un, renommer ou
   supprimer une étiquette ou une catégorie) : la réponse, lue avant, n'est
   pas écrite — elle ramenait le flux désabonné, ou l'ancien nom de
   l'étiquette. Le retour suivant relit.
   **La relecture garde les pages déjà chargées** (1.9.0, issue #30,
   `src/lib/refreshMerge.ts`) : le serveur ne renvoie que la première page,
   qui remplace le haut de la liste ; la queue chargée au défilement est
   recousue dessous, au dernier article que la page contient encore, avec sa
   propre suite de pagination. Avant, la liste retombait à 50 articles :
   descendu à la carte 240, on se retrouvait près du haut. Ce qui précède la
   couture et manque à la page part (lu ailleurs, en non-lus) ; la queue, elle,
   n'est pas relue — un article lu ailleurs y reste jusqu'au prochain
   rechargement. Sans article commun, ou si le flux tient dans la page, la page
   remplace tout. ⚠️ **Quand le bas de la liste a quitté la vue** (non-lus lus
   ailleurs jusqu'en bas, favoris retirés), la page s'étend AU-DELÀ du dernier
   article chargé : la recoudre avec la queue périmée et l'ancienne suite
   donnait `001…029, 101…121, 030…`, puis la page suivante rajoutait 101 et
   suivants en double et ↓ tournait en rond (1.9.0). Le dernier article
   de la page borne donc la queue, dans l'ordre de FreshRSS (l'id d'entrée,
   `entryIdUsec`, dans le sens de la vue) : seul ce qui le suit reste, et
   s'il ne reste rien la page remplace tout avec sa propre suite. Sans id
   lisible, la page remplace tout. `loadMore` n'ajoute jamais un article déjà
   présent (`appendPage`). ⚠️ **Une liste finie, du plus ancien au plus
   récent** (aucune suite) : ce qui est arrivé depuis vient APRÈS la queue, et
   garder l'ancienne suite (aucune) laissait la liste se dire terminée, les
   nouveaux inatteignables (1.9.0). La queue reçoit alors la suite de la
   page, qui repasse par les articles déjà chargés avant d'atteindre les
   nouveaux. Arrivé en bas, la première page qui n'apporte que des articles
   déjà là déclenche une seule question au serveur : l'identifiant le plus
   récent de la vue (`newestItemId`, une référence sans contenu, sur le flux
   et l'exclusion des lus de la vue). S'il n'est pas plus récent que la liste
   (`nothingBeyondTail`), rien n'est arrivé : la liste se redit finie, sans
   relire la queue. Sinon `loadMore` traverse les pages de doublons d'affilée
   — la liste n'a pas grandi, aucun `scroll` ne demanderait la suivante —,
   jamais plus que la liste n'en contient (`duplicatePageLimit`) ni deux fois
   la même suite ; à cette borne, la liste se dit finie plutôt que de garder
   une suite qu'aucun geste ne demanderait plus. Le rattrapage d'un ✓
   (`loadMore({ once: true })`) s'arrête à sa page, même de doublons : la
   suite reste pour le défilement (1.9.0 ; la première version
   enchaînait jusqu'à 40 pages sous un ✓ et relisait toute la queue à chaque
   retour d'onglet). Coût restant : quand quelque chose est arrivé, une page
   par 50 articles de queue. Favoris d'un flux (filtrés côté client) : la
   question porte sur tout le flux et peut répondre « arrivé » à tort,
   jamais l'inverse ; et la taille de la liste ne borne rien, les pages du
   serveur couvrant tout le flux quand la liste n'en garde que les favoris
   (40 favoris bornaient à 2 pages une queue de 8, et la liste se disait
   finie avant un favori arrivé depuis, vu en relecture). Là, la traversée n'a qu'un
   plafond fixe de 40 pages (`CLIENT_FILTERED_HOP_LIMIT`), qui **garde** la
   suite pour le geste suivant ; la suite déjà vue, elle, finit la liste
   comme ailleurs. Du plus récent au plus ancien, les nouveaux sont dans la
   page : la liste reste finie. Le compteur de nouveautés (`newInView`) retombe à zéro dans les deux
   sens. **Une page suivante en vol pendant une relecture
   qui remplace tout est jetée** : `loadMore` compare la suite d'avant sa
   requête à celle de l'arrivée. Elle prolongeait l'ancienne liste ; ajoutée
   sous la nouvelle première page, elle laissait un trou (des non-lus
   inatteignables), écrit au cache. Une queue recousue garde sa suite, donc
   la page reste (`feedStore.staleResponse.test.ts`). **L'article ouvert**, sorti de la page parce que
   lu, est remis **avant le premier article qui le suivait** et qui est
   encore là (à défaut après celui qui le précédait, à défaut en tête,
   `keepOpenRow`) : son ancien rang le posait sous les non-lus qui le
   suivaient quand les lignes lues au-dessus partaient, et ↓ les sautait
   (ancien depuis 1.2.0). ⚠️ Ni Oya ni Chromium sans tête ne font passer un onglet
   en arrière-plan (`visibilitychange` ne part pas) : le parcours du banc
   joue l'événement lui-même. Il mesure le PIRE moment, pas l'état final : le
   banc répond si vite qu'une liste coupée à 50 recharge ses pages avant toute
   mesure (sans le correctif : 50 cartes, position de 7156 à 2677 px, deux
   pages redemandées).
3. **Le cache n'y change rien.** Il est *write-through* et n'est servi que sur
   demande explicite du client (en-tête `X-Cache-Only`, peinture instantanée au
   démarrage) ; toute autre lecture part en direct vers FreshRSS.
   `CACHE_SYNC_INTERVAL` pré-remplit Redis pour que l'ouverture soit instantanée,
   il ne fait jamais collecter FreshRSS.

Délai réel entre la publication et le bandeau : la période du cron FreshRSS
(15 min par défaut sur l'image LinuxServer) plus au plus 60 s.

- **Où** : `server/actualizeRequest.ts`, `server/refreshJobs.ts`,
  `server/routes/servers.ts` (`/:id/actualize`), `src/lib/refreshPolling.ts`,
  `src/components/Preferences/servers/RefreshTokenField.tsx`,
  `src/components/RefreshBanner.tsx`
- **Spec** : `docs/superpowers/specs/2026-08-20-real-feed-refresh-design.md`
- **Réglages** : jeton maître (Préférences → Flux, écran de connexion, ajout de
  serveur) ; `FRIRSS_REFRESH_MAX_FEEDS`. Dans Préférences, le jeton se règle
  **par serveur**, depuis la ligne de chacun — y compris un serveur non actif.
- **Pièges** :
  - l'API greader **ne sait pas** déclencher une relève ; il faut l'action
    `c=feed&a=actualize`, hors API ;
  - FreshRSS applique un **contrôle CSRF global à tout POST**
    (`app/FreshRSS.php::initAuth()`), donc cet appel doit être un **GET** — le
    jeton apparaît par conséquent dans les journaux d'accès de FreshRSS ;
  - FreshRSS refuse de relever un flux plus d'une fois toutes les **20 minutes** :
    une relève peut légitimement ne rien ramener ;
  - **504 = FreshRSS continue** (1.8.0) : le serveur web de FreshRSS cesse
    d'attendre PHP au bout d'une minute sur l'image LinuxServer, mais PHP
    termine la relève. Mesuré le 2026-10-29 sur l'instance de test : 504 à
    60 s (`maxFeeds=1000`, 85 flux), puis le compte de non-lus est monté de
    4 945 à 4 957 ; la même relève, la veille à 2 h, avait répondu 200 — la
    durée dépend des sites relevés. Le travail se termine donc `done` avec
    `continuing: true`, la phase client devient `continuing` et le bandeau
    dit « FreshRSS n'a pas répondu à temps : la relève peut continuer de son
    côté », avec une horloge. ⚠️ Pas « FreshRSS termine la relève » : un proxy
    devant un FreshRSS figé répond aussi 504, et rien ne tourne alors — le
    texte dit ce qui s'est passé, pas une cause devinée. Tout autre refus reste
    un échec. **Une icône par état** (`RefreshBanner.tsx`, `ICONS`,
    `RefreshBanner.test.tsx`) : ✓ à jour, + nouveaux articles, × échec,
    horloge inachevée ou sans réponse à temps — la coche valait jusque-là pour
    tout état non en cours, « La relève a échoué » compris. Allonger le délai côté FreshRSS (`fastcgi_read_timeout` de son
    nginx) supprime le 504. Le bandeau passe à la ligne et se borne à
    `100vw - 32px` (`refreshBannerLayout.test.ts`) : en `nowrap`, cette phrase
    mesurait jusqu'à 800 px et sortait des deux côtés à 320 px. Avec
    l'invitation (`--hint`), les deux boutons passent à la ligne ensemble, à
    droite : le lien gardait sa largeur et poussait la croix hors de l'écran
    dans six langues. Il écrit en `--on-accent` (le blanc en dur faisait 1,9:1),
    reste tant que le focus est dans ses boutons, et sa croix se nomme
    `refresh.hintDismiss` (« Ne plus proposer ») : elle oublie l'invitation
    pour toujours, « Fermer » le cachait. **Un seul chronomètre** : la classe
    `--leaving` est posée par l'effet à 4,55 s, et retirée dès qu'un résultat,
    une relève ou le focus relance tout. Le délai CSS d'autrefois ne repartait
    pas avec un nouveau résultat, qui restait invisible, boutons cliquables, et
    il fallait le neutraliser classe par classe (`--held` oublié sous mouvement
    réduit) ;
  - **le registre des relèves vit en mémoire** (`server/refreshJobs.ts`) :
    FriRSS redémarré pendant une relève répond ensuite `{job:null}` au
    sondage. C'est une réponse **définitive** — la tâche n'existe plus, elle
    ne reviendra pas — et le client la traite comme telle depuis 1.9.0
    (troisième round, `nextPhase(null)`) : il cesse de sonder aussitôt, relit
    abonnements et liste, rend le bouton et conclut **« Relève inachevée »**,
    comme au plafond. Avant, `{job:null}` était confondu avec un échec réseau :
    « Relève en cours… » et Rafraîchir restaient bloqués jusqu'au plafond de
    10 minutes, un sondage toutes les 3 s (~900 requêtes FreshRSS). **Une
    demande d'état qui échoue** (réseau, 5xx) reste, elle, **passagère** :
    le sondage continue jusqu'au plafond. Le bouton « Tester » du jeton
    (borné à ~30 s) n'est pas concerné ;
  - le jeton maître donne aussi accès en **lecture** à tous les articles et à la
    liste d'abonnements. L'interface le dit avant la saisie ;
  - **`startJob` lance son travail SANS l'attendre** — voulu en production,
    l'appelant répond immédiatement. En test, cela laissait des `fetch` de
    relève se poser *après coup*, dans le `vi.stubGlobal('fetch')` d'un test
    **ultérieur**, où ils devenaient son `mock.calls[0]`. Un test lisait alors
    les en-têtes d'une requête qui n'était pas la sienne, par intermittence et
    selon la charge de la machine. `__settleJobs()` (réservé aux tests) draine
    les travaux en vol ; tout bloc de test qui déclenche une relève doit
    l'appeler dans son `afterEach`. Diagnostiqué en 1.4.5 sur un échec
    intermittent de `api.test.ts`.

### Retour visuel
Bandeau « X nouveaux articles » / « À jour » / « Relève en cours… », avec pulsation
des flux ayant reçu du contenu.

**« À jour » se dit seulement si tout a été lu** (1.12.0) : abonnements,
compteurs et liste. FreshRSS refuse le mot de passe d'API : ce refus seul, redit
à chaque appui sans s'empiler. Rien n'a pu être lu (hors ligne, portail, serveur en panne) :
« La relève a échoué ». Une partie seulement, par exemple le flux ouvert en
erreur : « Relève inachevée », ou le nombre de nouveaux articles si les compteurs
en ont montré. L'invitation « Activer la relève des flux » n'accompagne pas un
échec. Tirer la liste et revenir sur l'onglet n'affichent toujours aucun bandeau.
Tests : `feedStore.refreshNotice.test.ts`, `RefreshBanner.test.tsx`.

- **Où** : `src/lib/refreshDelta.ts`, `src/components/RefreshBanner.tsx`
- **Spec** : `docs/superpowers/specs/2026-08-16-refresh-feedback-design.md`

---

## Hors-ligne et PWA

Application installable (`display: standalone`). Les listes, les articles et les
images consultés restent lisibles sans réseau.

- **Où** : `src/lib/offlineStore.ts`, `src/lib/imageCache.ts`,
  `src/lib/offlineImages.ts`, `src/lib/storageEstimate.ts`,
  `src/components/OfflineBanner.tsx`, `src/components/UpdatePrompt.tsx`
- **Réglages** : préparation manuelle, mise à jour à l'ouverture, budget d'images
  (aucune / légère / standard / maximale)
- **Taille de chaque budget d'images** : enregistrée en quittant le champ, par
  Entrée, ou à la fermeture des Préférences (1.12.1, `useNumberDraft`, partagé
  avec le nombre d'articles au hasard), ramenée entre 50 et 20 480 Mo. Un champ
  laissé vide revient à la taille conseillée. À chaque frappe, vider le champ
  la ramenait sous les doigts : « 5 » donnait 5005. Test : `OfflineTab.test.tsx`.
- **Nouvelle version** (`UpdatePrompt`, `registerType: 'prompt'`) : un rideau
  « Mise à jour… » (`update.updating`) s'affiche 700 ms, puis
  `updateServiceWorker(true)` active le nouveau service worker et recharge.
  **Filet de 5 s** (`UPDATE_RELOAD_FALLBACK_MS`, 1.8.0) : une page rechargée
  pendant ces 700 ms pouvait trouver le nouveau service worker déjà actif,
  l'événement attendu ne venait plus et le rideau restait pour toujours (vu
  sur l'instance de test). Passé le délai, la page se recharge d'elle-même.
  En test, `virtual:pwa-register/react` pointe sur `src/test/pwaRegisterStub.ts`
  (alias de `vitest.config.js`).
- **Portail d'accès devant FriRSS : sa session expirée ramène à sa connexion**
  (1.12.0, issue #47 ; `src/lib/outerAuth.ts`, `src/api/outerAuthGuard.ts`,
  `src/lib/swNavigation.ts`, `GET /api/reauth` dans `server/index.ts`). Un
  portail d'accès qui protège tout l'hôte, `/api/*` compris : à l'expiration
  de SA session, la PWA restait sur sa coque en cache, chaque appel `/api`
  recevait un 302 vers l'hôte de connexion (bloqué par la CSP) et aucune page
  de connexion n'apparaissait. Rien à régler, aucun réglage nouveau.
  - **Portails** : vérifié avec un Cloudflare Access simulé au banc (401 aux
    requêtes `X-Requested-With`, 302 sinon, retour par
    `/cdn-cgi/access/authorized`), Chromium et WebKit. Attendu, non vérifié
    sur une instance réelle : tout portail qui répond 401 ou redirige vers sa
    connexion (Authelia, oauth2-proxy avec `--skip-provider-button`…). Un
    portail qui répond 403 avec sa propre page (oauth2-proxy par défaut, à
    notre connaissance) n'est pas reconnu : rien ne se passe, comme avant.
  - **En-tête** : les trois clients axios envoient `X-Requested-With:
    XMLHttpRequest` (recommandation de Cloudflare) ; Access répond alors 401
    au lieu de rediriger. Le proxy FriRSS ne le relaie pas à FreshRSS.
  - **Sonde** : sur un échec `/api` qui n'est pas notre 401 (erreur réseau sans
    réponse alors que le navigateur se dit en ligne, ou 401 sans les marqueurs
    de `BACKEND_AUTH_MARKERS`), `GET /api/auth/status` en `redirect: 'manual'`.
    FriRSS n'y répond jamais 401 ni 302, ni par une page : un 401, une
    redirection opaque ou une page HTML en 200 veut dire que le portail refuse.
    Autre 2xx, 403, 5xx ou pas de réponse : rien. Une
    sonde à la fois, au plus une par 30 s (`PROBE_COOLDOWN_MS`). Notre propre
    401 garde son chemin (écran de connexion FriRSS, sans sonde) ; le 401 de
    FreshRSS relayé, un mauvais mot de passe : la sonde répond 200, rien ne
    bouge. Hors ligne (`navigator.onLine` faux) : pas de sonde.
  - **Reconnexion** : navigation de premier niveau vers `/api/reauth` + la
    requête de la page (lien d'article, `?local=1`). Cette requête est figée au
    départ de la sonde, pas au moment de partir : un lien dont l'ouverture
    échoue voit son adresse réécrite en `/` entre-temps. Une adresse plus
    récente qui porte sa propre requête la remplace ; une sonde réussie
    l'oublie. Sous `/api/`, la navigation échappe au service worker et passe
    par le portail même s'il ne garde que l'API ; après sa connexion, le
    portail y revient et le serveur renvoie (302) vers `/` + la même requête,
    jamais vers un autre hôte.
  - **Jamais de boucle** : une seule navigation automatique par onglet tant
    qu'aucune sonde n'a réussi (marque `frirss_outerAuthReauth` dans
    `sessionStorage`, relue au démarrage par `outerAuthGuard.resume()` après le
    chargement de la langue, effacée seulement quand une sonde reçoit un 2xx de
    FriRSS ; un 403, un 5xx ou une page la laisse en place). Si le portail refuse encore, ou sans
    `sessionStorage`, un message `connection.outerAuthExpired` (« La session du
    portail qui protège FriRSS a expiré. Reconnectez-vous pour continuer. »,
    dix langues) avec le bouton `login.login`, qui relance la connexion.
    **C'est un toast ordinaire** : affiché 6,5 s (le délai s'arrête tant que le
    pointeur ou le focus est dessus), une seule fois par chargement de la page.
    Ensuite plus rien ne le redit jusqu'au chargement suivant (rouvrir ou
    recharger l'app le remontre). Le système de toasts ne sait pas garder un
    message jusqu'à son usage sans détourner `progress`.
  - **Le service worker laisse passer le retour du portail** : le repli de
    navigation (`navigateFallback`) ne sert plus la coque qu'aux adresses que
    l'app produit, `/` et `/?…` (`NAVIGATE_FALLBACK_ALLOWLIST`). Il la servait à
    toute navigation hors `/api/`, y compris `/cdn-cgi/access/authorized`
    (Cloudflare), `/oauth2/…` (oauth2-proxy) ou `/outpost.goauthentik.io/…`,
    qui doivent atteindre le réseau pour poser le cookie du portail.
  - **Limite : les clients déjà coincés sur 1.11.x.** Leur ancien service
    worker sert la coque au retour du portail (le cookie n'est jamais posé) et
    la requête de `sw.js` est redirigée : la mise à jour n'arrive pas, et une
    connexion au portail dans l'app n'y change rien. Il faut **une fois**
    effacer les données du site (ou seulement désinscrire son service worker)
    dans le navigateur concerné : la page de connexion du portail apparaît, la
    version corrigée s'installe et prend le relais aux expirations suivantes.
    Une fenêtre privée permet de lire, mais ne répare pas le profil habituel.
  - **Portail qui répond 200 avec sa page de connexion** (ou y redirige sur la
    même adresse, ou Wi-Fi d'hôtel ; `isHtmlPage`, `PortalPageError`) : aucune
    route n'attend une page, elle n'est donc jamais prise pour une réponse. Pour
    un geste comme pour une lecture, c'est un échec sans réponse : copies hors
    ligne lisibles, gestes gardés en attente, rejeu arrêté au premier sans
    tentative consommée, reconnexion par la sonde. Seul le corps compte : PHP
    annonce le « OK » de FreshRSS en `text/html`, et un « OK », un 200 vide ou
    un 204 sans marque restent acceptés. Une page marquée
    `X-FriRSS-Upstream` vient de l'adresse de FreshRSS (maintenance) : une
    panne passagère, trois essais comme pour un 5xx. Test :
    `portalPage.test.ts`. **Limite** : un proxy inverse qui sert sa propre page de
    maintenance en 200 est pris pour un portail, sans qu'aucun portail
    n'existe, car rien ne distingue les deux pages. L'app se recharge une fois par
    `/api/reauth` (la page de maintenance s'affiche), puis, rouverte, montre ses
    copies avec le message sur la session du portail ; rien n'est perdu, et tout
    repart quand la page disparaît. Servie en 502 ou 503, comme il se doit, elle
    ne provoque ni navigation ni ce message. **Article complet** : cette page n'est jamais lue
    comme celle de l'article (voir *Extraction du contenu complet*).
  - **De qui vient un refus** (1.12.0, `src/lib/upstreamMark.ts`,
    `server/routes/proxy.ts`). `/api/proxy` relaie le statut de FreshRSS tel
    quel, et le portail répond 401 à la même adresse : au second refus, l'app
    disait « Article introuvable » et conseillait de changer le mot de passe
    d'API, qui était bon. Le serveur marque donc chaque réponse de `/api/proxy`
    avec `X-FriRSS-Upstream` : `1`, réponse de FreshRSS (celle du serveur
    enregistré, pas d'un site tiers relayé) ; `0`, FriRSS lui-même (session,
    cible refusée, panne, copie du cache). Seul un 401 marqué `1` vaut un refus
    du mot de passe d'API, pour la liste, le tirage au hasard et le rejeu de la
    file. Un 401 du portail est un échec ordinaire : la file reste entière, sans
    tentative consommée, et un lien d'article dit qu'il n'a pas pu être ouvert.
    Un lien d'article le dit aussi pour un 429, ou un 404 qui n'est pas de FriRSS.
    **Serveur plus ancien, ou proxy inverse qui retire l'en-tête : comme
    avant.** L'app ne se fie à l'absence de marque que si ce serveur en a déjà
    envoyé une (`frirss_upstreamMark` dans `localStorage`, oubliée aux
    premières données reçues sans marque ; une page HTML n'y fait rien, un
    portail rend parfois sa connexion en 200). Tests : `proxyUpstreamMark.test.ts`,
    `upstreamMark.test.ts`, `feedStore.portalRefusal.test.ts`.
- **Un onglet resté ouvert pendant une mise à jour** (1.12.0 ;
  `src/lib/missingChunk.ts`, `Preferences/loadPreferences.ts`) : les
  Préférences se chargent à la demande, et leur fichier n'existe plus après une
  mise à jour ; les ouvrir remplaçait toute l'app par l'écran d'erreur. La page
  **se recharge d'elle-même**, et son adresse rouvre l'article. Une seule fois
  par onglet (marque `frirss_missingChunkReload` dans `sessionStorage`, retirée
  dès que le fichier vient), et seulement si FriRSS répond sainement. Hors
  ligne, serveur en panne, texte en cours de saisie, rechargement déjà tenté ou
  stockage de session absent : rien ne se recharge, un message le dit (avec un
  bouton « Recharger » en ligne ; un seul à la fois, même après plusieurs clics)
  et l'app reste utilisable. Portail d'accès
  expiré : c'est `outerAuthGuard` qui prend la suite. Limite : seules les
  Préférences ont ce repli.
- **Le bandeau dit quand FreshRSS refuse la file** (`OfflineBanner`,
  `connection.refusedByServer`, état `replayRefusedByServer` du
  `feedStore`) : « FreshRSS refuse l'authentification pour les actions en
  attente, qui restent gardées et seront renvoyées à la prochaine ouverture de
  l'app. Si le mot de passe API de ce serveur a changé, saisissez-le dans
  Préférences › Flux › « Changer le mot de passe API ». » La phrase passe
  avant « n actions n'ont pas pu être synchronisées ».
  - Elle n'affirme aucune cause (« si ») : le même 401 vient d'un mot de
    passe d'API changé comme d'un jeton périmé côté FriRSS — ressaisir les
    identifiants répare les deux. Elle cite les libellés réels de chaque
    langue (titre des Préférences, section Flux, `servers.changeCredentials`),
    ce que `OfflineBanner.test.tsx` vérifie dans les 10 locales. ⚠️ Une
    première version renvoyait à Préférences › Flux quand aucun champ n'y
    changeait le mot de passe : il existe depuis (voir « Serveurs »).
  - **Moments du rejeu** : montage, `online`, changement de portée, et
    l'enregistrement de nouveaux identifiants sur le serveur actif ; pas
    d'essai périodique.
  - **Elle tombe** dès qu'un rejeu fait passer une action, au changement de
    portée (le refus appartenait à l'autre serveur), dès que la portée active
    n'a plus rien en attente (`pendingPatch` : geste direct qui règle la
    dernière action, rejeu qui trouve la file vide), et à l'enregistrement de
    nouveaux identifiants — elle restait jusqu'au rechargement.
  - **Elle n'est posée** que si la session du rejeu est encore active à ce
    moment : une bascule pendant l'écriture finale de la file affichait le
    refus du serveur quitté sur le suivant.
- **Ce que la préparation range, et ce qu'une vue sert hors ligne**
  (`prepareOffline`, `offlineList`, `offlineViewList` dans
  `src/lib/viewLists.ts`, tests `feedStore.offlineLists.test.ts`,
  `feedStore.viewLists.test.ts`).
  - **La préparation range sous sa propre clé** (`<portée>|<flux>:prepared`,
    `preparedListKey`), qu'aucune visite ne réécrit, où un geste ne change qu'un
    champ, et qu'elle remplace
  entièrement à chaque passage : les articles de la durée choisie (30 jours par défaut),
    au plus 400 (`PREPARED_MAX`, ses 8 pages), sans page suivante. Une ligne
    purgée par le serveur en sort, et la liste ne peut pas croître. ⚠️ Sous la
    clé de la vue (première version), trois défauts : une liste exacte périmée
    passait devant elle, un `[]` de la semaine passée annonçant « tout est lu »
    avec un badge à 20 ; une visite en ligne la ramenait à 50 lignes ; et la
    fusion avec la liste rangée (`mergePreparedList`, retirée) la faisait
    croître sans borne, 1 399 lignes en un an sur un flux de 120.
    `parseViewKey` ne la lit pas : ce n'est pas une vue. Le retrait d'un flux et
    la déconnexion l'emportent comme les autres (`withoutSource`,
    `ownedByAccount`, par préfixe). Un passage sans article écrit une liste
    vide, qui ne compte pas à la lecture : un flux calme n'efface pas ce qu'on a
    lu de lui.
  - **Ce qu'une vue sert, une seule fonction pure** (`offlineViewList`), dans le
    chemin d'échec de `loadArticles` et la recherche hors ligne :
    - **Base** : la liste exacte de la vue ; sans elle, la première de
      `fallbackSources` qui existe (Non lus : « Tous » dans les deux ordres, puis
      son ordre inverse ; les autres filtres : leur ordre inverse). Favoris et À
      lire plus tard ne se déduisent pas de « Tous ».
    - **Si la préparation est plus récente que la base** (`cachedAt`, ou la date
      du cache mémoire), c'est elle la base. Une liste venue de l'autre ordre
      lui cède le pas quelle que soit sa date : elle ne montre pas le même
      morceau du flux.
    - **Sinon la base reste, et la préparation la prolonge**, seulement si elle a
      une page suivante, et seulement par les lignes qui viennent APRÈS sa
      dernière (`rowsPast`, par identifiant d'entrée). Une base sans page
      suivante dit qu'il n'y a plus rien, à une date postérieure à la
      préparation : une liste vidée après elle reste vide, et une liste Non lus
      complète ne récupère pas des lignes lues depuis. Une ligne absente AU
      MILIEU de la base a été vue, puis perdue (un ✓ sous Non lus, une purge) :
      la rendre ressusciterait un article lu.
    - **Filtre `!read` sous Non lus**, sur la liste recalée (file et registre,
      voir plus bas), l'article ouvert excepté. Ordre de la vue : une liste
      venue de l'autre ordre se retourne plutôt que de se trier, `published`
      n'est pas l'ordre d'insertion de FreshRSS.
    - Une liste entièrement filtrée reste une réponse : « tout est lu », pas un
      échec. Une liste construite ne promet jamais de page suivante.
  - **Pour une même source, la mémoire d'abord**, le disque seulement si elle
    manque : un « Tout lu » de l'accueil patche la première et pas les listes
    des flux sur le second. ⚠️ « La plus fournie » allait à contre-sens : sous
    Non lus, la liste la plus à jour est la plus courte. Dix articles lus
    s'affichaient non lus avec un badge à 0.
  - **Une vue construite ne se range jamais sous sa clé exacte** (`rebuiltViews`,
    `persistCurrentView`) : elle s'y figeait, tronquée, au premier geste, et la
    préparation suivante ne l'atteignait plus. Elle reste en mémoire, pour se
    rouvrir sans attente, marquée pour n'y être jamais lue comme une vraie liste,
    et la première vraie réponse la rend à sa clé. Les gestes faits dessus
    passent par la file, rejouée à chaque service.
  - **Un geste se reporte sur les listes gardées** (`reportOnLists`,
    `listsPatch`) : la préparée de son flux, ses huit listes exactes, les huit
    de l'accueil. À la mise en file (avec la valeur que la file a gardée, pas
    celle d'un ancien geste qui échoue tard) et à la confirmation en direct
    (sauf si un geste plus récent a déjà pris la main) ; retiré si le rejeu
    abandonne l'action (`sourceId`, gardé dans l'action, et `before`, l'état
    d'avant le premier geste : après « lu » puis « non lu » fusionnés, le contraire
    de la valeur serait « lu », que personne n'a voulu). Les vues en mémoire
    suivent, `offlineList` les lisant avant le disque. « Marquer au-dessus / en
    dessous » fait de même une fois confirmé (`reportRangeRead`), par plage sur
    les flux touchés, lignes préparées non chargées comprises. Une seule transaction
    IndexedDB, lecture comprise : une liste fraîche rangée entre une lecture et
    une écriture séparées serait écrasée par la vieille. **Sans la redater** :
    la date dit quand la liste a été lue. Sans ce report, un geste ne vivait que
    dans la vue où il était fait : les articles lus pendant un trajet, ou en
    ligne depuis l'accueil, revenaient sous Non lus au trajet suivant.
    **Limite assumée** : les listes de catégorie ne le reçoivent pas (les
    trouver depuis un flux demanderait de les parcourir toutes) ; elles suivent
    à leur prochaine lecture, et « Tout lu » garde son traitement à part.
  - **Favoris et À lire plus tard perdent aussi leurs lignes** (`offlineViewList`) :
    une ligne qui n'est plus favorite ou n'a plus l'étiquette sort de la vue,
    comme une ligne lue de Non lus, sauf l'article ouvert.
  - **Les listes rangées par l'ancienne version** (clé `:all` préparée, `:oldest`
    servie à l'envers) restent lisibles comme listes exactes, cèdent le pas à
    une préparation plus récente, et partent par éviction (30 jours).
  - **L'éviction (30 jours, 90 si c'est la durée choisie) attend le réseau** (`warmOfflineCache` pour les
    listes, `hydrateExtractCache` pour les articles complets) : après un mois
    hors ligne, relancer l'app effaçait la seule lecture disponible
    (`feedStore.evictOffline.test.ts`, `extractCache.test.ts`).
  - **La préparation à l'ouverture** (au plus une par heure) ignore une heure
    notée dans le futur par une horloge en avance (`App.offlinePrep.test.tsx`).
  - **Rien à l'écran ne dit qu'une liste est construite** : le bandeau hors ligne
    couvre déjà la situation.
  - **Limites** : le cache mémoire est redaté par un geste, pas seulement par
    une lecture : une ligne lue ailleurs peut faire passer une liste mémoire
    plus ancienne devant la préparation, jusqu'à la relance de l'app. Une
    préparation plus récente que la base ne reprend pas les
  lignes plus vieilles que la durée choisie que la base avait vues. Une ligne ✓ en toute fin
    de liste exacte, juste avant sa coupure, peut revenir de la préparation. Une
    ligne confirmée en ligne après la préparation est inconnue d'elle : sur une
    vue dont elle est la base, seul le registre (5 minutes) la couvre.
- **Choisir ce que la préparation garde** (`src/lib/offlineChoice.ts`,
  `OfflineChoices.tsx`, `feedStore.offlineChoice.test.ts`). Deux réglages
  **propres à l'appareil**, comme « Mettre à jour automatiquement à
  l'ouverture » (`frirss_offlineDays`, `frirss_offlineExcluded`, absents de
  `UI_SYNC_KEYS`) :
  - **Jours gardés** : 7, 14, 30 (défaut) ou 90. Le plafond de 400 articles
    par flux (`PREPARED_MAX`) ne change pas : un flux bavard n'a pas plus
    d'articles à 90 jours qu'à 30.
  - **Catégories téléchargées** : on range les catégories **écartées**, par
    serveur (deux serveurs donnent le même identifiant à deux catégories).
    Une catégorie créée plus tard se télécharge donc d'office. Les flux sans
    catégorie ont leur ligne. Renommée dans FriRSS, une catégorie garde son
    choix (`moveOfflineCategory`) ; supprimée, elle le perd. ⚠️ Renommée
    depuis FreshRSS, elle revient téléchargée : son identifiant est son nom,
    rien ne distingue un renommage d'une création.
  - **Les choix sont lus une fois, au départ.** Changés pendant une
    préparation, ils valent pour la suivante.
  - **Ce qu'un choix réduit libère, au passage suivant** : la liste préparée
    (vidée pour une catégorie écartée), les articles complets
    (`dropExtracts`) et, si la préparation va au bout, les images
    (`pruneImages`). Jamais l'article complet d'un extrait épinglé, d'un
    favori, d'un « À lire plus tard », d'un article dont un geste attend dans
    la file, ni de l'article ouvert. La file d'actions n'est pas touchée. Un
    flux dont la lecture échoue garde tout.
  - **Sous 30 jours**, un article qui sort de la durée perd aussitôt son
    article complet. **À 30 et 90**, celui qui vieillit le garde le temps
    habituel ; seul part ce que la durée n'aurait jamais pris
    (`droppedByChoice`, quand on passe de 90 à 30).
  - **Rétention** (`retentionDays`) : listes et articles complets restent au
    moins 30 jours, 90 si c'est la durée choisie. Jamais moins de 30 : ils
    servent aussi à la lecture ordinaire, et une liste de favoris relue en
    échec une semaine serait partie.
  - **Les favoris hors du choix gardent leurs images déjà préparées**, sans
    téléchargement et comptées dans le budget. La préparation relit d'abord
    Favoris et « À lire plus tard » (`storeFavoriteLists`, partagé avec
    `warmOfflineCache`) : ces listes dataient du démarrage, et un favori posé
    depuis perdait ses images avec sa catégorie. Relecture en échec : les
    copies rangées, dans les trois ordres, et toute ligne dite favorite par la
    liste qu'on vide. Cela vaut aussi à 30 jours : un favori perdait les
    siennes en vieillissant.
  - **Limites** : les images suivent les 100 favoris et 100 « À lire plus
    tard » que garde `warmOfflineCache`. Le magasin d'articles complets est
    commun aux comptes : un article présent dans deux comptes du même
    navigateur est rendu pour les deux s'il n'est épinglé par aucun, et
    repris à la préparation suivante de l'autre.
- **Avancement visible dès le clic** : « Préparation… » puis « Lecture des
  flux : 12 sur 180 », puis les articles. Publié tous les cinq articles, et à
  chaque article quand il s'est passé une seconde : cinq extractions lentes
  laissaient le compteur à zéro. Une seule région `role="status"`, toujours
  montée, annonce le départ, chaque quart, « Arrêt… », l'attente du serveur et
  le bilan, pas chaque article.
- **Bilan juste quand ça ne va pas au bout** (`offlinePrep.stopped`, `failed`,
  `feedsFailed`) : arrêtée avant le premier article, aucun flux lisible (ou
  flux pas encore chargés), erreur imprévue, ou « 3 flux n'ont pas pu être
  lus ». Réseau coupé pendant les listes, ou FreshRSS en panne : elle disait
  « Hors ligne prêt (0) ». Coupée du réseau, elle n'essaie plus chaque flux.
- **Onglet Hors ligne** (1.8.0, `OfflineTab.test.tsx`) : sans réseau, le bouton
  « Préparer » est inactif et le dit (`offline.needsNetwork`) —
  `prepareOffline` ne fait rien hors ligne, le clic tombait dans le vide ;
  « Vider les images » se confirme (`ConfirmDialog`) ; « Images supprimées »
  ne vaut que pour le vidage qu'on vient de faire et s'efface au retour sur la
  section (il restait affiché pour toujours).
  **Annuler et durée restante** (1.9.0, idées de la campagne : ~40 min pour
  6 000 articles, sans sortie ni repère). Pendant une préparation, manuelle ou
  automatique, « Annuler » (`cancelOfflinePrep`) l'arrête entre deux flux ou
  entre deux articles — l'article en cours va au bout, d'où « Arrêt… ». Une
  annulation compte comme une interruption : listes déjà rangées gardées,
  **aucun retrait final** d'images ; le rapport dit « Préparation arrêtée :
  N sur M articles » (`offline.cancelledReport`, au pluriel de M), jamais
  « Hors ligne prêt ». « Annulée » ne se dit que d'une boucle **arrêtée sur
  la demande** (`stoppedOnCancel`) : « Annuler » touché pendant le dernier
  article laisse la préparation aller au bout, et elle se dit finie, retrait
  final compris.
  **Le focus suit le bouton qui remplace l'autre** (second round) :
  « Préparer », désactivé dès le clic, et « Annuler », démonté à la fin,
  renvoyaient le focus sur la page. « Préparer » le donne à « Annuler » ;
  « Arrêt… » est le même bouton, inerte par `aria-disabled` (un `disabled`
  lâcherait le focus) ; à la fin de la préparation, annulée ou non, un focus
  resté sur « Annuler » revient à « Préparer » (relevé au démontage du
  bouton, par sa référence). Un focus posé ailleurs n'est pas déplacé.
  La durée restante (`src/lib/offlinePrepEta.ts`) extrapole le rythme
  OBSERVÉ de la phase des articles (`offlinePrep.startedAt`) sur ce qui reste,
  arrondie à la minute supérieure, en heures au-delà d'une heure (« 2 h » pour
  une heure ronde, `offline.etaWholeHours`, jamais « 2 h 0 min » ; la phrase
  se choisit dans `etaMessage`) ; elle se tait
  avant 10 articles et 5 s de mesure, et pendant la lecture des listes
  (`OfflineTab.test.tsx`, `feedStore.prepareOffline.extract.test.ts`). Elle
  suit le rythme du moment : les articles déjà extraits passent vite, donc
  l'estimation peut s'allonger en route.
  **Les articles refusés parce que l'extracteur du serveur était occupé
  sont redemandés dans le même passage** (limites restantes du second round,
  `src/lib/prepBusyRetry.ts`, `feedStore.prepareOffline.extract.test.ts`).
  Un 503 `busy` (`ExtractorBusyError` : la file du serveur, cinq analyses de
  10 s au plus, quatre par compte, était pleine — d'autres comptes, ou
  d'autres appareils)
  laissait l'article sans article complet jusqu'à la préparation suivante.
  Les refusés sont mis de côté et redemandés **en fin de passage**, après
  une attente courte et croissante (`PREP_BUSY_RETRY_DELAYS_MS`, 5 s puis
  10 s), **deux fois au plus** ; seul ce refus-là est repris (un délai
  d'analyse, un plantage, une page refusée attendent la préparation
  suivante, ou ne sont plus demandés). Un article mis de côté **n'est pas
  compté comme fait** tant que sa reprise n'est pas réglée : la barre ne
  touche pas son bout et la durée restante le compte dans ce qui reste.
  « Annuler », une coupure ou un changement de serveur interrompent
  l'attente dans le quart de seconde (`waitUnless`) — une annulation pendant
  l'attente se dit annulée, sans retrait final. **Un flux en échec à la
  lecture des listes n'empêche pas la reprise** (troisième round 1.9.0) :
  deux drapeaux distincts, `interrupted` (la préparation n'a pas tout vu,
  donc aucun retrait final d'images) et `halted` (elle a été arrêtée :
  coupure, changement de serveur, « Annuler »). Seul le second coupe la
  reprise ; le premier la coupait aussi, et un seul flux en panne laissait
  tous les refusés sans article complet. Les images de l'extrait
  obtenu entrent dans le même budget — global, et par article pour les deux
  passages réunis —, sans compter deux fois celles déjà préparées pour
  l'article au premier passage ; un appareil plein ne
  redemande rien (l'article est compté fait).
  **L'attente se dit, et le compte rendu ne ment pas** (idée du troisième
  round 1.9.0, `OfflineTab.test.tsx`,
  `feedStore.prepareOffline.extract.test.ts`). Pendant l'attente d'une
  reprise (jusqu'à 15 s), `offlinePrep.waitingServer` porte le nombre
  d'articles en attente et l'onglet dit, à la place de la durée restante,
  que le serveur est occupé et qu'ils seront redemandés dans quelques
  secondes (`offline.waitingServer`, `role="status"`) ; la préparation
  semblait figée. `offlinePrep.missingFull` compte les articles **faits sans
  l'article complet qu'ils devaient ouvrir** : extraction en échec, refus
  pour occupation après les reprises, appareil plein. Ne comptent pas : un
  flux réglé « Article complet : Non » (il s'ouvre sur le contenu RSS, comme
  en ligne) et un article qui garde un extrait d'une version antérieure (il
  s'ouvre dessus). `offlinePrep.wantFull` compte les articles faits qui
  **devaient** s'ouvrir en article complet — c'est la base du bilan, pas
  `done`. Le rapport, selon le cas :
  - **arrêtée** (« Annuler », réseau coupé, changement de serveur : `cancelled`
    ou `done < total`) : « Préparation arrêtée : X sur N articles »
    (`offline.cancelledReport`), jamais « prête » ;
  - **finie, un article complet manquant** : « Hors ligne prêt : N articles,
    dont K sur W avec l'article complet attendu » (`offline.doneMissing`,
    K = W − manquants) ;
  - **finie, rien ne manque** : « Hors ligne prêt (N) ».
  Puis une ligne dit combien s'ouvriront avec le contenu RSS et que la
  préparation suivante redemandera leur article complet
  (`offline.missingFull`, aussi sous un rapport d'arrêt). Avant,
  « Hors ligne prêt (6) » s'affichait quand aucun article complet n'avait
  été obtenu ; puis (première correction) « K articles complets sur N »
  comptait comme complets les articles d'un flux réglé « Non » (K = faits −
  manquants) et se lisait aussi sur une simple interruption (relecture du
  troisième round).
- **Ce qui est gardé pour le hors ligne est rangé par compte et par serveur**
  (1.8.0, `offlineScope` dans `feedStore.ts`, `feedStore.scope.test.ts`) :
  `viewKey` et `viewIdentity` commencent par `user@serveur`, donc le cache
  mémoire, les listes de `frirss-offline` et chaque garde « même vue » aussi ;
  la barre latérale est rangée sous `user@serveur|subscriptions`. ⚠️ Jusque-là,
  après une déconnexion, le compte suivant voyait les abonnements et
  l'accueil du précédent (durablement s'il était hors ligne), un serveur
  servait hors ligne les listes d'un autre (`feed/12` y désigne un autre
  flux), et la réponse d'un serveur quitté s'affichait sur le nouveau et
  entrait dans ses caches. Les étiquettes et compteurs spéciaux se gardent de
  même. **La déconnexion vide les listes et la barre latérale du compte qui
  part** (`clearOfflineViews('7@')`, tous ses serveurs, `ownedByAccount`), pas
  le texte des articles complets : ce magasin est commun aux comptes, et un
  extrait y reste 30 jours, plus longtemps s'il est épinglé. Rien n'en apparaît au compte
  suivant, mais sur un appareil partagé, seul l'effacement des données du site
  l'enlève. Elle vide aussi
  les clés sans portée d'avant 1.8.0, et le cache mémoire ; la file d'actions
  reste, rangée par compte. **Rien ne se range sans compte** (1.12.0,
  `listPut` et `subsPut`, `feedStore.sessionEndedOffline.test.ts`) : une
  session fermée par le serveur déconnecte au 401 d'un geste (ouvrir un
  article, poser une étoile), et le retour arrière de ce geste rangeait la
  liste affichée, 50 articles avec leur contenu, sous `@|:all`, où aucune
  déconnexion ne la retirait. Les clés `@…|` laissées par une version
  précédente partent à la déconnexion suivante. ⚠️ Elle vidait tout : la base est commune à tous
  les onglets, et un onglet resté sur un ancien compte effaçait en se
  déconnectant les vues hors ligne du compte ouvert à côté. Le compte vient du
  jeton d'abord (`jwtUserId`, comme `prefsSync`), puis de `backendUser` : au
  retour SSO, `backendUser` est nul tant que `getMe` n'a pas abouti.
  **Les images préparées portent la liste des portées qui les gardent**
  (`X-FriRSS-Scope`, séparées par des virgules, chacune encodée par
  `encodeURIComponent` ; une valeur simple `7@1` se lit pareil —
  `entryScopes`). Une image déjà préparée qu'une préparation reprend reçoit la
  portée de celle-ci (entrée réécrite, octets copiés tels quels,
  `rewriteScopes`), une image sans étiquette (d'avant 1.8.0, ou reprise du
  cache d'affichage) aussi. Le balayage d'une portée retire seulement SA
  marque d'une image qu'une autre garde encore, et n'efface l'image que quand
  plus aucune portée ne la garde ; une image sans étiquette que personne n'a
  reprise est effacée par n'importe quel balayage, comme avant. La marque
  coûte une réécriture de l'entrée entière, corps compris : elle n'est pas
  tentée sur un appareil déclaré plein (même règle que l'adoption), et un
  refus de quota pendant la réécriture déclare l'appareil plein (`full`),
  comme toute autre écriture. Dans les deux cas l'image reste telle quelle et
  lisible, mais **la marque de la portée qui prépare n'est pas posée** : elle
  la compte dans son budget et son propre balayage n'y touche pas, mais le
  balayage de l'autre portée peut l'effacer dès que celle-ci n'en veut plus —
  contrepartie voulue de « rien ne s'écrit sur un appareil plein ».
  ⚠️ **Une fois après la mise à jour** : seules les images
  qu'une portée **reprend** reçoivent une étiquette. Si le serveur 2 prépare
  le premier, son balayage efface les images préparées en 1.7 pour le
  serveur 1, encore sans étiquette, qu'il n'a pas reprises ; le serveur 1 les
  retélécharge à sa préparation suivante. Seulement avec plusieurs serveurs
  ou comptes sur le même navigateur.
  ⚠️ **Limites assumées** : les images d'une portée qui ne reviendra plus
  (serveur retiré, compte supprimé) ne sont plus balayées par personne —
  « Vider les images » les retire, il vide les deux caches entiers ; et le
  budget ne compte que les images de la portée qui prépare : avec N portées,
  le cache des préparées peut atteindre N × le budget.
- **La préparation fige sa portée au départ** (`prepareOffline`,
  `feedStore.prepareOffline.test.ts`) : une bascule de serveur ou une
  déconnexion en cours de route l'interrompt comme une coupure de réseau
  (`interrupted`) — pas de liste écrite sous une autre portée, pas de
  balayage final, images étiquetées de la portée de départ. Relue en route,
  la portée étiquetait les images suivantes du serveur 1 « serveur 2 », puis
  le balayage tournait sous le serveur 2 avec la liste du 1 et effaçait toutes
  les images préparées pour le 2.
- **Un extrait épinglé perd son épingle** quand l'article n'est plus ni favori
  ni à lire plus tard **pour la portée qui l'avait épinglé** (1.8.0,
  `unpinExtractsExcept(keep, scope)` / `dbUnpinExcept`, appelé par
  `warmOfflineCache`, `feedStore.unpin.test.ts`, `extractStore.test.ts`) : il
  revient alors sous la rétention normale de 30 jours. Rien ne désépinglait —
  un article sorti des favoris gardait son extrait pour toujours.
  L'enregistrement porte `pinScopes`, la liste des portées qui l'épinglent
  (`pinnedFor` / `unpinnedFor`) : il reste épinglé tant qu'une portée le
  garde. ⚠️ Le magasin d'extraits est commun à tous les comptes et serveurs,
  indexé par identifiant d'article : sans portée, le réchauffage d'un serveur
  désépinglait les favoris de tous les autres, et le démarrage suivant
  (`dbEvictOlderThan`) supprimait justement les plus anciens. Un épinglage
  d'avant 1.8.0, sans portée, n'est jamais désépinglé ; la première portée qui
  le réépingle l'adopte. Seulement quand les deux listes ont été lues en
  entier (au-delà de 100 favoris, la liste est tronquée et désépinglerait ce
  qu'elle n'a pas vu).
- **La préparation de fond attend le serveur** (1.12.1, `warmAfterLoad`,
  `feedStore.warmAfterLoad.test.ts`) : flux non lus (3 s au moins après
  l'ouverture), puis favoris et « À lire plus tard » (4 s), une fois abonnements et
  compteurs lus. À heure fixe, un FreshRSS plus lent n'avait encore donné aucun
  compteur : aucun flux préparé de toute la session. Un serveur choisi ensuite
  est préparé aussi (`resetAndReload`). Une liste attendue par le lecteur passe
  devant (`loading`). Quitter le serveur ou la session l'annule.
- **Mémoire des articles complets** : 80 au plus, le plus ancien sort. Remplie au
  démarrage du plus récent au plus ancien, elle sortait le plus récent d'abord
  (1.12.1, `hydrateExtractCache`).
- **Une liste vide s'écrit aussi** (1.12.1, `warmOfflineCache`) : le dernier
  favori retiré ailleurs revenait dans Favoris hors ligne. Une lecture en échec,
  ou une réponse sans liste, ne touche à rien (`feedStore.unpin.test.ts`).
- **Une étiquette posée depuis une catégorie entre dans sa liste gardée**
  (1.12.1, `toggleArticleLabel`, `feedStore.labelKept.test.ts`), comme un favori.
- **Le réchauffage relève ses clés et sa portée avant ses attentes**
  (`warmOfflineCache`) et n'écrit rien si la portée a changé entre-temps : les
  favoris du serveur quitté étaient rangés sous le nouveau, ou sous `@` après
  une déconnexion — réécrits après l'effacement des vues du compte parti.
- **Les deux bases IndexedDB (`frirss`, `frirss-offline`) se rouvrent seules**
  (`src/lib/idbConnection.ts`, 1.8.0, `idbConnection.test.ts`) : la connexion
  est oubliée sur `close` (le navigateur a effacé le stockage du site), sur
  `versionchange` (un autre onglet migre), sur un échec d'ouverture et sur une
  transaction refusée pour connexion fermée (`InvalidStateError`, ou
  `UnknownError` sous Safari — « Connection to Indexed Database server lost »,
  supposé d'après la littérature, non vu sur un iPhone). `reset(db)` n'oublie
  que la connexion fautive : un échec sur l'ancienne ne jette pas une
  réouverture déjà en cours. ⚠️ Avant,
  elle était gardée pour toujours : après un effacement, chaque lecture et
  écriture échouait en silence jusqu'au rechargement — extraits non gardés,
  **file des actions hors ligne perdue**. Vu sur Android : Chrome a effacé
  caches ET bases du site (pas le `localStorage`) au milieu d'une préparation,
  le disque de l'appareil étant presque plein ; le budget d'images, calculé
  sur le quota annoncé (13,8 Go), dépassait l'espace réellement libre.
- **Une préparation demande un stockage protégé et ménage un disque plein**
  (1.8.0, `feedStore.prepareOffline`, `imageCache.cacheImages`) :
  `navigator.storage.persist()` quand l'utilisateur clique « Préparer »
  (`userInitiated`), sans l'attendre — jamais depuis la préparation
  automatique de l'ouverture, car Firefox affiche une demande ; Chrome et
  Safari l'accordent sans rien demander à une app installée, et une fois
  accordé il vaut aussi pour les préparations automatiques. Un stockage
  protégé n'est pas effacé par le navigateur quand l'appareil manque de
  place. La première écriture refusée pour `QuotaExceededError` (`full`)
  arrête les téléchargements d'images ET les nouvelles extractions (rien ne
  s'enregistrerait), mais la préparation va au bout : `cacheImages` (y compris
  pour la suite de l'article qui a heurté le quota) puis les articles suivants
  (`noFetch`) retrouvent sans rien télécharger les images déjà préparées,
  gardées et comptées dans le budget comme d'habitude — sans quoi le retrait
  final, le seul qui libère de la place (articles de plus de 30 jours, ou
  au-delà du budget), les ôterait
  (`offlinePrep.deviceFull`, affiché « arrêté : plus de place sur
  l'appareil », `offline.imagesDeviceFull`). ⚠️ Un premier essai arrêtait toute
  la préparation : sans retrait final, l'appareil restait plein, et la
  préparation automatique butait au premier article chaque heure. Le budget
  reste calculé sur le quota annoncé, qui peut dépasser l'espace libre réel :
  ces deux mesures en limitent la conséquence, elles ne le corrigent pas.
- **Deux caches d'images** (1.8.0) :
  - `frirss-images` (`IMAGE_CACHE_NAME`) : ce que la route Workbox garde à
    l'affichage. **Plafonné à 500 entrées** et 30 jours, vidé en entier par
    Workbox sur une erreur de quota (`purgeOnQuotaError`). Réponses surtout
    **opaques** : taille illisible, et Chromium en compte ~7 Mo chacune.
    Le plafond était de 6 000 : 12 Go comptés pour 1 689 images.
  - `frirss-offline-images` (`PREPARED_IMAGE_CACHE_NAME`) : les images de la
    préparation, écrites par `cacheImages` seul. Ni plafond ni purge : le
    **budget**, le **retrait de fin de préparation** (`pruneImages`) et
    « Vider les images » (qui vide les deux) sont les seules sorties.
  - La route lit son cache, puis **se replie** sur celui des préparées
    (`preparedImageFallback`, `src/lib/swImageFallback.ts`, placé après le
    plugin d'expiration dans `vite.config.js`). ⚠️ workbox-build recopie le
    code de ce plugin dans `sw.js` : il ne doit rien importer, d'où le nom du
    cache écrit en littéral — son test le compare à la constante.
  - **Pourquoi la séparation** : avant, les deux vivaient dans
    `frirss-images`. Workbox inscrit dans son suivi d'expiration toute entrée
    qu'il SERT (`cachedResponseWillBeUsed` → `updateTimestamp`) : une image
    préparée, affichée une fois en ligne, entrait dans le plafond et pouvait
    être évincée par les suivantes ; et la purge sur quota emportait tout.
  - **Budget** : les octets d'une image déjà préparée et gardée
    (`sizes`, une taille par image) comptent comme ceux d'une nouvelle, sinon le cache
    dépassait le budget d'une préparation à l'autre.
  - **Retrait** : à la fin d'une préparation qui a vu **toute** la liste,
    `pruneImages` retire ce qu'elle n'a pas gardé (article sorti de la durée
  choisie, catégorie écartée,
    au-delà du budget). Jamais après une préparation coupée par le réseau, par
    un cache impossible à ouvrir ou par une erreur, ni quand la liste d'un
    flux n'a pas pu être lue (FreshRSS en panne, 429, 504 : le flux sauté
    n'était pas « sorti des 30 jours », et une panne vidait tout), ni sans
    abonnements chargés, ni images désactivées (le réglage retrouve ce qui
    était préparé). ⚠️ Les clés du cache sont **normalisées** (`Request.url`) :
    les URL gardées le sont aussi avant la comparaison, sinon une image avec un
    accent, une espace ou un hôte en majuscules était retirée à chaque fois.
    `feedStore.prepareOffline.test.ts`, `imageCache.test.ts`.
  - **Jamais « en cours » pour toujours** : la préparation est enveloppée d'un
    `finally` qui la clôt sur une erreur imprévue (import dynamique
    introuvable après un déploiement, IndexedDB).
  - **Reprise des versions précédentes** : une image préparée restée dans
    `frirss-images` (lisible, sous l'URL d'un autre site) est **déplacée**
    sans retéléchargement quand une préparation la redemande — sauf sur
    appareil plein : déplacer est une écriture, que le quota refuserait ;
    elle reste alors dans `frirss-images`. Un refus de quota pendant ce
    déplacement arrête les téléchargements comme un autre (`full`).
  - **Une image commune à plusieurs articles pèse une fois** dans le budget
    (`sizes` du résultat de `cacheImages`, `keptImages` dans `prepareOffline`).
    Comptée à chaque article (logo, avatar), elle atteignait le budget trop
    tôt, et le retrait ôtait les images des articles suivants. Une image non
    tentée faute de place n'est pas comptée en échec (« certains sites
    refusent… » serait faux).
- **Ce que l'onglet compte** (1.8.0, `cachedImageStats` dans
  `imageCache.ts`) : le nombre d'images des deux caches, dont les
  **préparées** avec leur taille réelle — écrite à la préparation dans
  l'en-tête `X-FriRSS-Bytes`, lue dans le corps pour une entrée plus
  ancienne. Les images préparées d'une version précédente, encore dans
  `frirss-images`, y sont reconnues et comptées comme préparées.
  Le chiffre de `navigator.storage.estimate()` est présenté comme « Espace
  compté par le navigateur », avec une note dès qu'il y a des images opaques :
  Chromium compte environ 7 Mo par réponse opaque, d'où 12 Go annoncés pour
  1 689 images. **Ne jamais le présenter comme l'espace occupé.**
  `formatBytes` prend l'unité (`imagesMb`, `imagesGb`) et le séparateur
  décimal de la langue.
- **« Hors ligne » se vérifie** (1.12.1, `src/lib/network.ts`) :
  `navigator.onLine` à faux se trompe parfois. Vu sur iPhone et iPad simulés :
  Safari l'annonce alors que le serveur répond, et le bandeau restait affiché,
  « Aléatoire » et la recherche fermés, rien de gardé pour plus tard. Toute l'app
  lit `isOffline()` ; `watchNetwork()`, posé avant le rendu, demande
  `/api/health` quand le navigateur se dit hors ligne : au démarrage (800 ms
  d'attente au plus avant d'afficher), à l'événement `offline`, au retour dans
  l'onglet, puis toutes les 30 s tant que le doute dure et que l'onglet est
  visible. Annoncé en ligne, aucune demande.
  - Seul le JSON `status: ok` de FriRSS compte, pas la page d'un portail.
    L'adresse n'a jamais servi (`?n=…`) : Firefox « hors connexion » ressert
    sinon ce qu'il a gardé. `proxyAddress.ts` lit exprès `navigator.onLine`.
  - Un changement est redit par les événements `online` / `offline` de la
    fenêtre : bandeau, envoi des gestes en attente et icônes suivent sans code
    à part. Tests : `network.test.ts`.
- **Le bandeau « Hors ligne » est une rangée de la coquille**, montée dans
  `App.tsx` sous la bande safe-area (les trois dispositions) : il pousse
  l'en-tête vers le bas. ⚠️ Il a été `position: fixed; top: 0` jusqu'en
  1.6.0 : sur Android, sans safe-area où se loger, il recouvrait l'en-tête
  mobile en entier (mesuré à 320 px : 44 px sur 44, recherche et filtres
  invisibles — discussion #19). « Cliquable au travers » ne sauvait rien :
  on ne clique pas ce qu'on ne voit pas. `OfflineBanner.test.tsx` vérifie
  que la feuille de style ne le refixe pas.
- **Un seul remplisseur PROXIFIÉ, et un cache à lui** : la préparation
  (`feedStore.prepareOffline` → `imageCache.cacheImages`, seul `cache.put()`
  explicite du projet, dans `frirss-offline-images`). Le choix des images y vit dans `articleImageUrls()`,
  exporté par `offlineImages.ts` et testé à part — c'était un helper privé du
  store. Le budget d'images (`imageBudget`) ne concerne que ce chemin-là.
- **Une requête d'image du proxy (`X-Proxy-Image`) ne relaie qu'une image,
  bornée** (`server/routes/proxy.ts`, `MAX_PROXIED_IMAGE_BYTES` = 25 Mio,
  `isImageLikeType`) : un type qui n'est ni `image/*` ni absent ni
  `application/octet-stream` répond 415, une longueur annoncée au-delà du
  plafond 413, et un corps sans longueur est coupé au plafond (le statut est
  déjà parti). Une réponse en erreur ne relaie que son statut, sans corps. Les
  redirections suivies par `fetchUpstream` libèrent leur corps, et le jeton
  FreshRSS ne suit que la même origine ou la montée http → https sur le même
  hôte (ports par défaut). Le client garde chaque réponse ENTIÈRE en mémoire (blob axios)
  avant le `cache.put()` : sans cette borne, une `<img src>` vers une vidéo ou
  un flux de webcam remplissait l'onglet pendant les 60 s de l'échéance totale.
  Protection posée en 1.8.0 à côté du correctif du repli d'extraction (même
  mécanisme, voir « Extraction du contenu complet ») ; ce cas-ci n'a pas été
  vu en direct. `proxyImageBounds.test.ts`.
- **L'autre remplisseur ne passe pas par le backend** : la route Workbox
  elle-même, quand le navigateur charge une image. C'est vrai du rendu d'un
  article, et donc du réchauffage en avant (`heroWarm.ts`, 1.4.10), qui charge
  l'image d'en-tête des dix articles suivants sur une `new Image()` détachée —
  aucune requête proxifiée, aucun budget consommé. La version proxifiée de ce
  réchauffage, essayée plus tôt dans le même cycle, bloquait le balayage sur
  iPhone : voir « Extraction du contenu complet ».
- **Spec** : `docs/superpowers/specs/2026-08-18-offline-images-design.md`
- **Piège majeur** : **récupérer une image ne la met pas en cache**. La route
  Workbox filtre sur `request.destination === 'image'`, ce qu'un `fetch()`
  programmatique ne produit pas. Et nginx envoie `connect-src 'self'`, donc un
  `fetch()` cross-origin est bloqué. Les images passent donc par le **proxy
  backend** puis un `cache.put()` explicite sous l'URL d'origine.

### File d'actions hors-ligne
Les actions faites sans réseau (lu, favori, à lire plus tard, étiquettes) sont
mises en file et rejouées au retour.

- **Où** : `src/lib/actionQueue.ts`
- **Ce qui lance un rejeu** : l'ouverture de l'app, l'événement `online`, le
  retour de la portée (connexion, changement de serveur), la réparation du mot
  de passe d'API, et, pour les actions **restées sans réponse** seulement, tout
  relevé des compteurs qui aboutit (voir *Un relevé qui aboutit reprend*).
- **Piège** : ces départs peuvent tomber ensemble. Sans garde, deux passes se chevauchaient, envoyaient chaque action
  deux fois, et la plus lente réécrivait la file de la plus rapide. Les appels
  concurrents attendent maintenant la même exécution (`replayInFlight`).
- **Un aller-retour hors ligne ne laisse rien en file** (`mergeAction`,
  `unsent`) : poser puis retirer « À lire plus tard » (ou lu, favori, une
  étiquette) sans réseau ramène l'état d'avant, et l'action disparaît. Gardée,
  elle était rejouée au retour et effaçait ce qu'un autre appareil avait posé
  entre-temps. Seulement quand aucun des gestes n'est parti : le navigateur se
  disait hors ligne au moment de l'envoi (`Gesture.offline`, relevé dans
  `inOrder`). Une action entrée en file après un 5xx ou un délai dépassé a pu
  atteindre FreshRSS, et une action que le rejeu a commencé d'envoyer aussi :
  l'état final est alors renvoyé, comme avant (`actionQueue.test.ts`,
  `feedStore.offlineRoundTrip.test.ts`). **La marque vit en mémoire
  seulement**, comme `seq` : `loadQueue` la retire à la relecture. La file
  n'est rangée qu'en fin de rejeu ; une app tuée (ou une PWA suspendue)
  pendant un envoi relisait « jamais partie » pour une action que FreshRSS
  avait reçue, et le geste contraire, fait hors ligne après la relance, la
  retirait sans rien renvoyer. Un aller-retour coupé par une relance est donc
  rejoué, ce qui est sûr ; un second onglet ne lit jamais la marque non plus.
- **La file rejoint toute liste servie, en un seul point** (`applyQueued`, dans
  `reconcile` pour les réponses du serveur, dans `offlineList` pour le disque et
  le repli, dans `prepareOffline`). Une action en attente n'est pas encore sur le
  serveur, et personne ne la portait sur une liste : basculer de Non lus à Tous
  hors ligne repeignait la ligne, le badge tombait une seconde fois en la
  rouvrant, et en ligne après un 502 (le rejeu ne part qu'au montage et sur
  `online`) toute relecture la remettait non lue pour la session. Le double
  décompte tombe avec. Relancée hors ligne, l'app lit sa file avant de servir
  (`ensureQueue`). La file prend le relais du registre à la mise en file ; à
  l'envoi, le rejeu rend la main au registre (`noteConfirmed`) pour une lecture
  partie avant lui.
- **Les compteurs de non-lus sont gardés pour une relance hors ligne**
  (`keepCounts`, `restoreKeptCounts`, `countsGet`/`countsPut` dans
  `offlineStore.ts`, à côté des abonnements et sous la même portée) : chaque
  relevé du serveur (`loadSubscriptions`, `syncCounts`) les range. Relancée
  sans réseau, l'app ne montrait plus aucun compteur, ni dans la barre
  latérale ni dans l'en-tête de la liste. Au repli, les derniers compteurs
  reviennent, la file en attente appliquée (un article lu hors ligne ne compte
  plus ; ses étiquettes, que l'action ne porte pas, restent comptées comme le
  serveur les a vues), et le premier relevé en ligne n'annonce pas
  d'arrivées, comme au premier chargement (`feedStore.offlineCounts.test.ts`).
  **La copie suit aussi les gestes confirmés depuis ce relevé**
  (`src/lib/keptCounts.ts`, `feedStore.keptCounts.test.ts`) : article lu ou
  remis non lu, « Tout lu », étiquette posée, file partie au retour du réseau.
  Trois articles lus en ligne puis l'app fermée avant le relevé suivant
  (60 s au plus) comptaient encore à la relance hors ligne. Un geste en
  attente n'y entre pas : la file s'applique par-dessus, il compterait deux
  fois. Si un relevé arrive pendant l'envoi d'un geste, la copie garde ce que
  l'écran montre. **Réseau présent mais muet au lancement** : la lecture des
  abonnements peut mettre plus d'une minute à échouer, et un article ouvert
  entre-temps ne fait plus perdre les compteurs gardés (il créait une clé à
  0, prise pour un vrai compteur) ; les gestes encore en route sont comptés.
- **Les totaux de Favoris et d'« À lire plus tard » aussi** (copie
  `specialTotals`, mêmes règles) : relancée sans réseau, l'app les montrait à
  0, et une étoile posée affichait « 1 » au lieu de 6. Un total en échec garde
  sa dernière valeur. Réglage des totaux éteint : rien n'est demandé, la copie
  reste celle du dernier relevé. Leurs non-lus (`showSpecialUnread`) ne sont
  pas gardés.
- **La liste des étiquettes aussi** (`keepLabels`, `labelsGet`/`labelsPut`,
  même magasin et même portée, effacée avec les abonnements à la
  déconnexion) : chaque lecture réussie de `tag/list` la range, une
  suppression d'étiquette aussi. Relancée sans réseau, la barre latérale
  n'en montrait plus aucune, alors que leurs non-lus étaient gardés. Quand la
  lecture échoue et que rien n'est affiché, la dernière liste revient, avec
  le drapeau qui dit si le serveur compte leurs non-lus ; une lecture réussie
  entre-temps garde la main (`feedStore.offlineLabels.test.ts`).
- **Rangée par compte et par serveur** (1.8.0, `feedStore.scope.test.ts`,
  `feedStore.replayScope.test.ts`) : chaque action porte sa portée (`scope`,
  `user@serveur`, aussi dans sa clé) et n'est rejouée que sous elle — le même
  numéro d'article désigne un autre article ailleurs. **La portée est celle du
  geste**, relevée avant l'appel réseau (`gesture()`), pas celle de l'échec :
  l'échec arrive jusqu'à 75 s plus tard, et une bascule entre-temps rangeait
  l'action sous le serveur suivant. **Pas de rejeu sans session** (écran de
  connexion, session expirée). **La file finale est fusionnée** avec la file
  actuelle : une action mise en file pendant le rejeu (réseau instable) était
  écrasée par la liste des restes.
- **Le rejeu revérifie portée et session avant CHAQUE action**
  (`memeContexte()` dans `replayQueue`, comme `restoreUnread`) : jeton,
  serveur actif, portée et **génération de portée** (`scopeGeneration`,
  incrémentée à chaque changement de portée — elle ferme l'aller-retour
  1 → 2 → 1 pendant un envoi : les deux bouts voient le serveur 1, mais
  `editTag` construisait sa requête après avoir attendu le jeton d'écriture
  — jusqu'en 1.8, avant que le serveur ne signe —, et l'écriture était partie
  au 2). Si l'un a changé, il s'arrête, et l'action en cours
  et les suivantes restent intactes, tentatives comprises. **Le contrôle est
  refait au moment de l'envoi**, après l'attente de l'action dans la série
  des écritures (troisième round 1.9.0) : une action qui attendait la
  fin d'un « tout lu » partait vers le serveur suivant si l'on basculait
  pendant l'attente. Une action dont
  l'envoi a vu le contexte changer est gardée même si l'appel a réussi : on ne
  sait pas quel serveur l'a reçue, et renvoyer le même état est sans danger.
  ⚠️ Avant : une bascule en plein rejeu envoyait la suite au nouveau serveur
  (le client lit le serveur actif à chaque requête), qui l'acceptait sans
  effet — sortie de la file, perdue pour le premier ; une déconnexion en plein
  rejeu faisait partir la suite brute, hors du proxy, 404, et tout était jeté.
  Les quatre valeurs sont relevées **avant** le chargement de la file ; le
  rejeu s'arrête si elles ont changé pendant, et l'adoption des actions sans
  portée n'a lieu qu'après ce contrôle. ⚠️ Relevée après, la portée valait
  `@` quand une déconnexion tombait pendant la première lecture (un 401 de
  `getMe` au démarrage) : les actions d'avant 1.8.0 y étaient adoptées, puis
  ni rejouées, ni comptées, ni retirées.
- **Un 401 arrête toujours le rejeu, et rien n'est jeté.** Le nôtre
  (`isBackendAuthFailure`) déconnecte ; l'action et les suivantes restent pour
  la session suivante. Un 401 relayé de FreshRSS (mot de passe d'API changé,
  jeton périmé côté FriRSS) ne déconnecte pas FriRSS : le rejeu s'arrête à la
  première action refusée, garde **toute** la file **sans consommer de
  tentative**, et pose `replayRefusedByServer`, que le bandeau affiche. ⚠️
  Traité comme un refus (premier tour de la relecture), ce 401 jetait TOUTE la
  file en un rejeu — chaque action recevait le même : 50 gestes hors ligne,
  50 abandons, et rien à renvoyer une fois le mot de passe corrigé. Gardé sans
  rien dire (avant), il bloquait la file pour toujours sans explication. Le 401
  d'un portail d'accès arrête aussi le rejeu et garde tout, mais n'accuse pas
  FreshRSS (1.12.0, voir « De qui vient un refus »).
- **Une demande restée sans réponse ne compte pas contre l'action** (1.12.0,
  `hadNoAnswer`) : réseau coupé, portail d'accès qui renvoie vers un autre hôte
  (appel bloqué par le navigateur), serveur muet au bout du délai. Rien ne dit
  que l'action y soit pour quelque chose : elle est gardée sans essai consommé,
  et rien n'est annoncé comme perdu. Avant, trois ouvertures derrière un tel
  portail la jetaient. **Trois demandes de suite sans réponse arrêtent le
  rejeu** (`MAX_UNANSWERED_IN_A_ROW`), le reste attend le suivant. Une action
  laissée sans réponse passe ensuite **après** les autres (`unanswered`,
  `replayOrder`) : celles qui ne partent jamais ne peuvent pas retenir la
  file. Le rang est rangé avec l'action, la file relue étant triée par clé.
  **Une réponse 5xx compte toujours** : trois essais (`MAX_ATTEMPTS`), puis
  l'action est abandonnée et le bandeau le dit, car elle peut être la cause de
  l'erreur. **Sauf si elle ne vient pas de FriRSS** : arrêté ou en cours de
  redémarrage, son proxy inverse répond 502, 503 ou 504 à sa place, sans la
  marque `X-FriRSS-Upstream` (voir « De qui vient un refus »). C'est alors une
  demande restée sans réponse : trois ouvertures pendant l'arrêt jetaient les
  actions. **Son 404 aussi** : le temps de recréer le conteneur, Traefik n'a
  plus de route vers FriRSS et répond 404, et une ouverture à ce moment jetait
  toute la file. Pareil quand c'est FreshRSS que l'on recrée : FriRSS relaie ce
  404 marqué `1`, alors que l'API de FreshRSS n'en envoie jamais. Le 404 de
  FriRSS (`0`), un 400 ou un 403 restent des refus. Un serveur qui n'a encore jamais marqué ses réponses garde la
  règle des trois essais, et son 404 reste un refus. **Un 429 ne compte pas
  non plus**, d'où qu'il vienne : au-delà de 600 demandes par minute
  (`FRIRSS_PROXY_RATE_LIMIT`), la fin d'une longue file partait en quelques
  secondes, refusée et jetée. Elle attend maintenant le premier relevé des
  compteurs qui aboutit : il passe par la même limite, donc rien n'est renvoyé
  tant qu'elle tient. Un geste fait en ligne qui reçoit un 429 ou un 404 est
  toujours annulé, avec son message. ⚠️ Limite : si le proxy inverse coupe toujours une écriture
  avant que FriRSS n'ait répondu, elle est gardée et renvoyée une fois par
  minute, comme derrière un serveur muet. Pareil s'il remplace les pages
  d'erreur de FriRSS et retire la marque : les 5xx de FreshRSS passent alors
  pour les siens, et une action que FreshRSS refuse ainsi à chaque fois reste
  en attente. Pareil si l'adresse de FreshRSS enregistrée n'est plus la bonne
  (404) : tout est gardé et repart une fois l'adresse réparée. ⚠️ Le bandeau ne
  compte les actions en attente que hors ligne : appareil connecté, rien ne les
  annonce, et seules les vues pas gardées disent « Impossible de charger les
  articles ». Test : `feedStore.replayUnanswered.test.ts`.
- **Un relevé qui aboutit reprend ce qui est resté sans réponse** (1.12.0,
  `resumeReplay`, appelé par `syncCounts`) : le relevé de chaque minute, le
  retour sur l'onglet, tirer la liste. Le réseau est souvent annoncé revenu un
  instant trop tôt (sortie de tunnel), et un geste peut rester sans réponse
  sans qu'aucun `online` ne suive : l'action attendait alors une réouverture,
  même seule en file. L'état est lu dans la file (`unanswered`, posé aussi sur
  un geste direct sans réponse) : rien à effacer à la déconnexion ni au
  changement de compte ou de serveur.
  - **Le compteur ne remonte pas entre le relevé et la reprise** : ce relevé
    ignore les actions qui repartent, il n'est donc affiché qu'une fois la
    reprise finie, et seulement si elle n'a rien livré. Si elle a livré, **un**
    relevé de plus le remplace, qui ne reprend rien lui-même. Un relevé demandé
    pendant une reprise ne part pas. La liste d'un retour d'onglet n'attend pas
    la reprise. Les arrivées sont comptées au premier relevé, pas au second.
  - **Une action qui a reçu une erreur de FriRSS ou de FreshRSS (5xx) n'est pas reprise** : un essai par
    minute la jetterait en trois minutes de panne. Elle attend un autre départ
    de la liste ci-dessus, comme avant.
  - **Coût** : au plus trois envois par relevé quand personne ne répond aux
    écritures, plus une lecture de la liste des étiquettes si l'une d'elles
    pose une étiquette existante. Une action bloquée pour toujours (extension du navigateur)
    coûte un envoi par minute, et la question au portail que tout appel sans
    réponse déclenche (`/api/auth/status`) : 120 demandes par heure tant que
    l'app est ouverte, sans relevé de plus. Pas de reprise pendant une actualisation des flux, qui
    relève les compteurs toutes les 3 s.
  - **Limite** : une action toujours sans réponse après la reprise laisse
    remonter le compteur d'autant, comme toute action gardée ; l'actualisation
    des flux et une réouverture affichent, elles, le compte du serveur sans
    attendre. Si FreshRSS répond aux lectures mais que les écritures
    restent muettes jusqu'au délai du navigateur, compteurs et pastille ne
    bougent plus tant que la reprise dure (quatre minutes pour trois envois).
    Rare : le proxy de FriRSS répond 504 bien avant, et un 504 ne déclenche pas
    de reprise.
- **Le retour de la portée relance le rejeu** (abonnement à `authStore` en fin
  de `feedStore.ts`) : connexion, retour SSO, changement de serveur. Un rejeu
  encore en cours pour l'ancienne portée est attendu (il s'arrête seul), puis
  relancé. Avant, une action qui attendait son serveur n'était rejouée qu'au
  prochain rechargement ou événement `online`.
- **Le numéro d'ordre du geste départage tout** (`gesture()`, `seq` porté par
  l'action en file, en mémoire seulement : `loadQueue` le retire à la
  relecture, donc une action relue est plus ancienne que tout geste de la
  session) :
  - **un geste direct réussi** retire de la file l'action en attente sur le
    même article et le même attribut (lu, favori, à lire plus tard, une
    étiquette donnée), **seulement si elle est plus ancienne que lui**
    (`settleAction`). ⚠️ La première version retirait toute action de même
    clé : un « lu » lent qui réussissait après un « non lu » mis en file sur
    un 502 rapide retirait ce dernier, et le serveur restait sur « lu »
    contre le dernier geste de l'utilisateur ;
  - **un geste ancien qui échoue après un plus récent réussi** n'entre pas en
    file (`settledGestures`) ;
  - **un geste ancien qui échoue tard** n'écrase pas en file un geste plus
    récent qui avait échoué avant lui (`mergeAction` compare les numéros,
    `actionQueue.test.ts`) — défaut antérieur au lot ;
  - **un envoi réussi du rejeu** inscrit le numéro de l'action dans
    `settledGestures`, comme un geste direct réussi : un geste plus ancien
    encore en vol qui échoue après lui n'entre pas en file (un « lu » bloqué
    tombait en délai dépassé après l'envoi du « non lu » suivant, entrait en
    file, et le rejeu d'après écrasait la dernière intention).

  Le rejeu saute enfin une action remplacée ou réglée depuis son départ (`at`
  comparé à la file courante).
- **Les écritures d'un même article partent en série** (second round
  1.9.0, `src/lib/writeSerial.ts`, `inOrder` dans `feedStore.ts`, tests
  `feedStore.writeOrder.test.ts`). Lu / non lu (ouverture comprise), favori,
  « À lire plus tard » et, depuis la relecture du second round, les
  étiquettes ordinaires (la clé porte l'étiquette : deux étiquettes d'un même
  article ne s'attendent pas) : une écriture attend que la précédente sur le
  même article et le même attribut, dans la même portée, soit réglée —
  réussie ou échouée — avant de partir. « Lu » puis « non lu » aussitôt partaient en
  parallèle : sur un réseau lent, FreshRSS recevait parfois le second avant le
  premier et gardait « lu » quand l'écran disait « non lu », jusqu'au
  rechargement (1 geste sur 23 en rafale). La première écriture d'une clé part
  dans le même tour ; deux articles différents ne s'attendent jamais. Chaque
  geste garde sa propre suite (file hors ligne, retour arrière sur refus). Le
  geste suivant partant dès que le précédent a échoué, `enqueueAction` revoit
  `settledGestures` après la lecture de la file : le suivant a pu être
  confirmé pendant ce temps.
  ⚠️ Deux gestes directs ne se croisent donc plus : les trois cas « ancien qui
  réussit / échoue tard » ci-dessus ne se produisent plus entre gestes directs
  (leurs tests les rejouent dans l'ordre réel), et la garde du rejeu sur
  `settledGestures` reste comme filet.
  **Le rejeu de la file, les écritures groupées et les écritures à borne
  passent par la même série** (relecture et limites restantes du second
  round 1.9.0) :
  - **le rejeu** envoie chaque action sous la clé du geste direct : un « non
    lu » touché pendant l'envoi rejoué de « lu » attend son règlement. Après
    son attente, l'action est revue : remplacée en file, ou dépassée par un
    geste direct confirmé entre-temps (`settledGestures`), elle ne part pas —
    sinon elle écrasait la dernière intention ;
  - **les lots** du marquage de plage « au-dessus » (`markAsRead(lot)`) et du
    retour en arrière de « tout lu » (`restoreUnread`) attendent les
    écritures lu / non lu en vol de leurs articles (`writeSerial.many`), et
    une écriture d'un de ces articles attend la fin du lot. Un lot dont aucun
    article n'est en vol part aussitôt. La clé nomme l'article par son numéro
    d'entrée décimal (`entryIdUsec`) : les lots portent la forme décimale de
    `stream/items/ids`, les lignes la forme greader. Le contexte (serveur,
    session) est revu après l'attente.
  - **les écritures à borne** — « tout marquer comme lu » et le marquage
    « en dessous », qui envoient une borne (`mark-all-as-read`) et non une
    liste d'articles : rien ne dit lesquels elles touchent avant la réponse
    (limites restantes du second round). Elles attendent donc TOUTES les
    écritures « lu » / « non lu » en vol de la portée — gestes, lots, rejeu,
    autre borne (`writeSerial.barrier`, groupe `portée|read`, `boundInOrder`
    dans `feedStore`) —, et toute écriture « lu » de la portée lancée pendant
    elles attend leur règlement. Rien en vol : elles partent dans le même
    tour (le ✓ optimiste d'un « en dessous » se voit toujours au clic). Le
    contexte (serveur, session) est revu après l'attente : changé, rien ne
    part. Un « non lu » encore en vol arrivait sinon après la borne, et
    l'article restait non lu chez FreshRSS, lu à l'écran. Les favoris et
    étiquettes ne sont pas du groupe : une borne ne les attend pas.
  - **le geste direct revoit sa portée au moment de partir** (troisième round
    1.9.0, `gestureContextHolds` dans `inOrder`) : ouverture,
    lu / non lu, favori, « À lire plus tard », étiquettes. Le client envoie au
    serveur actif AU MOMENT de la requête (`api/client.ts`) : un « non lu »
    qui attendait la fin d'un « tout lu » partait vers le serveur suivant après
    une bascule, l'article restait lu sur le premier et le geste était perdu
    pour lui. La portée du geste (compte et serveur, que la déconnexion vide)
    n'est plus l'active : l'écriture ne part pas, elle rejette
    `WriteContextMoved`, sans réponse, donc vue comme une absence de réseau —
    le geste entre dans la file de SA portée et part au retour de celle-ci
    (voir *Le retour de la portée relance le rejeu*). Aucun message : il
    s'afficherait sur l'autre serveur, et rien n'a échoué. Le rejeu fait de
    même (voir *Le rejeu revérifie portée et session*). Les lots et les
    bornes, eux, ne partent pas et ne sont pas mis en file : une borne ne
    nomme aucun article, et un lot porte les numéros sous leur forme décimale,
    qui ne se fondrait pas avec les actions en file des gestes (forme
    greader) ; la relecture suivante du premier serveur remet l'écran
    d'accord avec lui.
- **Actions sans portée (avant 1.8.0) : elles adoptent la première portée
  active au rejeu** (`adoptUnscopedActions`), et sont comptées dans le
  bandeau dès avant (`pendingHere`). Le cas courant est un seul compte, et
  les numéros d'article FreshRSS sont horodatés à la microseconde : une
  collision d'un serveur à l'autre est très improbable, alors que ne plus les
  rejouer les perdait sans un mot (décision du 2026-10-30, qui revient sur
  celle de la première relecture). Une action de la portée sur le même
  article est forcément plus récente : l'ancienne lui cède la place. Jamais
  adoptées par une portée sans compte ou sans serveur (`@`, `@1`, `7@`), où
  aucune session ne revient. Celles qu'aucune portée n'a encore adoptées
  partent à la déconnexion (`dropUnscopedActions`).
- **Une seule lecture de la file par session** (`loadQueue` garde la
  **promesse** de chargement, `queueLoading`) : deux premiers appels
  concurrents (un geste qui échoue, le rejeu de l'événement `online`)
  partagent une lecture. Chacun lisait la file, et le plus lent remplaçait en
  mémoire ce que l'autre venait d'y ajouter, que la prochaine écriture
  effaçait du stockage. Une lecture en échec n'est pas gardée : l'appel
  suivant réessaie.
- **Chaque geste n'écrit que ce qui change** (1.12.0, `queuePut` dans
  `offlineStore.ts`, `offlineStore.queue.test.ts`) : l'onglet sait ce qu'il a
  rangé (`knownQueue`), ajoute, remplace ou retire les seules actions qui
  diffèrent, et valide la transaction d'emblée (`commit`). Avant, la file était
  vidée et réécrite en entier à chaque geste : 245 000 écritures pour 700
  articles lus d'affilée, et l'app fermée deux secondes après n'en gardait que
  200 à 400, sans un mot. Une écriture refusée (stockage plein) est refaite à la
  suivante ; base rouverte vide (stockage effacé), tout est rangé de nouveau. Le
  format n'a pas changé. **Les listes gardées ne passent plus devant** : chaque
  geste en réécrit plusieurs, entières ; tant qu'une écriture d'une liste tourne,
  les suivantes de la même liste se regroupent (`runListWork`,
  `offlineStore.lists.test.ts`), et une lecture ou un effacement voit toujours
  ce qui a été demandé avant lui. Les reports d'une plage sur beaucoup de flux
  partent dans une seule transaction ; refusée (stockage plein), chacun repart
  seul, une fois. ⚠️ Limite : l'app fermée dans la seconde qui suit des centaines
  de gestes peut encore perdre les derniers.
- **La lecture de la file pose le compteur du bandeau** (1.9.0, `pendingPatch`
  dans `loadQueue`, `feedStore.offlineNotices.test.ts`), et le rejeu lancé
  HORS LIGNE lit la file avant de rendre la main (rien ne part). ⚠️ Jusqu'en
  1.8.0, `replayQueue` sortait sur `navigator.onLine === false` avant la
  lecture, et la lecture ne touchait pas `pendingActions` : une app relancée
  sans réseau (PWA iOS rouverte en avion) n'annonçait plus ses actions en
  attente, alors que la file, intacte, repartait au retour du réseau.
- **Le bandeau ne compte que les actions de la portée active**
  (`pendingHere()`), recalculé au changement de portée. Il comptait celles des
  autres comptes, qui ne partiront pas sous celui-ci.
- ⚠️ **Limites connues** (seconde relecture, non corrigées) :
  - **chaque retour de portée relance un rejeu, qui consomme une
    tentative** : un serveur qui répond 503 un moment, plus deux
    allers-retours 1 → 2 → 1, épuisent les trois tentatives d'une action ;
  - **les écritures en lot ne règlent pas la file** : « Tout marquer comme
    lu », le marquage par plage et le retour en arrière de « Tout lu »
    (`restoreUnread`) ne sont pas des gestes d'article ; une action « non
    lu » en attente sur un article concerné le rendra non lu au rejeu ;
  - **multi-onglet** — hypothèse de conception : FriRSS s'utilise dans **un
    seul onglet** (décision du propriétaire, 2026-10-30 ; rien ne sera fait
    pour plusieurs onglets ouverts en même temps). Ce qui arrive sinon : deux
    onglets ont chacun leur copie mémoire de la file ; chacun n'écrit que ses
    propres changements, et sur une même action la dernière écriture gagne.
    `settleAction` ne voit que la copie de son onglet : un geste direct
    réussi dans B ne retire pas l'action mise en file dans A, dont le rejeu
    écrase ensuite le geste de B.
  - **une étiquette supprimée ou renommée sur un autre appareil pendant que
    celui-ci est hors ligne revient au rejeu** : FreshRSS crée toute étiquette
    inconnue qu'on pose, et son API ne donne que des noms, pas de quoi suivre
    un renommage. **L'app le dit** (1.12.0, `tellRecreatedLabels`) : un seul
    message par rejeu, avec « Gérer les étiquettes ». Jusqu'à trois étiquettes
    y sont nommées ; au-delà, ou si les noms sont longs, elles sont comptées. Pour le savoir, le
    rejeu relit la liste une fois avant d'en poser une qui existait au moment
    du geste (`listed`). Le geste part quand même : le retenir en attendant une
    réponse le perdrait si le message, qui dure quelques secondes, passe
    inaperçu. Liste illisible ou vide : rien n'est affirmé. Un retrait, un
    favori et « À lire plus tard » ne lancent ni lecture ni message. Une
    étiquette **créée** hors ligne (une catégorie d'enregistrés aussi) n'a pas
    de message non plus, mais la liste est relue une fois après l'envoi : elle
    paraît dans la barre latérale sans rechargement (`feedStore.labelRecreated.test.ts`). À l'inverse, une étiquette retirée hors ligne d'un article,
    puis renommée ailleurs, reste sur l'article sous son nouveau nom ;
  - **un geste ancien fait hors ligne l'emporte sur un geste plus récent fait
    sur un autre appareil** (lu, favori) : FreshRSS ne dit pas quand un état a
    changé, l'app ne peut donc pas comparer. Le dernier envoi reçu gagne ;
  - **des articles lus manquent hors ligne** sur un flux jamais ouvert ni
    préparé quand « Tous les flux » n'a été gardé que sous « Non lus » :
    « Non lus » se déduit de « Tous », jamais l'inverse. La préparation hors
    connexion range, elle, les articles lus de chaque flux : on les trouve en
    ouvrant le flux lui-même.
- **Spec** : `docs/superpowers/specs/2026-08-20-offline-action-queue-design.md`

### Jeton d'écriture (CSRF)
Toute écriture vers FreshRSS — ✓, favori, « à lire plus tard », étiquette,
« tout marquer comme lu », abonnement, renommage/suppression de libellé — est
signée par le jeton d'écriture `T`. **Depuis 1.9.0, c'est le serveur qui
l'obtient et signe** : le navigateur ne le demande ni ne l'envoie plus.

- **Où** : `server/writeToken.ts` (détection, signature, mémoire des jetons,
  classification du refus) et la route `/api/proxy` (`server/routes/proxy.ts`,
  `signedWrite`, `requestWriteToken`) ; côté client, `postSigned`
  (`src/api/feeds.ts`) n'est plus qu'un `POST`.
- **Pourquoi le serveur** : FreshRSS calcule `T` comme la partie secrète de
  `Auth=` complétée par des `Z`. Relayé au navigateur, il redonnait le jeton
  FreshRSS complet, obtenable à tout moment avec un JWT FriRSS et valable
  après la déconnexion, jusqu'au changement du mot de passe d'API. Le corps de
  `/reader/api/0/token` ne sort donc plus : pour un serveur du compte, le proxy
  répond un jeton **factice** (`WRITE_TOKEN_PLACEHOLDER`), sous toute forme du
  chemin que FreshRSS route (encodée, `token/…`, barres doublées, derrière
  n'importe quelle occurrence de `reader/api/0`) et pour tout verbe.
- **Chemins qui remontent** : une cible vers un serveur du compte dont le
  chemin, décodé (doubles encodages et barres inverses compris), porte un
  segment `.` ou `..` est refusée en **400** sans rien envoyer à FreshRSS
  (`hasDotSegment`). L'analyseur d'URL ne voit qu'un segment dans
  `x/..%2Ftoken`, mais nginx (image FreshRSS linuxserver) décode `%2F` puis
  résout `..` : FreshRSS rendait le vrai jeton, et un `..` pouvait aussi
  sortir du préfixe du serveur (`/freshrss/..%2Fautre`) avec `Authorization`.
  Seul le chemin est lu, pas la requête ; les `%2F` légitimes (nom
  d'étiquette encodé, `feed%2F123`) passent. En filet, `isWriteTokenPath`
  lit aussi les segments résolus comme nginx. ⚠️ Limite : le navigateur voit encore `Auth=` une fois, à la
  connexion ou à l'ajout d'un serveur (`src/api/auth.ts`).
- **Signature** : une écriture greader (méthode autre que GET/HEAD sous
  `/reader/api/0/`, corps de formulaire ou vide) vers un serveur du compte
  perd tout `T` du client et reçoit le vrai. **Compatibilité** : un onglet
  resté sur l'ancien code pendant une mise à jour lit `/token`, reçoit le
  factice, l'envoie ; le serveur le remplace, l'écriture passe.
- **Mémoire** : un jeton par compte et par serveur, en mémoire du processus
  seulement (jamais dans Redis : `/token` n'est pas une lecture mise en cache),
  marqué de l'empreinte qui l'a produit — jeton FreshRSS chiffré et URL du
  serveur. Changer d'identifiants ou d'adresse le rend caduc sans autre geste.
  Des écritures simultanées ne font qu'une demande. La clé est l'id du
  serveur **lu en base**, pas l'en-tête `X-Server-Id` : SQLite fait
  correspondre « 01 », « 1.0 », « 1e0 » au serveur 1, et chaque variante
  aurait créé une entrée qui évince les jetons des autres comptes.
- **Le piège qu'il a coûté** (jusqu'en 1.4.7, côté client) : le jeton n'était
  vidé qu'à la connexion et au changement de serveur. Une fois périmé,
  **toutes** les écritures échouaient jusqu'au rechargement de la page.
  Combiné au retrait optimiste de la ligne, cela donnait des articles qui
  disparaissaient de l'écran, un compteur de non-lus immobile, et tout qui
  revenait non lu au rechargement.
- **Une seule reprise, au serveur.** Un jeton pris en mémoire et refusé est
  oublié, redemandé, et l'écriture rejouée **une fois** — seulement si le
  nouveau jeton diffère (FreshRSS le dérive des identifiants : le même jeton
  reposerait le même refus et doublerait l'écriture). Si le nouveau jeton ne
  peut être obtenu, c'est le refus d'origine qui est rendu. Le client ne
  rejoue plus rien : un échec lui revient tel quel, et rollback et file
  d'attente gardent leurs décisions.
- **Ce qui déclenche la reprise** : 401 (réponse canonique de greader,
  `Google-Bad-Token`), 403 et 400 selon la version de FreshRSS et le proxy
  devant. **Pas** un 5xx (la file d'attente le rejoue), **pas** les autres 4xx.
- **`/token` refusé** : son statut est rendu tel quel et l'écriture ne part
  pas ; une réponse illisible (page HTML en 200) vaut un 502.
- **Redirection** : une écriture signée ne suit pas une redirection vers une
  autre origine (`bodyStaysOnOrigin` de `fetchUpstream`) — un 307/308 garde le
  corps, et donc `T` ; le proxy répond 502. Le passage http → https du même
  hôte reste suivi.

---

## Accessibilité et confort d'usage

Travail transversal, sans écran dédié — il vit dans `src/styles/index.css` et
dans quelques composants partagés.

- **Passe accessibilité et tactile de la relecture 1.8.0** (chacune testée) :
  - **balayage interrompu** (`touchcancel`, quand iOS reprend le contact) :
    la ligne (`SwipeableArticleRow`), le tiroir (`MobileDrawer`) et l'article
    (`springBack` du volet) reviennent en place. La ligne restait décalée et la
    tape suivante exécutait le balayage ; le tiroir se refermait à la tape
    suivante ;
  - **état des bascules** : `aria-pressed` sur favori et à lire plus tard du
    volet (`ActionBtn` en `highlight`, `BarBtn` en `toggle`, avec article
    complet), les rangées de la feuille « Options d'affichage » (`SheetRow`)
    et la liste des étiquettes du volet. Pas sur lu / non lu ni sur Traduire,
    dont le libellé change avec l'état (« Texte source » une fois traduit) :
    un état enfoncé en plus dirait l'inverse du nom ;
  - **groupe d'étiquettes à parent** : le chevron est un vrai bouton
    (`aria-expanded`, 28 × 28 px, 28 × 40 au doigt), à côté du bouton qui
    ouvre les articles (`LabelGroupHeader`) — un `<span onClick>`, introuvable
    au clavier. Son nom dit le groupe (« Replier Hardware », par
    `aria-labelledby` sur lui-même et le nom : aucune chaîne de plus). Un
    double-clic replie sans ouvrir les articles : un nouveau clic annule le
    minuteur du précédent, qu'il écrasait, et le second clic d'un vrai
    double-clic (`detail` 2) n'en arme pas ; deux activations sans
    `dblclick` (Entrée deux fois) ouvrent une fois. ⚠️ Un double-clic plus
    lent que 250 ms ouvre les articles avant de replier ;
  - **bandeau à action** (`Toaster`) : il attend tant que la souris le survole
    ou que le focus y est (« Annuler » se perdait au clavier, WCAG 2.2.1), puis
    repart pour sa durée entière. Un bouton retiré sous le focus (l'« Annuler »
    remplacé par le résultat de l'annulation) n'émet pas de `blur` : à chaque
    rendu, le bandeau relâche sa prise si le focus n'est plus dedans ;
  - **focus rendu** à la fermeture des Préférences, de la palette, de l'aide
    et de la feuille du bas (`useReturnFocus`), au tour suivant et seulement
    s'il est retombé sur `<body>` (une commande de la palette peut ouvrir les
    Préférences, qui prennent le focus). Les surfaces ouvertes s'empilent :
    une surface ne rend rien tant qu'une autre, ouverte après elle, est là
    (une feuille qui en ouvre une autre), et une surface ouverte depuis une
    autre garde la chaîne des surfaces ouvertes avant elle : son déclencheur
    disparu, elle se replie sur celui de la plus proche déjà FERMÉE, sur
    autant de niveaux qu'il faut (⌘K → « Raccourcis » → « Configurer » →
    retour au bouton d'origine) — jamais sur celui d'une surface encore
    ouverte, ce qui mettrait le focus derrière elle (une feuille des
    Préférences renvoyait au bouton engrenage).
    **Piège de focus** (`useFocusTrap`, 1.8.0) dans les Préférences, la
    palette, l'aide, la feuille du bas, les confirmations et les deux boîtes
    d'ajout (flux, serveur) : Tab et Maj+Tab bouclent dans la boîte, un focus
    resté dehors y revient. Seule la dernière boîte ouverte retient la touche
    (une confirmation par-dessus les Préférences garde la main) ; un menu
    ouvert par portail depuis la boîte, donc HORS d'elle (`role="menu"`,
    `listbox`, ou un petit `dialog` non modal comme le sélecteur de couleur
    d'étiquette, 1.9.0), garde son propre clavier — pas la liste de la
    palette, qui en fait partie. **Une boîte MODALE restée dessous n'en
    bénéficie pas** (`[role="dialog"]:not([aria-modal="true"])`) : focus
    encore sur le bouton des Préférences qui a ouvert une confirmation, Tab
    filait hors de la confirmation (relecture 1.9.0). Ne comptent que les
    éléments atteignables : **pas un `tabindex` négatif** (les options de la
    palette : Tab sortait de la boîte depuis le champ, Maj+Tab posait le focus
    sur une option qu'Entrée n'exécutait pas, relecture 1.9.0), ni ce qui est
    sous un ancêtre `[hidden]`, `[inert]` ou `aria-hidden` (les sections
    visitées des Préférences restent montées, cachées par leur enveloppe), ni
    ce qui est invisible selon `checkVisibility()` : rien de cela n'est le
    « dernier ». `aria-modal` seul ne retenait rien : Tab sortait vers la
    page derrière ;
  - **Échap** : le tiroir mobile ignore une touche déjà traitée ou une boîte
    modale ouverte au-dessus (les Préférences s'y ouvrent sans le fermer, et
    une pression fermait les deux) — mais pas un `aria-modal` du corps d'un
    article (`.article-content`, que DOMPurify laisse passer). Les Préférences
    et la palette ferment aussi sur Échap quand le focus est retombé sur
    `<body>`, et marquent la touche traitée ; les Préférences laissent la
    touche à la palette ouverte par-dessus (⌘K), leur écouteur passant le
    premier, et leur panneau ignore une touche **déjà traitée** (1.9.0) : le
    sélecteur de couleur d'une étiquette n'écoutait pas Échap, et une
    pression fermait toutes les Préférences. Il la prend désormais pour lui,
    en capture sur le document (focus retombé sur `<body>` compris, Safari ne
    focalisant pas un bouton cliqué) : il se ferme, rend le focus à son bouton
    et marque la touche traitée ;
  - **noms et unités** : le sélecteur de couleur d'étiquette nomme ses deux
    champs (`labels.customColor`, `labels.hexColor`), ses 24 nuances par un
    nom de couleur (`preferences.labelSwatches.*`, 1.9.0 : elles s'annonçaient
    par leur code hexadécimal), et ses boutons « Choisir la couleur » et
    « Supprimer la couleur » par l'étiquette qu'ils servent
    (`app.labelValue`) : toutes les lignes portaient le même nom ; ses pastilles passent
    de 20 à 28 px au doigt (`pointer: coarse`, `index.css`), et la fenêtre
    s'élargit d'autant (`swatchPopoverWidth`, 276 px : elle tient à 320 px) ;
    l'infobulle d'« Ouvrir l'original » donne la touche
    réellement assignée ; le fantôme du balayage écrit l'unité de la langue ;
    le bandeau de relève dit des phrases entières (`inProgressWithNew`,
    `continuingWithNew`) ;
  - **réussites lisibles** : `.success-note` (`index.css`) mêle l'accent au
    texte du thème, 4,5:1 sur les panneaux des six thèmes livrés
    (`successNoteContrast.test.ts`) — l'accent pur faisait 1,8:1 sur panneau
    clair ;
  - **champs nommés** : renommer un serveur, une étiquette, un flux, « Déplacer
    vers », rôle d'un nouveau compte (`admin.role`) ;
  - **régions de statut montées en permanence** (enregistrement d'un
    fournisseur IA, liste des modèles, clé personnelle, test du jeton maître,
    rideau « Mise à jour… ») ;
    la restauration réussie est une `alert`, puisqu'elle remplace le formulaire ;
  - **libellé du balayage sur sa couleur** : `--on-readlater` (calculée
    comme `--on-accent`), accent pour « lu », bleu `#2563eb` (5,2:1) pour « non
    lu » — blanc sur `#10b981` faisait 2,5:1. ⚠️ Le violet « à lire plus
    tard » du thème par défaut (`#8b5cf6`) reste à 4,2:1 avec la meilleure des
    deux encres, sous les 4,5:1 du texte de 12 px : le foncer change la
    palette, c'est une décision de présentation, laissée ouverte ;
  - **menu « Gérer » du sélecteur de serveurs** recalé dans la fenêtre et
    rendu par portail ; **écran de connexion et écran d'erreur** sur
    `.screen-min-height`, la même paire de règles que la coque : `--app-height`
    sur Android (ils débordaient de 56 px en app installée), `100vh` en PWA
    iOS (où `dvh` laisse une bande claire en bas).
- **Lignes et cartes d'articles : un `article`, pas un `button`** (1.9.0) :
  les lignes compacte, normale et aperçu (`ArticleRow`) et la carte de la
  grille (`ArticleCard`) étaient des `role="button"` qui contenaient l'étoile,
  « à lire plus tard », le ✓ et deux liens (« ouvrir l'original », le
  titre). Un bouton a des enfants présentationnels : un lecteur d'écran
  n'annonce pas ce qu'il contient, et axe classe l'imbrication critique
  (`nested-interactive`, le lien du titre en `tabIndex={-1}` compris). Le
  conteneur porte désormais `role="article"` — le rôle des éléments d'un fil
  d'articles dans les pratiques ARIA, qui admet des contrôles —, nommé par le
  titre (`aria-label`), précédé de « Non lu, » tant qu'il l'est (`spokenTitle`,
  `src/lib/articleTitle.ts`, 1.12.1). Le lien du titre porte le même nom :
  VoiceOver sur iPhone va d'élément en élément et ne dit pas toujours le
  conteneur. Un `aria-label` et pas un texte caché : ni arrêt de balayage en
  plus, ni texte ajouté au titre (infobulle des titres coupés). Lu, rien ne
  s'ajoute, et aucune région annoncée : marquer lu en défilant ne fait pas
  parler l'appareil. Un article sans adresse web n'a pas de lien : seule sa
  ligne le dit.
  **Rien d'autre ne bouge** : même élément, mêmes
  classes et même anneau de focus (`[tabindex]:focus-visible` vaut
  `[role='button']:focus-visible`), toujours un arrêt de tabulation ;
  clic, Entrée (seule : Espace n'a jamais sélectionné ; sur la ligne ou son titre,
  pas sur ses boutons ni dans « nouvelle catégorie », 1.12.1, `rowEnter.ts`,
  `ArticleRow.enterKey.test.tsx`), clic droit et touche
  Menu, appui long, balayage, glisser vers la barre latérale, clic molette et
  ⌘/Ctrl-clic du titre passent par les mêmes gestionnaires, sur le même
  nœud. Ce qui change : l'annonce (« article, *titre* » au lieu d'un bouton
  nommé par tout son texte, libellés des boutons compris). Garde-fou :
  `src/test/nestedInteractive.ts` (la règle d'axe, sans axe), appliqué aux
  quatre formes par `ArticleRow.nested.test.tsx`.
- **Focus clavier** : un anneau `:focus-visible` global (`index.css`). Chaque
  sélecteur est écrit en toutes lettres plutôt que dans un `:where()`, pour
  valoir 0-1-1 et l'emporter sur l'utilitaire `.outline-none` (0-1-0) quel que
  soit l'ordre du fichier. La couleur mélange l'accent à `--reading-title`,
  c'est-à-dire à la couleur du **texte de la surface** : elle fonce sur un fond
  clair, s'éclaircira sur un fond sombre, sans deuxième clé de thème. La barre
  latérale reprend l'accent pur.
  *Avant la 1.4.5 : 137 boutons, 4 anneaux de focus (tous dans `Login.tsx`),
  aucune occurrence de `:focus-visible`, 18 `outline-none`.*
- **Zoom iOS** : la règle `@media (max-width: 768px) { input { font-size: 16px } }`
  vaut 0-0-1 et **perdait** contre `.text-sm` (0-1-0). Elle porte désormais
  `!important` — c'est la seule façon de battre un utilitaire sans le dupliquer
  sur vingt appels. Le champ de recherche de la liste garde son style en ligne,
  qui était le contournement ponctuel du même problème.
  C'est **la seule** parade au zoom à la saisie : la balise viewport
  d'`index.html` ne porte plus `maximum-scale=1.0` (1.9.0), qui interdisait
  le zoom à deux doigts sur Chrome Android (WCAG 1.4.4) — iOS l'ignorait
  déjà au pincer. Ne pas la remettre, ni `user-scalable=no`
  (`src/lib/viewportZoom.test.ts`).
- **Cibles tactiles** : le bloc `@media (pointer: coarse)` couvre maintenant les
  champs en plus des boutons (44 px). Exclusions communes aux deux règles :
  cases à cocher, boutons radio, sélecteurs de couleur et curseurs, qui ont leur
  propre dimensionnement.
- **Mouvement réduit** : `prefers-reduced-motion` couvre le reste des animations.
  **Pas** de règle attrape-tout `* { animation: none }` : l'effacement du bandeau
  de relève est une animation, qu'il ne faut pas couper net. Les rotations de
  chargement sont gardées aussi. Les deux transitions mobiles
  (`MobileStack`, `MobileDrawer`) posent leurs durées en style en ligne, hors
  d'atteinte du CSS : elles lisent `prefersReducedMotion()`
  (`src/lib/reducedMotion.ts`).
- **Mouvement sobre** (1.11.2, garde-fou `src/styles/quietMotion.test.ts`) : ce
  qu'on fait cent fois par jour, ou au clavier, ne s'anime pas.
  - **Aucun survol ne déplace** une ligne d'article (2 px), un flux de la barre
    latérale (4 px) ni un bouton de l'article (1 px) : le survol change la
    couleur, en 150 ms dans la barre latérale. Le « ⋯ » d'un flux prend la
    place du compte sans grossir.
  - **La ligne choisie l'est tout de suite** (`.article-row-active`,
    `transition-duration: 0s`) : au clavier, la sélection suit la touche ; la
    ligne quittée s'éteint en 200 ms.
  - **Palette (⌘K) et aide-mémoire (`?`)** s'ouvrent sans fondu, glissement ni
    flou d'arrière-plan : appelées au clavier, elles sont là.
  - **Bandeau de relève** : il glisse de 8 px en fondu (220 ms) et s'efface en
    200 ms (`FADE_MS`, qui suit la durée CSS). Avant : 420 ms avec rebond,
    agrandissement depuis 90 % et anneau de 700 ms, puis 450 ms de sortie. Sous
    mouvement réduit, un fondu seul (`refresh-banner-in-fade`, `-out-fade`).
  - **Gardés, parce que leur raison est écrite à côté** : la contraction du
    compteur de non-lus (seul signe que l'écriture est passée), l'entrée
    orientée du volet de lecture (dit dans quel sens on avance dans la liste),
    la pulsation d'un flux qui reçoit du neuf, l'échelonnement des dix
    premières lignes, la levée d'une carte de grille.
  - **Par transformation, pas par position** : la barre de chargement du haut
    (en boucle tant que la liste charge) et le bouton d'un interrupteur
    glissaient en animant `left`, qui refait la mise en page à chaque image.
  - **Deux courbes, écrites une fois** dans `:root` (`index.css`) : `--ease-out`
    (ce qui apparaît ou répond) et `--ease-drawer` (ce qui glisse : tiroir,
    pile, feuille, lignes balayées). Les styles en ligne les lisent aussi.
- **Une confirmation se lit en entier à l'ouverture** (1.12.1) : le message et
  l'avertissement de `ConfirmDialog` sont sa description (`aria-describedby`).
  Le focus part sur « Annuler », après eux : seul le titre était lu. Une
  question destructive (`danger`) est un `role="alertdialog"` ; tout code qui
  cherche une boîte ouverte doit regarder les deux rôles (`useKeyboardNav`).
- **Inscriptions et SSO** (Administration) : l'interrupteur partagé
  (`ToggleSwitch`, `role="switch"`), au nom fixe, son état écrit à côté en
  description. Toute la ligne se touche, comme avant (1.12.1).
- **Noms accessibles** : les boutons à icône seule portent un `aria-label` en
  plus du `title` (une infobulle, que le tactile n'affiche jamais et que les
  lecteurs d'écran annoncent inégalement). **Règle** : ne jamais poser
  d'`aria-label` sur un bouton dont le libellé est visible et différent — cela
  casserait « Label in Name » au lieu de le corriger. Les composants partagés
  (`ToolbarBtn`, `ActionBtn`) le posent depuis leur prop `label`, celle-là même
  qu'ils affichent quand le contexte le permet.
  **Garde-fou** (1.8.0) : `src/lib/iconButtonNames.test.ts` balaie
  `src/components` et refuse un `<button>` sans `aria-label` dont le contenu
  n'est qu'une icône (il suit les accolades : un `>` dans `size > MIN` ne
  termine pas la balise). Il a trouvé ses deux premiers oublis à sa création.
  Les bascules portent `aria-pressed` avec un **nom fixe** — « Favori », pas
  « Ajouter / Retirer des favoris », qui reste dans `title` : nom changeant
  plus état disaient l'état deux fois, en sens contraires (étoile, à lire plus
  tard, dispositions, barre des serveurs, séparateurs de date, mode Focus,
  afficher le mot de passe, pastilles de couleur des étiquettes, et depuis
  1.9.0 les filtres **Non lus** et **Favoris** de la barre de la liste, dans
  ses trois formes, mobile, 2 colonnes et tablette, 3 colonnes ; oubliés
  par la passe 1.8.0, ils ne disaient leur état que par le fond accentué :
  `ToolbarBtn` reçoit désormais `pressed` en plus d'`active`) ; le même
  fichier refuse un `aria-label` à ternaire sur un bouton `aria-pressed`. Les
  boutons qui déplient un éditeur portent `aria-expanded`,
  ceux qui ouvrent une feuille, un panneau ou un menu aussi, avec
  `aria-haspopup="dialog"` quand c'est une boîte (« Options » de la liste et
  « Plus » de l'article au téléphone, étiquettes de l'article, couleur d'une
  étiquette ; « ⋯ » d'une catégorie, sans `aria-haspopup` : son menu n'est pas
  un `role="menu"`, 1.12.1),
  le serveur actif
  `aria-current`, l'article ouvert aussi (`aria-current="true"` sur sa ligne
  ou sa carte, 1.9.0 : la surbrillance seule ne disait rien à un lecteur
  d'écran),
  la vue ouverte dans la barre latérale et le tiroir du téléphone aussi (flux,
  catégorie, étiquette, favoris, à lire plus tard, recherche enregistrée,
  1.12.1, `Sidebar.current.test.tsx`), les groupes d'options du menu d'un flux
  un `role="group"`
  nommé par leur réglage (les trois commencent par « Par défaut »), et les
  boutons d'une étiquette (déplacer, renommer, supprimer) son nom. Champs
  nommés (1.8.0) : couleurs du thème (`aria-label`, pas de `<label htmlFor>`
  — un clic sur le libellé ouvrirait le sélecteur natif alors que la ligne
  épingle), nom du thème, nom de l'application, adresse du logo, jeton
  maître, création de compte (le texte d'exemple est aussi le nom) et SSO,
  touches des raccourcis (« Article suivant : ↓ »).
- **Menus au clavier** (1.8.0) : `src/hooks/useMenuKeys.ts`, branché dans le
  menu d'un article, celui d'un flux, le menu du sélecteur de serveurs, le
  menu d'étiquettes du volet, le choix de catégorie des favoris et
  `Popover`. Focus sur la première entrée à l'ouverture (sauf si un champ
  l'a déjà) ; sans entrée active, sur le menu lui-même s'il est focalisable
  (le menu d'étiquettes d'un compte sans étiquette : un champ et « Créer »
  désactivé, le focus restait sur « Étiquettes » et le champ était à dix Tab ;
  au doigt, le champ n'est pas focalisé d'office, pour ne pas ouvrir le clavier
  d'une tablette ; à la souris il l'est, et la flèche bas descend dans la liste ; la liste est un `role="group"` nommé « Étiquettes », avec un
  repère de focus visible au clavier, `.label-menu:focus-visible` ;
  `LabelMenu.test.tsx`), flèches haut/bas et Début/Fin entre les éléments actifs (jamais
  dans un champ), et **focus rendu au déclencheur à la fermeture** — sauf si
  l'utilisateur l'a posé ailleurs entre-temps. Avant, la fermeture laissait le
  focus sur `<body>`. `Popover` garde ses propres flèches (il connaît son
  champ de filtre) : le hook laisse passer une touche `defaultPrevented`.
  Piège : un menu qui pose le focus chez lui dans un effet de mise en page le
  fait AVANT l'effet du hook ; le déclencheur est donc aussi noté au premier
  rendu. **Tab ferme le menu d'un article** (menu flottant, pas la feuille du
  bas ; `ArticleContextMenu.test.tsx`) et le focus revient à la ligne : Tab
  en sortait sans le fermer, le menu restait affiché pendant que le focus
  partait dans la barre latérale, et les raccourcis restaient coupés tant
  qu'il l'était.
- **Libellés reliés à leur champ** (1.8.0) : « Ajouter un flux », « Ajouter un
  serveur » et la sauvegarde chiffrée posaient le libellé à côté du champ
  sans `htmlFor` : un lecteur d'écran annonçait « champ de saisie » sans
  dire lequel (`src/components/fieldLabels.test.tsx`). La phrase de passe de
  la restauration (Préférences et premier démarrage) a suivi en 1.9.0.
- **Erreurs des boîtes d'ajout annoncées** (1.9.0) : l'échec d'« Ajouter un
  flux » et d'« Ajouter un serveur » est un `role="alert"`, monté avec son
  texte — le rôle `alert` est annoncé à l'insertion, à la différence d'une
  région `aria-live` ordinaire (`src/components/dialogErrors.test.tsx`).
  Avant, un simple `<p>` : rien n'était dit au lecteur d'écran.
  L'écran de connexion a suivi en 1.12.0 (`Login.fields.test.tsx`).
- **Repères et titres de page** (1.9.0, relevés par axe sur le banc ;
  `src/components/landmarks.test.tsx`) :
  - **un seul `main`, sur les trois formats** (`src/components/AppMain.tsx`) :
    la liste et le volet de lecture, plus la barre des raccourcis sur
    ordinateur. Avant, `main` n'entourait que le volet : absent en tablette,
    au téléphone, en 2 colonnes et en grille tant qu'aucun article n'était
    ouvert ;
  - **le `h1` de la page est le nom de l'app**, en `sr-only` au début de ce
    `main`. Le nom visible en tête de la barre latérale n'est plus un titre
    (un `p` aux mêmes classes, rendu identique) : il ne suffisait pas — inerte
    dans le tiroir fermé, absent avec un grand logo — et l'aurait doublé. Le
    titre d'un article ouvert reste un `h1` ;
  - **titre de la feuille du bas en `h2`**, comme celui d'une confirmation
    (un `h3` sautait un niveau) ; le style tient à `.bottom-sheet__title`,
    qui coupe un mot trop long (`overflow-wrap: anywhere`, comme la
    confirmation) : un titre d'article sans espace passait sous le bord droit
    du téléphone ;
  - **le tiroir mobile est un `aside`**, comme la barre latérale du bureau, et
    **la barre des serveurs une `nav`** nommée « Serveurs » (`servers.label`) :
    leur contenu était hors de tout repère. Le bandeau hors ligne visible est
    `aria-hidden` (sa région `sr-only` parle pour lui) ; toasts et surfaces
    flottantes, rendus sous `<body>`, n'ont pas été passés en revue.
- **Chevron de catégorie de la barre latérale** (1.9.0, `.category-chevron`,
  `index.css`) : l'icône reste à 12 px, la cible passe à 24 × 24 à la souris
  (WCAG 2.5.8) et 44 × 44 au doigt ; des marges négatives gardent
  l'encombrement à 12 × 12, rien ne bouge dans la ligne. Au doigt, la zone
  déborde de 8 px sur le début du nom et passe au-dessus (`z-index`) : une
  tape sur ces 8 px replie la catégorie au lieu de l'ouvrir. Avant, 12 px de
  large (`categoryChevron.test.ts`). **Son nom dit la catégorie** (1.12.0) :
  « Replier la catégorie Tech EN », par `aria-labelledby` sur lui-même et le
  bouton du nom, comme les groupes d'étiquettes (aucune chaîne de plus) ; les
  chevrons de Favoris et d'À lire plus tard disent de même leur ligne. Onze
  boutons s'annonçaient « Replier la catégorie », le nom ne venant qu'avec le
  bouton suivant (`Sidebar.collapseNames.test.tsx`).
- **Tiroir mobile fermé inerte** (1.8.0) : `inert` tant qu'il est fermé. Il
  n'était que poussé hors de l'écran : la tabulation entrait dedans.
- **Pile du téléphone : une seule vue atteignable** (1.9.0, `MobileStack`) :
  article ouvert, la liste qu'il recouvre (restée montée pour garder sa
  position) est `inert` ; l'article l'est aussi dès qu'il repart, pendant ses
  400 ms d'animation de sortie. Avant, Tab parcourait les lignes cachées
  derrière l'article. À la fermeture, le focus revient sur la ligne du
  dernier article affiché (`focusKey`, cherché par `data-article-id` dans la
  vue de base) — seulement s'il était dans l'article ou déjà perdu ; avant,
  il retombait sur `<body>`.
- **Fermer l'article rend le focus à sa carte, sur ordinateur et tablette
  aussi** (1.9.0, `src/hooks/useArticleFocusReturn.ts`, appelé par
  `App.tsx` hors téléphone ; `useArticleFocusReturn.test.tsx`). En grille ou à
  deux panneaux, le volet remplace la liste ; sur tablette il est démonté à
  la fermeture. Échap (grille), le bouton Retour ou la commande « Retour »
  démontaient le volet sous le focus, qui retombait sur `<body>` — déjà en
  1.8.0. La carte ou la ligne de l'article fermé (`data-article-id`) reprend
  le focus. La liste remontée revient à la position de l'ouverture : un
  article atteint au clavier depuis est plus bas, et son anneau de focus
  restait hors de l'écran (second round). La carte est donc d'abord
  amenée dans la liste, **au plus juste** (`revealScrollTop`, le calcul du
  défilement vers la sélection, posé sur `[data-article-scroll]` seul —
  `scrollIntoView` ferait défiler la page), puis focalisée avec
  `preventScroll`. Une carte déjà visible ne fait rien bouger. Seulement si
  le focus est perdu (`<body>` ou un élément sorti
  de la page), et en attendant au plus dix images que la liste remontée rende
  la carte — absente (filtrée entre-temps), on renonce. Le téléphone garde
  sa propre règle (`MobileStack`, ci-dessus), d'où le hook désactivé là.
- **Contrastes du thème par défaut et de Night : choix assumé** (décision du
  propriétaire, 2026-11-05). La campagne 1.9.0 a mesuré des textes sous le
  seuil AA de 4,5:1 : nom du flux en accent sur blanc (1,87:1), dates
  (2,11:1), libellés des Préférences (3,29:1), version de la barre latérale
  (1,66:1) ; dans Night, dates (3,42:1) et catégories (3,45:1). Les couleurs
  restent telles quelles : c'est l'identité visuelle. Le préréglage
  « High Contrast » est la réponse pour qui en a besoin. Ne pas les « corriger »
  au passage d'un autre travail sans nouvelle décision.
- **Couleurs forcées (« contraste élevé » de Windows)** : ce mode efface fonds
  et ombres. Un bloc `@media (forced-colors: active)`, dernier de `index.css`,
  redonne l'état avec les couleurs de sélection du système : fond pour un
  interrupteur, un choix ou un bouton enfoncé, contour pour la ligne ouverte, le
  flux, le serveur, la section des Préférences et le thème choisis. Les réglages
  par flux de l'IA : plein = activé, barré = désactivé, cerclé = hérité. Un choix
  sans `aria-*` se marque par `data-chosen`. Pastilles d'étiquettes et vignettes
  de thèmes gardent leurs couleurs (`prefs-keep-colors`). Rien ne change hors de
  ce mode (`forcedColors.test.ts` ; rendu vérifié dans Chromium).
- **Régions annoncées montées en permanence** (1.8.0) : toasts, bandeau hors
  ligne, bandeau de relève. Une région `aria-live` montée en même temps que
  son texte n'est souvent pas annoncée ; elles restent montées, vides au
  repos (`liveRegions.test.tsx`). Les deux bandeaux annoncent par une région
  `sr-only` ; le bandeau visible n'est plus une région (celui de relève garde
  ses boutons, son libellé est `aria-hidden`).

---

## Apparence et thèmes

**38 couleurs** en 6 groupes, **7 tailles** de police en 3 groupes (plus la
taille des cartes de la grille, voir « Taille des cartes de la grille »), nom et logo
de l'application, thèmes enregistrables, exportables en CSS, importables et
partageables par lien. **Six thèmes sont livrés** et le thème peut suivre le
réglage clair/sombre du système.

- **Où** : `src/stores/themeStore.ts`, `src/components/Preferences/AppearanceTab.tsx`,
  `src/components/Preferences/ThemePreview.tsx`, `src/components/Preferences/colorHighlight.ts`
- **Logo illisible** (1.12.1) : un fichier que le navigateur ne sait pas lire
  (HEIC hors Safari, fichier abîmé) ou qui n'est pas une image le dit sous les
  boutons, et le logo d'avant reste. Rien ne se passait, sans un mot. Test :
  `AppearanceTab.logo.test.tsx`.
- **Curseur « Corps du panneau de lecture »** (1.8.0) : mêmes bornes que les
  boutons A− / A+ du volet (`src/lib/readingFontSize.ts` : 10-24 px sur
  ordinateur, 13-26 px au doigt ; le curseur s'arrêtait à 12-20). **Sur
  téléphone et tablette, il règle la taille de l'appareil**
  (`mobileReadingFontSize`, locale, défaut 17 px), celle que le volet utilise
  vraiment là : avant, il changeait la valeur du thème, sans aucun effet
  visible sur l'appareil. Une ligne le dit sous le curseur, l'aperçu suit la
  même valeur, et « Réinitialiser » remet aussi la taille de l'appareil.
- **Survols et erreurs suivent le thème** (1.8.0) : `hover-tint`,
  `hover-tint-strong`, `active-tint`, `tint` (`index.css`) teintent à partir
  de `currentColor` ; `hover:bg-black/5` ne se voyait pas sur Night ou Desk,
  `hover:bg-white/5` pas sur une barre latérale claire. Les messages d'erreur
  prennent `--danger` (`text-danger`, `danger-note`, `hover-danger-tint`) au
  lieu des rouges Tailwind. Garde-fou : `src/lib/themeTints.test.ts` refuse
  le retour des teintes fixes ; restent permis le voile noir sous une boîte et
  le blanc posé sur l'accent du bandeau.
- **Section ouverte par défaut** : **Thème** (la galerie), pas Couleurs. C'est
  le geste le plus courant et le seul qui change tout d'un coup ; les 38
  couleurs viennent après.
- **Couleurs du panneau « Résumé IA »** (`ai-bg`, `ai-border`, rangées dans le
  groupe **Lecture** — le panneau vit dans la colonne de lecture, une section à
  deux couleurs aurait été plus bruyante qu'utile ; libellés « Résumé IA,
  fond » / « Résumé IA, bordure ») : un voile de l'accent dans les thèmes
  clairs (défaut livré `#e6f7ef` / `#a9e0cb`, un cran plus marqué depuis que le
  panneau doit se lire comme une carte ; un thème personnel sans valeurs les
  dérive à 14 % / 38 % de l'accent sur son fond de panneau), sombre dans les thèmes sombres, choisi à la main pour chaque
  préréglage (bordure = l'accent plein dans « High Contrast »).
  `themePresets.test.ts` vérifie que le fond tombe du même côté clair/sombre
  que `panel-bg`. **Piège** : un thème enregistré avant leur arrivée ne les
  porte pas, et la fusion avec le thème par défaut lui aurait donné sa teinte
  CLAIRE — une plaque pâle dans un thème sombre. `withAiColors(colors, name)`
  les complète au chargement, à l'hydratation serveur, à l'import et pour les
  thèmes enregistrés : un thème qui porte le **nom d'un préréglage livré**
  reçoit les valeurs de ce préréglage (sinon « High Contrast » perdait sa
  bordure pleine et « modifié » s'affichait sur deux couleurs jamais
  touchées, la référence de réinitialisation portant les valeurs du
  préréglage) ; un thème **personnel** les reçoit **dérivées** de lui-même
  (accent mêlé au fond du panneau, 14 % pour le fond, 38 % pour la bordure).
  Une valeur présente n'est jamais remplacée.
- **Ordre des groupes de couleurs** : **Accent en premier**. C'est la couleur
  qui teinte toute l'interface — badges, liens, états actifs, anneau de focus —
  donc celle qu'on vient changer d'abord ; elle était en troisième position,
  sous deux sections de réglages fins de la barre latérale.
- **Thèmes livrés** (1.4.5), définis dans `SHIPPED_THEMES` : `FriRSS Default`
  (clair), `FriRSS Riso` (clair), `FriRSS Paper` (clair, sépia),
  `FriRSS High Contrast` (clair), `FriRSS Night` (sombre),
  `FriRSS Desk` (sombre). **Les clairs d'abord dans la galerie** : c'est ce
  qui est préféré, autant que ce soit ce qu'on voit en premier.
  - **Un thème va jusqu'au bout de son idée, barre latérale comprise.** Paper
    a longtemps été une page sépia surmontée d'un bandeau menthe, avec un
    accent vert et des survols verdis : le vert de la marque appartient au
    thème par défaut et à `Night`, pas à une page de livre. Il est désormais
    sépia partout — cuir sombre, bandeau tan→brun, encre sienna. Le contrôle à
    faire sur tout nouveau thème : `sidebar-header-from/to`, `accent`,
    `list-hover` et `list-selected` sont les quatre endroits d'où la teinte du
    thème par défaut a tendance à survivre.
  - **`Riso`** résout la contrainte propre aux thèmes **clairs** : le fond doit
    rester blanc (le teinter a été essayé deux fois et rejeté), donc le blanc
    doit être **le sujet** plutôt qu'un pis-aller. Ici c'est le papier d'une
    impression risographe, et l'encre fluo rose est la couleur signature du
    procédé. Le rose descend en trois profondeurs — encre pleine dans le
    bandeau, version assombrie pour l'accent qui porte du texte sur blanc, et
    presque-noir pour l'encre des titres — si bien que la page appartient à une
    famille **sans qu'aucune surface soit teintée** : le rose ne touche que le
    survol et la sélection. Ce qui le sépare de `Neon`, retiré : là, deux
    couleurs saturées sur fond sombre se disputaient l'écran.
  - **Deux leçons payées cher**, à relire avant d'en proposer un autre :
    l'idée d'un thème doit être **visible** — `Lowlight` reposait sur une
    baisse de contraste, un principe qu'on ne voit pas, et il ne restait à
    l'écran que charbon + ambre. Et un référent concret (page de livre, photo,
    matériau) donne un meilleur résultat qu'un accord de couleurs choisi dans
    l'abstrait — c'est ce qui sépare `Paper`, `Desk` et `Porcelain` de tous
    ceux qui ont été retirés.
- **Ce qui a été essayé et écarté** — Lagoon, Neon et Circuit, en sombre puis
  en clair, plus Midnight, Ember, Nordic, Lowlight, Velvet et Porcelain. La leçon, à retenir avant d'en
  proposer d'autres : **une palette bâtie autour de deux couleurs vives donne
  un écran qui fatigue vite**, et sur fond clair la couleur doit être si
  assombrie pour rester lisible qu'il n'en reste plus grand-chose. Ce qui tient
  est un fond franc — blanc ou noir — et une seule couleur qui ponctue.
  Tous ces noms vivent dans `RETIRED_THEME_NAMES` et sont retirés des listes
  enregistrées. Le test ne fige pas
  leur nombre — il vérifie que le thème par défaut ouvre la liste et que les
  noms sont uniques.
  - **Comment on en ajoute un** : l'utilisateur donne deux couleurs
    principales — ou une image de référence — **et dit s'il le veut clair ou
    sombre**. La palette complète est dérivée de là.
  - **Recette** : la première couleur devient l'accent (et ouvre le dégradé
    d'en-tête), la seconde ferme ce dégradé **et** prend les liens, pour
    qu'elle ait un rôle et pas seulement une présence.
  - **Le compromis des thèmes clairs** : une couleur vive et saturée ne tient
    pas le contraste sur un fond clair — `#4cdcbc` sur blanc ne donne que
    1,6:1. La couleur d'origine garde donc les **grandes surfaces** (le dégradé
    d'en-tête, où elle est incontestable) pendant qu'`accent`, qui habille du
    texte et des icônes, prend une version **assombrie de la même teinte**.
    Le fond, lui, reste **blanc** : teinter les panneaux à la couleur du thème
    a été essayé et rejeté (voir ci-dessus).
    Repère mesuré : `list-source` est du texte de 10 px, donc l'accent vise
    4,5:1 sur `panel-bg`. Lagoon, Neon, Desk et Circuit sont entre 5,0 et 5,5 —
    au-dessus du thème par défaut (1,8) et de Paper (3,0), qui sont hérités.
  - Dans un thème clair, la barre latérale **reste sombre** : c'est elle qui
    donne sa structure à l'écran, et la règle de hiérarchie tient toujours. Trois préréglages
    (`Midnight`, `Ember`, `Nordic`) ont été inventés sans cette étape et
    retirés aussitôt : une galerie de thèmes que personne n'a demandés
    encombre plus qu'elle ne sert. Ils sont listés dans
    `RETIRED_THEME_NAMES` et **activement retirés** des listes enregistrées,
    puisque c'est `ensureShippedThemes()` qui les y avait mis. Un choix
    « suivre le système » qui les visait retombe sur le préréglage
    correspondant, sans quoi le réglage cesserait d'agir en silence. Ce sont de simples
  **thèmes enregistrés** : `ensureShippedThemes()` garantit leur présence en
  tête de la liste — comme le thème par défaut l'était déjà — et « Charger »
  les applique sans machinerie nouvelle. Un préréglage modifié par
  l'utilisateur s'enregistre sous un autre nom (voir plus bas) ; un préréglage supprimé revient au
  chargement suivant, parce que « suivre le système » a besoin d'eux.
  *Avant : le moteur savait tout faire — 36 couleurs, export, import, partage —
  mais ne livrait qu'un thème. Atteindre un thème sombre demandait de régler 36
  valeurs à la main.*
  - **Leurs noms ne sont pas traduits.** Le nom est l'identifiant : le traduire
    casserait la correspondance au changement de langue. Cohérent avec
    `FriRSS Default`, qui l'était déjà.
  - **Chaque préréglage définit les 38 couleurs.** `themePresets.test.ts` échoue
    si l'un en oublie une — une clé absente laisserait sur `:root` la valeur du
    thème précédent, ce qui donne une interface à moitié sombre.
  - **Piège majeur, corrigé** : un préréglage livré suit désormais le **code**,
    il n'est plus figé à la première version reçue. L'inverse était le
    comportement d'origine et s'est retourné contre nous — les quatre thèmes
    commandés ont été repassés en clair et **personne ne l'a jamais vu** : la
    copie enregistrée l'emportait, sans aucun moyen de s'en sortir depuis
    l'interface. Un correctif de préréglage doit atteindre tout le monde.
    Sans risque pour les personnalisations : régler une couleur modifie le
    thème **actif** (`frirss_theme`), pas l'entrée enregistrée.
  - **Enregistrer sous le nom d'un thème livré** (1.12.1) : des réglages
    rangés sous ce nom étaient perdus au chargement suivant. S'ils diffèrent du
    thème livré, `saveCurrentTheme()` les garde sous le premier nom libre
    (« FriRSS Night 2 »), un message dit lequel, et le thème actif prend ce
    nom : le réenregistrer ne dit plus rien. « Suivre le système » allumé, le
    choix clair ou sombre qui visait le thème livré passe à la variante, sinon
    le retour au premier plan remettrait le thème livré. Un thème livré intact
    s'enregistre sous son nom, sans effet.
    - **Déjà enregistré ainsi par une version d'avant** : rien n'est repris au
      démarrage, l'affichage garde ces couleurs comme avant, et les enregistrer
      de nouveau crée la variante. Une reprise automatique a été essayée et
      retirée : faite pendant la lecture des préférences, elle ne partait pas
      au serveur, et le rechargement perdait les couleurs.
    - **Supprimer une variante visée par « suivre le système »** ramène ce
      choix au thème livré dont elle vient, aussitôt. Il restait sur un nom
      absent, et la bascule jour/nuit ne faisait plus rien. Un thème à soi
      ainsi visé rend le choix au thème livré du mode (Default le jour, Night la
      nuit). Même repli quand le nom manque parce que le thème a été supprimé
      sur un autre appareil (`pickAutoTheme`).
    - **Remplacer un autre thème** demande confirmation (`replacesAnother`) :
      le nom tapé, ou celui d'un import, est celui d'un thème enregistré qui
      n'est pas celui en cours. Un nom vide ne s'enregistre pas (bouton grisé).
    Tests : `themeStore.saveVariant.test.ts`, `AppearanceTab.saveTheme.test.tsx`,
    `prefsSync.themeVariant.test.ts` (serveur et rechargements compris).
  - **Migrations** : `migrateColors` ne concerne plus que les thèmes
    **personnels**, les préréglages venant du code. Le premier terme de chaque
    entrée est une **liste** d'anciens défauts : une couleur peut en avoir eu
    plusieurs (`list-active` a été lilas, puis beige, puis gris neutre) et
    toutes doivent mener à la valeur du jour, sinon la moitié des installations
    reste sur une teinte abandonnée selon la version d'où elle vient. Les
    deux couleurs du panneau « Résumé IA » y passent aussi : la première
    teinte livrée (`#eefaf5` / `#bfe9d8`, du 15 au 22 octobre 2026) était
    trop pâle pour distinguer le résumé de l'article, elle suit le nouveau
    défaut (`#e6f7ef` / `#a9e0cb`).
    Le thème **actif** passe aussi par ces migrations, au démarrage et à
    l'arrivée du serveur. S'il porte le nom d'un thème livré, une couleur
    égale à celle de ce thème est laissée telle quelle : le violet « À lire
    plus tard » de Night (`#a78bfa`) est aussi un ancien défaut, et il
    s'assombrissait en `#8b5cf6` à chaque ouverture
    (`themeStore.shippedReload.test.ts`, tous les thèmes livrés). Même règle
    pour ses variantes, reconnues à leur nom (« FriRSS Night 2 »,
    `shippedOrigin`), à l'écran comme dans la liste (1.12.1).
  - **Règle de hiérarchie** : la barre latérale reste *plus sombre* que les
    panneaux. En thème sombre elle descend sous eux (`#151410` contre
    `#201f1b`) ; l'inverse la fait flotter.
- **Suivre le système** : `followSystem`, `lightThemeName`, `darkThemeName`
  (synchronisés). `syncSystemTheme()` applique le thème visé, et **conserve les
  tailles de police courantes** — une bascule au coucher du soleil qui
  remettrait aussi le corps de texte à sa valeur d'usine serait une mauvaise
  surprise. « Charger » à la main garde, lui, son remplacement complet.
  **Charger un thème à la main en fait celui du mode en cours** (1.12.1,
  `chooseForMode`) : le choix clair si l'appareil est en clair, le choix sombre
  s'il est en sombre, même pour un thème clair chargé la nuit. L'option reste
  allumée, l'autre choix ne bouge pas (sauf s'il visait le même thème livré,
  devenu une variante à l'enregistrement : les deux la suivent, et le message
  parle du mode en cours), et l'autre mode garde son thème sur les
  autres appareils. Enregistrer sous un nouveau nom suit la même règle. Les deux
  listes d'Apparence le montrent, et un message le dit (« FriRSS Paper » est
  maintenant le thème clair, `useModeThemeNotice`), parce que le sélecteur de
  l'en-tête des Préférences sert depuis toutes les sections. Avant, le thème
  chargé disparaissait sans un mot au premier retour sur l'onglet. Un thème
  importé entre aussitôt dans la liste, avec un message (1.12.1) : il disparaissait
  au premier autre thème. Il suit la même règle, et prend un nom libre si le sien
  désigne déjà un autre thème. Tests :
  `themeStore.followLoad.test.ts`, `AppearanceTab.followSystem.test.tsx`,
  `prefsSync.themeVariant.test.ts` (deux appareils).
  Deux déclencheurs : l'événement `change` de `matchMedia`, et le retour au
  premier plan (`visibilitychange`) — le système bascule souvent pendant que
  l'onglet est masqué, ce qui est le cas courant d'une PWA laissée ouverte.
  Un thème visé qui n'existe plus laisse la place au thème livré dont il vient,
  sinon à celui du mode (1.12.1). **Limite** : un thème retouché puis renommé,
  pas encore enregistré, est remplacé si l'on change d'application. Une garde a
  été essayée et retirée : elle laissait un thème sombre à l'écran en plein jour
  quand le thème affiché n'était pas dans la liste.
- **Charger par-dessus des retouches se rattrape** (1.12.1,
  `useModeThemeNotice`, `restoreTheme`) : charger un thème remplace les couleurs
  **et les tailles**. Si celles à l'écran ne sont gardées par aucun thème
  enregistré, un message le dit et propose « Annuler », qui remet le thème, ses
  retouches, les choix clair / sombre et le logo qu'un import aurait remplacé.
  Sans effet une fois la session changée. L'aide des préréglages parle aussi des
  tailles. Tests : `AppearanceTab.saveTheme.test.tsx`.
- **Chaque thème une seule fois** (1.12.1) : « Thèmes enregistrés » ne liste
  que les thèmes à soi, variantes comprises (« FriRSS Night 2 »). Les six
  livrés sont toujours dans `savedThemes` (`ensureShippedThemes`) et s'y
  montraient une seconde fois, sous leurs vignettes. Rien n'y est caché : un
  thème livré retouché s'enregistre sous un autre nom. Sans thème à soi, la
  section n'est pas affichée. La vignette du thème en cours garde son cadre et
  `aria-pressed`. Les listes « Suivre le système » et celle de l'en-tête
  proposent toujours tous les thèmes. Test : `AppearanceTab.presets.test.tsx`.
- **Les surfaces de lecture sont NEUTRES.** Décision prise à l'essai, après
  deux tentatives de teinte : `panel-bg` `#ffffff`, `panel-header-bg`
  `#fafafa`, `panel-border` `#e8e8ec`, `list-active` `#f0f0f0`. La revue
  d'interface proposait un papier tiède pour s'accorder au noir chaud de la
  barre latérale ; les thèmes de couleur ont ensuite reçu un fond légèrement
  teinté de leur propre teinte. Les deux se lisent comme **un voile de couleur
  sur les articles** — c'est le retour reçu, deux fois. La teinte reste où elle
  est le sujet (« Paper »), et où elle a un sens transitoire (survol,
  sélection). **Ne pas reteinter la surface de lecture.**
- **Aides visuelles** : survoler une couleur **encadre l'élément réel** derrière le
  panneau, et **cercle la zone correspondante** dans un aperçu vivant qui se
  recompose en direct. Couverture : 30 couleurs encadrables sur l'interface (dont
  les deux du panneau « Résumé IA », `.ai-summary`, quand il est affiché), 14
  avec une zone d'aperçu, **6 avec aucune des deux** — l'interface le dit au lieu
  de laisser attendre une mise en évidence qui n'arrivera pas.
- **Piège majeur — l'accent n'est PAS lisible partout.** Il est réglé pour le
  **panneau**. Dans un thème clair il est assombri pour tenir sur le blanc, et
  devient alors illisible sur la **barre latérale**, qui reste sombre : le
  compteur de non-lus y disparaissait dans tous les thèmes clairs sauf celui
  par défaut, dont l'accent est clair par chance. Mesuré : accent sur
  `sidebar-bg` à **2,2** dans « Paper », **3,1** dans « Riso », **3,9** dans
  « High Contrast ».
  `applyThemeToDOM()` publie donc `--sidebar-badge-text`, `--sidebar-badge-bg`,
  `--sidebar-star` et `--sidebar-readlater`, calculés par `readableOn()`
  (`src/lib/readableText.ts`), qui éclaircit juste assez pour atteindre 4,5:1
  **en gardant la teinte**. **Toute couleur posée dans la barre latérale doit
  passer par là**, jamais par `--accent` ni `--badge-*`, qui appartiennent au
  panneau.
- **Piège des couleurs en dur** : `--badge-bg` est dérivé de l'accent
  (`--badge-text`, jamais lu, a été retiré en 1.8.0), mais le badge de non-lus de la barre latérale écrivait le menthe
  à 15 % en dur — sur un thème dont l'accent change (« Paper », « High
  Contrast »), il restait vert. Corrigé en 1.4.5, en même temps que les trois
  surbrillances de glisser-déposer restées orange. **Aucune couleur de
  l'interface ne doit être écrite en dur** : elles sont toutes réglables.
- **Encres dérivées** : `--on-accent` et `--on-danger` sont calculées par
  `applyThemeToDOM()` avec `readableTextOn()` (`src/lib/readableText.ts`,
  luminance WCAG). Ce ne sont **pas** des clés de thème : rien à régler, elles
  suivent l'accent et la couleur de danger choisis. Tout remplissage plein par
  l'une de ces deux couleurs doit écrire son texte avec l'encre correspondante,
  jamais `text-white` — le blanc sur l'accent menthe par défaut ne donnait que
  1,9:1, et un accent pâle faisait disparaître le libellé de son propre bouton.
  Même fonction pour les pastilles d'étiquette et les pastilles-lettres, dont la
  couleur vient de l'utilisateur ou d'un hachage. La règle n'était pas tenue partout : en 1.8.0, 17 remplissages
  d'accent écrivaient encore `#fff` en dur, dont l'onglet actif des
  Préférences — le plus visible, dans le thème par défaut — et les boutons
  principaux (Préparer le hors-ligne, Télécharger la sauvegarde, Enregistrer).
  Garde-fou depuis 1.11.2 (`src/lib/themeTints.test.ts`) : aucun `color` blanc à
  trois lignes d'un fond `var(--accent)` — il restait les cibles d'un
  glisser-déposer de la barre latérale et l'image fantôme d'un article glissé.
- **Autres valeurs dérivées** (1.11.2, `applyThemeToDOM()`) :
  `--star-inactive`, le gris des commandes éteintes d'une ligne
  (`inactiveIconOn`), reste `#d0d1da` dans un thème ordinaire et se rapproche du
  texte secondaire jusqu'à 3:1 dans un thème **à fort contraste** — reconnu à
  ses couleurs (`isHighContrast` : titre lu à 7:1 ou plus sur le panneau), pas
  à son nom, pour qu'une copie renommée en profite ; `--card-read-opacity`
  (0,62, ou 0,85 dans ce cas) estompe une carte lue de la grille ; et
  `color-scheme` (`dark` ou `light` selon le fond du panneau), que suivent les
  listes déroulantes et les cases dessinées par le système.
  Dans ce même thème (1.12.1), les petits textes de la barre latérale ne sont
  plus estompés : `--sidebar-dim: 1` (version, totaux, nom du serveur) et
  `--sidebar-accent-text` (version de test, mot « Organisation »), et l'encre
  des pastilles compte leur voile et celui de la ligne choisie (`badgeInkOn`).
  Mesuré, au pire : 3,1 → 4,5. Les autres thèmes n'ont pas ces deux variables :
  chaque texte y garde l'estompage écrit à côté de lui.
- **Piège** : `--sidebar-header-from` / `--sidebar-header-to` sont des **clés de
  thème**, pas des variables CSS ; seul `--sidebar-header-bg` est publié.
- **Ligne « Enregistrer le thème actuel » à 320 px** (1.9.0) : le champ du
  nom est `flex-1 min-w-0`, le bouton `flex-shrink-0 whitespace-nowrap`.
  Sans `min-w-0`, le champ gardait sa largeur intrinsèque (~200 px) et
  « Enregistrer » sortait de sa ligne dans sept langues (jusqu'à 33 px en
  français, hors de l'écran avec des polices plus larges). Mesuré contre la
  feuille construite dans les dix langues : le bouton finit au bord de la
  ligne. Test : `AppearanceTab.narrow.test.tsx`.
- **Lignes de couleur** (1.12.1) : le nom passe à la ligne au lieu d'être coupé,
  et sur téléphone une valeur `rgba(…)` est bornée à 120 px
  (`.prefs-color-value`) ; elle se lit en entier dans le champ qu'ouvre un
  toucher. « Séparateur (barre latérale) » se lisait « S… » à 320 px. Mesuré
  dans les dix langues à 320, 390, 768 et 1440 px. Test :
  `AppearanceTab.colorRow.test.tsx`.

---

## Préférences

**Mots longs et texte agrandi** (1.12.1). Les choix en segments (`Segmented`)
ont des largeurs égales tant que les mots y tiennent ; un mot long prend sa
largeur sur ses voisins, puis les boutons passent à la ligne
(« Veröffentlichungsdatum » sortait du sien de 38 px à 320 px,
« Nieprzeczytane » de 28). Avec le texte du navigateur à 200 % sur un
téléphone, « Réinitialiser » et la croix passent sous le titre au lieu de
s'écrire dessus ; la durée du tirage, « Importer », les proportions d'image et
les lignes de comptes tiennent aussi dans l'écran. À la taille normale, rien ne
bouge. Tests : `prefsUi.segmented.test.tsx`, `Preferences.header.test.tsx`.

**Navigation dépliable, une page par section** (1.11.0, décision du
propriétaire). La colonne de gauche liste les sections, chacune avec son
icône. Un clic ouvre la section **et déplie ses sous-titres** sous son nom ; un
second clic sur la section ouverte les replie. Une section dépliée **le reste**
quand on en ouvre une autre (plusieurs peuvent l'être à la fois) : la voir se
replier toute seule gênait (décision du propriétaire, 2026-11-25). Le réglage
**« Replier les autres sections »** (Mise en page → Panneau des préférences,
`prefsNavAutoCollapse`, désactivé par défaut, synchronisé) rétablit le repli
automatique. Un sous-titre d'une autre section dépliée ouvre cette section à
cet endroit. Un clic sur un sous-titre fait
défiler la page jusqu'à lui et y met le focus, et le sous-titre à l'écran est
marqué pendant la lecture (suivi du défilement, tu pendant un défilement lancé
par un clic : la dernière sous-partie, trop courte pour monter en haut, aurait
volé la sélection). Un geste de l'utilisateur (molette, doigt, touche de
défilement, barre de défilement) met fin à cette pause : sans cela, une molette
dans la seconde laissait le repère sur la sous-partie cliquée (1.11.0). Une pastille teintée (`--accent-glow`) glisse d'une
section à l'autre ; teintée et non pleine, pour que le libellé garde sa couleur
pendant le trajet. **Sur téléphone**, la liste reste un écran à part mais
déplie de la même façon : toucher une section déplie ses sous-titres (sa page
est montée, cachée, pour qu'on puisse les lire), toucher un sous-titre ouvre
la page à cet endroit. Une section sans sous-titre (Étiquettes,
`SECTIONS_WITHOUT_SUBS`) s'ouvre tout de suite. Dans la page, une **barre
collante** porte « Retour » et le nom de la section (le `h2` de la page est
masqué) : le bouton était en tête de page, il fallait remonter tout en haut
pour sortir. Les bandeaux des sous-parties collent sous elle
(`--prefs-sticky-top`, 3 rem sur téléphone, 0 ailleurs). Le défilement vers un
sous-titre lit ce décalage dans le `top` calculé du bandeau, en pixels : la
variable elle-même se lit telle qu'écrite (« 3rem » donnait 3 px, et la page
s'arrêtait 45 px trop bas). Au retour, la liste marque la sous-partie qu'on
quitte. Le survol de la navigation est réservé aux souris
(`@media (hover: hover)`) : sur iPhone, il restait collé après un toucher.
Toujours sur téléphone : la liste, cachée pendant la page, revient centrée sur
la sous-partie quittée (elle repartait du haut), et « Retour » lui rend le
focus (il tombait sur la page : le Tab suivant repartait de « Réinitialiser ») ; une section dépliée en bas de
liste remonte à l'écran une fois ses sous-titres lus ; une page lue sans aucun
sous-titre s'ouvre au premier toucher, sauf l'administration, qui charge ses
comptes dès qu'on la déplie (`SUBS_FROM_SERVER` : ses sous-titres viennent du
serveur ; avant, la toucher ne faisait rien). Le premier bandeau d'une page
perd sa marge haute (`data-pref-lead`) : le titre de page masqué, elle laissait
un grand blanc sous la barre. « Replier les autres sections » vaut aussi sur
téléphone (plus d'étiquette « Sur ordinateur »).
La page IA reprend les cartes et lignes des autres pages (`PrefCard`,
`PrefRow`) : Résumés, Traduction et Mes clés. Dans Étiquettes, la pastille de
couleur garde ses 20 px, au centre d'une zone tactile de 44 px (sur le bouton
lui-même, la zone l'étirait en rectangle).
- **Les sous-titres sont lus dans la page**, pas recopiés : la navigation
  prend les `h3` marqués `data-pref-sub` de la section ouverte
  (`PrefHeading`, `prefsUi.tsx`), en ordre de document, et un
  `MutationObserver` la tient à jour. Un bloc absent (mot de passe d'un compte
  SSO, fournisseurs IA hors admin) n'apparaît pas ; un bloc ajouté avec
  `PrefHeading` apparaît seul. `navLabel` donne un libellé court quand le titre
  porte plus que son nom (« Utilisateurs — 3 comptes »).
- **Fin des onglets dans l'onglet** : Apparence avait ses propres onglets
  (Thème, Couleurs, Tailles, Identité). Ce sont maintenant quatre sous-parties
  d'une même page, listées par la navigation, Identité en tête (décision du
  propriétaire, 2026-11-25). L'encadrement d'une couleur
  survolée ou épinglée ne dépend donc plus d'un sous-onglet ouvert.
- **Hiérarchie** : nom de la section en `h2` (20 px), sous-parties en `h3`
  (15 px, couleur des titres), groupes internes en `h4`
  (12,5 px). Les réglages d'une sous-partie sont groupés dans un bloc à filets
  (`PrefCard`, `PrefRow`) : libellé 13 px couleur des titres, aide 12 px. Le
  reste du panneau est passé d'un cran (12 → 13 px, 11 → 12 px, 10 → 11 px) et
  les aides ont perdu leur opacité de 70 %, qui les faisait passer sous le
  contraste lisible. Les anciens titres en capitales grises de 11 px (1.8.0)
  étaient le texte le plus petit et le plus pâle de la page.
- **Sous-titres de la navigation sur une seule ligne** : colonne de 240 px
  (panneau de 720 px), retrait réduit ; « Icônes d'action des articles », le
  plus long en français, tient en gras. Plus long (allemand), le libellé se
  coupe par « … » et reste entier au survol (`title`). Les titres longs ont
  un **libellé court** pour la navigation (`navLabel`, clés
  `preferences.navShort.*` : « Icônes d'action », « Gestes et touches »,
  « Images », « Par flux », « SSO »…), le titre entier restant dans la page.
- **Piège du bandeau collant** : un bandeau déjà dépassé reste collé en haut,
  donc sa position mesurée est « en haut ». Un clic sur une sous-partie située
  plus haut ne défilait pas. La position se lit dans la page (`flowTop`,
  bandeau mesuré un instant sans `sticky`), pour le défilement comme pour la
  teinte.
- **Sous-partie choisie teintée** : un clic sur un sous-titre de la navigation
  teinte toute la sous-partie dans la page (`--accent-glow`, filets d'accent
  haut et bas), bandeau compris (`data-pref-marked`, la même teinte posée sur
  le fond du panneau puisqu'il est opaque). Sur un grand écran la page ne
  défile pas : sans elle, rien ne disait où était la sous-partie. Le fond est
  calculé (`SubMark`, du bandeau au suivant) plutôt que porté par un
  conteneur, les sous-parties n'étant pas toutes enveloppées. Il s'en va au
  changement de section ou dès que le défilement amène une autre sous-partie.
- **Bandeau de sous-partie collant** : chaque `h3` est un bandeau pleine
  largeur (fond du panneau, filet dessous, `position: sticky`) qui reste en
  haut pendant qu'on lit sa sous-partie, recouvert par le suivant. Il déborde
  du rembourrage de la page par `--prefs-pad` (posé sur `.prefs-content`) pour
  que le filet aille d'un bord à l'autre. Demandé parce que la séparation des
  parties « n'était pas très claire » ; écartés à la place : n'afficher
  qu'une sous-partie à la fois (contenu caché, Ctrl+F aveugle, pages d'un
  seul interrupteur) et changer de sous-partie au défilement (sauts
  involontaires au trackpad et au doigt). Piège : un `h3` placé dans un
  parent à largeur limitée (`max-w-xs`) ou dans une ligne flex fait un
  bandeau tronqué ; une action sur la ligne du titre passe par
  `PrefHeading action=…` (c'est ce qu'a fait l'interrupteur de l'IA). Cette
  action peut rétrécir (`min-w-0`) : longue (« KI aktivieren (…) »), elle passe
  sous le titre et son texte va à la ligne au lieu de pousser l'interrupteur
  hors de l'écran. Autre piège : un bandeau colle tant que **son conteneur**
  est à l'écran. Dans une page, chaque sous-partie a donc son conteneur
  (`<section>`) : posé à même la page à côté de sections, le bandeau
  « Barre des serveurs » restait collé jusqu'en bas et réapparaissait sous les
  sous-parties suivantes (1.11.0).

Sections, dans l'ordre : **Lecture** (liste d'articles, marquer comme lu,
article, aléatoire), **Apparence** (identité, thème, couleurs, tailles),
**Mise en page** (barres du desktop, barre des serveurs, colonne de lecture,
icônes d'action), **Clavier** (raccourcis, touches et gestes fixes), **Flux**
(serveurs FreshRSS, catégories), **Étiquettes**, **Hors ligne** (préparer,
images), **IA** (montrée quand l'IA est activée ou pour un administrateur),
**Compte** (langue, mot de passe, liaison SSO, Instapaper, réinitialiser le
thème), puis **Administration** pour les
administrateurs. La langue se choisit par son **nom dans sa propre langue**
(« Français », « Українська », « 简体中文 ») depuis 1.11.2, sur deux colonnes au
téléphone et trois au-delà ; avant, des codes (« FR », « UK », « ZH »). Dans
Étiquettes, le tri s'appelle « Trier par ordre alphabétique »
(`preferences.labels.sortAlpha`), plus « A→Z » écrit en dur. « Général », un bloc de onze réglages sans ordre, a été
réparti entre Lecture, Clavier et Compte ; un nom de section inconnu ouvre
Lecture.

**« Chercher un réglage »** (1.12.1, `SettingsSearch.tsx`, `settingsIndex.ts`) :
un champ en haut de la navigation, sur ordinateur comme sur téléphone, collé en
haut quand la liste défile. Dès la première lettre, les résultats prennent la
place de la liste des sections, qui revient telle quelle une fois le champ
vidé. Chaque résultat porte son libellé et son chemin (« Apparence › Tailles ›
Lecture »). La recherche ignore accents et majuscules
(`normalizeForSearch`), prend les mots dans n'importe quel ordre, et fouille
les libellés, les aides, les choix proposés et quelques **mots courants par
langue** (`preferences.search.words.*` : « police », « mode nuit »,
« mdp », « clé API »…). Le
libellé passe avant les mots courants, puis les aides ; un nom de section seul
ne sort pas toute la section, mais précise (« lecture titre »).
- **Touches** : celles de la palette ⌘K. ↑ ↓ choisissent, Entrée ouvre, Échap
  efface la recherche (une seconde fois, il ferme le panneau), et le retour
  d'Android fait de même (`useBackLayer`). Le focus reste
  dans le champ (`role="combobox"`, `aria-activedescendant`). Entrée tenue
  enfoncée ouvre le réglage sans le changer : ses répétitions sont ignorées
  jusqu'au relâchement (`ignoreHeldKey`). Le nombre de
  résultats ou « Aucun réglage trouvé » est annoncé. 16 px et 44 px au doigt :
  iOS ne zoome pas.
- **Choisir un résultat** ouvre la section, amène la ligne sous le bandeau de sa
  sous-partie, met le focus sur sa commande et **teinte la ligne** quatre
  secondes, ou jusqu'au premier défilement (`data-pref-pointed`, la teinte d'une
  sous-partie choisie dans la navigation, sans animation). Sur téléphone, un
  champ de texte ne prend pas le focus : le clavier s'ouvrirait par-dessus. Une
  page qui attend le serveur (Administration, IA) se complète après coup : on y
  retourne pendant cinq secondes, sauf au premier geste. Un bouton posé dans un
  bandeau collant (« Réinitialiser les raccourcis ») mène au bandeau, à sa
  place dans la page.
- **Ce qu'un compte ne voit pas n'est pas proposé** : administration, IA
  éteinte, « Mes clés » non permises, mot de passe d'un compte SSO, liaison SSO
  sans SSO (demandé au serveur à la première recherche seulement). Un réglage
  caché par un autre (largeur de la colonne, thème clair, champs du SSO) mène à
  celui dont il dépend (`near`), sinon à sa sous-partie.
- **La liste ne peut pas dériver en silence** : un réglage y est désigné par la
  clé de son libellé, et retrouvé dans la page par ce même texte.
  `settingsIndex.test.tsx` rend les dix sections, tout allumé, et échoue si un
  titre, un libellé, un interrupteur, un choix, un curseur, une liste ou un
  champ n'est pas dans l'index, ou si un réglage de l'index ne se trouve pas.
  Un réglage ajouté se déclare donc dans `SETTINGS`. Interactions :
  `SettingsSearch.test.tsx`.

**Échap ferme le panneau même quand le focus est retombé sur la page**
(1.8.0) : la touche est écoutée sur le panneau (`onKeyDown`) ET sur le
document, mais là seulement quand `document.activeElement` est `<body>`. Un
bouton qui se désactive pendant son travail (« Tester » le jeton maître,
« Enregistrer ») perd le focus : Échap ne fermait alors plus rien. Un menu ou
une boîte qui a le focus garde la main sur sa touche
(`Preferences.portal.test.tsx`).

⚠️ **L'en-tête doit garder sa croix de fermeture atteignable.** Le sélecteur de
thème n'avait aucune contrainte de largeur : sur un écran étroit il poussait
un bouton « Tout réinitialiser » (parti depuis, voir ci-dessous) à la ligne, puis
la croix **hors du panneau** — plus
aucun moyen de sortir des préférences. Reproduit à 320 px de large (un iPhone
avec le zoom d'affichage) : la croix tombait à 376 px. Le titre est
`flex-shrink-0`, le sélecteur cède avant lui sans descendre sous 76 px, et le
groupe de droite est `flex-shrink-0` pour ne jamais être poussé dehors.

**Sur téléphone, l'en-tête ne porte que le titre et la croix** : le raccourci de
thème, même réduit à 76 px, chevauchait le bouton voisin à 320 px. Il n'est plus
rendu (`useBreakpoint() === 'mobile'`) : les thèmes sont tous dans la section
Apparence. Tablette et desktop le gardent. Test : `Preferences.header.test.tsx`.
Là où elle existe, la liste porte son nom, « Thème », écrit devant elle
(1.12.1) : il n'existait que pour les lecteurs d'écran. À l'étroit, la liste se
réduit d'abord, puis le mot, jamais la croix.

**« Réinitialiser le thème » est en bas de Compte** (1.12.1,
`ResetThemeSection`). Il était dans l'en-tête, en rouge à côté de la croix : le
premier texte qu'on voyait à chaque ouverture, et un voisin risqué au doigt. Son
titre dit ce qu'il remet à zéro, sa phrase aussi (`resetThemeTooltip`, son
ancienne infobulle) : les couleurs et les tailles du thème en cours, telles
qu'il a été enregistré, rien d'autre. Même boîte de confirmation. À ne pas
confondre avec les trois autres, qui restent où ils sont : « Réinitialiser les
couleurs » et « Réinitialiser les tailles » (Apparence), et celui des couleurs
d'étiquettes (Étiquettes). Test : `ResetThemeSection.test.tsx`.


- **Où** : `src/components/Preferences/`
- **Spec** : `docs/superpowers/specs/2026-08-21-preferences-rework-design.md`
- **Garde-fou** : `src/components/Preferences/settingsCoverage.test.ts` fige un
  relevé de **229 réglages** et échoue si l'un cesse d'être référencé. Ne jamais
  modifier le relevé pour faire passer le test. Deux changements assumés le
  2026-10-28 (1.8.0) : `preferences.resetAll` / `resetAllTooltip` deviennent
  `resetTheme` / `resetThemeTooltip` (le bouton promettait de « tout »
  réinitialiser, il ne rétablit que le thème en cours), et
  `preferences.confirm` (« Confirmer ? ») sort du relevé avec le mécanisme du
  bouton qui se changeait en confirmation, remplacé partout par
  `ConfirmDialog` sur décision du propriétaire. Son parcours est **récursif**
  depuis le 2026-08-26 : à plat, il déclarait disparu tout réglage déplacé dans
  un sous-dossier du panneau. Deux titres sortis le 2026-11-25 avec la
  navigation dépliable : `preferences.general.title` (la section n'existe
  plus) et `preferences.offline.title` (il doublait le nom de la section).
- **Montage des sections** : une section n'est montée qu'à sa **première
  visite**, puis y reste, masquée par un `display:none` en ligne. Le montage
  conditionnel d'origine la détruisait à chaque changement : Flux et
  Administration (puis le bloc admin d'`AiTab`, qui appelle `getAiProviders()`
  quand `active`), seules sections à appeler le réseau au montage,
  repayaient un aller-retour complet à chaque retour, écran vide. Mesuré après
  correction : **zéro requête** sur trois allers-retours entre deux sections —
  sauf `AiTab`, qui recharge volontairement ses fournisseurs (`getAiProviders()`)
  à **chaque** activation, sans écran vide pour autant.
  - Le style en ligne n'est pas un caprice : la règle
    `.prefs-panel-body > [hidden]` ne vise que les enfants directs, et
    l'attribut `hidden` seul perd contre une classe utilitaire d'affichage.
  - **Conséquence à ne pas oublier** : une section qui reste montée ne peut plus
    compter sur son démontage. Quatre d'entre elles reçoivent donc une prop
    `active` — `AppearanceTab` (sans quoi l'encadrement de couleur resterait à
    l'écran depuis une autre section), `OfflineTab` (qui doit relire l'espace
    disque à chaque retour), `AdminTab` (qui revalide en silence, sans
    repasser par son écran de chargement) et `AiTab` (qui recharge les
    fournisseurs à chaque retour ; montée seulement pour un admin ou quand l'IA
    est activée).
- **Synchronisation** : les préférences logiques sont synchronisées par le serveur
  (`UI_SYNC_KEYS`) ; les préférences géométriques — largeurs de panneaux,
  visibilité de la barre latérale — restent locales à chaque appareil.
- **Mise en page** (`src/components/Preferences/LayoutTab.tsx`) : six
  sous-parties. Les trois barres du format desktop (liste, volet de lecture,
  raccourcis ; voir « Barres personnalisables sur desktop » ci-dessous)
  portent l'étiquette **« Sur ordinateur »** à côté de leur titre. Les trois
  autres valent pour tous les écrans : la barre des serveurs (*Automatique*,
  *Toujours*, *Jamais* ; voir « Deux endroits, un seul complet »), la colonne
  de lecture et les icônes d'une ligne ; les ranger sous « Sur ordinateur »
  laisserait croire le contraire. Les icônes d'une ligne : quatre
  interrupteurs, un par icône de la barre d'actions d'une ligne d'article
  (favori, à lire plus tard, ouvrir l'original, ✓) — toutes actives par
  défaut. Un seul objet en stockage (`useUiStore(s => s.rowActions)`,
  `setRowAction(kind, visible)`, clé `frirss_rowActions`), pas quatre
  booléens séparés : une seule entrée dans `UI_SYNC_KEYS` et dans les clés
  JSON restaurées, qu'une cinquième icône future n'aura pas à toucher.
  Décocher une icône **retire** son emplacement (les autres se resserrent) ;
  c'est différent de l'absence par article (ex. « ouvrir l'original » sans
  URL source), qui **réserve** l'emplacement au lieu de le retirer — voir
  `rowActionSlots()` plus haut. Ces quatre interrupteurs ne règlent QUE les
  outils affichés sur la ligne : ni les boutons du volet de lecture (réglés à
  part, sur desktop seulement), ni l'état des options de la piste en tête de
  liste (source, favicons, séparateurs de dates, barre — qui règlent le
  CONTENU montré par la ligne, pas les OUTILS qu'elle propose).
  - **Piège — deux des quatre interrupteurs emportent un geste avec eux.**
    Masquer « Favori » ou « À lire plus tard » retire aussi l'appui long (et le
    clic droit) qui classe un article dans une catégorie depuis la liste : le
    geste vit dans ces deux boutons, pas dans la ligne. Le texte d'aide de la
    section l'annonce ; les balayages et les raccourcis, eux, sont bien
    inchangés.
  - **Piège** : un appareil resté sur une version antérieure à cette
    fonctionnalité synchronise (ou relit depuis `localStorage`) un objet
    `rowActions` auquel il manque les clés ajoutées depuis. Sans
    complétion, `settings[kind]` vaudrait `undefined` — donc faux — et une
    icône disparaîtrait sans que personne l'ait décoché. `normalizeRowActions()`
    (`src/lib/rowActions.ts`) comble les clés manquantes avec
    `DEFAULT_ROW_ACTIONS`, et tourne aux **deux** endroits où l'objet entre
    dans le magasin : au chargement (`loadJson` + `normalizeRowActions`) et à
    la restauration synchronisée (`applyServerPrefs`) — exactement le même
    piège, et le même remède, que `normalizeImagePreset` pour
    `offlineImagePreset`.

- **Barres personnalisables sur desktop** (1.9.0, *Préférences → Mise en
  page → Sur ordinateur*) : chaque bouton de la barre de la liste (12 :
  Rechercher, Non lus, Aléatoire, Favoris, Tout lu, les quatre bascules et le
  bouton de l'ordre de la piste d'options, la densité, la disposition), la barre de la liste
  **entière**, chaque bouton du volet de lecture (12 : Retour, Lu/Non lu,
  Favori, À lire plus tard, Étiquettes, Article complet, Résumer, Traduire,
  Original, Partager, Mode Focus, A−/A+) et la barre des raccourcis se
  masquent. Tout est visible par défaut. Spec :
  `docs/superpowers/specs/2026-11-04-desktop-toolbar-visibility-design.md`.
  - **Où** : registre pur `src/lib/toolbarItems.ts` (`TOOLBAR_ITEMS`, un
    élément = une ligne ; `normalizeToolbarVisibility`, `resetToolbarZone`,
    `separatorsBefore`) ; `useToolbarShown()` (`src/hooks/`) ; un seul objet
    `toolbarVisibility` (`frirss_toolbarVisibility`, `setToolbarVisible`,
    `resetToolbarZone`), dans `UI_SYNC_KEYS` et les clés JSON restaurées ;
    libellés `preferences.toolbars` (`items.<id>` pour chaque élément, repris
    des libellés des boutons dans chaque langue).
  - **Desktop seulement** : `useToolbarShown` rend toujours vrai hors du
    format `desktop` de `useBreakpoint` (format forcé compris), parce que la
    palette n'y existe pas. ⚠️ La branche « 2 colonnes » d'`ArticleList` sert
    AUSSI la tablette (`is2Panel` vaut vrai hors desktop) : c'est
    `useToolbarShown`, pas la branche, qui protège la tablette. Les
    Préférences restent réglables depuis un téléphone, avec la mention
    `desktopOnly`.
  - **Règle de sûreté** : un élément n'est masquable que s'il a sa commande
    dans la palette — les barres l'offrent par `src/lib/toolbarCommands.ts`
    (voir *Palette de commandes*), Rechercher, la disposition, Résumer et
    Traduire ont leurs commandes statiques. Garde-fou :
    `src/lib/toolbarCoverage.test.tsx`, en 2 colonnes, 3 colonnes **et**
    grille (une dérive propre à la grille ne rougit que là).
  - **Masquer retire, rien ne bouge** : les séparateurs suivent les groupes
    réellement affichés (`separatorsBefore` : jamais en tête, en queue ni
    doublés) — et, la barre repliée sur plusieurs lignes, jamais seuls au
    bout ou en tête d'une ligne (`markOrphanSeparators`, voir *Affichage
    aléatoire*) ; la piste d'options vide, la rangée d'actions vide (3 colonnes)
    et le trait vertical après le titre (2 colonnes) ne sont pas rendus ;
    `useToolbarFold` reçoit la visibilité dans ses dépendances, pour ne pas
    garder replié un libellé qui a désormais la place.
  - **Barre de la liste masquée** : la liste commence tout en haut, sans titre
    ni compteur ; `.article-list-header` ne revient que pour la **zone de
    recherche**, tant qu'une recherche est ouverte (`f`, palette) ou active
    (bandeau et sa croix) — sinon on ne verrait ni ce qu'on tape ni comment
    effacer. Le champ et le bandeau perdent alors leur trait du haut
    (`topRule` de `SearchBar`) : il les séparait de la barre, et sans elle
    soulignait le haut de la colonne. Le ☰ (rouvrir la barre latérale) part avec elle : `b` et la
    commande `action:toggleSidebar` restent.
  - **☰ de secours** (1.9.0, décision du propriétaire du 2026-11-05) :
    un iPad en paysage est un desktop (≥ 1024 px) et n'a souvent pas de
    clavier ; barre de la liste ET barre latérale masquées, rien ne rouvrait
    la barre latérale (ni `b`, ni la palette, au doigt). Dans ce seul cas —
    format desktop, `listBar` masquée, `sidebarVisible` faux —, un petit ☰
    se pose en haut d'un **rail** que le corps de la liste réserve à gauche
    (`.list-body--rail`, `index.css`) : une bande de 42 px (56 px au doigt)
    dans la couleur de la barre latérale, bordée d'un trait `--panel-border`
    — la barre latérale, repliée. Le bouton (`.list-sidebar-reveal--rail`)
    n'a pas de pastille, il prend l'encre de la barre latérale
    (`--sidebar-text`, `--sidebar-text-active` teinté au survol et au focus) ;
    30 px à la souris, 44 px au doigt, 6 px d'air de chaque côté. Son ancre
    est de hauteur nulle et le rail ne prend que de la largeur : la liste
    commence toujours tout en haut ; sous la zone de recherche quand elle est
    ouverte. ⚠️ **Jamais par-dessus la liste** (relecture 1.9.0) : la
    première version flottait sur la première ligne et en recouvrait la
    pastille « non lu » (grille), le point (liste compacte), la vignette
    (aperçu) ou la source (standard) — un coin que le défilement ne dégage
    pas. Mesuré dans Chrome contre la feuille construite, dans les quatre
    modes : aucun recouvrement, première ligne à la même hauteur.
    Protections : `ArticleList.toolbar.test.tsx` (le rail suit le ☰, en 2 et
    3 colonnes et en grille) et `listSidebarRail.test.ts` (l'arithmétique
    bouton/rail à la souris et au doigt, aucun décalage vertical) — jsdom ne
    met rien en page.
    Même nom que le ☰ de la barre (`sidebar.showSidebar`), aucune chaîne de
    plus. Le masquage, lui, reste appliqué sur un écran large tactile. Barre
    de la liste visible, ou barre latérale ouverte : rien ne change. Le ☰
    disparaît avec son clic : **le focus passe dans la barre latérale
    ouverte**, sur sa première entrée de navigation (`src/lib/focusSidebar.ts`,
    après un rendu forcé par `flushSync`) — il retombait sur `<body>`.
    **Le volet de lecture a le sien** (relecture 1.9.0,
    `ReadingPane.toolbar.test.tsx`) : en 2 colonnes et en grille, l'article
    ouvert cache la liste ; « Retour » masqué et barre latérale fermée, plus
    rien n'en sortait sans clavier. Dans ce seul cas (desktop, `showBack`,
    `back` masqué, `sidebarVisible` faux, hors focus lecture — qui cache la
    barre latérale de toute façon et se quitte d'un double-clic), un ☰ ouvre
    la barre latérale, avec le même nom et le même focus : en tête de la
    barre du volet quand elle est rendue, sinon flottant en haut à gauche de
    l'article, avec la pastille de `.list-sidebar-reveal` (sans le rail : le
    volet n'en a pas).
  - **Volet sans aucun bouton visible** : `.reading-toolbar` n'est pas rendue
    et la progression passe en liseré en haut du volet, comme sur mobile.
    Masquer Favori ou À lire plus tard retire aussi leur appui long (classer),
    comme pour les icônes des lignes ; le texte d'aide le dit.
  - **Barre des raccourcis** : un seul interrupteur (ses éléments viennent des
    raccourcis réassignables, hors registre). Masquée, elle emporte la mention
    « ⌘K Palette » : l'aide de la section rappelle la touche, et `?` reste.
  - **« Tout réafficher »** par zone, actif seulement si quelque chose y est
    masqué ; non destructif, donc sans confirmation. Son nom accessible dit la
    zone (« Tout réafficher : Barre de la liste », `app.labelValue`, 1.9.0) :
    les trois boutons portaient le même. Barre de la liste
    éteinte, ses douze interrupteurs restent visibles mais grisés.
  - **Piège** : comme `rowActions`, un appareil resté sur une version
    antérieure synchronise un objet sans les éléments récents — une clé absente
    ou non booléenne vaut **visible** (`normalizeToolbarVisibility`, au
    chargement ET à `applyServerPrefs`).
  - Tests : `toolbarItems.test.ts`, `useToolbarShown.test.tsx`,
    `ArticleList.toolbar.test.tsx`, `ReadingPane.toolbar.test.tsx`,
    `ShortcutBar.test.tsx`, `LayoutTab.toolbars.test.tsx`,
    `toolbarCoverage.test.tsx`, `uiStore.test.ts`.

---

## Administration

Gestion des comptes (création, édition, rôle, mot de passe, suppression ;
comptes liés au SSO marqués « Local + SSO », déliables par l'icône du maillon
barré), mode d'authentification, configuration OIDC, URL break-glass, ouverture
des inscriptions, animation de connexion. Les boutons d'un compte sont des
icônes au trait depuis 1.11.2 (crayon, clé, maillon barré, croix) : les émojis
d'avant se dessinaient autrement sur chaque appareil et ne suivaient pas le
thème (garde-fou `src/components/noEmojiIcons.test.ts`, toute l'interface).

- **Où** : `server/routes/admin.ts`, `src/components/Preferences/AdminTab.tsx`
- **`PUT /api/admin/settings` tout ou rien** (1.9.0,
  `server/test/requestShapes.test.ts`) : chaque champ est vérifié avant la
  première écriture — booléens pour `registrationEnabled`, `ssoOnly`,
  `oidcEnabled`, chaînes pour les champs OIDC, animation dans sa liste —,
  puis tout est écrit dans une seule transaction. Avant, un refus laissait
  écrits les réglages qui le précédaient (l'inscription ouverte, puis 400 sur
  l'animation), et un `oidcIssuer` objet donnait un 500.
- **Types stricts sur `PUT /api/admin/users/:id`** (1.8.0) : `active` doit être
  un booléen et `role` une chaîne. La garde « ne pas se désactiver soi-même »
  testait `active === false` quand l'écriture désactivait pour toute valeur
  fausse : `{"active":0}` passait, et un admin seul rendait l'instance sans
  administrateur (seule issue : éditer SQLite).
- **Un identifiant n'a qu'une écriture** (1.12.1, `parseId` et `strictId`,
  `server/test/strictIds.test.ts`) : l'entier positif en décimal. Tout le reste
  (`1%00`, `01`, `1.0`…) est une ligne inconnue, 404, sur toutes les routes
  numériques : comptes, serveurs, fournisseurs et clés IA, et `X-Server-Id` du
  proxy. SQLite lisait `1\0` comme 1 là où la garde « pas votre propre compte »
  lisait NaN : le seul admin pouvait se rétrograder ou se supprimer. Une
  consigne de résumé garde son identifiant en texte.
- **Chaque action sur un compte se confirme** (1.8.0, décision du
  propriétaire) : donner ou retirer les droits d'administrateur, désactiver ou
  réactiver, supprimer passent par `ConfirmDialog` (bouton rouge pour retirer,
  désactiver, supprimer), qui nomme le compte. Avant, les pastilles « Admin »
  et « Actif » — d'apparence de simples étiquettes — agissaient au premier
  clic, et la croix devenait « ? » pendant 5 s : le second clic d'un
  double-clic supprimait le compte. Les pastilles portent un nom accessible
  fait du mot affiché puis de l'action (« Actif : Désactiver le compte de
  Bob ») : la commande vocale appelle un bouton par le mot qu'on y lit.
- **Un échec se dit** : un chargement en échec affiche `admin.errorLoad` (il
  montrait « 0 utilisateur » comme une liste vide), une action refusée un
  toast `admin.errorUpdate` — le compte n'est pas changé à l'écran. Test :
  `AdminTab.confirm.test.tsx`.
- **Après une suppression, le focus passe à la carte voisine** (1.12.0) : la
  carte du compte supprimé part avec son bouton, et le focus tombait sur
  `<body>` (Tab repartait de « Theme »). Il va au bouton Supprimer de la carte
  qui prend sa place, de la précédente si c'était la dernière, à défaut (son
  propre compte, sans Supprimer) au premier bouton utilisable de la carte.
  Un échec garde la carte, et la boîte rend le focus à son bouton. Test :
  `AdminTab.focus.test.tsx`.
- **Les réglages aussi disent leur échec** (1.12.1) : inscriptions, animation,
  SSO, mode d'authentification et formulaire SSO affichent le toast
  `admin.errorUpdate`, et l'écran reste à la valeur du serveur. Ils se
  taisaient. Une saisie SSO pas encore enregistrée survit à un passage par une
  autre section ; intact ou enregistré, le formulaire se relit au retour.
- **Éditeurs de compte** (1.12.1) : un champ vidé s'efface vraiment (l'adresse
  devient `NULL`, le nom affiché reprend l'identifiant ; absent ou `null`, un
  champ ne change pas). La réponse porte les mêmes colonnes que la liste,
  `sso_linked` compris. Une réponse lente ne ferme plus l'éditeur d'un autre
  compte, ouvert entre-temps ; un échec qui arrive alors se dit par un toast.
  « Modifier » et « Mot de passe » nomment leur compte au lecteur d'écran.
  Tests : `AdminTab.saves.test.tsx`, `server/test/adminUserEdit.test.ts`.

---

### Gouttière de défilement
`.nice-scroll` (`src/styles/index.css`) réserve la gouttière en permanence
(`scrollbar-gutter: stable`), sur la liste d'articles et le volet de lecture.

- **Pourquoi** : sans elle, la colonne change de largeur chaque fois que la
  barre de défilement apparaît ou disparaît. Depuis que le ✓ retire la ligne
  (2026-09-01), la liste franchit ce seuil en permanence — un retrait la fait
  passer sous la fenêtre, le rattrapage la repasse au-dessus — et la colonne
  tressautait sous le curseur pendant un marquage rapide.
- **Piège** : le symptôme est invisible pour qui a des barres en superposition
  (macOS par défaut), puisqu'elles ne prennent aucune place. Il n'apparaît
  qu'avec des barres classiques — macOS réglé sur « Toujours », Windows, Linux.
  Ne pas conclure d'un écran de développeur que le problème n'existe pas.

## Backend

### Journal d'accès
Une ligne par requête sur la sortie standard : horodatage, méthode, **chemin**,
code, durée. `/api/health` est sauté (bruit de sonde) et le journal est muet
sous `NODE_ENV=test`.

- **Où** : `server/accessLog.ts` (monté dans `server/index.ts`)
- **Ce que l'instance retient de ses lecteurs — décision du 2026-09-04** : la
  **chaîne de requête n'est pas journalisée**. Le middleware écrivait
  `req.originalUrl` ; c'était sans conséquence tant qu'aucune route ne portait
  de donnée en query string, et `/api/proxy` passe sa cible dans un en-tête,
  qui n'est pas journalisé. `GET /api/extract?url=…` (1.4.10) a changé cela :
  un conteneur de production aurait consigné l'URL complète de **chaque
  article extrait par chaque compte** — préchargement des dix articles suivants
  et balayage `prepareOffline` de trente jours compris, donc un historique de
  lecture plus large que ce que la personne a réellement lu. Le journal écrit
  donc `req.path`.
- **Pourquoi le chemin plutôt qu'une exception pour cette route** : une
  exception aurait été à re-décider à chaque nouvelle route portant une donnée
  en query string, et à oublier une fois. La cible n'a pas quitté la query
  string en revanche — l'y déplacer aurait touché la garde anti-SSRF, le seau
  de cadence et la clé de cache pour un gain nul sur le journal.
- **nginx n'en tient aucun** (1.12.0, `access_log off;` dans `nginx.conf`,
  gardé par `nginxHeaders.test.ts`) : celui d'Alpine, hérité du bloc `http`,
  écrivait la requête entière dans `/var/log/nginx/access.log` du conteneur,
  donc l'adresse de chaque article extrait, malgré la décision ci-dessus. Les
  fichiers statiques et les refus de nginx (404, 413) ne laissent donc plus de
  trace. Limite connue : `error.log` cite encore la requête quand nginx
  n'arrive pas à joindre Node.
- ⚠️ **Piège — le chemin se lit AVANT le routage.** Express réécrit `req.url`
  en relatif au routeur qui traite la requête et ne le restaure qu'au retour de
  `next()`, ce qu'une route qui RÉPOND ne fait jamais. La première version lisait
  `req.path` depuis `res.on('finish')` : la production journalisait donc `GET /`
  pour `/api/proxy` **comme** pour `/api/extract` (les deux routes les plus
  volumineuses, devenues indiscernables), `POST /login` pour `/api/auth/login`,
  `PUT /users/3` pour `/api/admin/users/3` — toutes les routes sauf
  `/api/health` perdaient leur préfixe. La confidentialité était tenue, la
  valeur d'exploitation perdue. Le middleware capture donc le chemin à
  l'entrée ; `server/test/accessLog.test.ts` échoue si on le relit trop tard.
- **Ce qui reste journalisé, et doit le rester** : `finishError` écrit une ligne
  pour un refus de cible (trace promise à un balayage SSRF, voir *Proxy*), pour
  une panne de résolution et pour un échec d'amont. La ligne d'accès défaisait
  cette intention sur le chemin du succès, qui est le cas courant ; elle ne la
  défait plus.
- **Et ces lignes-là ne portent plus l'URL d'un article** (2026-09-04) :
  `/api/extract` ne passe à `finishError` que l'**origine** de sa cible, jamais
  le chemin. Le journal d'accès ne suffisait pas : l'échec d'amont, lui, écrivait
  la cible entière, et le refus le plus fréquent de cette route est un domaine
  d'article mort (`ENOTFOUND`) — un balayage hors ligne en déposait des dizaines.
  `/api/proxy` garde son origine et son chemin : c'est le point de terminaison
  greader qui a échoué, et c'est ce qu'on relit en exploitation. Sa **requête
  n'est jamais écrite** (`redactUrl`, 1.8.0) : elle portait le `q=` des
  recherches et les paramètres signés des images préchargées (`sig=`,
  `X-Amz-Signature=`). Le chemin d'une image reste, lui, écrit : il peut
  contenir le titre de l'article.

- **Tout échec qui tient au site le nomme** : un délai dépassé (504) et une page
  refusée ou illisible ne laissaient que `GET /api/extract 502`. Une ligne dit
  la raison et l'**origine** (`loggableTarget`, `routes/proxy.ts`), jamais le
  chemin ni la requête, y compris pour un délai de `/api/proxy` :
  `Extract error: site answered 403 → https://exemple.org`,
  `Proxy error: timeout → https://rss.exemple.org`. La raison est un texte de
  FriRSS, jamais un mot du site. Une seule ligne par extraction réelle : un échec
  gardé en mémoire n'en écrit pas d'autre. Ni une file pleine ni un lecteur
  parti en route n'accusent le site. Tests :
  `server/test/extractFailureLog.test.ts`, `proxyDeadline.test.ts`.

### Proxy
Point de passage unique vers FreshRSS. Il sert aussi l'extraction d'articles,
mais seulement **en repli** depuis la 1.4.10 : le client demande d'abord
`/api/extract`, et ne récupère la page lui-même que si cette route n'a pas
répondu (voir *Extraction du contenu complet*).

- **Où** : `server/routes/proxy.ts`
- **IPv4 embarquées dans une IPv6** (1.8.0) : `isPrivateIp` juge les formes
  mappée (`::ffff:`), compatible (`::`) et NAT64 (`64:ff9b::`) comme l'IPv4
  qu'elles portent, en notation pointée OU hexadécimale, et refuse `fec0::/10`
  ainsi que tout `fe80::/10` (`fe81::` à `fe8f::` passaient).
  `new URL()` normalise `[::ffff:127.0.0.1]` en `[::ffff:7f00:1]` : la cible
  n'était refusée que par accident (le DNS recevait l'hôte avec crochets).
  Depuis la 1.12.0, `192.0.0.0/24` (dont 192.0.0.192, les métadonnées
  d'Oracle Cloud) et tout ce qui commence à 224 (multicast, réservé,
  diffusion) sont refusés aussi, sous toutes ces formes. `198.18.0.0/15` reste
  permis exprès : des routeurs à proxy transparent y font pointer tous les noms
  publics, et plus aucun flux n'y passerait.
  Limite connue : `PROXY_INTERNAL_HOSTS` porte sur l'hôte, pas sur le port
  (`PROXY_REWRITES`, lui, porte sur l'origine, voir *Réécritures*).
- **Protection SSRF** : cibles internes bloquées par défaut, en littéral **et**
  après résolution DNS (ce qui défait `10.x.x.x.nip.io`), à chaque saut de
  redirection. `PROXY_INTERNAL_HOSTS` autorise explicitement des hôtes internes,
  et un appelant peut déclarer les siens par `trustedHosts` (1.6.1) — seul
  l'émetteur OIDC le fait, voir *SSO / OIDC*.
  Le refus renvoie `403 { error: 'Target host not allowed' }` — corps que
  l'écran de connexion reconnaît pour nommer la cause (voir *Serveurs
  FreshRSS*). Le README documente le cas à l'endroit où on le rencontre :
  la dernière étape de l'installation.
- **Une panne de résolveur n'est PAS un refus** (2026-09-04) : quand le
  résolveur n'a rien répondu du tout (`EAI_AGAIN`, `EAI_FAIL`, délai dépassé —
  `UnresolvedTargetError`), la réponse est `503 { error: 'Target host
  unresolved' }`, pas un 403. Les deux se répondaient à l'identique, au nom d'un
  argument d'oracle : un code à part aurait appris par différence qu'un 403
  signifie « cet hôte résout vers le réseau interne ». L'argument ne tient pas —
  ce cas ne se produit que lorsque le résolveur s'est tu, c'est un fait sur le
  résolveur et non un classement de la cible, et qui sonde un hôte dont il tient
  le DNS connaît déjà ce classement. Le prix de la confusion, lui, était payé
  par l'utilisateur : voir la *Résolution bornée* ci-dessous. Ce qui ne change
  pas : rien n'est joint, `fetchUpstream` ne se replie pas dessus. Un nom
  INEXISTANT (`ENOTFOUND`) reste un refus 403 — c'est l'état stable d'un hôte
  interne retiré de `PROXY_REWRITES`, pas un hoquet.
- **Résolution bornée dans le temps** : `assertTargetSafe` n'attend pas plus de
  `LOOKUP_TIMEOUT_MS` (5 s). ⚠️ **Ce plafond ne concerne pas que l'extraction**,
  bien qu'il ait été introduit pour elle : `assertTargetSafe` garde TOUTES les
  sorties du backend, donc `/api/proxy` (chaque lecture et écriture FreshRSS,
  chaque favicon), le worker de synchronisation (`server/worker.ts`), la
  découverte OIDC (`server/oidc.ts`) et le rafraîchissement de flux
  (`server/routes/servers.ts`). Conséquence, et c'est ce qui a rendu le 503
  ci-dessus nécessaire : sous musl une seule tentative dure déjà ces 5 s, donc
  un unique paquet DNS perdu — qui aboutissait autrefois au second essai — rend
  `ETIMEDOUT`. Tant que ce cas répondait 403, l'écran de rattachement d'un
  serveur FreshRSS annonçait à l'utilisateur que **son hôte était refusé**, avec
  la marche à suivre de `PROXY_INTERNAL_HOSTS` en prime : une erreur qui accuse
  une cause qu'elle n'a pas vérifiée. `dns.promises.lookup` n'accepte aucun délai, et la
  borne réelle serait sinon le budget de reprise du résolveur du système (musl :
  5 s par tentative, 2 tentatives par serveur de noms). **Ce que le plafond
  borne : UNE résolution**, pas la réponse rendue. Une requête qui en déclenche
  plusieurs les additionne — un échec de cache sur `/api/extract` en fait deux
  (garde pré-cache puis `fetchUpstream`, plus une par saut de redirection) :
  10 s sans redirection, et jusqu'à ~35 s au bout des `MAX_REDIRECTS` (5)
  sauts, qui portent le compte à 1 + 6 résolutions. **Limite connue** : ce plafond ne borne pas non plus le
  fil de `libuv` — `dns.lookup`
  s'exécute sur le pool de threads (4 par défaut, `UV_THREADPOOL_SIZE` n'est
  fixé nulle part, pool partagé avec les entrées-sorties fichier et la
  cryptographie) et abandonner l'attente ne rend pas le fil. Un résolveur en
  panne coûte donc encore des fils occupés, mais plus des requêtes immobiles —
  ce qui compte, la préparation hors-ligne tirant 4 requêtes de front (`BATCH`,
  `src/lib/imageCache.ts`), soit exactement la taille du pool. **Aucune
  mémorisation** des résolutions non plus, et c'est délibéré : garder un verdict
  « sûre » quelques secondes élargirait d'autant la fenêtre de la limite notée
  ci-dessus (l'adresse validée n'est pas épinglée).
- **Exception assumée — la lecture `X-Cache-Only` précède la garde complète.**
  Cette branche (peinture instantanée, sans aller-retour FreshRSS) ne franchit
  que le pré-contrôle littéral : `assertTargetSafe` n'y tourne pas, et un hôte
  interne au nom POINTÉ retiré depuis de `PROXY_INTERNAL_HOSTS` peut donc
  encore se faire rendre son entrée, sans refus ni ligne de journal — le trou
  qu'`/api/extract` a fermé de son côté, en beaucoup plus étroit. Ce qui
  l'étrécit : la clé porte l'identifiant de l'utilisateur et `isCacheableRead`
  exige un GET sur `/reader/api/0/`, donc un appelant ne relit que ce que SON
  compte a mis en cache du temps où l'hôte était autorisé, jamais le travail
  d'un autre. Y placer la garde complète coûterait une résolution DNS sur le
  chemin de peinture instantanée, celui qui doit précisément répondre sans
  réseau : troc refusé, exception écrite plutôt que tue.
- **Réécritures** : `PROXY_REWRITES` remplace l'URL publique par une adresse
  interne — gros gain de latence quand FriRSS et FreshRSS partagent un réseau.
  Une cible interne injoignable est retentée à l'URL publique, **sauf pour la
  relève** (`publicFallback: false`, 1.8.0, `proxyRewriteFallback.test.ts`) :
  son URL porte le jeton maître, que le repli écrivait dans le journal du
  reverse proxy public — ce que la réécriture existait pour éviter. L'échec
  sans repli laisse une ligne de journal (URL caviardée) : sans elle,
  l'opérateur ne voyait qu'un « fetch failed ».
  **Règle et URL se comparent une fois analysées** (`REWRITE_RULES`,
  `rewriteTarget`) : même origine, puis préfixe de chemin à une frontière. Par
  préfixe de chaîne, `https://rss…:8443/x` devenait `http://freshrss:80:8443/x`,
  une URL invalide ; une règle à barre finale faisait `http://freshrss:80x` ;
  une majuscule ou `:443` faisaient tout passer par l'URL publique, jeton
  maître de la relève compris. Hors règle, l'URL part telle quelle vers le
  public.
  **La confiance porte sur l'origine exacte de chaque côté** (schéma, hôte,
  port, 1.8.0, `server/test/proxyRewriteOrigin.test.ts`). Par le nom seul, et
  sans résolution, le nom public ouvrait en split-DNS tous les ports du reverse
  proxy à tout compte : `http://rss…:81/` n'était pas réécrit (le schéma
  diffère) mais il était autorisé, méthode et corps relayés, jusqu'à son
  interface d'administration. Un côté interne écrit en IP littérale ouvrait de
  même tous les ports de cette IP. **Effet à connaître** : un serveur enregistré
  sur un autre schéma que la règle (`http://` pour une règle en `https://`) et
  résolu en privé est désormais refusé (403) ; ajouter une règle pour ce schéma,
  ou corriger l'URL du serveur.
- **Un `Content-Type` mal formé de FreshRSS ne bloque plus la liste** (1.12.1,
  `proxyContentType.test.ts`) : avec `REDIS_URL`, la lecture est renvoyée en
  texte, et Express levait en analysant `application/json;;` pour y poser le
  charset (500). Le corps part alors en octets avec le type tel quel, comme
  sans Redis.
- **Lecture mise en cache bornée** (1.8.0) : avec `REDIS_URL`, une lecture
  greader est lue en entier avant d'être renvoyée et mise en cache. Elle
  s'arrête à `MAX_CACHED_BODY_BYTES` (32 Mo, 502 au-delà, rien en cache), et
  « lecture greader » se juge sur le **chemin** de la cible : la chaîne brute
  laissait passer toute URL publique portant `/reader/api/0/` dans sa requête,
  et un amont rapide remplissait la mémoire du processus
  (`server/test/proxyCacheBounds.test.ts`). **Seule la lecture d'un serveur du compte est mise en cache** (`X-Server-Id`
  du compte et `targetBelongsToServer`) : le chemin seul décidait, et n'importe
  quel hôte qui servait `/reader/api/0/` écrivait jusqu'à 32 Mo par URL dans le
  Redis partagé (122 Ko servis en gzip en faisaient écrire 120 Mo). **Cela ne
  suffit pas** : le compte enregistre l'hôte qu'il veut comme « serveur », sans
  jeton ni vérification. D'où `cacheableEntry` (`server/cache.ts`) : la taille
  se juge AVANT l'analyse (`MAX_CACHED_ENTRY_BYTES`, 8 Mio ; 31 Mio de petits
  objets relus dix fois par seconde bloquaient la boucle d'événements 5 s
  d'affilée), puis seul du JSON qui s'analyse est écrit, coupé à
  `CACHE_ARTICLES_PER_FEED`, BOM retiré. Une page devenue trop grosse retire
  l'ancienne entrée (`cacheDel`), qui restait peinte jusqu'au TTL ; pas un corps
  illisible, le temps d'un incident (page de maintenance en 200), qui ne coûte
  pas la bonne entrée. Mesuré le 2026-10-30 sur 15
  flux publics à contenu intégral, enveloppe greader comprise : 0,1 à 1,7 Mio la
  page de 50 articles, 4,5 Mio pour le pire (des essais longs). Au-delà, la
  page est servie entière au client et simplement pas gardée.
  Ces lectures sont gardées en mémoire puis analysées, ce qui bloque le serveur pour
  tous : **`claimCacheRead`** donne à chaque compte 4 lectures simultanées et 64 Mio par
  minute. Sans lui, 60 lectures en vol tenaient 1,9 Gio pour 31 Kio de gzip chacune, et
  des pages de 8 Mio faisaient passer `/api/health` de 2 ms à 1,1 s à 56 requêtes par
  minute. Part épuisée : la réponse est relayée en flux, sans copie en cache, donc sans
  conséquence pour le client (la préparation hors ligne peut l'atteindre, elle perd
  seulement la copie). Le client Redis a un `commandTimeout` de 5 s : un Redis figé
  bloquait sans borne `X-Cache-Only`, et le worker jusqu'à la coupure du socket.
  **Limite connue** : le volume écrit reste celui de cette part, sur 24 h de TTL, et
  plusieurs comptes s'additionnent.
  Le worker (Modèle B) garde son plafond de lecture, et passe par le même
  filtre : un proxy d'authentification répond 200 en HTML, et ce corps écrit
  devenait une liste vide à la peinture depuis le cache.
- **Hors connexion, une adresse par lecture** (1.12.0, `proxyReadUrl` dans
  `src/lib/proxyAddress.ts`, aussi pour le repli de l'article complet). La cible
  étant dans un en-tête, toutes les lectures ont la même adresse, la seule chose
  qu'un cache regarde. Firefox en mode « hors connexion » ressert ce qu'il a
  gardé sans rien vérifier : une même réponse tenait lieu d'abonnements, de
  compteurs et de liste, et l'app s'ouvrait sans flux ni article alors que ses
  listes étaient gardées. Quand `navigator.onLine` est faux, l'adresse porte un
  numéro jamais réutilisé (`?n=…`, rien de la cible ni du compte, ignoré du
  serveur) : la lecture échoue et les listes gardées servent. Annoncé hors ligne
  à tort, elle part et aboutit quand même.
  - **En ligne, deux adresses fixes, exprès** : Chromium fait attendre l'une
    derrière l'autre les lectures d'une même adresse (20 s au plus), et ses autres
    connexions restent libres pour les gestes. La liste affichée et la recherche
    ont la leur (`?list`, option `shown` de `src/api/feeds.ts`, 1.12.1) : elles
    attendaient les abonnements, les compteurs et la préparation de fond. Tout le
    reste garde l'adresse nue, préchargement compris. Une adresse par lecture,
    essayée, prenait six connexions en HTTP/1.1 : « Marquer lu » attendait 10 s sur un FreshRSS lent.
  - Pas de `Cache-Control: no-store` : Firefox l'ignore dans ce mode, et le
    navigateur ne pourrait plus faire confirmer une réponse inchangée (304).
- **Échéance totale** (1.8.0) : `PROXY_TOTAL_TIMEOUT_MS` = **60 s** par requête
  `/api/proxy`, en-têtes **et** corps, tous les sauts de redirection et le
  repli vers l'URL publique compris. Avant, seul `TIMEOUT_MS` (30 s) bornait un
  appel, **par saut et jusqu'aux en-têtes** : un amont qui envoyait ses en-têtes
  puis retenait son corps, ou six redirections de 20 s, n'étaient arrêtés que
  par les 120 s de nginx. Elle vit dans la **route**, pas dans `fetchUpstream` :
  le worker, l'OIDC, le rafraîchissement et l'IA gardent leurs propres bornes.
  À l'échéance : avant les en-têtes, **`504 { error: 'Upstream timeout' }`**
  (`finishError`) ; pendant une lecture bufferisée (lectures greader mises en
  cache, `readBodyText`), 504 aussi, les en-têtes n'étant pas encore partis ;
  pendant un corps **relayé en flux**, le statut amont est déjà parti, un 504
  n'est plus exprimable — flux et connexion sont **coupés**, le client voit une
  réponse tronquée plutôt qu'une attente sans fin. Un client qui s'en va avant
  la fin d'une **lecture** (`GET`/`HEAD`) libère aussi l'amont, au lieu de
  laisser un corps retenu tenir la connexion — et une lecture bufferisée ainsi
  abandonnée **ne réchauffe pas le cache** (elle n'est pas lue jusqu'au bout).
  ⚠️ **Une écriture, jamais** : un `edit-tag` ou un « tout marquer lu » que
  FreshRSS traite encore est mené à terme même si le navigateur coupe (PWA iOS
  passée en arrière-plan, bascule wifi → réseau mobile, juste après le geste) ;
  l'échéance de 60 s reste la seule borne de ce cas. ⚠️ La résolution DNS d'un saut (`LOOKUP_TIMEOUT_MS`, 5 s)
  n'écoute pas le signal : l'échéance est alors constatée au saut suivant, soit
  **65 s au pire**. Vérifié par `server/test/proxyDeadline.test.ts`, contre un
  vrai amont HTTP local et le vrai `fetch` de Node (minuteurs simulés).
  ⚠️ **Portée** : cette échéance est celle de `/api/proxy`, pas de toute route
  qui appelle `fetchUpstream`. La découverte OIDC (`server/oidc.ts`), par
  exemple, n'est bornée que **par saut** (`TIMEOUT_MS`, jusqu'aux en-têtes) ; la
  règle « le serveur répond avant le client » n'est garantie que pour le proxy
  et pour l'IA (qui a ses propres échéances).
- **Délais du navigateur** (1.8.0, `src/lib/requestTimeouts.ts`). Règle : **le
  serveur répond toujours avant que le client abandonne** (sur `/api/proxy` et
  l'IA, voir la portée ci-dessus) — un abandon sans
  réponse est lu par `isUpstreamCut` comme une coupure amont, et la traduction
  rejouerait un lot coupé en deux pour rien. Chaque valeur dépasse donc le
  budget serveur qu'elle couvre :
  - `TIMEOUT_DEFAULT_MS` = **75 s**, sur les deux instances axios
    (`src/api/client.ts`, `src/api/backend.ts`) et le ClientLogin d'axios nu
    (`src/api/auth.ts`) : listes, compteurs, écritures lu / favori / étiquette,
    préférences, favicons, images, préparation hors-ligne. Au-dessus des 65 s
    au pire de l'échéance du proxy.
    Si FreshRSS accepte la requête sans répondre, la liste gardée sur
    l'appareil n'apparaît d'elle-même qu'après l'échéance, au bout de 50 à
    75 s ; l'écran la propose avant (voir « Le serveur met du temps à
    répondre »).
  - `TIMEOUT_AI_MS` = **150 s** : résumé, traduction, test d'un fournisseur et
    liste de ses modèles. Au-dessus des 120 s de nginx (le serveur se borne
    déjà à 50 s et 110 s).
  - `TIMEOUT_BACKUP_MS` = **150 s** : export, aperçu et restauration.
  - L'extraction garde son délai propre (20 s, plus court), inchangé.
  Des constantes et pas des variables d'environnement : ce sont des
  conséquences des bornes serveur. `requestTimeouts.test.ts` relit
  `PROXY_TOTAL_TIMEOUT_MS`, `LOOKUP_TIMEOUT_MS` et `proxy_read_timeout` dans
  leurs fichiers et rougit si l'un d'eux rattrape un délai client. Un délai
  dépassé (`ECONNABORTED`, sans réponse) n'est **jamais** lu comme un 401 :
  aucune déconnexion (`client.test.ts`, `backend.test.ts`).
- **Règle** : tout nouvel appel sortant passe par `fetchUpstream()`, jamais par
  `fetch()` directement, sous peine de contourner le garde SSRF.
- **Redaction** : `redactUrl()` ne garde d'une URL que son origine et son chemin
  (1.8.0). La requête entière disparaît, quel que soit le nom du paramètre : une
  liste de paramètres secrets (`token`) en oubliait toujours un. Une URL
  illisible est coupée à son premier `?` ou `#` ; si elle porte un `@`, seul son
  schéma sort (rien ne dit où s'arrête un mot de passe). Les journaux
  du proxy n'écrivent jamais `e.message` : `fetch` y recopie l'URL entière.
- **Aucun en-tête d'identification fourni par le client n'est honoré.** Le jeton
  greader est injecté côté serveur, et seulement là. Un repli `X-Freshrss-Auth`
  a existé « pour l'installation, avant qu'une ligne serveur existe » — mais
  personne ne l'envoyait jamais : le flux d'installation passe les identifiants
  dans le corps du ClientLogin puis enregistre le jeton via `/api/servers`. Il
  ne servait qu'à laisser un compte authentifié attacher l'`Authorization` de
  son choix à n'importe quelle cible autorisée. Retiré en 1.4.4, avec un test
  qui garde la porte fermée.
- **Limite connue, assumée** : le garde valide l'hôte après résolution, mais
  **n'épingle pas** l'adresse validée — `fetch()` résout de nouveau à la
  connexion. Un DNS à TTL nul qui répond une adresse publique puis une adresse
  privée passe donc au travers. Le refermer imposerait de reconstruire la
  requête sortante sur `node:http(s)` (seuls à accepter une option `lookup`),
  donc de réimplémenter décompression, flux et annulation dans la fonction la
  plus sensible de l'application. Arbitrage écrit dans `SECURITY.md` : à
  revoir si l'inscription est ouverte aux inconnus.
- **Cadence** : `FRIRSS_PROXY_RATE_LIMIT` plafonne les requêtes proxifiées par
  utilisateur et par minute (600 par défaut, `0` désactive). La clé est
  l'identifiant de l'utilisateur, jamais son IP : plusieurs personnes derrière
  un même NAT ne doivent pas se partager un seau. Sans plafond, chaque compte
  emportait un relais anonymisant.
  **Le middleware est exporté (`proxyRateLimiter`) et `/api/extract` réutilise
  cette instance** : le plafond est UN seau pour les deux routes sortantes.
  Piège : `rateLimit()` s'alloue un `MemoryStore` neuf à chaque appel — deux
  appels de même configuration donnent deux compteurs indépendants sur le même
  identifiant, donc le double du plafond annoncé et une protection contournable
  en changeant d'URL. Le partage est vérifié par un test de comportement
  (`server/test/proxyRateLimit.test.ts`, plafond abaissé à 2), pas par une
  lecture du texte des sources — un garde-fou qui lisait `extract.ts` restait
  vert quand la ligne `router.use(...)` était mise en commentaire.
  À noter : ce magasin est **en mémoire, donc par processus**. Le plafond vaut
  par processus Node, pas par instance — sans effet sur l'image Docker de
  FriRSS, qui n'en lance qu'un, mais ce serait à revoir derrière plusieurs
  répliques (il faudrait alors un magasin partagé, Redis par exemple).
- **Un refus de cible est toujours journalisé** : le pré-contrôle littéral de
  `/api/proxy` comme la garde par résolution passent par `finishError`, qui
  écrit la cible (expurgée) dans le journal — sur `/api/proxy` comme sur
  `/api/extract`, qui lèvent la même `BlockedTargetError` exportée. Laisser
  l'un des deux répondre 403 en silence vidait de son sens la trace promise :
  les sondes les plus bruyantes (`http://127.0.0.1:6379/`, un nom de service
  nu, une IP privée) sont justement celles que le pré-contrôle tranche sans
  rien résoudre. Le corps de la réponse, lui, ne nomme jamais la cible — ce
  serait offrir un scanner de réseau interne.
- **Ordre des middlewares — piège** : `requireAuth` **avant** `express.raw`.
  L'inverse mettait jusqu'à 5 Mo en mémoire pour un inconnu avant de lui rendre
  son 401 ; sa signature était un `413` répondu à une requête non
  authentifiée.

### Extraction d'articles
`GET /api/extract?url=…` rend l'article extrait en HTML **brut, non assaini** :
c'est le **client** qui assainit à la réception, et l'afficher sans passer par
là est une faille XSS. Depuis la 1.4.10, `extractFullContent()` interroge cette
route **avant** d'extraire elle-même, et applique `sanitizeExtracted()` à ce
qu'elle rend (voir *Extraction du contenu complet*).

- **Où** : `server/routes/extract.ts`, `server/extract.ts`
- **Cache** : Redis, clé `frirss:x:v<EXTRACT_VERSION>:<sha1(url)>` — **sans
  identifiant d'utilisateur**, contrairement au cache de listes. Le texte
  extrait d'une page est le même pour tous : c'est ce qui fait qu'un appareil
  profite du travail d'un autre, et qu'à dix comptes la page n'est extraite
  qu'une fois. TTL commun (`CACHE_TTL`, 24 h). La version de l'extraction
  (1.9.0 ; voir *Extraction du contenu complet*) fait qu'un changement
  d'algorithme n'est pas masqué par les entrées déjà gardées ; les clés de la
  1.8.x, sans version, expirent seules.
- **Fraîcheur : aucune détection de modification de la source, et aucun moyen
  de forcer une ré-extraction.** La doc a prétendu jusqu'au 2026-09-04 que « le
  bouton *Article complet* relance à la demande » : c'est faux deux fois.
  `handleExtract` (`src/components/ReadingPane/ReadingPane.tsx`) lit la mémoire
  puis IndexedDB et ne ré-extrait jamais ce qui est déjà en cache ; et même un
  cache local vidé serait servi par l'entrée Redis de 24 h, la route n'ayant
  aucun paramètre de contournement. Ce qui rafraîchit réellement, c'est
  `revalidateIfStale` (`src/lib/extractCache.ts`), au bout de 12 h — mais le
  serveur lui répond depuis une entrée qui vit 24 h, donc en pratique un article
  modifié ressort avec **jusqu'à ~24 h** de retard, pas 12, et une revalidation
  qui tombe sur le cache serveur ne fait que repousser `cachedAt`. Décrit tel
  quel plutôt que corrigé : ajouter un contournement rouvrirait à chaque client
  le droit de faire ré-extraire une page à volonté. Seule exception : une
  montée d'`EXTRACT_VERSION` (1.9.0) fait réextraire tout ce qui avait été
  gardé par l'algorithme précédent, des deux côtés.
- **Une page qui a perdu l'article ne le remplace pas** (1.12.1,
  `losesArticle`, `extractCache.test.ts`) : devenue payante ou introuvable, elle
  ne rend plus que quelques lignes, et `revalidateIfStale` les écrivait sur
  l'article entier d'un favori. Un texte gardé d'au moins 500 caractères reste
  si le nouveau en perd plus de 30 % ; la page n'est redemandée que 12 h plus
  tard. Limite acceptée : un article vraiment raccourci d'autant par son auteur
  garde ici sa version longue. Un extrait d'une ancienne `EXTRACT_VERSION` a pu
  garder des restes de page : il ne tient que si plus de 70 % du texte part. La
  règle est dans `putExtract`, donc vaut aussi pour le réchauffage.
- **Page de plus de 2 Mo : les scripts sont retirés, le plafond porte sur le
  reste** (issue #43, 1.12.0 ; `server/stripScripts.ts`, appelé par
  `readBoundedText`). Des articles ordinaires (iamexpat.ch) pesaient 2,1 à
  2,3 Mo dont ~96 % de scripts : tous en 413. Une page sous 2 Mo
  (`MAX_HTML_BYTES`) passe telle quelle. Au-delà, la suite est triée au fil du
  téléchargement : seuls les octets hors `<script>` sont gardés, et la page est
  acceptée si ce reste tient en 2 Mo. Le JSON-LD
  (`<script type="application/ld+json">`) est gardé : le texte de repli en
  vient. Le téléchargement s'arrête à 10 Mo (`MAX_DOWNLOAD_BYTES`, 413
  au-delà) ; la mémoire, elle, ne garde que le reste. Le tri se fait sur les
  octets, avant le décodage : une page UTF-16 n'y montre aucune balise et reste
  refusée comme avant. Un `<script` dans un commentaire n'ouvre rien ; un
  script retiré ne recolle pas le texte qui l'entoure : quand celui d'avant
  finit par `<` ou par une entité ouverte (`&am`), un commentaire vide tient
  sa place — « 3<<script>…</script>Bob said… » perdait sa phrase, devenue
  une balise (campagne 1.11.5-r2) ; une
  balise ouvrante sans `>` après 64 Ko (`STRIP_MAX_PENDING`) fait refuser la
  page, plutôt que de relire l'attente à chaque morceau. Mesuré (Mac,
  12.2026) : article iamexpat de 2,13 Mo → 82 Ko gardés, 1 ms de tri, 19 ms
  d'analyse, article identique à celui de la page entière. Pas de réglage par
  instance : la protection reste la même, seul ce qu'elle compte change. Une
  page de plus de 2 Mo de vrai texte reste refusée. Le repli du navigateur ne
  trie pas, et garde 2 Mo.
- **Jeu de caractères : la page est décodée selon sa déclaration, jamais en
  UTF-8 d'office** (`server/charset.ts`, appelé en fin de `readBoundedText`).
  Ordre des navigateurs : BOM UTF-8, puis `charset=` de l'en-tête
  `Content-Type`, puis `<meta charset>` / `<meta http-equiv="content-type">`
  dans les 2 048 premiers octets, puis UTF-8 ; `iso-8859-1` est lu comme
  `windows-1252` (ce que font les navigateurs). Un libellé inconnu retombe sur
  UTF-8.
  ⚠️ **Piège — l'en-tête réel peut être mal formé** : developpez.com sert
  `text/html, charset=iso-8859-1` (une virgule à la place du point-virgule) sans
  aucune balise meta. Lu en UTF-8, chaque accent devenait U+FFFD (« a rapport� »,
  330 occurrences sur un article) alors que la copie de FreshRSS du même article
  était propre : le défaut venait de FriRSS. L'analyse du `charset=` accepte donc
  `;` comme `,`, guillemets optionnels, casse libre. Et le décodage a lieu
  **après** la lecture bornée : le plafond (2 Mo) et le délai portent sur des
  octets, le jeu de caractères n'étant connu qu'une fois ceux-ci en main.
- **Analyse hors de la boucle principale, bornée en nombre, en durée et en
  forme** (campagne 1.9.0 ; `server/extract.ts`, `server/extractWorker.ts`).
  Le coût de `parseHTML` + `Readability` ne dépend pas de la taille de la page
  mais de sa **forme** : il croît comme le cube de la profondeur d'imbrication.
  Une page plate de 2 Mo coûte ~0,3 s ; 1000 `<div>` imbriqués (23 Ko)
  coûtaient 17,8 s, 5000 laissaient Node à 100 % plus de quatre minutes. Tant
  que l'analyse tournait sur l'unique boucle Node (1.4.10 → 1.9.0), c'était
  autant de temps où l'instance entière ne répondait plus — `/api/health`, le
  proxy de tous les comptes —, et l'auteur d'un flux auquel on est abonné
  pouvait le déclencher (extraction automatique, préparation hors ligne). Trois
  couches, depuis :
  - **Refus rapide sur le texte, avant l'analyse HTML** (`markupTooComplex`,
    `server/markupBounds.ts`) : profondeur au-delà de `EXTRACT_MAX_DEPTH` (256,
    `<html>` compte pour 1) ou plus de `EXTRACT_MAX_ELEMENTS` balises ouvrantes
    (60 000). Un balayage linéaire du HTML qui rejoue la pile de htmlparser2,
    l'analyseur de linkedom : éléments vides (comptés au niveau où ils sont
    posés), fermetures implicites (`<p>`, `<li>`, `<td>`…), fermeture qui
    remonte au même nom (`</p>` et `</br>` orphelins créent un élément),
    `<x/>` qui ne ferme qu'en SVG/MathML, contenu de
    `script`/`style`/`title`/`textarea`/`xmp`, commentaires et attributs
    ignorés. ~4 ms pour 2 Mo. Il peut surestimer la profondeur, **jamais la
    sous-estimer** : une forme qu'il lirait autrement qu'htmlparser2 cacherait
    tout ce qui la suit (quatrième round). `<div =" >` en était une —
    htmlparser2 y lit un nom d'attribut qui commence par `=` et ferme la
    balise au `>`, le balayage lisait une valeur jusqu'au `"` suivant —,
    `<!--->` une autre (un commentaire déjà fermé, dont le balayage cherchait
    la fin plus loin) : 390 000 `<div>` derrière l'une d'elles passaient le
    refus rapide, et l'analyse HTML occupait le worker jusqu'à son délai. Les
    attributs suivent désormais la machine d'états d'htmlparser2 (le premier
    caractère d'un nom est pris tel quel), et commentaires, déclarations
    (`<!>` avale son `>`) et fins de texte brut finissent où il les finit —
    y compris ses comparaisons `c | 0x20`, qui prennent `\x1c` pour `<` et
    `\x0f` pour `/` dans `</script`. Un test différentiel
    (`server/test/markupBounds.test.ts`) confronte le balayage à l'arbre réel
    sur 76 formes étranges ; 28 000 cas tirés au hasard sont tombés juste
    (2026-11-06). ⚠️ **L'analyse HTML
    n'est pas bon marché sur une page piégée** : la première version mesurait
    l'arbre APRÈS `parseHTML`, or linkedom est lui-même quadratique en
    profondeur (sa pile insère en tête) — 50 000 `<div>` imbriqués coûtaient
    1,2 s avant le refus, 390 000 `<div>` jamais fermés (2 Mo) 42 s, bornés
    seulement par le délai du worker (relecture 1.9.0). Sur les 275 pages du
    corpus (2026-11-06), l'estimation et l'arbre réel coïncident exactement,
    profondeur et nombre d'éléments ; avant ce correctif, elle les sous-estimait sur
    44 d'entre elles (d'un niveau, ou de 58 éléments au plus).
    L'arbre est encore mesuré après `parseHTML` (`assertTreeBounded`), comme
    filet. Calibrage (2026-11-06) sur 38 pages réelles de la campagne et deux
    longues pages Wikipédia (2 et 3 Mo) : profondeur maximale relevée 34,
    éléments 21 828. Coût au seuil d'une page faite pour coûter : 256 niveaux
    seuls ~0,17 s, 60 000 éléments à 16 niveaux ~0,9 s.
  - **Worker** : l'analyse tourne dans un `worker_thread` (`extractInWorker`),
    terminé au bout de `EXTRACT_WORKER_TIMEOUT_MS` (10 s) et plafonné à 256 Mo
    de tas. Sous les seuils, une page à la fois large et profonde coûte encore
    plusieurs secondes (40 chaînes de 200 niveaux ~2 s) : c'est ce délai qui la
    borne, et la boucle principale reste libre pendant ce temps. Un worker par
    analyse (~45 ms de démarrage en production), aucune réserve : un worker
    terminé à l'échéance ne laisse rien derrière lui.
  - **Échec gardé** par URL, 5 minutes (`EXTRACT_FAILURE_TTL_MS`, 500 URL au
    plus, en mémoire du processus) : une page refusée pour sa complexité et une
    page sans article lisible sont rendues sans être ni retéléchargées ni
    réanalysées. Seuls ces échecs-là — ils tiennent à la page et ont coûté une
    analyse ; une panne réseau, un refus du site, une file pleine, un délai
    du worker dépassé ou un worker mort sans réponse ne sont jamais gardés.
  Le refus se dit `422 { error: 'Page too complex', tooComplex: true }`
  (profondeur, éléments, mémoire du worker) : le client le traite comme un
  **échec définitif** — pas de repli sur son propre extracteur, page retenue
  pour la session (`PageTooComplexError`, `src/utils/extractContent.ts`) ;
  « Article complet » peut toujours la redemander, et le serveur répond alors
  depuis sa mémoire d'échecs.
  **Un délai du worker dépassé n'est PAS un refus** (relecture 1.9.0) : un
  serveur chargé (cinq analyses, machine lente) peut dépasser 10 s sur une
  page ordinaire, que la première version perdait alors pour la session. Il se
  dit `504 { error: 'Extraction timed out', timedOut: true }`
  (`ExtractTimeoutError` des deux côtés) : ni gardé par le serveur, ni retenu
  par le client — échec ordinaire, « Réessayer » possible, l'automatique la
  redemandera —, mais **sans repli** : l'onglet paierait la même analyse. Un
  504 sans `timedOut` (site trop lent pour le serveur) se replie toujours.
  **Un worker mort sans réponse non plus** (sortie sans message, erreur hors
  de l'analyse autre que la mémoire épuisée — `ExtractWorkerCrashedError`) :
  il sortait en 502 nu, `extract worker exited`, que le client prenait pour un
  site injoignable et sur lequel il se repliait. Il se dit
  `502 { error: 'Extractor crashed', crashed: true }` : passager, ni gardé ni
  retenu, sans repli ; la ligne de journal (`worker crashed`, l'origine
  seule) rend visible un worker qui meurt à chaque analyse. Une exception
  levée PAR l'analyse, rendue par le worker, reste un 502 nu.
  **Un document entier pour Readability** (quatrième round —
  `wholeDocument`, `server/extract.ts`). linkedom construit l'arbre tel
  qu'il est écrit, sans le `<html>`, le `<head>` et le `<body>` qu'un
  navigateur ajoute toujours. Une page sans aucun élément (vide, texte seul,
  commentaire) levait une TypeError dès l'insertion du `<base>` ; une page
  dont le contenu n'est pas sous un `<body>` (SVG seul, fragment sans
  `<html>`, `<div>` écrit après `</html>`, balises facultatives omises, et
  — relecture des correctifs — un `<head>` ouvert et jamais fermé,
  où linkedom laisse tout le contenu : `<html><head><title>T</title><article>…`)
  en faisait lever une dans Readability, qui remonte de son candidat
  jusqu'au `<body>`. C'était le 502 nu ci-dessus, et le client se repliait
  sur son propre extracteur, qui lisait la page. Désormais : sans aucun
  élément, rien à lire — `Not extractable` (422), sans repli ; sinon le
  document est complété comme le ferait le navigateur — `<html>`, `<head>`
  et `<body>` créés s'ils manquent ; ce qui précède `<html>`, ce qui déborde
  de `<head>` (tout à partir du premier nœud qui n'y a pas sa place — autre
  que `title`, `meta`, `link`, `base`, `style`, `script`, `noscript`,
  `template` —, sauf `<title>`, que linkedom ne cherche que là) et ce qui
  précède `<body>` dans `<html>` vont en tête du `<body>`, dans l'ordre
  (sauf `title`, `meta`, `link`, `base`, `style` écrits avant tout contenu,
  qui vont dans `<head>` : le titre d'une page aux balises omises est
  gardé) ; ce qui suit `<body>` dans `<html>`, puis ce qui suit `</html>`,
  à la fin. Un second `<html>`, `<head>` ou `<body>` égaré disparaît, son
  contenu reste à sa place. Ces pages s'extraient donc côté serveur, comme
  le repli les lisait. ⚠️ Les nœuds se déplacent **un par un**, jamais
  passés en arguments (`prepend(...nœuds)`) : 200 000 commentaires `<!---->`
  après un `<head>` jamais fermé (1,4 Mo) dépassaient la pile — « Maximum
  call stack size exceeded », un 502 et le repli (relecture). Même règle,
  serveur et repli (relecture), pour le contenu d'un bloc versé dans un corps
  réparti (`joinSplitBody`, `pourGap`) et d'un bouton d'agrandissement
  déballé (`resolveLazyImages`) : 150 000 commentaires dans le dernier bloc
  d'un article d'Ars Technica (1 Mo) dépassaient la pile. Une page ordinaire — un seul élément racine,
  `<html>`, qui ne porte que `<head>` et `<body>` (et des blancs ou
  commentaires), rien ne débordant de `<head>` — n'est pas touchée. Mesuré
  (2026-11-07) : 41 des 275 pages du corpus passent par là (un `<script>`
  écrit après `</html>`, un `<meta>` entre `</head>` et `<body>`, un
  `<header>` avant `<body>`, trois `<head>` qui débordent), aucune ne change,
  champ par champ ; 3 000 coquilles tirées au hasard autour d'un même texte
  levaient 20 fois et en perdaient 6, aucune désormais. Le repli du client
  n'a pas cette fonction : `DOMParser` construit l'arbre comme le
  navigateur. Effet de bord voulu : ce qui était écrit hors du premier
  élément racine échappait jusqu'ici au filet `assertTreeBounded`, qui ne
  mesure que `documentElement`.
  **File : cinq analyses au plus** (`EXTRACT_MAX_PENDING`). Le compteur est pris
  à l'ARRIVÉE, tenu pendant le travail du worker et rendu au départ : il borne
  donc la file ET le nombre de workers vivants (cinq, chacun ≤ 10 s et 256 Mo).
  Au-delà, la route répond `503 { error: 'Extractor busy', busy: true }` :
  échec passager, que le client ne retient pas et dont il **ne se replie
  pas** sur son propre extracteur (vérification 1.9.0 — l'onglet gelait
  14 s sur une page lente en refaisant l'analyse refusée). Un `setImmediate`
  sépare deux départs.
  **Une part par compte** (`EXTRACT_MAX_PENDING_PER_ACCOUNT`, campagnes
  1.11.5-r2 et r3) : un compte tient au plus **trois** places, deux de moins
  que la file, et reçoit le même `busy` au-delà ; **la dernière place libre
  ne va qu'à un compte qui n'en tient aucune** (un compte qui en tient déjà
  une n'en prend une autre que s'il en reste au moins une libre après lui).
  Cinq requêtes d'un même compte, relancées dès leur retour, tenaient toute
  la file (un autre compte recevait `busy` à chaque essai, 0 article sur 45
  en 45 s) ; puis deux comptes à quatre places la tenaient encore (4 + 1,
  0 article sur 44). Avec trois places, deux comptes en tiennent ensemble au
  plus quatre, dans tout ordre, et la cinquième reste au premier compte sans
  place. Revers assumé : un compte seul passe de **cinq** (1.11.4) **à trois** analyses
  à la fois (ses boucles de préparation en lancent une à la fois ; seul un
  lecteur qui ouvre beaucoup d'articles complets d'un coup attend un peu
  plus). Trois comptes et plus peuvent encore remplir la file (3 + 1 + 1) :
  c'est la file partagée.
  La place est celle du compte qui a lancé l'extraction : ceux qui attendent
  la même URL (demandes coalescées) n'en prennent pas. Si ce compte est
  refusé pour sa part, un lecteur d'un **autre** compte qui attendait la même
  URL retente une fois sous le sien (une requête de plus au site) au lieu
  d'hériter de son « occupé » ; deux appareils du même compte partagent le
  refus.
  ⚠️ **Ce que ces bornes ne font PAS : borner le CPU.** Un compte peut tenir
  trois analyses en cours indéfiniment, donc occuper jusqu'à trois cœurs ;
  plusieurs comptes, cinq. Le serveur reste disponible, pas immunisé contre
  la charge.
  ⚠️ **Le worker doit tourner sous trois chargeurs** : le `.js` compilé à côté
  de `server-dist/extract.js` en production ; sinon le source `.ts`, lancé
  avec `--import tsx` (développement sous `tsx`, et vitest). Le choix se fait
  sur l'existence du `.js` compilé — renommer ou déplacer l'un des deux
  fichiers casse l'extraction en production seulement.
- **Demandes simultanées coalescées** : dix appareils qui réclament la même URL
  froide en même temps ne déclenchent **qu'une** extraction et **une** requête
  chez le site d'origine. Le cache ne couvre que ce qui est déjà extrait : sans
  cette table des extractions en cours (bornée à 64 URL, vidée dans les deux
  issues pour ne jamais devenir un cache d'échecs), le « une requête au lieu de
  dix » du README ne valait que pour des lecteurs décalés dans le temps — pas
  pour une rafale de préchargement partagée.
- **Piège — le refus de cible passe AVANT la lecture du cache, et c'est la
  garde COMPLÈTE qui passe devant.** Justement parce que la clé est globale à
  l'instance : une entrée écrite du temps où un hôte interne était autorisé
  (`PROXY_INTERNAL_HOSTS`, `PROXY_REWRITES`) lui survit pendant tout le
  `CACHE_TTL`, et une lecture placée en premier la servait en 200 à n'importe
  quel compte, sans refus ni ligne de journal. La route attend donc
  `assertTargetSafe` — résolution DNS comprise — avant de toucher au cache.
  **Un pré-contrôle littéral n'y suffit pas** : `targetAllowedLiteral` ne
  connaît que `localhost`, les noms SANS point et les IP littérales, alors que
  les deux réglages qui rouvrent la porte nomment couramment un hôte POINTÉ
  (`PROXY_INTERNAL_HOSTS=nas.example.com`, une réécriture vers
  `http://nas.lan:8080`, un `*.svc.cluster.local`) — invisible pour lui, et
  donc servi depuis le cache. Couvert par `server/test/extractCache.test.ts`,
  cache garni, pour les DEUX formes d'hôte interne — l'IP littérale et le nom
  pointé qui résout en privé, qui ne sont pas attrapées par le même mécanisme.
  Chaque cas y fait répondre au doublon DNS l'adresse qui laisse SON mécanisme
  juger seul (une adresse publique pour l'IP littérale) : autrement la
  résolution refuse à la place du contrôle syntaxique, et le cas reste vert
  quand on retire ce dernier de `assertTargetSafe`.
- **Le prix de cette garde, compté** : **une** résolution sur un succès de
  cache — il n'en fallait aucune — et **deux** sur un échec, le même hôte étant
  résolu par la route puis de nouveau par `fetchUpstream` (plus une par saut de
  redirection). Aucune n'est gratuite : contrairement à ce que cette page a
  affirmé jusqu'au 2026-09-04, **il n'y a pas de cache de résolution au niveau
  du système** — l'image est bâtie sur alpine, donc sur musl, qui n'en tient
  aucun, et l'étape de production n'installe ni nscd ni résolveur local (la
  glibc n'en garde pas davantage sans nscd). Chaque appel sort donc du
  processus, et sort aussi de la machine : sur un réseau Docker défini par
  l'utilisateur — le seul cas où le résolveur embarqué existe, ni le pont par
  défaut ni `network_mode: host` n'en ayant un — ce résolveur ne répond
  localement que les **noms de conteneurs** et transmet tout le reste aux
  serveurs de l'hôte, sans rien mémoriser. Les cibles d'extraction étant des
  hôtes d'articles publics, seul le premier saut est un socket local : la
  requête externe complète reste due à chaque fois. La seconde résolution
  n'est pas évitée, et ce
  n'est pas un oubli : il faudrait mémoriser un verdict, donc le tenir pour
  valide au-delà de l'instant où il a été établi, dans la fonction qui garde
  toutes les sorties du backend. Le prix est assumé pour ce qu'il achète : une
  entrée empoisonnée est servie en silence à TOUTE l'instance pendant 24 h.
- **Piège — une résolution SANS RÉPONSE n'est pas une cible refusée.**
  `assertTargetSafe` bloque aussi bien un hôte qui résout vers le réseau
  interne qu'un hôte qui ne résout pas du tout : ne pas savoir où l'on va
  n'autorise pas à y aller. Mais au poste pré-cache, confondre les deux
  transformait le moindre hoquet du résolveur — un redémarrage sur le réseau
  Docker suffit — en 403 « Target host not allowed » sur TOUTES les
  extractions, y compris celles que Redis pouvait rendre sans toucher au
  réseau, et avec une erreur qui accuse la cible d'un défaut qui n'est pas le
  sien. La route distingue donc la panne de résolution
  (`UnresolvedTargetError`, sous-classe de `BlockedTargetError`) et poursuit
  jusqu'au cache, dont chaque entrée n'a été écrite qu'après un passage complet
  de cette même garde.
  **Un nom INEXISTANT n'est pas une panne**, et le confondre avec une rouvrait
  le trou entier : `ENOTFOUND` est l'état *stable* d'un hôte interne au nom
  pointé qu'on vient de retirer de `PROXY_REWRITES`, ou dont le conteneur ne
  voit plus le résolveur interne — son entrée de cache serait alors ressortie
  en 200 vers toute l'instance pendant `CACHE_TTL`. C'est aussi, et bien plus
  souvent dans un lecteur de flux, l'état stable d'un hôte d'article
  **public** dont le domaine a expiré ou déménagé : son entrée de cache
  chaude, autrefois rendue hors ligne, répond désormais 403. C'est le 403 le
  plus fréquent de cette route, et il est voulu — pas un défaut à déboguer.
  `lookupFailure` (`server/routes/proxy.ts`) trie par liste POSITIVE : seuls
  `EAI_AGAIN` (rcode SERVFAIL, ou délai total épuisé), `EAI_FAIL` (les autres
  rcodes d'échec — FORMERR, NOTIMP, et surtout REFUSED) et le dépassement de
  `LOOKUP_TIMEOUT_MS` (`ETIMEDOUT`) valent une panne ; `ENOTFOUND` **et tout
  code inconnu** sont un refus. Les deux réponses définitives — NXDOMAIN et
  « ce nom n'a pas d'adresse » — arrivent sous ce seul code `ENOTFOUND`, Node
  relabellisant `EAI_NONAME` et `EAI_NODATA` avant tout appelant : aucun code
  de la liste transitoire ne peut donc accompagner une réponse du résolveur.
  (`ESERVFAIL`, listé ici jusqu'au 2026-09-04, est un code de **c-ares** que
  seul `dns.resolve*` produit — jamais appelé dans ce dépôt : il n'a jamais
  rien classé, et une panne rendant `EAI_FAIL` valait un 403.)
  ⚠️ **Réserve** : une panne franche n'est pas toujours reconnue pour telle.
  Sous la musl de l'image de production, un échec d'**envoi** de la requête
  (`resolv.conf` illisible, socket refusé, aucun serveur de noms configuré)
  rend `EAI_SYSTEM`, que libuv ne transmet pas tel quel : sa traduction le
  remplace par l'`errno` du moment, un code quelconque absent de la liste,
  donc un refus. Une extraction répond alors 403 là où le cache aurait suffi.
  Le troc est assumé dans ce sens : c'est la disponibilité qui cède, jamais la
  garde. *(La réserve écrite ici jusqu'au 2026-09-04 nommait `EAI_NONAME` —
  une chaîne que le code ne reçoit jamais — et prêtait à musl un repliement de
  ses échecs qu'elle ne fait pas : `EAI_NONAME` est sa réponse NXDOMAIN, le
  cas définitif.)*
  ⚠️ **Limite acceptée, dans l'autre sens** : la phrase ci-dessus vaut pour
  `ENOTFOUND`, pas pour la branche transitoire. Pendant une vraie panne de
  résolveur, le repli sert le cache d'extraction — global à l'instance — y
  compris pour un hôte interne *autrefois* autorisé, la seule classe d'entrées
  qui puisse porter du contenu interne (`ALLOWED_INTERNAL` court-circuite la
  résolution au moment de l'écriture). Le tri par liste positive a ramené cette
  fenêtre de « toujours » à « tant que le résolveur bafouille » ; il ne la
  referme pas.
  **La sortie réseau, elle, ne faiblit pas** : cache vide,
  `fetchUpstream` rejoue la garde et refuse avant le moindre appel — et il le
  fait avec le même 403 que n'importe quel refus, sans code à part, pour ne pas
  offrir l'oracle « 403 = cet hôte résout vers le réseau interne ». Chaque
  moitié est tenue par un test de `server/test/extractCache.test.ts` : la panne
  sert le cache, la panne sans cache refuse quand même, et un `ENOTFOUND` ne
  consulte même pas le cache. Le tri lui-même, code par code, et le plafond de
  temps qui le nourrit sont vérifiés dans `server/test/proxyLookup.test.ts`.
- **Sans Redis** : la route extrait quand même, sans rien garder.
- **Piège** : l'appel sortant passe par `fetchUpstream`, jamais par `fetch` —
  c'est lui qui porte la garde anti-SSRF.
- **Piège — le HTML rendu est BRUT, et c'est voulu.** `onclick`, `onerror` et le
  reste survivent : Readability ne les retire pas. Le client applique
  `sanitizeExtracted()` à la réception, exactement comme pour sa propre
  extraction ; sauter cette étape publie une XSS vivante. Assainir côté serveur
  a été tenté puis abandonné le 2026-09-04 — `createDOMPurify` sur `linkedom` ne
  filtre **rien** faute de `NodeFilter` : DOMPurify bascule sans bruit en mode
  « environnement non supporté » et rend l'entrée telle quelle, sans erreur.
  Avant de « rétablir » un assainissement serveur, **prouver qu'il filtre** —
  un test qui injecte un `onerror` et le voit disparaître.
- **Plafonds de lecture** (`server/routes/extract.ts`) : la réponse doit être du
  `text/html` ou de l'`application/xhtml+xml` (sinon 415, avant toute lecture — un PDF ou une vidéo n'a pas
  d'article). Une réponse **sans en-tête `Content-Type`** est lue comme une
  page si elle en a l'air (`looksLikeMarkup` : un `<` en tête, aucun octet nul
  dans le premier Ko), sinon 415 — limite assumée : une vraie page sans type
  qui commence par du texte (un avertissement PHP) est refusée — 1.8.0 : jusque-là tout refus sans type
  envoyait le client à son repli, qui ne se replie plus sur un 415 ; et lue
  sans contrôle, un binaire donnait un « article » de bruit mis en cache pour
  l'instance. Au plus 2 Mo (sinon **413**, sur lequel le client ne se replie
  pas non plus — 502 jusqu'en 1.8.0, et le repli retéléchargeait 2 Mo pour
  échouer ; 5 Mo avant 1.8.0 — mesuré le 2026-10-29 sur 133 pages
  de vingt grands médias FR/EN du jeu de test : médiane 0,18 Mo, p99 1,09 Mo,
  maximum 1,30 Mo (Clubic) ; les très longs articles de Bartosz Ciechanowski
  font moins de 0,2 Mo) et
  lue en moins de 20 s (sinon 504). Les en-têtes, **redirections comprises**,
  doivent arriver en 45 s (`EXTRACT_FETCH_TIMEOUT_MS`, 1.8.0, sinon 504) :
  le délai par saut ne bornait qu'un saut, et six redirections lentes tenaient
  l'extraction ~230 s (`server/test/extractDeadline.test.ts`). Le minuteur de `fetchUpstream` est désarmé
  à l'arrivée des en-têtes : il couvre la connexion, pas le corps. Sans ces
  bornes, une URL publique quelconque suffisait à faire avaler des Go au seul
  processus Node, ou à lui faire tenir une socket indéfiniment.
- **Cadence** : **le même seau que `/api/proxy`**, pas un second de même
  taille — la route réutilise le middleware exporté par `server/routes/proxy.ts`
  (`FRIRSS_PROXY_RATE_LIMIT`, 600 par défaut, `0` désactive). L'extraction est
  le plus gros consommateur de ce budget : une route sans plafond, ou dotée de
  son propre compteur, rendrait la protection contournable en changeant d'URL.
- **Échecs classés comme sur `/api/proxy`** : 403 cible refusée (journalisée,
  pour qu'un balayage SSRF laisse une trace), **503 `Target host unresolved`**
  (le résolveur n'a pas répondu — une panne, pas un refus : voir plus bas), 504
  délai, 502 panne amont. S'y ajoute un 503 propre à cette route,
  **`Extractor busy`** avec `busy: true`, quand la file d'analyse est pleine
  (`EXTRACT_MAX_PENDING`) : même code, deux corps distincts — le client se
  replie sur le premier (le serveur n'a pas essayé), pas sur le second (vérification 1.9.0).
  Et un 422 à deux corps, sur lesquels le client ne se replie pas et qu'il
  retient pour la session : `Not extractable` (rien de lisible) et `Page too
  complex` avec `tooComplex: true` (page piégée). Et un 504 propre, `Extraction
  timed out` avec `timedOut: true` : le délai du worker, distinct du 504 d'un
  délai amont (le client ne se replie que sur ce dernier). Et un 502 propre,
  `Extractor crashed` avec `crashed: true` : le worker mort sans réponse,
  distinct du 502 d'une panne amont (le client ne se replie que sur ce
  dernier). Le corps ne nomme jamais la cible, et la ligne de
  journal passe par `redactUrl` dans **toutes** les branches — la branche 503
  écrivait la cible en clair jusqu'au 2026-09-04, alors que le préchargement
  d'images y fait passer des URL de CDN signées par leur requête.
  **Le 502 d'un site qui a répondu en erreur porte son statut**
  (`{ error: 'Upstream request failed', upstreamStatus: 403 }`, 1.9.0) : le
  client ne se replie pas — `/api/proxy` irait se faire refuser par le même
  site, depuis la même adresse. Le client ne retient pour la session que les
  4xx de ce statut, hors 408 et 429 (voir « Une extraction impossible n'est
  pas redemandée sans fin »). Le 502 d'un amont injoignable (`finishError`)
  n'en porte pas, et garde le repli. Le statut d'un site public ne dit rien du
  réseau interne : une cible interne est refusée avant (garde anti-SSRF).
  **La requête se nomme** (`User-Agent: FriRSS`, `EXTRACT_USER_AGENT`,
  campagne 1.11.5-r2) : sans en-tête, le `fetch` de Node envoyait « node »,
  que TechCrunch refuse (403 → « Article complet indisponible » sur tout le
  site). Ni version ni adresse, et pas de déguisement en navigateur : sur
  les pages d'accueil d'une centaine de sites, aucun ne refuse « FriRSS »
  quand il acceptait « node », alors qu'une adresse dans l'agent se faisait
  refuser par Les Échos et `Mozilla/5.0 (compatible; FriRSS…)` par le
  Guardian. Les sites qui refusent tout client hors navigateur (Korben,
  Phoronix) restent refusés. Le repli du navigateur, qui redemande la page
  par `/api/proxy` (`X-Proxy-Accept: text/html`) quand le serveur n'a pas pu
  la lire, part avec le même agent (`server/userAgent.ts`) ; les autres
  usages du proxy (flux, API FreshRSS) gardent celui de Node, et le
  préchargement d'images le sien (`x-proxy-image`).
  La route appelle la garde complète
  (`assertTargetSafe`, exportée par le proxy, **avant la lecture du cache**)
  mais ne recopie ni le corps du 403 ni sa ligne de journal : elle laisse
  remonter la `BlockedTargetError` et la fait repartir par `finishError`, un
  seul chemin pour les deux routes. `fetchUpstream` rejoue ensuite la même
  garde sur la cible réelle et sur chaque saut de redirection. Une URL
  malformée qui franchit le filtre `^https?://` (`https://`, sur laquelle
  `new URL()` se casse) est donc un **403 des deux côtés**, jamais un 502 —
  mais pas par le même juge : sur `/api/proxy` c'est le pré-contrôle
  `targetAllowedLiteral` qui la classe (son `new URL()` échoue, il renvoie
  `false`), sur `/api/extract` et chez les appelants sans route devant eux
  c'est `assertTargetSafe`. Et `fetchUpstream` ne construit son
  `startHost` qu'APRÈS elle — sans quoi un `TypeError` brut échapperait à la
  classification pour les appelants sans route devant eux (`worker.ts`,
  `oidc.ts`, `servers.ts`). Un test appelle `fetchUpstream` **directement**
  pour ce point : par les deux routes HTTP, qui refusent la cible avant lui, il
  resterait vert quel que soit son comportement.
  Un `400 { error: 'Invalid or missing url' }` couvre les deux entrées
  refusées d'emblée — `url` absente, ou présente mais pas http(s).
- **422 quand la page n'est pas extractible** : un corps vide en 200 serait
  affiché comme un article vide. Le client ne se replie pas sur son
  extracteur local (vérification 1.9.0) — il relirait le même HTML — et
  retient la page pour la session ; le serveur la garde aussi quelques
  minutes.

### nginx (image de production)
Sert `dist/` et proxifie `/api/` vers Express. Porte les en-têtes de sécurité
destinés au navigateur — CSP, `X-Frame-Options`, `nosniff`, `Referrer-Policy` —
parce que c'est lui qui rend le document, pas le backend (`server/index.ts`
désactive délibérément la CSP de helmet pour ne pas entretenir deux politiques
divergentes). `Strict-Transport-Security` est laissé au reverse proxy, qui tient
le HTTPS : helmet ajoutait aux réponses d'`/api` un an d'`includeSubDomains`,
donc le HTTPS forcé sur tous les sous-domaines (1.12.1, `authDbError.test.ts`).
- **Une panne de la base n'est pas un mauvais jeton** (1.12.1, `requireAuth`) :
  disque plein ou base verrouillée répondait « Invalid token », et l'app
  déconnectait. Ne pas pouvoir noter la dernière activité n'arrête plus rien ; une
  session illisible répond 503 « Session check failed », que la file des gestes
  hors ligne ne compte pas comme un essai (`couldNotCheckSession`).

- **Où** : `nginx.conf`, `Dockerfile`, `docker-entrypoint.sh`
- **Pas de tests dans l'image** (1.9.0, troisième round) : `tsc` compile tout
  `server/` sauf `server/test/`, donc aussi les tests rangés à côté de leur
  module (`server/ai/*.test.ts`, `server/backup.test.ts`… — 24 fichiers), que
  l'image publiait dans `server-dist/`. Ils sont supprimés juste après
  `npm run build` dans l'étape de construction (`find server-dist -name
  '*.test.js' -delete`), avec `server-dist/test/`, l'aide aux tests qu'ils
  importent (`server/test/workMeasures.ts`). Pas exclus de `server/tsconfig.json` : c'est lui que
  `npm run typecheck` vérifie, et ces tests y perdraient leur contrôle de
  types. Garde-fou : `server/test/imageContents.test.ts`.
- **Adresse et schéma du client réel** (1.8.0) : `set_real_ip_from` sur les
  réseaux privés, `real_ip_header X-Forwarded-For` et `real_ip_recursive on`,
  puis `X-Forwarded-For $remote_addr` vers Express. Derrière un reverse proxy,
  `req.ip` était l'adresse du proxy pour TOUT le monde : les limites « par IP »
  (connexion, sauvegarde) n'avaient qu'un seau, et dix mauvais mots de passe
  d'un inconnu bloquaient la connexion de toute l'instance. Un client exposé en
  direct (adresse publique) ne peut rien glisser dans l'en-tête. **Limite
  connue, assumée (2026-10-29)** : un client qui joint le conteneur depuis une
  adresse privée — LAN, ou Internet quand Docker Desktop, Docker rootless ou un
  hôte IPv6 font arriver les visiteurs par la passerelle — choisit son
  `X-Forwarded-For` et contourne la limite de connexion. Une liste de proxys
  de confiance réglable (`FRIRSS_TRUSTED_PROXIES`) a été écartée par le
  propriétaire : difficile à expliquer, et une mauvaise valeur cassait la
  limite pour tout le monde. La consigne est documentée (SECURITY.md, README) :
  passer par le reverse proxy, ne pas publier le port en direct. Et
  `X-Forwarded-Proto` relaie celui du proxy amont (`map … $frirss_forwarded_proto`)
  au lieu de `$scheme`, qui valait `http` derrière un proxy TLS. Validé par
  `nginx -t` sur l'image ; garde-fou `server/test/hardening.test.ts`.
- **Node sans privilèges** : Node tourne en `PUID:PGID` (1000:1000 par défaut).
  C'est lui qui exécute le code applicatif, analyse du contenu non fiable et
  détient la base — la moindre exécution de code y possédait le conteneur, donc
  le secret JWT et la clé de chiffrement des jetons. L'entrypoint démarre en
  root le temps d'adopter `/app/data` — toute installation antérieure l'a en
  root, et échouer dessus casserait chaque mise à jour — puis abaisse Node via
  `su-exec`.
- **Port d'écoute réglable** (1.10.0, issue #33) : `FRIRSS_PORT`, 80 par
  défaut. Sert quand le conteneur n'a pas de correspondance de ports (réseau
  « host », IP propre en macvlan ou `br0` d'Unraid) ; avec `-p`, on change le
  côté hôte. L'entrypoint valide la valeur (1–65535, pas 3001), puis réécrit
  la seule ligne `listen` de `/etc/nginx/http.d/default.conf`, et seulement si
  elle diffère : idempotent au redémarrage, aucune écriture dans le cas
  habituel. Une valeur invalide arrête le démarrage avec un message, plutôt
  qu'un repli silencieux sur 80. Le `HEALTHCHECK` lit la même variable : il
  interrogeait `:80` en dur, et un conteneur sur un autre port aurait passé
  pour malade. **Node reste fixé à 3001** (`PORT=3001` posé par
  l'entrypoint) : `server/index.ts` lit `PORT`, nginx envoie l'API sur 3001 en
  dur, et un `PORT=8081` tenté pour changer le port public déplaçait Node et
  cassait toute l'API. **Et seulement sur 127.0.0.1** (1.10.0 :
  `FRIRSS_BACKEND_HOST=127.0.0.1` posé par l'entrypoint,
  `server/index.ts` écoute partout sans elle, en développement) : en réseau
  host ou avec une IP propre, Node écoutait sur toutes les interfaces, le 3001
  était joignable sans nginx et `trust proxy` croyait le `X-Forwarded-For` de
  n'importe qui (sonde : 40 essais de connexion, 40 × 401, jamais 429). Seul
  nginx joint Node, par 127.0.0.1. Conséquence en réseau host : le
  `127.0.0.1:3001` de l'hôte doit être libre (docs). Garde-fous :
  `server/test/containerPort.test.ts` et l'étape « Assert FRIRSS_PORT moves
  nginx and its health check » du job `docker` de la CI (réseau host, port
  8089, nginx répond sur l'adresse réseau de la machine et le 3001 refuse,
  valeurs refusées).
- **Config nginx personnalisée** (1.11.4, idée de la campagne 1.9.2) : une
  config montée dont la ligne `listen` a une autre forme
  (`listen 8080 default_server;`) laissait le `sed` sans effet, et le
  conteneur passait « unhealthy » sans un mot. L'entrypoint ne réécrit plus
  que si nginx n'écoute pas déjà sur `FRIRSS_PORT` (sous n'importe quelle
  forme : `listen [::]:8089;`, `listen 8089 default_server;`) ; sans ligne
  simple à réécrire, il **s'arrête avec un message** si `FRIRSS_PORT` demande
  un autre port que 80, et **prévient** sinon (la config reste maîtresse, le
  contrôle de santé attend 80). L'erreur réelle du `sed` est affichée au lieu
  d'un « not writable » qui la masquait. Le vrai bloc de l'entrypoint est joué
  sur un fichier temporaire par `containerPort.test.ts`.
- **nginx garde sa répartition standard** : master root qui se lie à son port
  (80 par défaut), workers abaissés au compte `nginx` par la directive `user`. Ce sont les
  workers qui touchent aux données des requêtes.
- **Piège — ne pas « finir le travail » en rendant le master non privilégié.**
  Ça marche, avec `cap_net_bind_service` posée sur le binaire, et c'est ce qui
  avait été fait d'abord. Mais une capacité de fichier est refusée sous
  `no-new-privileges` ou `cap_drop: ALL` : l'image cassait alors là où elle
  fonctionnait avant, pour un gain marginal — le master ne fait que superviser.
  Le seul déplacement acceptable serait de sortir du port 80, or ce port figure
  dans la configuration de reverse proxy de tous les utilisateurs.
- **Garde-fou** : le job `docker` de `ci.yml` construit l'image, la lance sur un
  `/app/data` appartenant à root (le cas de mise à jour réel), vérifie
  `/api/health`, que PID 1 n'est pas root, qu'aucun worker nginx ne l'est, et
  qu'aucun autre processus root ne traîne.
- **Piège** : nginx sert chaque requête depuis **une seule** location, et une
  location regex l'emporte sur le préfixe `/`. Les `.js`/`.css`/`.svg` étaient
  donc servis par le bloc « static assets » et jamais par `location /` : ils
  sortaient avec `Cache-Control` seul, sans CSP ni `nosniff`. Les quatre
  en-têtes y sont désormais **répétés**, et cette duplication est voulue —
  remonter les en-têtes au bloc `server` ne suffirait pas, un bloc qui déclare
  un `add_header` n'hérite plus d'aucun. Garder les deux listes en phase.
- **Taille des corps** : `client_max_body_size 5m`, aligné sur `express.json`
  et `express.raw` — sauf `/api/(admin|setup)/restore(/preview)` : 64m (voir
  « Sauvegarde et restauration »). Le défaut nginx (1 Mo) rendait le conteneur plus strict que
  le backend qu'il sert. Vérifié par le job `docker` de `ci.yml`, qui exige
  qu'un corps de 2 Mo atteigne Express. **Aucun corps compressé n'est lu**
  (1.8.0, `inflate: false` sur `express.json` et `express.raw`) : un
  `Content-Encoding` gzip, br, deflate ou zstd reçoit 415
  (`unsupported_encoding`). La limite portait sur le corps décompressé et
  celle de nginx sur le corps compressé : une trentaine d'octets en brotli
  devenaient 5 Mo analysés, avant toute authentification. Aucun client de
  FriRSS n'envoie de corps compressé. **Et seul l'UTF-8 est lu** (1.12.0,
  `rejectTooDeep`, `bodyCharset.test.ts`) : un corps JSON annoncé dans un autre
  charset reçoit le même 415. body-parser décodait tout `utf-*`, et en `utf-7`
  un corps échappait à la mesure d'imbrication ci-dessous, sans compte.
- **Imbrication bornée à 64 niveaux** (1.10.0, `server/jsonDepth.ts`) : mesurée
  sur le texte, avant toute analyse — `verify` d'`express.json` (corps reçus,
  restauration comprise → 400 `invalid_json`, `code: too_deep`, que l'écran
  de restauration dit « Ce fichier n’est pas une sauvegarde FriRSS. » depuis
  la 1.12.0 au lieu de « réessayez »), réponses
  FreshRSS mises en cache (`cacheableEntry` : pas de copie),
  contenu déchiffré d'une sauvegarde, JSON-LD d'une page extraite (1.12.0 :
  écarté, comme un JSON-LD illisible ; les vrais ont 7 niveaux au plus dans le
  corpus). Trouvé au passage à Node 26 : V8 y
  sérialise une imbrication de 4 millions de niveaux que Node 24 refusait
  aussitôt, et une réponse piégée de 8 Mo bloquait le serveur 4,1 s à la
  réécriture pour le cache (4 ms sous Node 24). Un serveur FreshRSS est choisi
  par chaque compte : c'était à portée de n'importe quel utilisateur. Une vraie
  réponse, des préférences ou une sauvegarde tiennent en une dizaine de
  niveaux. Tests : `jsonDepth.test.ts`, `cache.test.ts`, `api.test.ts`,
  `extractNonLoss.test.ts`.
- **Délai de lecture** : `proxy_read_timeout 120s` sur `/api/`. Un résumé IA
  tient jusqu'à 50 s, un lot de traduction jusqu'à 110 s (échéance
  proportionnelle au lot, plafonnée 10 s sous ce délai ; voir « Résumés et
  traductions par IA », appels sortants et « Traduction — serveur ») ; au
  défaut de 60 s, le proxy coupait une demande que le serveur tenait encore.
  Les délais du navigateur sont posés **au-dessus** de ces 120 s pour l'IA et
  la sauvegarde (voir *Proxy*, « Délais du navigateur ») : `requestTimeouts.test.ts`
  relit cette ligne de `nginx.conf`.
  Un reverse proxy en amont devrait en accorder autant sur `/api/ai` (lignes
  à copier dans le README) ; sans cela, la traduction de l'article rejoue un
  lot coupé en deux moitiés et ne le signale (`ai.errors.proxyTimeout`) que
  si cela ne suffit pas.
- **Piège majeur — `/sw.js` ne doit JAMAIS recevoir de CSP.** Un service worker
  hérite de la CSP livrée avec son propre script et l'applique à ses `fetch()`
  internes. Or il intercepte toutes les requêtes d'images (`CacheFirst`, voir
  `vite.config.js`) : sous `connect-src 'self'`, il ne peut plus aller chercher
  une image tierce et **toutes les images d'articles cassent**, sans la moindre
  violation CSP visible sur le document — elle a lieu dans le contexte du
  worker. C'est exactement ce qui est arrivé pendant le cycle 1.4.4 : le bloc
  « static assets » matche `\.js$`, donc `/sw.js` avec. Une `location = /sw.js`
  le devance et lui rend les trois autres en-têtes sans la CSP.
- **Piège — `/sw.js` ne doit pas non plus être `immutable`.** Il est le seul
  fichier non versionné par un hash que sert le bloc statique, et le seul chemin
  par lequel une nouvelle version du worker atteint les clients. Il sort en
  `no-cache` : mise en cache autorisée, revalidation imposée.
- **Le repli SPA ne sert que des routes, jamais un fichier absent.** Les routes de
  l'application n'ont pas d'extension (le client ne pousse aucune URL dans
  l'historique). `location /` retombe sur `@spa`, qui répond **404** si le
  dernier segment contient un point ou si un segment commence par un point
  (`/.env`, `/.git/HEAD`, `/x.js.map`), et réécrit sinon vers `/index.html`.
  Avant, ces chemins répondaient 200 avec l'application. La réécriture (`rewrite …
  last`) repasse par `location /` : le document garde ses en-têtes sans qu'on les
  recopie dans `@spa`. Le **404**, lui, est rendu par `@spa` même : il partait
  sans aucun en-tête de sécurité avant 1.9.0. `@spa` porte maintenant les
  quatre du document (CSP, `X-Frame-Options`, `nosniff`, `Referrer-Policy`),
  déclarés sur la location et non dans son `if`, qui en hérite tant qu'il n'en
  déclare aucun (`server/test/nginxHeaders.test.ts` garde les listes alignées).
  Le job `docker` de `ci.yml` vérifie les 404 et leurs en-têtes, et que `/` et
  une route d'application restent en 200 avec CSP. ⚠️ Une route de l'application
  avec un point dans son dernier segment serait désormais un 404.
- **`index.html` sort aussi en `no-cache`.** Le document de l'application (`location /`,
  repli SPA compris) n'est pas versionné par un hash, alors qu'il désigne les
  bundles qui le sont : sans en-tête, le navigateur pouvait garder un ancien
  `index.html` après un déploiement, pointant vers des fichiers disparus.
  Revalidation à chaque chargement ; les ressources hachées restent
  `public, immutable` un an. Non vérifié par le job `docker` de `ci.yml`.
  Le logo et l'icône (`logo_frirss.png`, `pwa-icon.png`), sans hash eux non
  plus, sortent aussi en `no-cache` (1.12.1, `nginxManifest.test.ts`, qui refuse
  un nouveau fichier de `public/` oublié par cette règle).
- **Tout part compressé** (1.12.1, `server/test/nginxGzip.test.ts`) : rien ne
  l'était, ni par FriRSS ni par un nginx placé devant. Les fichiers de l'app le
  sont une fois, à la fabrication de l'image (`Dockerfile`, `gzip -9`) ;
  `gzip_static` les envoie tels quels, sans calcul sur la machine. Le JSON de
  `/api/proxy` et `/api/extract` l'est à la volée, niveau 2 (et le HTML : nginx
  l'ajoute toujours). Les réponses de connexion, qui portent un jeton, restent
  telles quelles : celles de FriRSS n'ont pas cette règle, celle de FreshRSS est en
  texte simple. En HTTP/1.0
  aussi, la façon dont un nginx placé devant demande par défaut.
- **Le manifeste a son type** (1.9.0) : `location = /manifest.webmanifest`
  le sert en `application/manifest+json` (`types { }` puis `default_type`,
  les `mime.types` de nginx n'ayant pas d'entrée `webmanifest`), en
  `no-cache` et avec `nosniff`, sans CSP. Il partait en
  `application/octet-stream`. `server/test/nginxManifest.test.ts` relit le
  bloc ; le job `docker` de `ci.yml` vérifie l'en-tête réel.
- **Garde-fou** : le job `docker` de `ci.yml` vérifie que `/sw.js` sort **sans**
  CSP et **sans** `immutable`, que le document comme les fichiers statiques
  portent bien une CSP, et que le manifeste sort en `application/manifest+json`.

### Cache Redis (facultatif)
Mise en cache write-through des lectures greader, avec revalidation. Vide =
désactivé, aucune dépendance.

- **Où** : `server/cache.ts` ; écrit et relu par `/api/proxy` (lectures d'un
  serveur du compte, `X-Cache-Only` pour la peinture instantanée) et écrit par
  le worker de synchronisation.
- **Réglages** : `REDIS_URL`, `CACHE_ARTICLES_PER_FEED`, `CACHE_TTL`
- **Clé** (`cacheKey`) :
  `frirss:c:<compte>:<serveur>:<sha1(identité du serveur + url) tronqué>`, où
  `<serveur>` est l'id de la ligne `servers` lu en base (pas l'en-tête
  `X-Server-Id` brut). Le serveur en fait partie depuis 1.9.0 : deux
  serveurs d'un compte à la même adresse — deux utilisateurs FreshRSS sur la
  même instance, ce que la section Serveurs recommande — ont les mêmes URL, et
  la clé `compte + URL` peignait la liste de l'un sous l'autre, jusque dans son
  cache hors ligne (marquer lu envoyait alors un id étranger). L'**identité**
  du serveur (`serverCacheIdentity` : adresse normalisée et utilisateur
  FreshRSS, lus avec la ligne au DÉPART de la lecture) entre dans l'empreinte
  (relecture 1.9.0) : une ligne qui change d'utilisateur ou d'adresse garde son
  id, et une lecture de l'ancien compte en vol pendant le changement était
  écrite APRÈS la purge, sous la même clé — peinte sous le nouveau compte
  jusqu'au TTL. Elle tombe désormais sous une clé que plus personne ne lit, et
  qui expire seule ; dans l'empreinte et non en clair, l'identité laisse le
  motif de purge du serveur couvrir toutes ses clés. Le proxy et le worker
  passent le même id et la même identité, sinon le pré-remplissage n'est
  jamais relu (`workerCycle.test.ts`, `proxyCacheServerKey.test.ts`). Les clés
  d'avant ne sont plus lues et expirent avec `CACHE_TTL`.
- **Purges** : toutes les clés `frirss:c:*` après une restauration de
  sauvegarde (`cachePurgeAll`) ; celles d'un compte supprimé par
  l'administration (`cachePurgeUser`, motif `userCachePattern`) ; celles d'un
  serveur supprimé, ou modifié vers une autre origine ou un autre utilisateur
  FreshRSS en gardant son id (`cachePurgeServer`, motif `serverCachePattern`,
  `serverCachePurge.test.ts`) — sans elle, la ligne modifiée peignait la liste
  de l'ancien compte FreshRSS jusqu'au TTL. Un simple renommage, un nouveau
  mot de passe API pour le même utilisateur ou un changement de chemin sur la
  même origine ne purgent rien (les URL changent avec le chemin). Une purge en
  échec est journalisée (`[cache] purge failed`), jamais bloquante. Le cache
  partagé des extraits (`frirss:x:*`) n'est jamais touché par ces purges.
- Bornes, part par compte et `commandTimeout` : voir « Lecture mise en cache
  bornée » (proxy).

### Worker de synchronisation
Pré-remplit les flux des utilisateurs actifs même navigateur fermé.

- **Où** : `server/worker.ts`
- **Réglages** : `CACHE_SYNC_INTERVAL`, `CACHE_SYNC_ACTIVE_DAYS`, `CACHE_SYNC_PARALLEL_USERS`.
  Illisible, une valeur laisse la place au défaut et le journal le dit (1.12.1,
  `envInt.ts`, avec ceux du cache Redis) : `CACHE_SYNC_INTERVAL=on` relançait la
  relève sans pause, `CACHE_ARTICLES_PER_FEED=0` vidait les listes. Intervalle
  ramené à 35 791 min, la limite des minuteurs de Node.
- **Chaque flux a une échéance et un plafond** (1.8.0, `syncUser`,
  `workerBounds.test.ts`) : l'échéance totale du proxy (`PROXY_TOTAL_TIMEOUT_MS`)
  et son plafond de lecture mise en cache (`readBodyText`, 32 Mio) ; le corps
  d'une réponse en erreur est libéré. Le corps se lisait par `resp.text()`,
  sans l'un ni l'autre : un serveur qui ne finissait jamais sa réponse
  bloquait la synchronisation de tous les comptes jusqu'au redémarrage.

### Arrêt du serveur
`docker stop` (SIGTERM) et Ctrl+C (SIGINT) arrêtent Node proprement, au lieu de
dix secondes d'attente puis d'une coupure nette : PID 1 du conteneur, il
ignorait tout signal sans gestionnaire.

- **Où** : `server/shutdown.ts` (`stopOnSignal`), branché dans `server/index.ts`
- **Ordre** : plus aucune connexion acceptée ; les requêtes en cours ont 5 s ;
  250 ms pour que nginx, qui s'arrête avec le conteneur, rende la dernière
  réponse ; minuteurs de la synchronisation ; `QUIT` à Redis (1 s au plus, après
  les écritures déjà parties) ; fermeture de la base, qui range le journal
  `-wal` dans `frirss.db` ; sortie 0. Un second signal sort tout de suite, code 1.
- **Coupé au bout de 5 s** : une réponse IA ou un téléchargement plus long. Une
  relève FreshRSS lancée en arrière-plan n'est pas attendue.
- ⚠️ **Piège** : ne pas appeler `server.close()` de `http`. Il coupe aussi les
  connexions dont la réponse est écrite mais pas encore partie : un lecteur lent
  recevait un corps tronqué. C'est le `close` de `net` qui est appelé, et les
  requêtes sont comptées ici.
- **Tests** : `server/test/shutdown.test.ts`, de vrais processus sur un dossier
  de données jetable.

### Contrôle de santé
`GET /api/health` lit une vraie table (`settings`) par une **connexion neuve**
en lecture seule (`databaseReadable`, `server/db.ts`). `SELECT 1` réussissait
sans lire la base, et une table aussi tant que ses pages sont en mémoire : un
fichier disparu ou abîmé restait « ok ». Forme de la réponse et codes (200 /
503) inchangés ; une instance neuve, sans compte, est « ok ». L'échec est écrit
une fois au journal (`[health] database not readable`), pas à chaque sonde.
Coût mesuré sur un Mac : 0,04 ms. Test : `server/test/health.test.ts`.

### Base de données
SQLite en WAL. Migrations **additives** uniquement (`PRAGMA table_info` +
`ALTER TABLE`, helper `columnExists`).

- **Où** : `server/db.ts`
- **Piège** : ne jamais sauvegarder `frirss.db` seul — les écritures récentes sont
  dans le `-wal` voisin. Utiliser `scripts/backup-db.js` (API `.backup()`, sûre
  même serveur lancé) ou arrêter le conteneur et copier les trois fichiers.

### Préférences serveur
Stockage clé/valeur par utilisateur (`preferences`), fusionné clé par clé
(`INSERT OR REPLACE`), alimenté par `src/lib/prefsSync.ts` qui n'envoie que
les clés modifiées sur l'appareil.

- **Suivi dès la première lecture** (1.8.0) : les abonnements aux stores sont
  posés dès le premier `hydratePrefs`, réussi ou non. Une modification faite
  pendant une lecture en échec (PWA ouverte hors ligne) n'est pas envoyée
  avant une lecture réussie, mais elle est **gardée** dans le dossier du
  compte (ci-dessous) : une PWA tuée avant le retour du réseau la retrouve au
  démarrage suivant. Puis elle gagne sur le serveur et part.
  Avant la première lecture réussie, le retour du réseau (`online`) relit
  tout de suite au lieu d'attendre le réessai (jusqu'à 60 s). Avant, personne ne la suivait et la lecture finalement
  réussie la recouvrait.
- **Où** : `server/routes/preferences.ts`
- **Bornes** : clé ≤ 128 caractères, valeur ≤ 1 Mio, 200 clés par requête,
  500 clés et **4 Mio au total par compte** (`MAX_TOTAL_BYTES`, 1.8.0, somme des
  octets des valeurs). Calibrées très au-dessus du client réel — quelques clés
  par envoi, toutes les synchronisées (`UI_SYNC_KEYS` + `THEME_SYNC_KEYS`) d'un
  coup seulement pour amorcer un compte neuf ; la plus grosse est `appLogo`, un
  PNG en data URL redimensionné à 256×256 côté client, ~350 Kio au pire. Sans
  elles, un compte authentifié remplissait le volume SQLite 5 Mo à la fois.
  Sans le total, 1 Mio × 500 clés faisait 500 Mio : 70 valeurs faisaient refuser
  l'export de sauvegarde de TOUTE l'instance (plafond 64 Mio, qui reste partagé :
  16 comptes pleins l'atteignent encore), et chaque `GET` gelait la boucle
  d'événements ~3 s. Le total se compte après remplacement, et ne refuse que ce
  qui grossit : un compte déjà au-dessus peut maigrir.
- **Clé `__proto__`** (1.9.0, `server/test/requestShapes.test.ts`) : le `GET`
  construit sa réponse sans prototype (`Object.create(null)`). Une clé
  `__proto__` enregistrée devenait le prototype de l'objet au lieu d'une
  propriété, et disparaissait de la réponse ; elle sort maintenant comme une
  clé ordinaire, que le client ignore (`pickKeys` ne lit que les clés
  synchronisées).
- **Cadence** (1.8.0) : 120 requêtes par minute et par compte sur toutes les
  routes de préférences (429, `code: 'too_many_requests'`).
- **Piège** : tout le lot est validé **avant** la moindre écriture. Valider au
  fil de l'insertion laisserait derrière soi les clés qui précédaient la
  fautive, sur une requête pourtant refusée.
- **Un refus propre à une clé la nomme** (1.8.0) : `key_too_long`,
  `unserializable_value` et `value_too_large` répondent
  `400 { error, code, key }`. Un refus du lot entier (`too_many_keys`,
  `too_many_preferences`, `bad_payload`) n'a pas de `key`.
  Le total dépassé répond **413** `preferences_too_large`, sans `key` : rien
  dans le lot n'est écrit. Côté client (`prefsSync`, `refusedBatch`), le
  lot refusé n'est pas renvoyé tant qu'il n'a pas changé (`refreshPrefs`, qui
  relance l'envoi chaque minute, le renvoyait) ; le refus se dit une fois par
  lot (`preferences.tooLarge`). Les clés restent sales : un autre changement
  réessaie.
- **Côté client — clés modifiées seulement** (1.8.0). `prefsSync` garde la
  dernière valeur connue du serveur pour chaque clé (posée à la lecture et
  après chaque envoi réussi) et la liste des clés modifiées sur l'appareil et
  pas encore reçues (« sales »). L'envoi différé (800 ms) ne porte que les
  clés en attente dont la valeur diffère encore de la valeur connue (comparaison
  JSON aux clés triées, `src/lib/prefsDiff.ts`). Avant, chaque changement
  poussait l'instantané complet et le serveur n'était relu qu'au démarrage :
  un appareil resté ouvert réécrivait toutes ses vieilles valeurs au premier
  changement venu (reproduit le 2026-10-27 : le panneau IA replié sur Android,
  rouvert par un navigateur resté ouvert qui repliait une catégorie).
- **Relecture** (`refreshPrefs()`, déclenchée par
  `src/lib/prefsRefreshTriggers.ts` depuis `App.tsx`) : au retour au premier
  plan (`visibilitychange`), à la reprise du focus de la fenêtre, et toutes
  les 60 s (`PREFS_POLL_MS`) tant que l'onglet reste affiché, jamais en
  arrière-plan. Deux déclenchements à moins de 2 s n'en font qu'un (focus et
  visibilité arrivent ensemble) et le minuteur repart de la dernière relecture.
  ⚠️ **Le premier plan seul ne suffit pas** : un onglet desktop laissé affiché
  ne passe jamais en arrière-plan quand on prend le téléphone. Le repli du
  panneau IA fait sur l'iPhone n'arrivait donc jamais sur le Mac (test du
  propriétaire, 2026-10-28) — la relecture périodique est ce qui le couvre.
  L'envoi en
  attente part d'abord ; puis s'appliquent les clés que le serveur porte, qui
  ont changé depuis la valeur connue, et **qui ne sont pas sales ici** (une
  modification faite pendant la lecture est protégée aussi, même si son envoi
  aboutit avant la réponse : une clé dont la valeur connue a bougé pendant la
  lecture est écartée, la réponse ayant pu être lue avant l'écriture). Deux
  relectures rapprochées (bascules de visibilité) peuvent répondre dans le
  désordre : seule la **dernière lancée** applique (`refreshSeq`) — une
  réponse plus ancienne arrivée après reposait une valeur intermédiaire et
  une valeur connue périmée (une clé passée ailleurs à B puis revenue à A
  restait à B). Elle passe
  `applyServerPrefs(…, { onlyPresent: true })` : aucun défaut de compte ancien
  n'est forcé pour une clé absente — ce tri ne vaut qu'au démarrage. Si
  l'ordre de la liste affichée change (`articleOrder`, l'ordre du flux
  ouvert ou le critère de tri), la liste est rechargée ; `aiStore.load()` n'est relancé que si une
  clé `ai*` a changé.
- **Aucune modification perdue : un dossier par compte** (1.12.0,
  `frirss_prefsSync_<numéro>` dans le localStorage) : ce qui a été changé dans
  ce navigateur et attend son envoi (`unsent`, avec les valeurs), ce que le
  serveur a refusé sans en avoir de valeur (`refused`) et sa dernière valeur
  connue (`known`). Au démarrage, `hydratePrefs()` applique le serveur, puis
  par-dessus ce qui attend, qui repart. Tous les onglets du compte lisent le
  même dossier : ce que l'un a fait recevoir n'est plus renvoyé, plus vieux,
  par l'autre, et ce qu'un onglet fermé laissait en attente part d'un autre.
  Il remplace trois clés communes à tous les comptes (`frirss_prefsOwner`,
  `frirss_prefsDirty`, `frirss_prefsKnown`), reprises une fois puis retirées.
  Une clé remise à sa valeur d'avant n'est retirée de l'attente que si cet
  onglet **et** le dossier sont d'accord sur la valeur du serveur ; ce qui est
  changé avant la première lecture réussie part toujours
  (`prefsSync.sameAccountTabs.test.ts`).
  Stockage plein : le dossier est gardé sans la copie du serveur ; s'il ne
  tient toujours pas, il reste en mémoire, l'envoi continue, seule la
  reprise après un rechargement est perdue. **Si
  l'ordre ou le critère de tri de la liste affichée en sort changé** (réglé
  sur un autre appareil), la liste est rechargée comme à la relecture
  (`reloadIfOrderChanged`, `reloadForSort` pour le critère), mais seulement
  si une liste est affichée ou en route : avant le choix de la vue, elle
  partira d'elle-même avec le bon ordre. Avant, la lecture partie avec
  l'ancien réglage était jugée périmée et personne ne relevait ses drapeaux :
  squelette sans fin, ou liste restée dans l'ancien ordre
  (`prefsSync.startupOrder.test.ts`). Un envoi
  en échec garde ses clés en attente et est retenté au retour du réseau
  (`online`), au retour au premier plan et par attente croissante (5 s,
  doublée jusqu'à 60 s). **À la déconnexion**, voulue ou sur un 401, le dossier
  ne garde que ce que le serveur n'a pas : ces modifications partent au retour
  du compte (elles étaient abandonnées avant la 1.12.0). Rien ne reste si tout
  était enregistré. Si un autre compte est passé, ou après une déconnexion,
  une modification en attente **cède** à une valeur changée depuis sur un
  autre appareil ; dans une session restée ouverte, elle l'emporte
  (`stillUnsent`).
- **À quel compte** : le numéro (`userId`) lu dans le jeton de session, sans
  vérification de signature (une étiquette, pas une preuve —
  `src/lib/jwtUserId.ts`), connu dès le retour OIDC alors que `backendUser` est
  encore nul. Sans numéro lisible, le dossier reste en mémoire. Un retour OIDC
  pose le jeton de B par-dessus celui de A, sans passer par la déconnexion :
  l'envoi différé ou le réessai de A est annulé **dès l'entrée** dans
  `hydratePrefs()`, avant la réponse du serveur, et son dossier l'attend.
  Un jeton renouvelé du **même** compte ne change rien.
- **Clé refusée** : un `400` qui nomme une clé la sort du lot ; elle reprend la
  valeur connue du serveur (ou garde la valeur locale si le serveur ne l'a
  jamais eue, sans être renvoyée tant qu'elle ne change pas), et les autres repartent aussitôt. Une clé
  invalide ne bloque jamais les valides.
- **Non couvert, assumé** : le dernier écrivain gagne **pour toute la clé**
  (`server/routes/preferences.ts` remplace la valeur entière). Deux appareils
  affichés qui changent, dans la même minute (avant la relecture périodique),
  deux entrées différentes d'une même clé : la seconde écriture efface la
  première. Clés concernées, celles qui rangent plusieurs entrées : réglages
  par flux (`feedSettings`), replis (`collapsedCategories`,
  `collapsedLabelGroups`, `savedCollapsed`), « Non lus » par flux
  (`unreadOnlyByFeed`), actions des lignes et barre d'outils (`rowActions`,
  `toolbarVisibility`), raccourcis (`shortcuts`), ordres (`categoryOrder`,
  `feedOrder`, `labelOrder`), noms des catégories de favoris
  (`savedCategoryNames`), recherches enregistrées (`savedSearches`), mots
  masqués (`mutedWords`), balayage (`swipeActions`), articles à reprendre (`readingSpots`), tirages (`randomViews`), réglages IA par catégorie
  (`aiCategoryProviders`, `aiCategoryAutoTranslate`, `aiCategoryAutoSummary`,
  `aiCategoryAutoSummaryTranslate`, `aiCategoryPanel`), thèmes enregistrés et
  couleurs d'étiquettes (`savedThemes`, `labelColors`). Exemple constaté :
  une catégorie repliée sur l'ordinateur se rouvre une minute plus tard, parce
  que le téléphone en a replié une autre entre-temps. Rare, et refait d'un
  geste ; une fusion par entrée reste une idée.
- **Amorçage** : un `200` dont l'objet `preferences` ne porte aucune clé
  synchronisée = compte neuf ; toutes
  les clés synchronisées sont marquées sales et partent, depuis l'état local.
  **Un compte ne reçoit pas les réglages du compte précédent du même
  navigateur** (1.12.0) : jusque-là, un compte neuf voyait puis enregistrait
  sous son nom les étiquettes, les catégories de favoris, le titre et le logo
  de l'autre, et un compte existant voyait ceux dont il n'avait pas de valeur.
  Les réglages affichés vivent dans des clés communes à tous les comptes. Deux
  repères disent à qui ils sont : `loadedFor` pour ce que la page a en mémoire,
  `frirss_prefsLastAccount` pour le stockage (**pas effacé à la
  déconnexion**). Il faut les deux : un autre onglet peut avoir noté Bob
  pendant que cette page affiche encore Alice. Si l'un des deux n'est pas le
  compte qui arrive, `showAccount` remet d'abord les clés synchronisées, et
  elles seules, à leur valeur d'usine (`resetSyncedUiPrefs`,
  `resetSyncedThemePrefs` : clés retirées du stockage puis relues comme au
  premier lancement, donc un seul endroit pour les défauts), puis applique le
  serveur avec ses défauts de compte ancien, puis le dossier du compte.
  - **Le même compte qui revient** garde tout tant qu'aucun autre n'est passé.
    Après un autre, il retrouve le serveur et son dossier. **Un réglage
    d'avant la synchronisation, jamais changé depuis et absent du serveur,
    revient alors à l'usine** (accepté). Les réglages de l'appareil (langue,
    largeurs, disposition, hors ligne) ne bougent jamais.
  - **Seulement après une lecture réussie** : tant que le serveur ne répond
    pas, l'affichage du compte précédent reste, titre et logo compris, et rien
    n'est enregistré. Ce que le nouveau change pendant cette attente tient
    s'il s'agit d'une valeur simple ou d'un thème livré aux couleurs intactes.
    Une collection (catégories, réglages par flux…) ou un thème retouché
    mêlerait ses entrées à celles de l'autre : le changement est abandonné,
    sans message (`ownChoices`). Exception : un compte que ce navigateur
    connaît déjà et qui ne s'est pas déconnecté retrouve hors ligne ses
    propres réglages, depuis son dossier.
  - **Compte neuf dont l'amorçage n'a pas été reçu** : les valeurs d'usine
    cèdent à ce qui a été réglé entre-temps sur un autre appareil. Ouvert dans
    deux onglets, il n'est amorcé qu'une fois.
  - **Premier passage à cette version** : aucun numéro noté, donc l'ancien
    amorçage, une dernière fois. Ce mélange n'entre pas dans le dossier.
  - **Deux onglets sur deux comptes** : l'arrivée de l'un ne change rien à
    l'écran de l'autre. Si l'onglet resté sur l'autre compte écrit encore dans
    le stockage commun (une session qui y expire suffit : elle remet les choix
    d'IA à zéro), le repère passe à 0 (« à personne », `noteWrite`) et le
    chargement suivant repart de l'usine, du serveur et du dossier.
  - **Après une restauration**, le même numéro peut être quelqu'un d'autre : le
    repère passe à 0 et les dossiers sont effacés dans le navigateur qui
    restaure (`forgetPrefsAccount`, `RestoreFlow.tsx`). **Les autres
    navigateurs ne le savent pas** : un nouveau titulaire du même numéro y
    recevrait l'affichage et ce qui attendait encore.
  - **Limite** : les réglages du compte parti restent lisibles dans le
    stockage du navigateur jusqu'à l'arrivée d'un autre compte ; son dossier
    au-delà : entier s'il a été remplacé sans déconnexion (SSO), réduit à ce
    que le serveur n'a pas sinon. Jamais affiché ni enregistré ailleurs. Ses
    recherches récentes et sa dernière vue y restent aussi, rangées par
    serveur, donc jamais proposées à un autre compte.
  - **Limite** : la réponse d'un envoi perdue en route (onglet tué, ou autre
    compte ouvert à cet instant) puis la même clé changée de nouveau : cette
    seconde modification peut céder au retour du compte.
  Tests : `src/lib/prefsSync.newAccount.test.ts`, dont le témoin (les mêmes
  réglages que dans un navigateur vierge, clé par clé),
  `src/lib/prefsSync.random.test.ts` (suites de gestes au hasard, graine fixe :
  deux comptes, plusieurs onglets, pannes, téléphone),
  `RestoreFlow.account.test.tsx`.
- **Piège — une lecture en échec n'est PAS un compte vide** (1.7.0). Jusqu'à la
  1.6.1, une erreur réseau ou un 5xx retombait sur `{}`, donc sur l'amorçage :
  l'état local de ce navigateur — souvent des valeurs par défaut, remises par
  une déconnexion — écrasait toutes les préférences du compte, sur tous les
  appareils. Un `200` sans objet `preferences` est un échec aussi (1.12.0) :
  un portail placé devant FriRSS peut répondre ainsi sa page de connexion, et
  le compte était remis à l'usine jusque sur le serveur. De même, un envoi
  auquel FriRSS n'a pas répondu `ok` n'est pas reçu : il repart
  (`src/api/backend.ts`, `prefsSync.unreadable.test.ts`). Un échec n'applique rien, n'écrit rien et **ne démarre
  pas** l'écriture différée (sans lecture réussie, aucune valeur connue : rien
  ne dit ce qui a vraiment changé ici). La lecture est retentée (5 s, puis
  doublée jusqu'à 60 s) et la première réussie décide ; un changement fait
  entre-temps reste local et cède devant le serveur. Pas de nouvel essai après
  un 401 (l'intercepteur a déjà déconnecté) ; `stopSync()` annule l'essai en
  attente, et une lecture partie avant la déconnexion n'applique plus rien.
  Test : `src/lib/prefsSync.test.ts`.

### Scripts opérateur
- Messages des deux scripts en **anglais** : ils s'adressent à qui installe
  FriRSS. Une panne (base introuvable) donne une phrase, pas une trace.
- `scripts/backup-db.js` — instantané atomique horodaté (UTC), dans le dossier
  `backups` **du dossier de données** ; un argument le met ailleurs. L'ancien
  défaut, `/app/backups`, disparaissait avec le conteneur. Lancé en root
  (`docker exec`), il rend la copie au propriétaire de la base. Non chiffré,
  clés comprises, et jamais purgé : `docs/INSTALL.md` le dit. Sans rapport avec
  l'export chiffré de l'administration, qui passe par le navigateur et n'écrit
  rien dans le dossier de données.
- `scripts/reset-password.js` — réinitialisation d'un mot de passe, au clavier
  uniquement : la saisie (tapée ou collée) ne paraît qu'en `*`. Seule la fin de
  ligne est retirée, les espaces comptent comme à la connexion. Sans terminal
  (entrée redirigée, `docker exec` sans `-it`), Ctrl+C, ou Ctrl+D sur une ligne vide : code de
  sortie non nul, rien de changé. Sans nom, il prend le premier administrateur local
  actif ; s'il n'y en a pas, il liste les comptes locaux et s'arrête (1.12.1).

---

## Sauvegarde et restauration

Sauvegarde **complète et chiffrée** de tout ce que FriRSS sait de lui-même :
comptes et mots de passe (hachages bcrypt), serveurs avec leur jeton FreshRSS et
leur jeton maître, la **clé qui déchiffre ces jetons**, le secret JWT, le secret
client OIDC, toutes les préférences et tous les réglages d'instance, les
**fournisseurs IA et les clés personnelles** (`ai_providers`, `ai_user_keys`,
chiffrées telles qu'en base : la clé d'instance part avec elles), et les jetons
Instapaper (`instapaper_accounts`, chiffrés de même). Restaurée,
l'instance est celle qu'on avait.

- **Une restauration lit jusqu'à 64 Mio** (`MAX_BACKUP_BYTES`, et un bloc
  `location` de `nginx.conf`), **et l'export refuse ce qu'elle refuserait**
  (`checkBackupSize` sous `MAX_EXPORT_BYTES`, 4 Kio de moins pour loger la
  phrase de passe de la restauration ; code `too_large`, `backup.errTooLarge`) :
  une sauvegarde de plus de 5 Mo s'exportait mais ne se restaurait plus — on
  l'apprenait le jour du sinistre. ⚠️ **Le lecteur de 64 Mio (`restoreJson`)
  vit dans les routes, APRÈS leurs gardes** (`requireAuth` + `requireAdmin`,
  ou `requireEmptyInstance`), et le lecteur global de `server/index.ts` saute
  ces chemins (`RESTORE_PATH`, insensible à la casse et au slash final, comme
  le routage). Monté d'abord au niveau de l'app, il analysait 64 Mio avant
  l'authentification et décompressait : 115 octets en brotli devenaient
  60 Mio, et 64 requêtes anonymes faisaient tomber Node, donc le conteneur.
  `inflate: false` (un corps compressé reçoit 415 ; la limite de nginx porte,
  elle, sur le corps compressé), et **une seule restauration lue à la fois**
  (`oneRestoreAtATime`, 429 `restore_in_progress` → `backup.errBusy`, libéré
  à la fin de la réponse ou à la coupure). Un `Content-Length` annoncé
  au-delà de 64 Mio est refusé (413) AVANT de prendre le verrou : body-parser
  lit tout le corps annoncé avant son 413, et un envoi au goutte-à-goutte
  (sans nginx devant) le tenait jusqu'à 300 s. Le 413 de FriRSS sur ces chemins porte
  `code: 'too_large'` ; un 413 **sans** code vient d'avant FriRSS (nginx
  au-delà de 64 Mo, ou un proxy inverse placé devant, 1 Mo par défaut) et
  s'affiche `backup.errBodyRefused`, qui nomme les deux sans deviner.
  `restoreBodyLimit.test.ts`.
- **Une sauvegarde sans administrateur actif est refusée** (`no_admin`,
  `backup.errNoAdmin`, 1.8.0) : sur une instance neuve, `/api/setup/restore`
  ne demande aucun compte, et une telle sauvegarde laissait l'instance
  « vierge » mais réglée par l'inconnu qui l'avait envoyée (secret JWT, clé de
  chiffrement, SSO) — le propriétaire s'y inscrivait ensuite comme admin.
  Une clé `active` absente compte comme active (la colonne a `DEFAULT 1`), un
  `null` explicite non : il était inséré tel quel et refusé à la connexion.
  Le contrôle est refait **sur la base**, dans la transaction, après les
  insertions (un échec annule tout), et l'aperçu (`summarizeBackup`) refuse
  déjà. **L'instance est recomptée après la lecture du corps** (1.12.0,
  `setupRestoreRace.test.ts`) : un envoi gardé en suspens passait la garde
  avant la première inscription, puis remplaçait le compte tout juste créé.
  Il reçoit 403 `instance_configured`. Limite inhérente : jusqu'au premier compte, qui trouve l'instance peut
  y restaurer une sauvegarde portant SON administrateur.

Ne s'y trouvent pas : le **contenu FreshRSS** — articles, flux, états de lecture
— qui vit dans FreshRSS ; `sessions`, faite de jetons porteurs qui expirent ;
et le jetable de l'IA, `ai_usage` (compteur du jour) et `ai_cache`.

- **Où** :
  - Serveur : `server/backupCrypto.ts` (enveloppe), `server/backup.ts`
    (collecte et application), `server/routes/backup.ts` (les deux routeurs)
  - Interface : `src/components/backup/` — `BackupExport.tsx` (formulaire
    d'export, phrase de passe + confirmation) et `RestoreFlow.tsx` (choix de
    fichier → aperçu → remplacement), **partagé** entre les deux points d'accès
    ci-dessous ; `src/components/Preferences/admin/BackupBlock.tsx` héberge le
    bloc dans Administration ; `src/lib/backupErrors.ts` traduit le `code`
    renvoyé par le serveur en clé i18n (dont `backup.errNotBackup`,
    `backup.errVersion`, `backup.errPassphrase`, `backup.errSchema`,
    `backup.errTooMany`, `backup.errNoAdmin`, `backup.errTooLarge`,
    `backup.errBodyRefused`, `backup.errBusy`, `backup.errConfigured`,
    `backup.errGeneric`)
  - Traductions : famille `backup`
- **Spec** : `docs/superpowers/specs/2026-08-26-backup-restore-design.md`
- **Chiffrement** : `scrypt` puis AES-256-GCM (`node:crypto`, aucune dépendance
  ajoutée). **Phrase de passe obligatoire, 12 caractères minimum** : le fichier
  contient tout, un chiffrement facultatif serait un piège. Perdue, elle rend la
  sauvegarde définitivement inutilisable.
- **En-tête authentifié** (enveloppe version 2, 1.9.0, `readBackup`,
  `server/backupCrypto.test.ts`) : la date de création et la version de
  FriRSS, en clair dans l'en-tête, sont des données associées du chiffrement
  GCM — modifiées, l'ouverture échoue (`bad_passphrase`, comme un octet
  touché). L'aperçu les lit dans `readBackup`, plus dans le corps de la
  requête. **Une sauvegarde de version 1 reste lisible** : son en-tête n'est
  pas authentifié, et n'est affiché que s'il a la forme d'une date ISO et
  d'un numéro de version (« — » sinon). Une instance d'avant 1.9.0 refuse une
  version 2 par `unsupported_version` (« produite par un FriRSS plus
  récent »), ce qui est vrai : restaurer sur une version plus ancienne
  demande de repasser d'abord en 1.9.0. L'aperçu écrit la date en toutes
  lettres, dans la langue de l'interface (`src/lib/backupDate.ts`), et non
  plus la chaîne ISO brute. L'étiquette GCM doit faire 16 octets
  (`authTagLength`) : tronquée, Node n'en vérifiait que le préfixe, et
  4 octets ouvraient le fichier.
- **Deux points d'accès, une seule implémentation** (`RestoreFlow.tsx`,
  prop `setup`) :
  - **Administration**, sur une instance déjà en marche : bloc
    « Sauvegarde et restauration » de `BackupBlock.tsx`, derrière
    `/api/admin/*` et le garde administrateur.
  - **Écran de première connexion**, sur une instance vierge (`Login.tsx`,
    lien « restaurer » visible tant qu'aucun compte n'existe) : mêmes étapes,
    derrière `/api/setup/*` et le garde « instance vierge ».
  - Dans les deux cas, le fichier choisi et sa phrase de passe ne servent
    d'abord qu'à un **aperçu** (nombre de comptes, de serveurs, date de
    création, version d'origine, variables d'environnement d'origine) : le
    remplacement n'est jamais à un clic du choix de fichier, il faut valider
    l'aperçu. Changer de fichier ou de phrase pendant « Vérifier » abandonne la
    vérification en cours (1.12.1) : son aperçu, celui de l'ancien fichier,
    s'affichait au-dessus d'un bouton qui envoyait le nouveau.
  - Le remplacement **déconnecte** l'utilisateur (les comptes de la session
    courante n'existent plus après restauration) ; il se reconnecte avec le
    mot de passe **de la sauvegarde**, pas celui de l'instance qu'il vient de
    remplacer. Depuis l'écran de première connexion, la restauration bascule
    aussi l'écran de « inscription » vers « connexion » (l'instance n'est plus
    vierge). La fin de session ferme les Préférences (`themeStore.ts`,
    `themeStore.logout.test.ts`) : la reconnexion les rouvrait, en tête, au
    lieu du lecteur ; même chose après une session expirée pendant qu'elles
    étaient ouvertes. Un jeton renouvelé ou un changement de serveur ne
    ferment rien.
- **Pièges** :
  - `server/crypto.ts` met la clé de chiffrement en cache pour la durée du
    processus. La restauration appelle `resetKeyCache()` après le commit ; sans
    cela **tous** les déchiffrements échoueraient en silence, `decrypt()`
    renvoyant `null` — ce qui se lit « pas de jeton ».
  - Les routes `/api/setup/*` refusent dès qu'**un seul** utilisateur existe
    (`userCount()`) : elles ne peuvent pas exiger d'être administrateur.
  - L'instantané des variables d'environnement se construit par **liste
    blanche** (`BACKUP_ENV_KEYS`), jamais depuis `process.env` en bloc. Toute
    variable que lit le serveur ou l'entrypoint du conteneur y figure
    (`server/backup.test.ts` relève les lectures) : `FRIRSS_PORT` et
    `FRIRSS_PROXY_RATE_LIMIT` manquaient à l'aperçu. Deux listes explicites
    du test en sont écartées : les variables posées par l'image elle-même
    (`NODE_ENV`, `FRIRSS_BACKEND_HOST=127.0.0.1` de l'entrypoint, qui n'est
    pas un réglage de l'administrateur) et les secrets (aucun aujourd'hui ;
    un nom de secret lu par le serveur doit y être rangé, jamais dans la
    liste blanche). **Le mot de passe d'une adresse est masqué**
    (`maskUrlPasswords` : `redis://:mdp@hôte` devient `redis://:***@hôte`),
    y compris en paramètre (`?password=`) ou sans schéma (`:mdp@hôte`), que
    Redis accepte aussi ; une valeur de plus de 4 096 caractères est masquée
    en entier, et à l'aperçu tout ce qui suit les 65 536 premiers caractères
    (1.12.0 : une sauvegarde piégée de mille clés figeait le serveur 8 s),
    dans le fichier comme dans l'aperçu, ancienne sauvegarde comprise. Le
    masque va jusqu'au **dernier** « @ » de chaque adresse : un mot de passe
    non encodé qui contient « @ », une espace ou « / » (ioredis accepte
    `redis://:p@ss@hôte`) est masqué en entier, et un jeton seul avant « @ »
    (sans « : ») aussi. Un faux schéma dans le mot de passe
    (`redis://:ab://cd@hôte`) n'ouvre pas d'adresse nouvelle, et une adresse
    collée à un mot (`foo_http://…`) est masquée elle aussi. Pour mémoire seulement : rien n'est appliqué, donc un
    « @ » de chemin masquerait trop, jamais trop peu.
  - Le remplacement tient dans **une seule transaction** : un échec en cours de
    route laisse l'instance intacte.
  - Les tables IA sont **optionnelles** à la restauration (`OPTIONAL_TABLES`) :
    une sauvegarde d'avant les résumés par IA se restaure, et l'instance en
    sort **sans fournisseur** — ceux en place sont effacés, leurs clés admin
    étant chiffrées sous la clé d'instance que la restauration remplace.
    Présente mais pas un tableau : rejetée comme toute charge mal formée.
  - Une phrase de passe erronée (`bad_passphrase`) ne doit **jamais** répondre
    401 : l'intercepteur axios lit tout 401 comme une session expirée et
    déconnecte, ce qui éjecterait l'administrateur avant qu'il ne voie
    l'erreur. Le serveur répond **422** — l'utilisateur est authentifié, c'est
    la phrase de passe *du fichier* qui est fausse — et le client distingue les
    motifs par le `code` de la réponse, pas par le statut HTTP. La
    correspondance code → statut est extraite dans `backupErrorStatus()`
    (`server/routes/backup.ts`), testée seule pour qu'une régression vers 401
    ne repasse plus inaperçue.
  - `openBackup()` **borne** les paramètres scrypt (`N` puissance de deux entre
    2¹² et 2¹⁷, `r` entre 1 et 16, `p` entre 1 et 4) avant tout appel à
    `scryptSync`. `maxmem` ne suffit pas : la mémoire de scrypt vaut
    `128 × r × N` (indépendante de `p`), le travail vaut `N × p × r` — une
    enveloppe forgée peut donc déplacer tout le coût vers `p` sans jamais
    dépasser `maxmem`. Comme `scryptSync` est **synchrone**, un tel fichier
    bloquerait la boucle d'événements et donc tout le processus Express
    (`/api/health`, `/api/proxy` de tous les utilisateurs) le temps du calcul —
    y compris via `/api/setup/restore/preview`, accessible sans authentification
    sur une instance vierge.
  - Une sauvegarde produite par un FriRSS **plus récent** peut porter une
    colonne qu'`ALTER TABLE ADD COLUMN` a ajoutée après coup : le garde de
    version de l'enveloppe ne le détecte pas, puisque le *format* n'a pas
    changé. `insertRows()` (`server/backup.ts`) compare les colonnes de chaque
    ligne au schéma réel (`PRAGMA table_info`) et lève `schema_mismatch` en
    **nommant** la colonne fautive plutôt que de la filtrer en silence — un
    filtre silencieux avaliserait la perte d'une future colonne sensible.
  - `assertPayload()` exige que `settings` contienne `encryption_key` **et**
    `jwt_secret` : une charge utile amputée de l'un des deux « réussirait » à
    s'appliquer tout en rendant l'instance irrécupérable (plus personne ne se
    connecte, jetons illisibles au redémarrage suivant).
  - Toute erreur non typée dans `fail()` est journalisée côté serveur
    (`console.error`, jamais le corps de la requête ni la phrase de passe)
    avant de répondre 500 générique au client — sans quoi un échec de
    restauration, précisément le moment où le diagnostic compte, ne laissait
    aucune trace.
  - Avec `REDIS_URL` défini, le cache est indexé par identifiants numériques
    d'utilisateur et de serveur ; `applyBackup` réinstalle un jeu
    d'utilisateurs différent sur ces mêmes identifiants. `cachePurgeAll()` (`server/cache.ts`) purge
    tout l'espace de clés `frirss:c:*` après le commit, **juste à côté de**
    `resetKeyCache()` — même piège (état vivant hors de la transaction) sous
    deux formes. No-op si le cache est désactivé.
  - `RestoreFlow.tsx` vide `passphrase` et `envelope` dès l'entrée en phase
    `done`, et vide l'aperçu (`summary`) dès que la phrase de passe change
    après un aperçu réussi — même raisonnement que pour le choix d'un nouveau
    fichier : un aperçu périmé ne doit pas rester derrière un bouton de
    remplacement cliquable.
- **`scripts/backup-db.js` reste** : instantané brut, sans phrase de passe, pour
  l'opérateur qui a un accès shell. Les deux ne se remplacent pas.

---

## Palette de commandes

Entrée unique sur **⌘K / Ctrl+K** : aller à un flux, une catégorie, une
étiquette, une vue fixe, ou lancer une action (recherche, aide-mémoire des
raccourcis, dispositions, sections de préférences, et — quand un article est
ouvert et que l'IA est utilisable — « Résumer l'article (IA) » et « Traduire
l'article (IA) »).

- **Où** : `src/lib/commandPalette.ts` (recherche et classement, testés),
  `src/components/CommandPalette.tsx`
- **Pourquoi** : l'application avait de quoi la nourrir depuis longtemps — dix
  raccourcis, une recherche à périmètre, flux, catégories, étiquettes, sections
  de préférences — il manquait l'entrée unique. Avec soixante-et-onze flux,
  atteindre le bon demandait de dérouler la barre latérale et de lire.
- **Résumer / Traduire l'article (IA)** (`action:aiSummarize`,
  `action:aiTranslate`) : entrées conditionnelles, absentes sans article
  ouvert ou tant que l'IA est éteinte ou inutilisable (`aiUsable`). Elles
  diffusent `frirss:ai-summarize` / `frirss:ai-translate`, que `ReadingPane`
  écoute ; leurs libellés sont ceux des raccourcis
  (`preferences.shortcuts.summarize` / `.translate`). « Traduire » n'est
  proposé que si l'action ferait quelque chose — du texte à traduire, aucune
  traduction déjà affichée, rien en cours, en ligne : à l'ouverture, la
  palette diffuse la sonde **synchrone** `frirss:ai-translate-probe`
  (`src/lib/aiTranslateProbe.ts`), à laquelle `ReadingPane` répond dans le
  même effet, et sous les mêmes gardes, que son écoute de
  `frirss:ai-translate` ; personne ne répond → pas d'entrée. **« Résumer »
  suit la même règle** depuis le 2026-10-23 (`frirss:ai-summarize-probe`,
  `summarizeWouldAct`) : pas d'entrée quand un résumé est déjà là ou en cours
  pour l'article (`aiInFlight`), hors ligne ou IA inutilisable — elle fermait
  la palette sans rien faire. Aucun état de plus dans un store. ⚠️ Entre
  l'affichage du résumé et le retrait de l'écouteur (au passage des effets),
  la sonde répondait encore « oui » : elle vérifie `aiResultFor` comme
  l'écouteur de `frirss:ai-summarize` (échec intermittent en CI, 1.8.0). La
  sonde de « Traduire » avait la même fenêtre : elle relit `translationShown`
  (1.9.0).
  Tests : `CommandPalette.test.tsx`, `ReadingPane.ai.test.tsx` (« answers
  the palette probe », « a probe listener not yet removed »).
- **Commandes offertes par les barres** (`src/lib/toolbarCommands.ts`,
  1.9.0) : la barre de la liste et celle du volet de lecture proposent leurs
  actions à la palette, pour que tout bouton masquable (voir « Barres
  personnalisables sur desktop ») y reste atteignable. Même principe que la
  sonde de l'IA, généralisé : à l'ouverture, la palette diffuse la sonde
  synchrone `frirss:toolbar-probe` ; chaque barre montée y ajoute ses offres
  `{ command, item, label }` (libellé déjà traduit, celui du bouton) ; choisir
  une entrée (`toolbar:<command>`) ferme la palette **puis** diffuse
  `frirss:toolbar-command`, que la barre exécute avec le gestionnaire de son
  bouton — la confirmation de « Tout lu » comprise. « Tout lu » se cherche
  aussi sous le nom de son raccourci, « Tout marquer comme lu » (1.12.0 :
  `keywords` de `Command`, d'autres noms non affichés que `rankCommands` lit
  comme le libellé ; table `TOOLBAR_KEYWORDS` de la palette) : « tout
  marquer » ne trouvait rien. Les offres ne dépendent
  **pas** de la visibilité du bouton. ⚠️ `useToolbarCommands` n'exécute
  qu'une commande que la barre offre **au moment de l'événement** : une
  palette ouverte sur un état périmé ne déclenche rien. Les étiquettes de
  l'article ouvert s'y posent ou s'y retirent une par une
  (`palette.labelAdd` / `palette.labelRemove`, même liste que `LabelMenu`) ;
  un nom tapé qui n'est ni une étiquette ni une catégorie, même vide
  (`labelNames.ts`), propose « Créer l'étiquette … »
  (`palette.labelCreate`, offre `newLabel`, le nom passe en argument de
  `runToolbarCommand`) — sans lui, masquer « Étiquettes » rendait toute
  étiquette nouvelle impossible, greader n'en créant qu'en la posant.
  ⚠️ **Seule entrée, elle n'est pas sous le curseur** (1.9.0, `noMatch`) :
  « Aucun résultat » s'affiche au-dessus d'elle, Entrée ne fait rien tant
  qu'on ne l'a pas choisie (↓, ↑ ou la souris) — une faute de frappe +
  Entrée posait sinon une étiquette sur l'article ouvert. Avec d'autres
  résultats, elle vient en dernier et le premier résultat reste choisi. Les
  libellés disent l'effet selon l'état : « Afficher seulement les non-lus » /
  « Afficher aussi les articles lus » (`palette.filter*`), « Afficher un
  tirage aléatoire » / « Quitter le tirage aléatoire » (`palette.random*`,
  1.9.0), « Ajouter aux
  favoris » / « Retirer des favoris », « Ajouter à À lire plus tard » — et
  non « Non lus » ou « Favoris », noms des vues, qu'un filtre masqué ne
  montrerait nulle part ailleurs. La densité n'est proposée que pour les deux
  modes inactifs (choisir l'actif ne ferait rien), et jamais en grille ; de
  même l'ordre et le tri (« Ordre des articles : Anciens d'abord »).
  Commande statique ajoutée :
  `action:toggleSidebar` (le ☰ vit dans la barre de la liste, masquable ; la
  barre masquée et la barre latérale fermée, un ☰ de secours le remplace).
  Tests : `toolbarCommands.test.tsx`, `CommandPalette.test.tsx`.
- **Clavier et structure** (1.9.0) : combobox à `aria-activedescendant`, le
  focus reste dans le champ ; les options sont hors de la tabulation
  (`tabIndex={-1}`) et les touches (↑ ↓ Entrée Échap) sont écoutées sur toute
  la boîte, pas sur le seul champ — une option atteinte par Tab ou par un
  clic les rendait inertes. Le piège de focus ignore ces options : Tab et
  Maj+Tab laissent le focus dans le champ. **Les ids des options sont
  assainis** (`paletteOptionId`, `src/lib/commandPalette.ts`) : un id de
  commande porte blancs et barres (`label:user/-/label/Mon étiquette`) ;
  chaque caractère hors `[A-Za-z0-9:.-]` devient `_<hex>_`, `_` compris, ce qui
  garde deux commandes distinctes sur deux ids distincts.
  La liste (`role="listbox"`, nommée) ne contient que
  des groupes nommés (`role="group"`, `palette.group.*`), les groupes que leurs
  options, l'intitulé visible du groupe étant `aria-hidden` : un `<li>`
  s'intercalait entre la liste et ses options (axe, critique). Le curseur suit
  la souris au `mousemove`, pas au `mouseenter` : une liste redessinée sous un
  pointeur immobile ne le déplace pas.
- **Rien de nouveau n'est stocké** : la palette assemble ce que les stores
  contiennent déjà. Son état d'ouverture n'est ni persisté ni synchronisé.
- **Accents repliés** : « securite » atteint « Sécurité ». Sans cela, la moitié
  des libellés français seraient inatteignables au clavier.
- **Tri stable** : à score égal l'ordre d'origine est conservé, sinon la liste
  sauterait sous le doigt à chaque frappe. Un début de libellé l'emporte sur un
  début de mot, qui l'emporte sur une occurrence au milieu.
- **⌘K est traité AVANT le filtre des champs de saisie** de `useKeyboardNav` :
  la convention veut qu'il fonctionne même le curseur dans la recherche.
- **Les catégories sont dédupliquées depuis les abonnements** : le store ne les
  liste pas à part, ce sont les flux qui les portent.
- **Changement de serveur** (1.4.5) : le geste vit dans
  `src/lib/switchServer.ts`, extrait de `ServerSwitcher` où il était seul, et
  la garde est la fonction pure `canSwitchTo()` (`serverList.ts`, testée) —
  elle refuse le serveur déjà actif et l'entrée **synthétique**, et compare les
  identifiants en TEXTE parce qu'ils arrivent tantôt en nombre, tantôt en
  chaîne. Un serveur sans nom est désigné par son hôte.
  - **Piège, déjà connu ailleurs et reproduit ici** : `ServerSwitcher` ne se
    monte que si la barre du haut est visible, et la masquer est un réglage —
    la liste des serveurs n'était donc rangée dans le store que dans ce cas.
    `App.tsx` la range désormais lui-même, dans l'effet qui interrogeait déjà
    `getServers()`. Sans cela, la palette n'aurait proposé aucun serveur
    précisément à ceux qui en ont le plus besoin.
  - Le serveur actif n'est pas listé : une entrée « basculer » qui désigne
    l'endroit où l'on est déjà n'est pas une commande.

---

## Messages transitoires (toasts)

Pile de messages en bas de l'écran, `role="status"` / `aria-live="polite"`.
Trois au maximum ; au-delà, les plus anciens sortent.

- **Où** : `src/stores/uiStore.ts` (`toasts`, `pushToast`, `dismissToast`,
  `MAX_TOASTS`), `src/components/Toaster.tsx`, styles `.toaster` / `.toast`
- **Pourquoi** : l'application n'avait **aucun** retour transitoire — deux
  bandeaux fixes (hors ligne, relève) et rien d'autre. Une action réussie ne se
  disait jamais.
- **Ni persistés ni synchronisés** : un message transitoire n'est pas une
  préférence, et le rejouer sur un autre appareil n'aurait aucun sens. Un test
  vérifie que `toasts` n'entre pas dans `UI_SYNC_KEYS`.
- **Identifiant croissant, pas le texte** : deux messages identiques doivent
  pouvoir coexister.
- **Durées** : 3,8 s sans action, 6,5 s avec — il faut le temps de lire, de
  décider, puis d'atteindre le bouton.
- **Un toast d'erreur n'est pas décoratif.** `toast.markFailed` et
  `toast.markQueued` sont, depuis le retrait optimiste de la ligne, le SEUL
  signal qu'une écriture n'est pas passée : les retirer rendrait l'échec
  invisible jusqu'au rechargement (voir « Liste d'articles »).
- **Trois messages d'un lien d'article** : `toast.articleNotFound`,
  `toast.articleOpenFailed` et `toast.serverOpened` (voir « Adresse d'un
  article »). Les deux premiers sont des erreurs ; le troisième informe de la
  bascule de serveur.

### Comment « tout marquer comme lu » s'annule

Longtemps, cette section disait l'inverse : « pas réalisable honnêtement ». Le
raisonnement tenait — l'API marque le flux **entier** et ne dit jamais quels
articles étaient concernés, donc restaurer les articles présents **en mémoire**
rendrait une partie de la vue non lue en laissant le reste lu — mais il partait
du mauvais moment. **Ce qui manquait après l'appel se relève avant lui** :
`stream/items/ids` avec `xt=…/state/com.google/read` rend les identifiants des
articles non lus, en une requête plafonnée.

D'où, depuis la 1.5.0 : relevé avant (paginé jusqu'à `UNDO_CAP`),
`mark-all-as-read`, puis un bandeau « Annuler » qui remet exactement ces
articles — ni plus (les déjà-lus ne redeviennent pas non lus), ni moins. Au-delà
de la borne, le relevé serait tronqué : on ne propose alors rien, et la boîte de
confirmation l'annonce d'avance plutôt que de laisser croire à un filet qui
n'existe pas.

---

## Internationalisation

**10 locales** : `fr` (repli), `en`, `de`, `es`, `it`, `nl`, `pl`, `pt`, `uk`,
`zh`. i18next v26 : pluriels `_one`/`_other`, plus `_few`/`_many` pour
`pl` et `uk`. ⚠️ En ukrainien, `_one` couvre aussi 21, 31, 41… (CLDR) : une
chaîne `_one` porte `{{count}}`, jamais « 1 » en dur ; et `_few` (2-4, 22-24…)
prend le nominatif pluriel dans les deux langues (« 2 дії », « 4 akcje »),
pas le génitif pluriel de `_many` (`src/i18nPlurals.test.ts`, 1.9.0).

**La page d'erreur de l'application est traduite** (`src/components/ErrorBoundary.tsx`,
1.8.0, `ErrorBoundary.test.tsx`) : texte lu par l'instance i18next (`say`),
pas par un hook — la frontière est une classe, et elle doit tenir si l'erreur
vient d'en dessous ; une traduction qui échoue rend le français. Hauteur sur
`--app-height` (voir `useAndroidViewportHeight`). Elle était en français pour
toutes les langues.

**Règles de vocabulaire** (fixées en 1.8.0, passe fa728ed) — un mot par
notion et par langue, aligné sur le terme majoritaire ; toute nouvelle chaîne
les suit :
- anglais **américain** (« Summarize », « Colors », « Uncategorized »),
  « **Tags** » pour les étiquettes, « **Favorite** » pour l'étoile, « log in »,
  « server bar » ;
- espagnol, italien, portugais, ukrainien : **un seul mot pour « flux »** ;
- chemins d'écran avec **`›`** (« FreshRSS › Settings › Profile ») ;
- ne pas confondre **affichage** (densité, vue) et **disposition** (colonnes,
  grille) ; en anglais, espagnol, néerlandais, polonais et chinois, la densité
  (`articleList.displayMode`, palette et feuille d'options du téléphone)
  portait le nom de la disposition ou de la section « Mise en page » — « Layout »
  à côté de « Layout » — jusqu'en 1.9.0, et l'ukrainien l'appelait encore
  « Макет », le mot de « Макет цієї стрічки » (`feedLayoutThisFeed`). Elle
  porte désormais **exactement** le mot de `preferences.toolbars.items.density`
  dans les dix langues (« Densité », « Densità », « Densidade », « Щільність » :
  le français, l'italien et le portugais disaient encore « Affichage » dans la
  palette), et `src/lib/densityName.test.ts` refuse la collision avec la
  disposition, la section « Mise en page » et la disposition par flux ;
- **typographie française** (2d9338d) : apostrophe `’`, espace fine insécable
  (U+202F) avant `? ! ;`, insécable (U+00A0) avant `:` et dans « », « hors
  ligne » sans trait d'union. Une règle typographique ne s'applique qu'au
  français : une ponctuation partagée passe par `app.labelValue` /
  `app.labelColon`, propres à chaque langue.

Le chinois simplifié est arrivé par contribution externe (PR #12, zhhbinn,
2026-09-07). Sa terminologie suit l'interface chinoise de FreshRSS.
⚠️ **Piège de vocabulaire relevé à cette occasion** : la section « Mise en
page » s'appelle 界面布局 (« disposition de l'interface ») et **non** 布局 seul,
qui nomme déjà quatre réglages de disposition (`sidebar.layoutDesktop`,
`layoutMobile`, `feedLayoutThisFeed`, `layoutOverridden`). Jusqu'à la 1.11.4
elle s'appelait 操作图标 (« icônes d'action »), le nom de sa sous-partie
(`preferences.navShort.actionIcons`), alors qu'elle contient aussi les barres
et la colonne de lecture. La densité
(`articleList.displayMode`) le portait aussi, à tort : elle s'appelle 显示密度
depuis 1.9.0. Vérifier
qu'un terme n'est pas déjà pris avant de le réutiliser.

- **Où** : `src/locales/*.json`, `src/i18n.ts`
- **Règle** : toute chaîne visible va dans **les dix** fichiers. Vérifier la
  parité avec la commande du `CLAUDE.md` avant de livrer.
- **Un message qui envoie dans les Préférences cite les noms exacts de
  l'interface** (`preferences.sections`, puis la sous-partie) : trois messages
  citaient « Général », section disparue, ou « Serveurs », qui est un
  sous-titre de Flux. `src/lib/preferencesPaths.test.ts` compare le premier
  niveau cité aux sections, dans les dix langues ; il refuse aussi le
  tutoiement en allemand, qui vouvoie partout.
- **`zh` n'a que `other` en CLDR**, mais `i18nCoverage.test.ts` exige la paire
  `_one`/`_other` pour toute locale hors `pl`/`uk` : tous les `_one` chinois
  sont du poids mort **assumé**, pas un oubli à corriger.
- **`<html lang>` suit la langue** : posé par `src/i18n.ts` à l'initialisation
  puis à chaque `languageChanged`. `index.html` fige `lang="fr"` — fichier
  statique servi par nginx, rien de mieux n'est possible avant l'exécution du
  bundle — et rien ne le corrigeait ensuite : le document annonçait du français
  à un lecteur polonais dès le premier écran. Les lecteurs d'écran choisissent
  voix et prononciation sur cet attribut. Pas de `dir` : les dix langues
  d'interface vont de gauche à droite, le chinois simplifié compris ; le sens d'écriture ne concerne que le
  **contenu** des articles, porté bloc par bloc et par le corps
  (*Sens d'écriture du corps*), et le texte
  du panneau « Résumé IA », dont la langue est connue : `lang` et `dir`
  explicites sur chaque paragraphe (voir « Corps » du panneau).
- ⚠️ **Ce que la parité NE voit pas.** Le script du `CLAUDE.md` compare les
  clés du français aux neuf autres : il ne peut rien dire d'une chaîne qui
  n'est jamais passée par i18next. Trois lui avaient échappé, trouvées le
  2026-09-04 en balayant les attributs visibles (`title`, `aria-label`,
  `placeholder`, `alt`) et le texte JSX littéral : deux exemples rédigés en
  français servis aux neuf langues (`nom@exemple.com` sur l'inscription,
  `https://exemple.com/logo.png` dans l'identité) et un `aria-label="Loading"`
  en anglais sur la barre de progression — laquelle n'a aucun texte, donc
  c'était le SEUL mot qu'un lecteur d'écran annonçait. Refaire ce balayage
  quand on doute, la parité ne le remplace pas.
- ⚠️ **`example.com` et pas `exemple.com`** dans les exemples : le premier est
  réservé par l'IANA, le second est un domaine réel et achetable.
- **Les dates suivent aussi la langue** : `dateLocale()` (`src/utils/dates.ts`)
  rend l'étiquette i18next telle quelle — c'est une balise BCP 47 valide, donc
  `toLocaleDateString` la résout sans table à tenir à jour.
  ⚠️ **Piège corrigé** : trois endroits testaient `lng === 'fr' ? 'fr-FR' :
  'en-US'`, liste arrêtée aux deux premières langues du projet — **sept locales
  sur neuf** affichaient donc des dates à l'américaine. Le troisième, le
  fantôme de balayage du volet de lecture, était même figé sur `fr-FR` : hors
  interface française, la date changeait à l'instant où le fantôme cédait la
  place au rendu. `formatArticleDate()` sert désormais les deux, pour qu'ils ne
  puissent plus diverger.

---

## Versions et livraison

`dev` porte la version **en préparation** ; les builds `dev` affichent
`vX.Y.Zb<N>` où **N compte les pushes** depuis le dernier tag. Prod affiche
`vX.Y.Z` sans suffixe.

- **Où** : `src/lib/version.ts`, `.github/workflows/publish.yml`
- **Spec** : `docs/superpowers/specs/2026-08-14-dev-version-label-design.md`
- **`FRIRSS_DEV_VERSION`** : l'étiquette est injectée **à la construction**, pas
  à l'exécution — `publish.yml` la passe en argument de build, le `Dockerfile`
  en fait une variable d'environnement de l'étape builder, et `vite.config.js`
  la fige dans le bundle via `define`. Vide sur les images de production.
- **Branches de travail** : un lancement manuel du workflow sur une autre
  branche publie `:sha-…` et `:<branche>` (nom assaini en `[A-Za-z0-9._-]`),
  en amd64 seulement.

---

## Routes serveur

| Méthode | Route | Rôle |
|---------|-------|------|
| GET | `/api/health` | Santé : version, base, uptime (HEALTHCHECK du Dockerfile ; `server/index.ts`, hors `server/routes/`) |
| POST | `/api/auth/register` | Créer un compte |
| POST | `/api/auth/login` | Ouvrir une session |
| POST | `/api/auth/logout` | Fermer la session |
| GET | `/api/auth/me` | Utilisateur courant |
| POST | `/api/auth/change-password` | Changer son mot de passe (Préférences › Compte ; limite par compte) |
| GET | `/api/auth/status` | Inscriptions ouvertes, existence d'un compte |
| GET | `/api/auth/oidc/config` | Configuration SSO exposée au client |
| GET | `/api/auth/oidc/login` | Démarrer le flux OIDC |
| GET | `/api/auth/oidc/callback` | Retour du fournisseur OIDC (connexion, ou rattachement si l'état porte `link`) |
| POST | `/api/auth/oidc/link` | Rattacher le compte local connecté à une identité SSO (mot de passe actuel ; rend l'URL du fournisseur) |
| POST | `/api/auth/oidc/link/complete` | Valider le ticket du retour SSO, depuis une session du compte qui a lancé la liaison |
| POST | `/api/auth/oidc/return` | Ce jeton de retour SSO a-t-il été remis à ce navigateur ? (cookie du retour ; 403 `foreign_return` sinon) |
| DELETE | `/api/auth/oidc/link` | Délier son compte local de son identité SSO |
| GET | `/api/servers` | Lister ses connexions FreshRSS |
| POST | `/api/servers` | Ajouter une connexion |
| PUT | `/api/servers/:id` | Modifier une connexion |
| DELETE | `/api/servers/:id` | Supprimer une connexion |
| PUT | `/api/servers/:id/default` | Définir le serveur par défaut |
| POST | `/api/servers/:id/actualize` | Déclencher une relève réelle |
| GET | `/api/servers/:id/actualize` | État de la relève en cours |
| GET | `/api/preferences` | Lire les préférences synchronisées |
| PUT | `/api/preferences` | Écrire les clés envoyées (le client n'envoie que celles modifiées ; fusion côté serveur) |
| GET | `/api/admin/users` | Lister les comptes |
| POST | `/api/admin/users` | Créer un compte |
| PUT | `/api/admin/users/:id` | Modifier un compte |
| PUT | `/api/admin/users/:id/password` | Réinitialiser un mot de passe |
| DELETE | `/api/admin/users/:id/sso` | Délier l'identité SSO d'un compte local |
| DELETE | `/api/admin/users/:id` | Supprimer un compte |
| GET | `/api/admin/settings` | Lire les réglages du serveur |
| PUT | `/api/admin/settings` | Écrire les réglages du serveur |
| GET | `/api/ai/config` | Ce que le client sait de l'IA (fournisseurs sans clés, plafond, usage) |
| POST | `/api/ai/summary` | Résumer un article |
| POST | `/api/ai/translate` | Traduire un lot de segments (résumé ou article ; 1 à 1 000 segments non vides, ≤ 200 000 octets) ; `cacheOnly` = relire le cache sans appel (404 `not_cached`) |
| PUT | `/api/ai/keys/:providerId` | Clé personnelle (enregistrer ou effacer) |
| GET | `/api/instapaper` | État de la connexion Instapaper (jamais le jeton) |
| PUT | `/api/instapaper` | Brancher un jeton Instapaper, vérifié avant d'être gardé |
| DELETE | `/api/instapaper` | Oublier le jeton Instapaper |
| POST | `/api/instapaper/save` | Enregistrer un article sur Instapaper (`url`, `title`) |
| GET | `/api/admin/ai/providers` | Lister fournisseurs et réglages IA |
| POST | `/api/admin/ai/providers` | Créer un fournisseur |
| PUT | `/api/admin/ai/providers/order` | Réordonner les fournisseurs |
| PUT | `/api/admin/ai/providers/:id` | Modifier un fournisseur |
| DELETE | `/api/admin/ai/providers/:id` | Supprimer un fournisseur |
| POST | `/api/admin/ai/providers/:id/test` | Appel d'essai |
| POST | `/api/admin/ai/models` | Modèles disponibles pour un fournisseur saisi |
| PUT | `/api/admin/ai/settings` | Interrupteur, politique des clés, plafond, défaut |
| GET | `/api/admin/ai/summary-profiles` | Consignes de résumé, attributions, texte de départ, bornes |
| POST | `/api/admin/ai/summary-profiles` | Créer une consigne de résumé |
| PUT | `/api/admin/ai/summary-profiles/assignments` | Attribuer une consigne à un compte (`null` : consigne d'origine) |
| PUT | `/api/admin/ai/summary-profiles/:id` | Renommer une consigne ou modifier son texte |
| DELETE | `/api/admin/ai/summary-profiles/:id` | Supprimer une consigne et ses attributions |
| POST | `/api/admin/backup` | Produire la sauvegarde chiffrée |
| POST | `/api/admin/restore/preview` | Déchiffrer et résumer, sans écrire |
| POST | `/api/admin/restore` | Remplacer l'instance |
| POST | `/api/setup/restore/preview` | Idem, instance vierge uniquement |
| POST | `/api/setup/restore` | Idem, instance vierge uniquement |
| ALL | `/api/proxy` | Passage vers FreshRSS ; extraction d'articles en repli |
| GET | `/api/favicon` | Icône d'un flux (`s` = serveur, `u` = adresse), gardée par le serveur pour tous les appareils (`server/routes/favicons.ts`) |
| GET | `/api/extract` | Article extrait côté serveur, depuis le cache partagé ou fraîchement |

**Les erreurs de `/api` sont du JSON, jamais la page HTML d'Express.** Une route
inconnue sous `/api` répond `404 {"error":"not_found"}` (au lieu de « Cannot GET
… »), un corps JSON mal formé `400 {"error":"invalid_json"}` et un corps
au-delà de 5 Mo `413 {"error":"payload_too_large"}` (au lieu de « Bad Request »),
avec `code: 'too_large'` sur les chemins de restauration (au-delà de 64 Mio),
et un corps compressé `415 {"error":"unsupported_encoding"}`. Une adresse mal
encodée (`/api/servers/%zz`) répond `400 {"error":"invalid_url"}` (1.12.1).
Le 404 est posé après tous les routeurs `/api` et avant le repli SPA, qui ne
touche toujours pas aux chemins `/api` ; le gestionnaire d'erreurs, en toute fin
de `server/index.ts`, ne traite que cette adresse et les erreurs des lecteurs de
corps, et laisse passer les autres. Tests : « api error responses » dans
`server/test/api.test.ts`.

---

## Variables d'environnement

Les valeurs par défaut et les explications détaillées sont dans le `README.md`.

**Réglages de déploiement** — `NODE_ENV` (`production` active le service des
fichiers statiques et `trust proxy`) · `FRIRSS_PORT` (port d'écoute de nginx
dans le conteneur, 80) · `PORT` (port d'Express en développement ; l'image le
fixe à 3001, nginx y envoie l'API) ·
`PUID` · `PGID` · `FRIRSS_DATA_DIR` · `FRIRSS_BASE_URL` · `CORS_ORIGIN`

**Proxy sortant** — `PROXY_REWRITES` · `PROXY_INTERNAL_HOSTS` ·
`FRIRSS_PROXY_RATE_LIMIT`

**Cache et relève** — `REDIS_URL` · `CACHE_ARTICLES_PER_FEED` · `CACHE_TTL` ·
`CACHE_SYNC_INTERVAL` · `CACHE_SYNC_ACTIVE_DAYS` · `CACHE_SYNC_PARALLEL_USERS` ·
`FRIRSS_REFRESH_MAX_FEEDS`

> `FRIRSS_DEV_VERSION` n'est pas un réglage d'exécution : elle est lue **à la
> construction** par Vite (voir « Versions et livraison »).

> **Garde-fou** : `src/lib/featuresDoc.test.ts` relève les variables
> effectivement lues par le code — `env.X` et `env['X']`, fichiers de test
> exclus — et échoue si l'une manque ici. Jusqu'au 2026-08-29 il lisait le
> tableau du `README.md` : il ne pouvait donc attraper qu'un oubli entre deux
> documents, jamais une variable neuve absente des deux. C'est ainsi que
> `FRIRSS_PROXY_RATE_LIMIT` a traversé son propre ajout sans le faire rougir.

---

## Familles de traductions

Chaque famille correspond à une zone de l'interface :

`app` · `sidebar` · `addFeed` · `articleList` · `articleRow` · `swipe` ·
`emptyState` · `readingPane` · `preferences` · `login` · `admin` · `servers` ·
`dates` · `time` · `viewMode` · `connection` · `update` ·
`refresh` · `saved` · `backup` · `toast` · `palette` · `ai` · `dialog` ·
`instapaper`

---

## Comment mettre ce fichier à jour

1. Modifier ce document **dans le même commit** que le changement.
2. Ajouter la fonctionnalité dans sa famille : ce qu'elle fait, où elle vit, ses
   réglages, ses pièges.
3. Compléter le tableau des routes et la liste des variables si nécessaire —
   sinon `src/lib/featuresDoc.test.ts` échoue.
4. Consigner tout piège qui a coûté du temps. C'est la partie la plus utile du
   fichier, et celle qu'aucun outil ne peut reconstituer.
