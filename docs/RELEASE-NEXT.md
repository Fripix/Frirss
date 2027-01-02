# 1.12.1 — en préparation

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

## Sécurité

- **Mot de passe changé, ancienne connexion refusée** : une connexion lancée
  avec l'ancien mot de passe juste avant son changement ne reste plus ouverte.
  Un administrateur écarté ne peut plus finir une restauration en suspens.
- **Dernier administrateur protégé** : son compte ne peut plus être rétrogradé,
  désactivé ou supprimé par une adresse d'API écrite autrement.
- **HTTPS des sous-domaines** : FriRSS n'impose plus rien (HSTS) ; c'est au
  reverse proxy de le décider.
- **Réponses démesurées** : une réponse sans fin d'un fournisseur d'IA, du SSO
  ou d'Instapaper ne remplit plus la mémoire du serveur.

## Interface

- **Chercher un réglage** : un champ en haut des Préférences trouve un réglage
  par son nom ou un mot courant (« police », « sombre »), et ouvre la page au
  bon endroit.
- **Réglages IA par flux** : les quatre réglages de chaque ligne se voient d'un
  coup, en toutes lettres, et s'allument ou s'éteignent d'un clic. Les noms des
  flux sont entiers, et les icônes avec leur légende ont disparu.
- **« Tout lu », ou seulement les anciens** : la question propose aussi les
  articles de plus d'un jour, de 3 jours ou d'une semaine, avec leur nombre. Sans
  confirmation, une petite flèche à côté de « Tout lu » l'ouvre.
- **« Résumer » prend moins de place** : tant qu'un article n'a pas de résumé, un
  petit bouton après ses étiquettes remplace le bandeau « Résumé IA ». Éteint
  dans Préférences → IA, il passe dans la barre d'outils.
- **Barre d'espace** : elle descend dans l'article, puis ouvre le suivant.
  Maj + Espace remonte.
- **« Tout marquer comme lu »** est aussi dans le menu d'un flux et d'une
  catégorie (clic droit ou appui long), avec la même question et « Annuler ».
- **« Tout est lu ! »** propose le flux suivant qui a des articles non lus.
- **Notes de bas de page** : toucher le numéro ouvre la note sur place, quand elle est courte.
- **Reprendre un long article** : il se rouvre là où vous l'aviez laissé, aussi
  sur un autre appareil.
- **Recherches enregistrées** : le signet à côté d'une recherche la garde dans la
  barre latérale.
- **Mots masqués** : Préférences → Lecture. Un nouvel article qui contient un de
  ces mots arrive déjà lu, dans FriRSS comme dans FreshRSS. Un bouton applique
  aussi la règle aux articles non lus déjà reçus.
- **Balayage d'un article** : Préférences → Lecture. Sur téléphone et tablette,
  vous choisissez ce que fait chaque sens : lu / non lu, plus tard, favori ou rien.
- **Ordre et tri** se changent aussi depuis la liste, sans ouvrir les Préférences.
- **Menu d'un article** : il propose aussi « Étiquettes » et « Partager ».
- **Étiquettes** : elles ont leur menu dans la barre latérale (clic droit ou appui
  long), et se cherchent en tapant leur nom.
- **Mots-clés d'un article** : sur une seule ligne, avec un « +3 » pour voir les autres.
- **Sur téléphone**, le menu d'un flux s'ouvre en bas de l'écran ; un appui long
  sur l'étoile ou l'horloge classe aussi l'article ouvert.
- **Vue compacte** : le titre coupé s'affiche en entier au survol.
- **Flux silencieux** : Préférences → Flux montre ceux qui n'ont rien reçu depuis
  plus de trois mois, avec « Se désabonner ». Leur menu le dit aussi.
- **« Ouvrir directement le site »** : un réglage du menu d'un flux, pour ceux qui
  se lisent mieux chez eux.
- **Mots-clés et nom du flux** : dans l'article, toucher un mot-clé le cherche,
  toucher le nom du flux l'ouvre.
- **Article complet indisponible** : FriRSS dit pourquoi (page disparue, site qui
  refuse, page trop lente…).
