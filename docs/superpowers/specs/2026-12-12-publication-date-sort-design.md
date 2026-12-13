# Tri par date de publication, en option (issue #42)

## Intention

Avec « Plus récents d'abord », la liste n'est pas dans l'ordre des heures qu'elle
affiche : « il y a 21 h » peut se trouver au-dessus de « il y a 28 min ». Le
signalement (issue #42) demande une liste rangée par date de publication, un choix du
critère de tri, et l'heure exacte au survol.

Ce n'est pas un défaut de FriRSS : FreshRSS range ses articles par **date de
réception** (l'instant où il les a relevés) et FriRSS reprend cet ordre. L'interface
web de FreshRSS fait de même par défaut, comme Inoreader et Tiny Tiny RSS ; FreshRSS et
Tiny Tiny RSS proposent le tri par publication en option. Le mainteneur de FreshRSS
explique ce défaut : avec le tri par publication, un article arrivé en retard
s'insère au milieu de la liste au lieu d'apparaître en haut.

Le propriétaire a retenu la même chose pour FriRSS : l'ordre de réception reste le
défaut, le tri par publication devient une **option**, faite dans FriRSS, sans rien
demander à FreshRSS et sans nouvelle pièce sur le serveur.

## Constats (vérifiés les 12 et 13 décembre 2026)

- L'identifiant d'un article porte son instant de réception (`src/lib/entryId.ts`).
  `stream/contents` range toujours par cet identifiant ; `r=o` inverse le sens.
- Un article non encore chargé est arrivé **avant** tous ceux déjà chargés (sens « plus
  récents d'abord »). Sa date de publication, bornée par son arrivée, est donc plus
  ancienne que l'arrivée du dernier article chargé. C'est ce qui permet de trier juste
  sans tout charger.
- Simulation sur les 5 850 non-lus de l'instance de test du mainteneur, par paquets
  triés avec réserve (voir Conception) : l'ordre obtenu est identique, article par
  article, au tri complet.

  | Taille du paquet | Affichés dès le premier paquet | Réserve au maximum |
  |---|---|---|
  | 50 | 41 | 73 |
  | 200 | 177 | 66 |
  | 500 | 479 | 70 |
  | 1 000 | 950 | 57 |

- Sur cette liste : la moitié des articles arrivent moins de 45 minutes après leur
  publication, le plus en retard 19 jours après ; 41 articles sont datés après leur
  propre arrivée (flux mal réglés).
- Temps de lecture mesurés par le proxy : 50 articles 0,7 s (0,08 Mo) ; 2 000 articles
  1,2 à 2,8 s (4,1 Mo) ; 5 700 articles 6,4 s (14 Mo).

## Objectifs

- Un réglage « Trier par » : **date de réception** (défaut, le comportement actuel) ou
  **date de publication**.
- Avec « date de publication » et « Plus récents d'abord » : un ordre exact, sur une
  liste de n'importe quelle taille, sans que rien ne bouge dans ce qui est déjà
  affiché.
- Avec « date de publication » et « Plus anciens d'abord » : l'ordre de réception, et
  la liste le dit (voir Hors sujet).
- Au survol de l'heure d'une ligne : la date exacte de publication et celle de
  réception, quel que soit le tri.
- Marche avec toute version de FreshRSS que FriRSS accepte déjà.

## Hors sujet

- Aucun changement pour qui garde « date de réception » : ni requête de plus, ni ordre
  différent.
- Le tri par publication dans le sens « Plus anciens d'abord » : il oblige à lire toute
  la vue avant d'afficher la première ligne, à chaque ouverture et à chaque
  actualisation. Laissé de côté par le propriétaire pour cette version ; l'issue porte
  sur « Plus récents d'abord ».
- Rien sur le serveur de FriRSS : ni table, ni route, ni variable d'environnement.
- Pas de tri par titre, lien ou longueur. Pas de réglage du critère par flux (le sens
  garde le sien).
- La recherche et l'affichage aléatoire gardent leur ordre propre.
- Pas de demande à FreshRSS. Si son API propose un jour ce tri, la lecture triée pourra
  lui passer la main.

## À éviter

- Une liste qui se réordonne sous les yeux.
- Un ordre « presque juste » présenté comme juste : quand le tri ne s'applique pas, la
  liste le dit.
- Un article perdu : tout article retenu en réserve doit finir affiché, y compris après
  un retour sur une liste gardée ou une reprise hors connexion.
- Une action « tout lu au-dessus / en dessous » qui marque d'autres articles que ceux
  que l'écran montre au-dessus ou en dessous.

## Approches

1. **Demander le tri à FreshRSS** (un paramètre dans son API). Le moins de code, mais
   dépend de leur accord et de la mise à jour de chaque utilisateur. Écartée.
2. **Un carnet de dates sur le serveur de FriRSS**, qui rend la liste triée des
   identifiants d'une vue. Exact dans les deux sens, mais une table, une route et un
   second mécanisme de liste à entretenir. Écartée pour son coût de maintenance.
3. **De plus gros paquets, triés chacun** : simple, mais il reste un saut d'heure à
   chaque jonction entre deux paquets. Écartée : l'ordre doit être exact.
4. **Une règle selon le filtre** (publication dans « Non lus », réception dans
   « Tous ») : aucun autre lecteur ne fait ainsi, l'ordre changerait en basculant le
   filtre. Écartée.
5. **Paquets triés avec réserve, en option** (retenue) : le mécanisme de pagination
   actuel, plus une retenue des articles dont la place n'est pas encore sûre. Exact
   pour « Plus récents d'abord » ; l'autre sens est laissé de côté.

## Conception

### Le réglage

Préférences → Lecture → Liste d'articles, sous « Ordre des articles » : « Trier par »,
« Date de réception » (défaut) ou « Date de publication ». Synchronisé entre appareils
comme `articleOrder`. L'aide dit en une phrase qu'avec la date de publication un
article arrivé en retard se range à sa date et non en haut de la liste. Dix langues.

### La clé de tri

`min(date de publication, instant de réception)`, puis l'identifiant pour départager,
dans le même sens. Un article ne peut pas avoir été publié après son arrivée ; une
date absente ou nulle vaut l'instant de réception. La clé se calcule sur la donnée
reçue de FreshRSS : `normalizeArticle` remplace une date absente par l'heure courante.
Fonction pure, testée seule.

Dans une liste triée par publication, l'heure affichée d'une ligne suit cette même clé
(l'arrivée, pour un article daté après elle), afin que les heures affichées descendent
toujours. Les séparateurs de date de la liste regroupent sur cette clé eux aussi
(`src/utils/dates.ts` regroupe aujourd'hui sur `published`). Avec « date de
réception », rien de cela ne change.

### Paquets triés avec réserve (« Plus récents d'abord »)

À chaque page reçue de FreshRSS (50 articles, la taille actuelle, inchangée) :

1. réunir la page et la réserve, trier par la clé ;
2. le **seuil** est l'instant de réception du dernier article de la page (le plus
   anciennement arrivé de tout ce qui est chargé) ; s'il n'y a pas de suite, il n'y a
   pas de seuil ;
3. rendre à la liste les articles dont la clé est au-dessus du seuil : leur place est
   définitive, aucun article encore à charger ne peut passer devant ;
4. garder les autres en réserve pour la page suivante ;
5. tant que trop peu d'articles sortent et qu'une suite existe, lire la suite dans la
   foulée, par pages plus grandes si rien ne sort (un flux ajouté ou un import fait
   arriver d'un coup des centaines d'articles anciens).

À la fin du flux, toute la réserve sort.

**Jamais de page vide avec une suite** : `loadMore` la prend pour une fin de liste
bloquée (`toast.loadMoreEmpty`). La lecture triée rend au moins un article, ou la fin.

**Le nombre d'articles rendus par étape est le réglage de confort** : « lire jusqu'à
avoir N articles sûrs ». Il se change seul, sans toucher à la taille des pages de
FreshRSS, dont dépendent le cache du serveur, la préparation hors connexion et la
recherche.

**Réserve plafonnée** à 2 000 articles. Au-delà (import massif), la vue renonce au tri :
ordre de réception, avec la ligne d'en-tête ci-dessous.

**Où cela se place.** Une lecture virtuelle derrière `getStreamContents`, sur le modèle
de « Toutes les étiquettes » : elle rend des pages déjà dans l'ordre et une suite
opaque. Le défilement, la sélection et le clavier n'en savent rien. Le store, lui, doit
savoir trois choses, listées plus bas : l'état de la liste (triée ou non), les
identifiants de la réserve pour « tout lu en dessous », et la mise à jour des états.

**La suite opaque porte la réserve.** Elle contient la suite de FreshRSS et les
identifiants des articles retenus. Une liste gardée (mémoire, réserve hors connexion)
conserve donc sa réserve avec sa suite, sans rien ajouter au store ; à la reprise, les
articles retenus sont relus par `getItemsByIds` s'ils ne sont plus en mémoire. Un
article qui sort de réserve porte son état lu ou non lu **à jour** : les marquages
locaux (`memMarkRead`, `markStreamReadInViews`, `reportRangeRead`) ne corrigent que les
lignes affichées, pas la réserve. Dans une vue « non-lus », un article retenu qui a
été lu entre-temps est écarté.

**Premier affichage depuis le cache.** La lecture « cache seul » passe par le même
traitement : la page en cache est triée, et ce qui est sûr s'affiche tout de suite.
La première page demandée à FreshRSS est celle d'aujourd'hui : le cache du serveur et
son pré-remplissage ne changent pas. Les pages plus grandes ne se lisent jamais en
« cache seul » : le proxy les garde coupées à 50 articles, la vue serait trouée.

**Une liste qui n'est pas triée le dit.** L'état « triée par publication » ou « en
ordre de réception » est gardé avec chaque liste (mémoire et réserve hors connexion),
et la clé d'une liste gardée porte le critère : une liste gardée sous un critère ne
sert pas sous l'autre. Quand une vue ne peut montrer qu'une liste en ordre de réception
(liste préparée pour le hors-connexion, réserve au-delà du plafond), elle la montre
telle quelle, avec une ligne discrète en tête : « Ordre de réception ».

### « Plus anciens d'abord »

Dans ce sens, aucun seuil n'existe : un article très ancien peut encore se trouver dans
une page non chargée. La vue reste en ordre de réception, lue comme sans l'option, avec
la ligne « Ordre de réception » en tête. L'aide du réglage le dit.

### Ce qui change dans une liste triée par publication

La liste n'est plus dans l'ordre des identifiants. L'état gardé avec la liste le dit à
tout ce qui s'appuie sur cet ordre :

- **Retour sur l'onglet, actualisation discrète** : si la liste est tout en haut et
  qu'aucun article n'est ouvert, elle se recharge ; sinon aucune ligne ne change de
  place (`mergeRefreshedPage` ne s'applique pas) et la pastille signale les nouveautés.
  Les états se mettent quand même à jour : une ligne affichée, arrivée après le dernier
  article de la page relue et absente de cette page, a quitté la vue (lue ailleurs) et
  part, comme aujourd'hui.
- **Nouveaux articles** : la pastille « N nouveaux articles » reste, au même rythme
  qu'aujourd'hui (compteurs relevés chaque minute). Y toucher, recharger, ou tirer la
  liste vers le bas sur téléphone, recharge la liste depuis le haut.
- **« Tout lu au-dessus »** : les articles affichés au-dessus de la ligne, par leurs
  identifiants. La liste affichée étant le début exact du tri, ce sont tous ceux qui
  précèdent.
- **« Tout lu en dessous »** : les articles affichés en dessous et ceux de la réserve,
  par leurs identifiants, plus tout ce qui n'est pas encore chargé, par la borne de
  réception du plus anciennement arrivé des articles chargés.
- **« Tout marquer comme lu »** : inchangé.
- **Reprise d'une liste par une autre** (`fallbackSources`, `rowsPast`, complément de
  liste) : ces raccourcis déduisent une liste d'une autre par l'ordre des
  identifiants ; ils ne servent pas dans une vue triée par publication.
- **Recherche, affichage aléatoire** : inchangés, ils priment.
- **Hors connexion ou panne** : comme aujourd'hui, la liste gardée s'affiche ; la suite
  ne se charge pas.

### L'heure exacte au survol

Sur l'heure relative d'une ligne, la bulle maison donne « Publié le … » et « Reçu
le … », dans la langue et le format de l'interface. Pas de `title` en double. Sur écran
tactile il n'y a pas de survol : l'article ouvert doit donner la date exacte de
publication ; si ce n'est pas déjà le cas, l'y ajouter.

## Limites connues

- « Plus anciens d'abord » : ordre de réception, quel que soit le réglage.
- Un article arrivé en retard se range à sa date : il peut apparaître loin du haut.
  C'est le principe du tri, dit dans l'aide du réglage.
- Un flux qui date ses articles après leur arrivée : ils sont rangés et affichés à
  l'heure d'arrivée.

## Tests

- Clé de tri : date future, date absente, égalités.
- Paquets avec réserve : propriété « les pages rendues bout à bout sont le tri complet »
  sur des jeux aléatoires et sur un jeu calqué sur la liste mesurée ; aucune page ne
  réordonne les précédentes ; rien ne reste en réserve à la fin du flux.
- Suite opaque : aller-retour, reprise sans mémoire (relecture par identifiants),
  article retenu lu entre-temps.
- Liste : pastille, rechargement, « au-dessus / en dessous » quand l'ordre de
  publication contredit l'ordre de réception, états mis à jour au retour sur l'onglet,
  réserve au-delà du plafond, « Plus anciens d'abord » laissé en ordre de réception
  avec sa ligne d'en-tête.
- Non-régression : avec « date de réception », mêmes requêtes et même ordre qu'avant.
- Un parcours du banc avec des flux datés à rebours.
- En vrai navigateur sur l'instance de test, Safari compris : le désordre reproduit
  avec « date de réception » ; avec « date de publication », le même ordre que le menu
  « Date de publication » de l'interface web de FreshRSS, aux articles datés après leur
  arrivée près.

## Documentation, dans le même commit que le code

`docs/FEATURES.md` (dont le passage sur les marquages de plage, qui dit aujourd'hui
« JAMAIS la date de publication »), `docs/REGRESSIONS.md`, `docs/RELEASE-NEXT.md`. Pas
de variable nouvelle, donc rien dans `docs/CONFIGURATION.md`.

## Laissé au constructeur

- La forme de la suite opaque, la valeur de N et la progression des tailles de page
  quand rien ne sort.
- La façon de tenir à jour l'état des articles en réserve.
- L'inventaire complet des endroits du store qui supposent l'ordre des identifiants,
  au-delà de ceux nommés ici.
- La mise en forme de la ligne « ordre de réception » en tête de liste et de la bulle,
  avec un skill de design.
