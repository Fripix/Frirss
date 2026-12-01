# 1.11.2 — en préparation

Journal des changements du cycle en cours, tenu au fil de l'eau. Il alimente les
notes de la release GitHub et les corrections du README, puis se vide une fois
la release publiée.

> **À tenir à jour au moment du commit, pas à la fin du cycle.** Pour la 1.4.3,
> six correctifs manquaient à l'appel : le journal avait été rempli pour les
> gros morceaux et oublié pendant les finitions. Ils n'ont été retrouvés qu'en
> relisant les 57 commits. Contre-vérification utile avant de publier : differ
> `src/locales/en.json` contre le tag précédent — toute chaîne d'interface
> ajoutée ou modifiée doit correspondre à une entrée écrite ici.
>
> **Les commits sans chaîne d'interface échappent à cette contre-vérification.**
> Pour la 1.4.12, le menu du clic droit passé aux icônes et groupes, et le
> correctif de la feuille du bas sur iOS, manquaient tous deux au journal : ni
> l'un ni l'autre n'avait touché `en.json`. Relire aussi `git log`.

## Modifié

- **Langue de l'interface** (Préférences → Compte) : chaque bouton affiche le
  nom de la langue dans sa propre langue (« Français », « Українська »,
  « 简体中文 ») au lieu d'un code (« FR », « UK », « ZH »). Deux colonnes sur
  téléphone, trois au-delà.
- **Barre des raccourcis** (ordinateur) : « ⌘K Palette de commandes » et
  « ? Raccourcis clavier » se cliquent. À la souris, ou sur une tablette sans
  clavier, c'était le seul accès visible et il ne répondait pas.
- **Administration** : les boutons d'un compte (modifier, mot de passe, délier
  le SSO, supprimer) sont des icônes au trait, comme le reste de l'interface,
  au lieu d'émojis.
- **Étiquettes** : le réglage « A→Z » s'appelle « Trier par ordre
  alphabétique », traduit dans les dix langues (`preferences.labels.sortAlpha`).
- **Barre de la liste** (ordinateur) : le nom d'une icône s'affiche dès que la
  souris arrive dessus, au lieu d'attendre l'infobulle du navigateur. Deux
  pictogrammes redessinés parce qu'ils se confondaient avec leur voisin :
  « Standard » et « Barre des serveurs ».
- **Ajouter un flux** dit ce qui s'est passé : adresse refusée par FreshRSS,
  FreshRSS injoignable ou trop de requêtes, au lieu d'un seul message. Chaînes
  ajoutées : `addFeed.errorRefused`, `addFeed.errorUnreachable`,
  `addFeed.errorRateLimited`.
- **Gestes sur téléphone.** Un coup de pouce vif, même court, passe à
  l'article suivant ou précédent et ferme le tiroir ; le relâcher suit la
  vitesse du doigt ; au premier et au dernier article la page résiste au lieu
  de partir dans le vide ; deux balayages d'affilée ne se perdent plus. La
  feuille du bas redescend au lieu de disparaître, et se ferme en la tirant
  vers le bas. La ligne balayée signale l'instant où lâcher déclenche l'action.
- **« Marquer non lu » dans l'article, sur téléphone** : dans la feuille « … ».
- **Mouvement plus sobre.** Le bandeau de relève glisse en fondu au lieu de
  rebondir, de grossir et de lancer un anneau. Plus aucun survol ne déplace une
  ligne d'article, un flux de la barre latérale ou un bouton de l'article. La
  ligne choisie l'est tout de suite. La palette (⌘K) et l'aide-mémoire (`?`)
  s'ouvrent sans animation ni flou d'arrière-plan.
- **Les messages du bas de l'écran s'effacent** au lieu de disparaître d'un
  coup.
- **Boîte de confirmation** : pendant le court instant où le bouton de
  validation ne répond pas encore (garde contre le double-clic), il est
  estompé, puis s'allume.
- **Au doigt, c'est l'appui qui répond** : lignes, cartes de la grille et
  boutons teintés réagissent pendant l'appui, plus après.

## Corrigé

- **Écran d'erreur en redimensionnant une colonne** quand le stockage du
  navigateur était plein (#37). Un réglage qui ne peut pas s'enregistrer vaut
  maintenant pour la session, sans rien casser.
- **Icônes de flux qui remplissaient le stockage du navigateur** (#37) : elles
  se gardaient en taille d'origine, parfois plusieurs centaines de Ko pour
  16 px à l'écran. Elles se gardent maintenant à 96 px au plus, sans perte de
  netteté ; celles déjà gardées se réduisent toutes seules, et celles qui ne
  servent plus (flux désabonné) s'en vont au bout d'un mois.
- **Avec beaucoup de flux, les icônes épuisaient le quota de requêtes du
  compte** (#37) : au-delà de 550 flux environ, un chargement pouvait bloquer
  toute autre requête pendant une minute. Les icônes passent maintenant par
  une file d'attente qui laisse toujours la moitié du quota au reste. Vérifié
  jusqu'à 1000 flux.
- **Survol resté « collé » après un toucher** (téléphone, tablette) : la ligne
  dont on venait de toucher le ✓ gardait la teinte du survol, presque celle de
  l'article ouvert ; la carte de grille restait soulevée ; sur une tablette en
  paysage, lignes et flux restaient décalés de quelques pixels. Tout survol est
  maintenant réservé aux pointeurs qui survolent.
- **Thème « Contraste élevé »** : étoile, « plus tard », « ouvrir à la source »
  et ✓ éteints étaient presque invisibles (gris à 1,5:1 sur blanc), et une
  carte lue de la grille trop estompée. Les autres thèmes ne changent pas.
- **Mot très long sans espace** (mot composé, adresse en guise de titre) : il
  se coupe au lieu de sortir de la ligne, du titre de l'article ou d'un
  message ; un nom de flux ou une étiquette trop longs sont tronqués.
- **Arabe, persan, hébreu** : un nom de flux, de catégorie ou d'étiquette trop
  long perdait son début ; dans l'article, la barre de citation et les puces
  restaient du mauvais côté.
- **Vue Aperçu** : les vignettes hors de l'écran ne se chargent plus toutes à
  l'ouverture d'un flux.
- **Zoom à deux doigts dans l'article**, sur téléphone et tablette : le volet
  l'interdisait sans le vouloir.
- **Zoom de la page à la saisie** sur un téléphone tenu en paysage.
- **Tirer pour rafraîchir** : la liste pouvait rester décalée vers le bas quand
  le système interrompait le geste (notification, geste système).
- **Connexion sur téléphone** : le clavier ne met plus de majuscule à
  l'identifiant et ne le corrige plus ; la recherche affiche la touche
  « Rechercher ».
- **Cibles d'un glisser-déposer** dans la barre latérale : libellé illisible
  sur un accent clair (blanc écrit en dur).
- **Thèmes sombres** : listes déroulantes et cases dessinées par le système
  restaient claires.
- **Pastille d'un flux sans icône** : un nom commençant par un émoji donnait un
  caractère cassé ; un compteur de quatre chiffres ou plus mordait sur le nom.
- **Rideau « mise à jour »** : il laissait voir les bords de l'écran pendant
  son apparition. **Tablette** : la liste ne saute plus à l'ouverture d'un
  article.
- **Recherche sans résultat** : « Chercher dans tous les flux » n'apparaît plus
  quand la recherche couvrait déjà tous les flux (le bouton relançait la même).
- **Lecteurs d'écran** : cinq champs n'avaient que leur texte d'exemple pour
  nom (recherche, nouvelle catégorie, nouvelle étiquette, jeton à la connexion).