- **Fin d'un article** : l'article suivant, l'original et le retour à la liste
  sont à portée, sans remonter.
- **Liste plus claire** : l'aperçu ne répète plus le titre, et disparaît quand il
  n'a rien d'autre à dire (Developpez.com, Hacker News).
- **Étiquettes sous les flux** : un réglage, dans Préférences → Étiquettes, place
  les flux en premier dans la barre latérale.
- **Barre des serveurs** : avec un seul serveur, elle ne prend plus de place ;
  elle revient avec un second. Préférences → Mise en page : Automatique,
  Toujours ou Jamais.
- **Barre latérale** : un « + » sur Favoris et À lire plus tard remplace les
  lignes « Nouvelle catégorie ». Sur iPad, les icônes du haut tiennent sur une
  ligne.
- **Article** : Favori et Plus tard ne sont colorés que lorsqu'ils sont allumés.
- **Liste** : l'article ouvert garde un titre bien lisible, et l'aperçu ne
  commence plus par la légende de la photo.
- **Recherche** : le titre dit où l'on cherche.
- **Importer et exporter ses flux** : Préférences → Flux télécharge la liste de vos
  flux (fichier OPML), ou en ajoute depuis le fichier d'un autre lecteur.
- **Connexion plus simple** : plus besoin de taper « https:// », et l'écran
  rappelle d'activer l'accès par API dans FreshRSS. « Mot de passe oublié ? »
  explique quoi faire.
- **Raccourcis clavier** : une croix retire la touche d'une action dont vous ne
  voulez pas.
- **Thèmes** : chacun n'apparaît plus qu'une fois ; « Thèmes enregistrés » ne
  montre que les vôtres, et la liste en haut des Préférences porte son nom.
- **Hors ligne** : choisissez les catégories à télécharger et le nombre de jours à
  garder (7, 14, 30 ou 90). Favoris et À lire plus tard restent toujours.
- **Feuilles du bas** : toucher leur poignée les ferme aussi.
- « Ouvrir l'original » : le même nom partout pour ouvrir la page d'un article.
- « Réinitialiser le thème » est en bas de Compte, loin de la croix.
- **Déconnecter mes autres appareils** : Préférences → Compte montre le compte
  ouvert, et ferme d'un clic les sessions d'un appareil perdu, sans changer de mot
  de passe.
- **Préférences plus calmes** : les 38 couleurs s'ouvrent avec « Personnaliser », le
  jeton maître aussi se déplie, et la page Flux commence par les catégories.
- **Enregistrer ses couleurs** : le bouton est maintenant avec les couleurs, et dit ce
  qu'il garde et si c'est déjà enregistré.
- **Palette de commandes** (⌘K ou Ctrl+K) : elle change de thème, rafraîchit, ajoute
  un flux et ouvre chaque page des Préférences.
- **État de l'instance** : en haut de Préférences → Administration, la version,
  FreshRSS, la base et les articles complets en échec du jour.
- **Textes plus clairs** : recherche interrompue, mot de passe API FreshRSS, ordre de
  parution.
- Curseurs plus clairs, champ actif de la connexion à la couleur du thème, petits
  textes de la barre latérale et de la liste lisibles dans High Contrast.

## Vitesse

- **Trois fois moins à télécharger à l'ouverture** : l'application, les listes et
  les articles partent compressés. Rien à régler, même derrière un reverse proxy.
- **FreshRSS lent** : dans Chrome, Edge et sur Android, la liste n'attend plus les
  abonnements, les compteurs et les étiquettes.
- **Flux prêts d'avance** : les flux non lus se préparent aussi quand FreshRSS met
  plus de trois secondes à répondre, et après un changement de serveur.
- **Défilement d'un article** : seule la barre de progression se redessine, plus
  tout l'article.
- **Étiquettes** : en poser une ne recompte qu'elle, plus toutes les autres.

## Installation

- **Arrêt et mise à jour du conteneur** : un instant au lieu de dix secondes, et la
  base est fermée proprement.
