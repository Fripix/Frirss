# Une adresse par article (issue #45)

## Intention

Un lecteur se fabrique, hors de FriRSS, un résumé quotidien de ses articles : son
outil lit FreshRSS directement et connaît le numéro de chaque article. Il veut que
les liens de ce résumé ouvrent l'article **dans FriRSS**, où il le lit, le met en
favori, l'étiquette, le résume. Aujourd'hui l'adresse du navigateur ne change
jamais : aucun lien, aucun marque-page ne peut viser un article.

Ce n'est pas un partage : seul un utilisateur connecté ouvre un article de son
propre serveur.

## Décidé par le propriétaire (16 décembre 2026)

- Suivre la liste de l'issue autant que possible :
  1. une adresse stable par article, `/?article=<numéro>` ;
  2. ouvrir un article met l'adresse à jour, sans recharger ;
  3. ouvrir FriRSS avec cette adresse ouvre cet article, même lu ou absent de la
     liste affichée ;
  4. numéro invalide ou introuvable : la liste normale et un petit message ;
  5. les deux formes de numéro sont acceptées (voir plus bas).
- **Précédent / Suivant ne changent pas** (point « where practical » de l'issue,
  écarté) : l'adresse change sans ajouter d'étape à l'historique, sur tous les
  appareils. Le geste retour d'Android (`lib/historyLayers.ts`) reste intact.
- Ouvrir un article par un lien le marque lu, comme un clic dans la liste.
- **Le lien nomme le serveur, et FriRSS y bascule** (16 décembre, après
  comparaison avec « le lien ne nomme pas le serveur » et « il le nomme sans
  basculer ») : un message bref dit le basculement, et le serveur reste actif
  ensuite, comme avec la barre des serveurs.

## Approches

1. **Remplacer l'adresse, jamais en ajouter** (retenue) : `history.replaceState`
   à chaque changement d'article ouvert. Une seule règle partout ; l'historique
   garde le même nombre d'entrées qu'aujourd'hui, et le geste retour d'Android
   n'y voit aucune différence.
2. Ajouter une étape par article sur ordinateur seulement (`pushState` hors
   Android) : Précédent reviendrait à l'article d'avant. Deux comportements à
   tenir, des centaines d'entrées après une lecture au clavier. Écartée par le
   propriétaire : plus de risque, pour un point que l'issue dit facultatif.
3. Une étape par article partout, intégrée aux couches d'Android : touche le
   mécanisme le plus fragile de l'application. Écartée.

## Le lien

- Forme écrite par FriRSS, une seule :
  `/?server=<id>&article=<décimal>` quand le compte a plusieurs serveurs,
  `/?article=<décimal>` quand il n'en a qu'un, `/` sans article ouvert.
  `<décimal>` est le numéro d'entrée FreshRSS (celui que montre FreshRSS,
  `e:<numéro>` dans sa recherche) ; `<id>` est l'id FriRSS du serveur (celui de
  `activeServerId`, propre au compte).
- Le numéro d'entrée est l'instant où FreshRSS a enregistré l'article, en
  microsecondes : stable, unique sur un serveur, différent d'un serveur à
  l'autre, et perdu quand FreshRSS purge l'article (lien → « introuvable »).
- Exemples (deux serveurs, « Maison » n° 1 et « Travail » n° 2) :
  - `/?server=2&article=1765872000123456` : bascule sur Travail, ouvre l'article ;
  - `/?server=1&article=1765872000123456` sur Maison : ouvre l'article ;
  - `/?article=1765872000123456` : serveur actif ;
  - `/?server=2&article=tag%3Agoogle.com%2C2005%3Areader%2Fitem%2F0006460d1d494240` :
    le même article, forme longue ;
  - `/?server=7&article=…` (pas de serveur n° 7) : liste normale, « Article
    introuvable ».
- Formes lues :
  - décimal : `?article=1734351234567890` ;
  - forme longue de l'API Google Reader :
    `?article=tag:google.com,2005:reader/item/000629a3b2c4d5e6` (encodée ou non).
  - **Pas d'hexadécimal nu** : 16 caractères hexadécimaux tous chiffres se
    confondent avec un décimal (voir `lib/entryId.ts`). Rejeté comme invalide.
- Un lien sans `server` vise le serveur actif. Un lien dont le `server` n'est pas
  un des serveurs du compte (liste de `getServers`) : liste normale et message
  « Article introuvable ».
- Sécurité : FriRSS ne bascule que vers un serveur de la liste du compte, et le
  relais revérifie l'appartenance à chaque requête
  (`server/routes/proxy.ts`, `WHERE id = ? AND user_id = ?`). Un lien piégé peut
  au pire faire basculer entre ses propres serveurs et marquer un article lu.
- Le numéro voyage en clair dans la requête : il apparaîtra dans le journal
  d'accès au rechargement. Ce n'est qu'un numéro d'entrée, sans valeur hors du
  compte ; le fragment (`#`) a été écarté parce qu'il est déjà lu par le retour
  de connexion externe (`readOidcFragment`) et que la requête est la forme que
  l'issue propose en premier.

## Comportement

### Ouvrir FriRSS avec un lien

1. Au démarrage, le lien est lu une fois et mis de côté (en mémoire et en
   `sessionStorage`, voir connexion).
2. La vue de départ s'ouvre comme aujourd'hui (`startupAction`), puis l'article
   est demandé à FreshRSS par son numéro (`getItemsByIds`, converti en
   `Article` par `normalizeArticle`) et ouvert par `selectArticle`.
3. Si `server` nomme un autre serveur du compte : bascule par `switchServer`
   (le chemin de la barre des serveurs, qui déclenche `resetAndReload`), message
   « Serveur <nom> ouvert », puis l'article est demandé **une fois le
   rechargement fini** — avant, `resetAndReload` l'effacerait. Un test le tient.
4. La liste derrière reste la vue de départ, inchangée ; l'article peut ne pas y
   figurer. Sur téléphone, il s'ouvre par-dessus la liste comme un article
   cliqué (la couche « article » d'Android se pose normalement).
5. Si l'utilisateur ouvre autre chose avant la réponse, le lien est abandonné
   en silence. *(Choix du concepteur : « autre chose » = un `selectArticle` ou un
   changement de vue fait par l'utilisateur après l'ouverture de la vue de
   départ ; la vue de départ elle-même ne compte pas.)*
6. Tant qu'un lien est en attente, l'adresse n'est pas réécrite : elle garde le
   lien jusqu'à ce qu'il soit ouvert, abandonné ou refusé. *(Choix du
   concepteur.)*
7. Échecs, liste normale et message bref (toast) :
   - numéro invalide, introuvable, serveur inconnu : « Article introuvable » ;
   - réseau absent ou erreur : « Impossible d'ouvrir l'article ». *(Choix du
     concepteur : pas de recherche dans le stockage hors ligne, qui n'a pas de
     lecture par numéro ; seul l'article déjà présent dans la liste en mémoire
     est ouvert sans réseau.)*

### Pas connecté au moment du clic

- Connexion par mot de passe : l'adresse ne change pas pendant la connexion, le
  lien est lu après.
- Connexion externe (OIDC) : la redirection vers `/api/auth/oidc/login` perd la
  requête, et le retour nettoie l'adresse. Le lien est donc rangé en
  `sessionStorage` avant de partir, et repris une fois connecté. *(Choix du
  concepteur : il est effacé dès sa première lecture, même si l'ouverture
  échoue ensuite ; il n'est écrit qu'au départ vers la connexion externe.)*
- Le choix d'un serveur après connexion passe avant : le lien est ouvert quand
  `isAuthenticated` devient vrai.

### L'adresse suit l'article ouvert

- À chaque changement de `selectedArticle` (et de serveur actif, ou du nombre de
  serveurs), l'adresse devient la forme écrite décrite plus haut. `history.replaceState(history.state, …)` : **l'état de l'entrée est
  conservé**, c'est là que le geste retour d'Android range sa profondeur.
- Rien n'est écrit si l'adresse est déjà la bonne.
- Un article dont l'id n'a pas de forme connue (`entryIdUsec` → `null`) laisse
  l'adresse à `/`.
- Le chemin reste `/` : rien ne change pour le service worker
  (`navigateFallback`) ni pour `start_url` de l'application installée.

## Non-objectifs

- Précédent / Suivant entre articles.
- Un bouton « Copier le lien FriRSS ». Dans l'application installée, il n'y a
  pas de barre d'adresse : ce bouton pourra venir plus tard si on le demande.
- Le partage à d'autres comptes, toute page publique.
- Ouvrir un lien dans l'application installée sur iPhone : iOS ouvre les liens
  externes dans Safari, c'est une règle d'Apple.

## Anti-objectifs (échec même si ça marche)

- Le geste retour d'Android ferme une couche de trop ou de moins.
- Sans lien dans l'adresse, le démarrage change d'une façon visible.
- Un lien qui nomme un serveur ouvre un article d'un autre serveur.
- Un lien fait basculer vers un serveur qui n'est pas dans la liste du compte.

## Ce qui est laissé au constructeur

- Noms des fichiers et des fonctions (par exemple `lib/articleLink.ts` pour lire
  et écrire le lien, un hook pour l'adresse, une action du store pour
  « ouvrir par numéro »).
- Le comportement des actions qui dépendent de la position dans la liste
  (article suivant au clavier, « Tout lu au-dessus / en dessous ») quand
  l'article ouvert n'y figure pas : le même que pour un résultat de recherche
  absent de la liste, s'il existe déjà ; sinon le plus prudent (ne rien faire).
- Textes des trois messages (introuvable, impossible d'ouvrir, serveur ouvert),
  en dix langues (traduits comme les autres textes de
  l'interface).
- *(Choix du concepteur)* La vérification de `server` attend la liste des
  serveurs (`getServers`, déjà demandée au démarrage) ; si elle échoue :
  « Impossible d'ouvrir l'article ».
- Documentation : `docs/FEATURES.md`, `docs/RELEASE-NEXT.md` (section
  « Ajouté »), README si la liste des fonctions s'y prête.