- **Image plus légère** : ce qui ne sert qu'à la fabriquer n'y est plus.
- **Images stables** : elles ne sont publiées que si tous les tests passent.
- **Contrôle de santé** : il voit maintenant une base disparue ou illisible.
- **Journal du conteneur** : quand un site ou FreshRSS ne répond pas, il dit lequel
  et pourquoi. Le nom du site seulement, jamais l'adresse de l'article.
- **Scripts de secours** (sauvegarde, mot de passe) : en anglais, et la sauvegarde va
  par défaut dans le dossier de données, où elle survit à une mise à jour. Si vous
  utilisiez l'ancien dossier par défaut, `/app/backups`, récupérez vos copies avant
  de recréer le conteneur.
- **Port déjà pris** : le serveur le dit et s'arrête en erreur, au lieu d'annoncer
  qu'il écoute.
- **Disque plein ou base occupée** : le serveur ne s'arrête plus en boucle, et la
  lecture continue sans se figer.
- **Script de mot de passe** : il prévient quand le compte est désactivé.
- `CACHE_TTL=0` ne vide plus le cache Redis en silence : la durée par défaut
  s'applique, et le journal le dit.

## Corrigé

### Lecture
- **Les formules mathématiques s'affichent** dans les articles (Hugging Face,
  blogs de science). Elles disparaissaient et laissaient un trou dans la phrase.
- Les articles du blog de GitHub gardent leur dernière phrase.
- Article complet : un mot que la page met dans un bouton, au milieu d'une phrase,
  n'est plus perdu.
- Article complet : après un intertitre mal fermé par le site, le texte ne
  s'affiche plus en gras.
- Chaînes YouTube : plus de « 💾 » seul dans l'article, ni au début de l'aperçu.
- Blog de Docker : toucher le texte n'ouvre plus un autre article, et le début
  n'est plus coupé.
- Des vidéos et des photos qui manquaient dans certains articles (OpenAI) sont
  affichées.
- Plus de grand carré vide au milieu de certains articles.
- Titre traduit : les noms de balises (« <audio> ») restent.
- Un mot-clé très long passe à la ligne sur téléphone.
- Un mot-clé avec « & » se lit « Command & Conquer », plus « &amp;amp; ».
- En passant d'un article à l'autre du doigt, le nom du flux ne se décale plus à
  la fin du geste. Après un rechargement sur un article déjà lu, le geste
  fonctionne aussi.

### Liste, flux et compteurs
- **Grille** : les photos remplissent de nouveau leur carte. Les petites restaient
  au milieu d'un cadre à moitié vide ; seuls les petits logos gardent leur taille.
- L'article complet ouvert le plus récemment ne quitte plus la mémoire le premier.
- Une liste qui n'a pas pu se charger se relance seule au retour du réseau.
- Si la première ouverture échoue, les flux reviennent d'eux-mêmes dès que le
  réseau est là.
- **Plusieurs serveurs** : une question ouverte (se désabonner, supprimer une
  catégorie, « Tout lu ») se referme si l'on change de serveur. Elle agissait
  sur l'autre, et pouvait y supprimer un flux.
- « Tout lu » sur « Toutes les étiquettes » s'arrête quand on change de serveur
  ou de compte, au lieu de continuer sur l'autre.
- Changer de serveur pendant « Tout lu au-dessus / en dessous » ne cache plus
  d'articles non lus, et une annulation interrompue ne s'annonce plus réussie.
- « Tout lu » ne marque plus les articles arrivés après l'affichage de la liste.
- Un article remis en non lu pendant ou juste après « Tout lu », ou « Tout lu
  au-dessus / en dessous », le reste. L'article ouvert aussi, quand la page se
  recharge (il redevenait lu). Le nombre de non lus de son flux suit aussitôt, et
  « Tout lu » de nouveau le reprend bien.
- **« Annuler » après « Tout lu »** rend aussi le nombre de non lus du flux, même
  rouvert entre-temps : il restait à zéro.
- **« Annuler » va au bout** : interrompu par une coupure ou une page rechargée,
  il se termine au retour de la connexion. Cliqué pendant un second « Tout lu », il
  rend bien les articles, sauf ceux que vous marquez lus entre-temps. L'article ouvert
  redevient non lu aussi, et « Tout lu » touché juste après reprend tout. Cliqué après être passé sur un autre serveur, il attend
  le retour sur le sien, et le dit.
- **Le dernier geste compte** : un « lu » ou « non lu » refusé par une panne ne revient
  plus après un « Tout lu » ou un « Annuler » fait ensuite. Recharger la page pendant un
  « Tout lu » lent ne perd plus un article remis en non lu.
- Changer de vue pendant un « Tout lu » lent : ses articles se montrent lus tout de suite.
- « Tout lu » d'une étiquette se voit aussi hors connexion dans Tous les flux.
- Se désabonner ou renommer pendant « Rafraîchir » ne se défait plus.
- Changer de serveur au mauvais moment (renommage, préparation hors ligne,
  écriture refusée) ne mélange plus les deux serveurs.
- Plusieurs serveurs : rouverte hors ligne, l'app les montre tous, plus seulement
  le dernier ouvert.
- Changer de serveur juste après « Actualiser » ne bloque plus ce bouton sur le
  nouveau serveur.
- Une ligne que FreshRSS refuse de marquer lue revient à sa place.
- **Réseau qui ne répond plus** : les articles lus, favoris et étiquettes ne se
  perdent plus si vous fermez l'app avant la réponse. Ils partent à la réouverture.
- « Plus anciens d'abord » vaut aussi hors ligne dans Favoris et À lire plus tard.
- Un article ouvert, remis en non lu pendant un rafraîchissement, ne paraît plus lu
  dans la liste.
- Une recherche montre les articles que vous venez de lire ou de mettre en favori
  dans leur bon état.
- The Verge : l'extrait ne montre plus de code, et la photo est là.
- Les titres de date restent justes la semaine du changement d'heure.
- Le nom « À lire plus tard » est refusé pour une catégorie.
- Hors connexion, les listes et les articles complets de plus de 30 jours ne sont plus effacés.
- Une horloge d'appareil en avance ne bloque plus la préparation hors ligne.
- **« Hors ligne » à tort** : quand Safari se croit sans réseau, FriRSS le
  vérifie auprès du serveur avant de l'afficher.
- Un article complet gardé n'est plus remplacé par quelques lignes quand sa page
  devient payante ou disparaît.
- Le dernier favori retiré ailleurs ne revient plus hors ligne, et une étiquette
  posée depuis une catégorie y est.
- Après un changement de serveur, un flux ne reste plus à 0 non lu à tort.
- Au clavier, Entrée sur l'étoile ou la coche d'une ligne n'ouvre plus l'article.
- Le choix d'une catégorie tient dans l'écran et défile. Sur iPhone, le clavier ne
  cache plus le champ « Nouvelle catégorie ».
- iPad : toucher à côté d'un menu le ferme, sans ouvrir l'article dessous.
- Un long nom arabe ou persan garde son début dans le titre de la liste, les
  étiquettes et les Préférences.
- Une étiquette publiée deux fois par le flux n'apparaît qu'une fois.
- Disque plein ou base occupée : FriRSS ne vous déconnecte plus.
- Un réglage de cache illisible reprend sa valeur par défaut, et le journal le dit.

### Préférences et connexion
- **Couleurs d'un thème** : enregistrées sous le nom d'un thème livré, elles
  disparaissaient. FriRSS les garde maintenant sous un nom à part et le dit.
  Remplacer un autre thème demande confirmation.
- **Charger un thème** par-dessus des couleurs retouchées propose « Annuler ».
- **Couleurs pas encore enregistrées** : elles reviennent quand l'appareil repasse du
  sombre au clair, ou l'inverse. Elles étaient perdues sans un mot.
- **Code d'une couleur** : `#abc`, `cc3366` ou un code collé avec des espaces sont compris.
  Téléphone ou tablette tourné, le champ reste au-dessus du clavier.
- **« Annuler »** dans les messages se lit bien dans Riso, Paper et High Contrast.
- **Code couleur au clavier** : Échap annule la saisie sans fermer les Préférences, et
  Entrée garde votre place dans la page.
- La copie de Night garde sa couleur « À lire plus tard », et « Réinitialiser les
  couleurs » revient au bon thème après un rechargement.
- Un nom de thème avec des guillemets reste entier après export et import.
- Lecteur d'écran : chaque couleur est lue avec sa zone.
- Français : plus de « » » ni de « : » seuls en début de ligne. Portugais : « 0 artigos ».
- **Thème importé** : il entre dans vos thèmes, et un message le confirme.
- Rallumer les images hors ligne rend le niveau choisi.
- Un jeton de relève qui n'a pas pu être enregistré est signalé.
- Mot de passe oublié : sans nom, le script prend le premier administrateur.
- « Suivre le thème du système » : charger un thème à la main en fait le thème
  du mode en cours (clair ou sombre), au lieu d'être annulé au retour.
- Annuler « Ajouter un serveur » pendant la connexion ne le crée plus.
- Si la liste des serveurs ne peut pas être lue à la connexion, FriRSS le dit
  et propose de réessayer.
- Administration : un réglage refusé le dit, vider un e-mail ou un nom
  fonctionne, une saisie en cours n'est plus perdue.
- IA : « clé refusée » disparaît quand une nouvelle clé est enregistrée.
- Préparation hors ligne : elle montre son avancement dès le clic, et ne se dit
  plus « prête » quand FreshRSS n'a pas répondu.
- Hors ligne : la taille des images se tape normalement, entre ses bornes.
- Catégories de Favoris et d'À lire plus tard : au doigt, un appui long propose
  de supprimer, même vide. Renommées dans les Préférences, elles ne laissent plus
  l'ancien nom.
- Déconnexion : l'écran de connexion revient toujours.
- Catégories : un nom abandonné ne revient plus, « Nouvelle catégorie » a son
  bouton Annuler.
- Logo : un fichier que le navigateur ne sait pas lire est signalé.
- Traductions relues dans les dix langues : espagnol et néerlandais vouvoient partout,
  les boutons sont cités sous leur vrai nom, et le portugais suit les dates du Portugal.
- Téléphone couché : le menu d'un flux défile, « Se désabonner » est accessible.
- Au doigt, un message touché s'efface de nouveau tout seul.
- Firefox : un émoji cherché est surligné.
- Téléphone et tablette : « Rechercher » range le clavier, qui cachait la moitié
  des résultats.
- Couleurs du thème : la pastille d'un blanc transparent n'est plus noire, et
  l'aide ne promet plus sur téléphone une zone cerclée qui n'y existe pas.
- Petits écrans et texte agrandi : noms de couleurs, choix et en-tête restent
  lisibles. En vue compacte, les titres ne disparaissent plus.
- Sélectionner du texte à la souris dans une feuille du bas, les Préférences ou la
  palette, puis relâcher à côté, ne les ferme plus en perdant la saisie.
- iPad tourné, fenêtre rétrécie : un menu ouvert revient dans l'écran.
- Préférences : tourner le téléphone ne ramène plus en haut de la page.
- iPad 13" et petits téléphones : tourner l'appareil en lisant ne décale plus
  l'article.
- Téléphone couché : « Ajouter un flux » et « Ajouter un serveur » défilent, leurs
  boutons sont accessibles.
- Texte du navigateur agrandi : tous les boutons en tête de la liste restent visibles.
- Tablette debout : le titre « Tous les flux » n'est plus coupé en tête de la liste.

### Accessibilité
- Lecteur d'écran : « Non lu » est dit devant un article non lu, la vue ouverte est
  annoncée dans la barre latérale, une confirmation se lit en entier, et les
  boutons qui ouvrent un menu disent s'il est ouvert.
- Administration : les interrupteurs Inscriptions et SSO disent leur état.
- Remettre une couleur à zéro au clavier ne perd plus la place dans la page.
- Menu du téléphone ouvert : un lecteur d'écran ne lit plus la liste derrière.
- ⌘K par-dessus un menu le ferme : il restait affiché, et prenait le premier Échap.
- ⌘K par-dessus « Ajouter un flux » : Échap ferme la palette d'abord, et l'adresse
  tapée reste.
- Contraste élevé de Windows : interrupteurs, choix et article ouvert se voient.
- Administration : les boutons des comptes ont chacun leur nom, et passent sous
  celui du compte sur un écran étroit au lieu de l'écraser.
