# 1.12.0 — en préparation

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

## Ajouté

- **Trier par date de publication** (issue #42) : nouveau réglage « Trier
  par » dans Préférences → Lecture (date de réception ou date de
  publication). Avec la
  date de publication, un article arrivé en retard se range à sa date, pas en
  haut de la liste ; vaut pour « Récents d'abord ». Quand la liste reste dans
  l'ordre de réception (« Anciens d'abord », par exemple), une ligne
  « Ordre de réception » en tête de liste le dit. Dix langues. Dans une liste
  triée par publication, revenir sur l'application ne déplace rien : tout en
  haut et sans article ouvert, la liste se remplace par la plus récente ;
  sinon les lignes restent à leur place (seules partent celles lues ailleurs)
  et la pastille « N nouveaux articles » signale les nouveautés. Toucher la
  pastille, ou tirer la liste vers le bas sur téléphone et iPad, recharge la
  liste depuis le haut. « Tout lu au-dessus / en dessous » y suit ce que
  l'écran montre au-dessus ou en dessous, et non plus l'ordre d'arrivée des
  articles.
- **L'heure exacte au survol** : sur la souris, survoler l'heure d'une ligne de
  la liste (ou d'une carte) montre la date et l'heure de publication, puis
  celles de réception. Dix langues.
- **Raccourci « Tout marquer comme lu »** (discussion #40) : Maj+A, réglable
  dans Préférences → Clavier. Il fait ce que fait le bouton « Tout lu » de la
  liste : même confirmation si elle est activée, même « Annuler », et passage
  au flux suivant si l'option « Après Tout marquer comme lu, passer au
  suivant » est allumée (Lecture → Marquer comme lu). Une touche qui demande
  Maj s'affiche désormais avec un ⇧, et les raccourcis continuent de marcher
  avec le verrouillage des majuscules. Dix langues.
- **Consignes de résumé** (issue #41) : dans Préférences → IA,
  l'administrateur peut écrire comment les résumés doivent être rédigés
  (langue, longueur, forme, ton) et attribuer une consigne à chaque compte.
  Exemple : « Résume en français : un TL;DR, puis 3 à 5 points clés. » Un
  compte sans consigne garde les résumés d'avant, et rien n'est refait par la
  mise à jour. Avec une consigne, le réglage « Longueur du résumé » du compte
  se grise : la consigne décide. FriRSS garde ses propres règles autour du
  texte de l'administrateur (une page web peut cacher des phrases adressées à
  l'IA), et l'écran l'explique. La consigne de traduction ne change pas. Dix
  langues.

- **Une adresse par article** (issue #45) : l'adresse du navigateur suit
  l'article ouvert. Mettez-la en favori ou ouvrez-la depuis une autre
  application : elle rouvre cet article, par exemple
  `/?article=1766000000000000`. Ce n'est pas un partage : le lien n'ouvre
  l'article que pour vous, connecté à votre FriRSS. Avec plusieurs serveurs,
  l'adresse nomme le serveur et FriRSS bascule dessus (« Serveur … ouvert »).
  Un article introuvable le dit (« Article introuvable »), un échec réseau
  aussi (« Impossible d'ouvrir l'article »). Hors ligne, l'adresse d'un article gardé sur
  l'appareil l'ouvre aussi. Les boutons Précédent / Suivant du navigateur ne
  changent pas. Dix langues.

## Corrigé

- **Images très hautes** (issue #46) : une image au moins deux fois et demie
  plus haute que large (une longue infographie, par exemple) n'est plus
  réduite à un filet illisible par la limite de hauteur des images : elle garde
  sa largeur, sans dépasser la colonne, et se lit en défilant, comme sur le
  site. Les autres images ne changent pas.

- **Derrière un portail de connexion** (issue #47, Cloudflare Access par
  exemple) : quand la session du portail expirait, l'application installée
  restait sur sa copie, sans données à jour ni page de connexion. FriRSS
  recharge maintenant la page une fois pour que le portail montre sa
  connexion, puis revient où l'on était (le lien d'un article ouvert est
  gardé) ; s'il refuse encore, un message propose de se reconnecter. L'adresse
  de retour du portail n'est plus interceptée par l'application. Un navigateur
  déjà bloqué avec la 1.11.x doit effacer une fois les données du site pour
  recevoir la mise à jour. Quand le portail répond par sa page de connexion ou
  renvoie vers un autre site, les gestes faits hors ligne ne sont plus perdus :
  ils attendent la reconnexion. L'application s'ouvre au lieu d'afficher un
  écran d'erreur, et la page du portail ne prend plus la place d'un article
  complet.

- **Articles en arabe, persan ou hébreu** : dans un article écrit de droite à
  gauche, un paragraphe qui commence par un mot latin (« Meta », « iPhone »)
  s'affiche maintenant de droite à gauche, et les listes, les citations et les
  images seules se placent à droite ; le code et les noms latins des tableaux
  se lisent de gauche à droite. La traduction en français d'un article arabe
  s'affiche de gauche à droite. Les titres de la liste ne changent pas.

- **« Marquer lu au défilement » fiable** : l'option ne marquait plus rien
  après être passé à une vue du même nombre d'articles ou après un changement
  d'ordre. À l'inverse, passer en Grille marquait lus, sans rien dire, tous les
  articles à l'écran, et une liste qui bougeait seule (vue Non lus relue, liste
  élargie en refermant l'article sur tablette) pouvait marquer des articles
  jamais lus. Un article n'est plus marqué que si vous avez vraiment fait
  défiler la liste au-delà de lui.

- **Changer l'ordre ouvre la liste en haut** : passer de « Récents d'abord » à
  « Anciens d'abord » (ou changer « Trier par ») gardait la position de
  défilement de l'autre ordre, et les premiers articles restaient cachés.
  Chaque ordre garde maintenant sa propre position, et revenir à l'ordre
  précédent reprend sur l'article qui était en haut de l'écran.

- **Article complet** : la BD de xkcd revient (elle était remplacée par
  l'habillage du site), le blog de Docker ne perd plus une phrase, les
  vidéos `<lite-youtube>` (blog de Simon Willison) s'affichent, et la photo
  d'en-tête d'IamExpat n'est plus un cadre vide. Les cartes de lien des
  lettres Ghost reviennent (rubriques « Newswire » et « Security Bulletin » de
  selfh.st), et TechCrunch, qui refusait la demande, s'ouvre de nouveau : FriRSS
  se présente maintenant sous son nom quand il lit une page. Les vidéos
  YouTube du blog de Google s'affichent (13 dans certains billets de Gemini),
  les sections « Documentation » et « Gestion détaillée du document » des
  alertes du CERT-FR reviennent, un intertitre écrit dans son propre lien
  (blog de Node.js, avec son numéro CVE) n'est plus perdu, les bulles d'aide
  des blocs de code (colinhacks.com) ne s'insèrent plus dans le code, une
  adresse e-mail protégée par Cloudflare se lit en clair au lieu de
  « [email protected] », et deux informations d'en-tête (date, durée de
  lecture) ne sont plus collées sans espace. Tom's Hardware ne s'arrête plus
  après trois paragraphes et garde la publication Bluesky qu'il cite ; les 38
  intertitres d'un billet de JFrog ne sont plus vides ; la phrase sur le banc
  d'essai « code-to-video » d'OpenAI revient, et « (opens in a new window) »
  ne s'y lit plus dix fois ; un intertitre de Tailscale qui manquait revient ;
  dans les alertes du CERT-FR, une référence ne se réduit plus à son adresse
  et les cases de leurs tableaux (référence, historique) ne sont plus vides.
  Cliquer un intertitre (JFrog, Node.js, Tailscale, GitHub) n'ouvre plus la
  source dans un nouvel onglet, et un lien vers un passage de l'article
  (sommaire, note) fait défiler le volet jusqu'à lui ; sur Android, il fermait
  l'article. Plusieurs restes de page ne s'ajoutent plus avant ou après le
  texte : le titre répété en tête (Numerama), « Email Newsletter » seul avant
  le chapeau (Smashing Magazine), « Suivez-nous » seul en fin d'article,
  « کپی لینک » avant chaque intertitre (Zoomit), le logo Google en grand (Les
  Numériques), l'encart « READ MORE » d'autres articles (The Register), une
  section affichée deux fois. Pour l'administrateur : la
  version d'extraction change encore, donc les articles complets déjà gardés
  en cache sont refaits une fois, à la prochaine ouverture. Rien à régler.

- **Retour Android sur tablette** (issue #48) : sur une tablette Android
  (Galaxy Tab S9 par exemple), le geste retour depuis un article fermait
  l'onglet ou l'application installée au lieu de revenir à la liste, y compris
  dans la « version bureau » de Chrome. Chaque retour ferme maintenant une
  seule chose (menu, Préférences, tiroir, mode Focus, puis l'article), et
  l'application ne se quitte qu'une fois tout fermé. Sur Android aussi : deux
  retours pendant « Tout marquer comme lu ? » ne quittent plus l'application,
  le menu des langues de traduction ne se referme plus aussitôt ouvert sur une
  tablette à l'horizontale, et un appui long sur un article n'ouvre plus le
  menu de Chrome par-dessus celui de FriRSS en « version bureau ».

- **Mode Focus** : le bouton « Retour » du volet (2 colonnes, grille,
  « Liste ») laissait un écran vide, sans liste ni barre latérale. Fermer
  l'article quitte maintenant le Focus, quel que soit le chemin, et un volet
  Focus vide propose « Quitter le mode Focus ». Sur téléphone, un double
  toucher dans la marge n'allume plus un Focus invisible qui revenait plus
  tard sans article.

- **Dates d'article impossibles** : un article daté au-delà de l'an 275 760
  (ou d'une date écrite dans la mauvaise unité) faisait tomber toute
  l'application sur « Something went wrong », à chaque rechargement, sur
  Chrome comme sur Safari. Une telle date est remplacée par l'heure de
  réception. Un article daté à plus d'un jour dans le futur (un flux qui
  écrit 2031 par erreur) affichait « à l'instant » : il montre maintenant sa
  date.

- **Hors ligne** : relancée sans réseau, l'application n'affichait aucun
  compteur de non-lus ; ils reviennent. Poser puis retirer « À lire plus
  tard » (ou lu, favori, étiquette) hors ligne ne renvoie plus rien au retour
  du réseau : avant, ce geste annulé pouvait effacer ce qu'un autre appareil
  avait posé entre-temps. Les étiquettes de la barre latérale restent aussi
  affichées hors ligne. Des actions restées en attente parce que le réseau
  avait été annoncé revenu trop tôt repartent d'elles-mêmes dans la minute,
  sans rouvrir l'application, et ne sont plus perdues si FriRSS est arrêté
  derrière un proxy inverse au retour du réseau.

- **Serveur lent à répondre** : au bout de cinq secondes, l'application le dit
  et propose « Afficher la liste gardée », au lieu de laisser l'écran vide
  jusqu'à plus d'une minute. La réponse ne bouge rien : un bandeau propose de
  recharger la liste. Tant que cette liste gardée est affichée, « Tout lu » ne
  marque rien et le dit.

- **Mot de passe d'API refusé** : une étoile, une étiquette, « À lire plus
  tard » ou la lecture d'un article revenait comme avant sans un mot. Un message
  le dit.

- **Étiquette créée hors ligne** : elle paraît dans la barre latérale dès son
  envoi, sans rechargement.

- **Firefox hors connexion** : vos flux et vos articles sont là après un
  rechargement.

- **« Charger la suite » ne saute plus d'articles** : au retour sur une vue
  après un favori ou une lecture, et dans « Toutes les étiquettes » quand
  beaucoup d'articles viennent d'arriver.

- **Titres démesurés** : un titre de 2 000 caractères n'était coupé nulle part
  et débordait de l'écran, dans la liste, les cartes et le menu d'article du
  téléphone. Il est borné, sans couper un emoji ou une lettre accentuée en
  deux.

- **Étiquettes** : quand le serveur répondait « trop de requêtes » au
  démarrage, les étiquettes manquaient dans la barre latérale jusqu'au retour
  sur l'onglet ; elles sont relues au relevé suivant. Le menu « Étiquettes » relit la
  liste à chaque ouverture.

- **Ordre ou tri changé sur un autre appareil** : au chargement suivant, la
  liste pouvait rester sur son affichage d'attente, ou dans l'ancien ordre.
  Elle est relue dans le bon ordre.

- **Liens vers d'autres sites** : la touche `o`, le bouton « Ouvrir à la
  source » et le site d'un flux transmettaient l'adresse de votre FriRSS au
  site ouvert. Ils l'ouvrent maintenant sans elle, comme le lien
  « Original ».

- **Sauvegarde** : l'aperçu des réglages du serveur note maintenant
  `FRIRSS_PORT` et `FRIRSS_PROXY_RATE_LIMIT`, et le mot de passe écrit dans
  une adresse est masqué (`redis://:mdp@hôte` devient `redis://:***@hôte`),
  dans le fichier comme dans l'aperçu, même s'il contient un « @ », une
  espace ou « :// ».

- **Réinitialiser un mot de passe** (`scripts/reset-password.js`) : un mot de
  passe collé avec sa touche Entrée restait affiché en clair ; la saisie ne
  montre plus que des `*`. Sans terminal (`docker exec` sans `-it`) ou après
  Ctrl+C, le script sortait comme s'il avait réussi ; il dit maintenant qu'il
  n'a rien changé.

- **L'article complet reste disponible pour chacun** : un seul compte qui
  ouvrait beaucoup d'articles complets à la fois pouvait occuper toute la file
  d'analyse du serveur, et les autres comptes recevaient « occupé ». Un compte
  garde maintenant au plus trois des cinq places (un utilisateur seul lance
  donc trois analyses à la fois, au lieu de cinq), et la dernière place
  libre n'est donnée qu'à un compte qui n'en tient aucune : deux comptes ne
  peuvent plus, ensemble, bloquer tous les autres.

- **Plusieurs serveurs FreshRSS** : après un changement de serveur, « Tous les
  flux » s'ouvrait à la position de défilement de l'autre serveur. Chaque
  serveur garde la sienne. Avec « Non lus partout », changer de serveur
  éteignait aussi le bouton « Non lus » (la liste montrait tout) : le nouveau
  serveur s'ouvre maintenant sur ses non-lus, comme au démarrage. Le choix
  « Non lus » retenu pour un flux ne passe plus à un flux de même numéro sur
  un autre serveur : chaque serveur garde le sien (les choix déjà faits sont
  conservés).

- **« Charger la suite » après un désabonnement** : se désabonner d'un flux
  depuis « Tous les flux » faisait sauter le premier article non lu de la page
  suivante. Dans le tri par publication et la vue des étiquettes, l'article
  peut encore manquer jusqu'au rechargement de la vue.

- **Connexion** : en mode « SSO seul », l'écran ne disait rien quand le SSO
  échouait ou que la session avait été fermée. Un compte désactivé lisait
  « Identifiants incorrects » ; il lit maintenant que son compte est désactivé
  (seulement après le bon mot de passe). Dix langues.

- **Administration › Utilisateurs** : un nom très long sans espace sortait de
  sa carte et de l'écran.

- **Clavier** : annuler la suppression d'une catégorie rend le focus au bouton
  « Supprimer ». Le focus ne tombe plus sur la page après « Renommer » ou
  « Déplacer » (catégories, flux, étiquettes dans les Préférences), après
  « Supprimer la catégorie », après « Se désabonner » (barre latérale), après
  la suppression d'un compte en Administration, ni après le choix d'une langue
  dans « Traduire en… » (le bouton « Traduire » garde aussi le focus pendant
  la demande). Il va à l'élément voisin le plus proche. Tab ferme maintenant
  le menu contextuel d'une ligne et rend le focus à la ligne (le menu restait
  affiché, les raccourcis coupés). Pour un compte sans étiquette, le menu
  « Étiquettes » prend le focus (il fallait dix Tab pour atteindre son champ),
  et la liste d'étiquettes du volet montre son anneau de focus. Après « Tout
  marquer comme lu » avec passage au suivant, ou un flux choisi dans la palette,
  le focus suit le flux ouvert dans la barre latérale.

- **Traductions par l'IA** : le texte traduit ne peut plus changer
  l'apparence de l'application (barre latérale cachée) ni y ajouter des champs
  de formulaire ; il garde sa mise en forme (paragraphes, titres, listes,
  liens, images, code, tableaux).

- **Article complet des pages lourdes en scripts** (issue #43) : une page de
  plus de 2 Mo était refusée, même quand presque tout y est script (articles
  d'iamexpat.ch, 2,1 Mo dont 80 Ko d'article). Au-delà de 2 Mo, le serveur
  retire maintenant les scripts en téléchargeant la page (jusqu'à 10 Mo), et
  la garde si le reste tient en 2 Mo. Une page de plus de 2 Mo de vrai texte
  reste refusée. Rien à régler.

- **« N nouveaux articles » dans le bon sens** (issue #44) : avec « Anciens
  d'abord », le bandeau pointait vers le haut et son clic ramenait au début de
  la liste, alors que les nouveautés sont à la fin. La flèche pointe maintenant
  vers le bas. Si la liste est chargée jusqu'au bout, le clic les ajoute et y
  descend ; sinon le bandeau dit qu'elles sont en fin de liste, et le clic le
  ferme. « Récents d'abord » ne change pas. Dix langues.

- **Compteurs justes après « Tout lu » et un désabonnement** : après un « Tout
  lu » suivi du passage au flux suivant, les non-lus de Favoris et d'À lire
  plus tard restaient faux jusqu'à une minute. Après un désabonnement, le total gris
  d'une étiquette comptait encore les articles du flux retiré jusqu'au
  rechargement ; il se met maintenant à jour tout de suite.

- **Safari : « ↑ N nouveaux articles »** : sur iPhone, iPad et Mac, cliquer le
  bandeau chargeait les articles mais pouvait laisser la liste vers 1 000 px,
  plus bas qu'avant le clic. La liste finit maintenant tout en haut ; un geste
  de défilement ou un clic dans la liste pendant le chargement garde la main
  au lecteur.

- **Longues listes sur Safari** : avec « Marquer lu au défilement » et un
  millier d'articles chargés, chaque article marqué lu faisait redessiner toute
  la liste, et le défilement tombait à deux ou trois images par seconde sur
  iPhone, iPad et Mac. Seule la ligne concernée se redessine maintenant. Une
  erreur rare (« Maximum update depth exceeded ») qui pouvait apparaître dans
  ce cas est corrigée aussi.

- **Recherche** : « l'IA » (apostrophe du clavier) et « l’IA » (apostrophe
  typographique) donnent maintenant les mêmes résultats. En densité Aperçu, le
  mot cherché n'est plus relégué hors des deux lignes du résumé d'une ligne à
  vignette ni d'une carte.

- **La palette trouve « Tout marquer comme lu »** : taper « tout marquer » (le
  nom du raccourci) propose l'action, comme « tout lu » le faisait déjà.

- **Lecteur d'écran** : les boutons « Replier / Déplier la catégorie » de la
  barre latérale disent maintenant de quelle catégorie il s'agit, et un
  article traduit est lu avec la voix de sa langue. L'article complet est lu
  avec la voix de la langue que déclare sa page, sauf si son texte la dément
  nettement ; les boutons de ses vidéos restent dans la langue de
  l'interface.

- **« Contenu RSS » sur un flux sans corps** : après l'article complet, le
  choix « Contenu RSS » d'un flux qui ne livre que des titres laissait un
  squelette de chargement animé sans fin. Le flux (vide) s'affiche maintenant.

- **Résumés sans consigne** : un article ne peut plus écrire une fausse fin de
  bloc (`</ARTICLE >`, `</ article>`, ou sous forme d'entités) pour glisser de
  « nouvelles instructions » au modèle. Un article ordinaire part comme avant
  et rien n'est refait.

- **Restauration d'une sauvegarde** : un fichier JSON imbriqué sur des
  milliers de niveaux dit maintenant « Ce fichier n'est pas une sauvegarde
  FriRSS » au lieu de proposer de réessayer.

- **Déconnexion** : juste après « Se déconnecter », trois requêtes inutiles
  partaient encore vers le serveur et finissaient en erreur 404 dans la
  console. Elles sont arrêtées. Quand c'est le serveur qui ferme la session,
  la reconnexion ouvre le lecteur et non plus les Préférences (après la
  restauration d'une sauvegarde, par exemple), la liste affichée n'est plus
  laissée dans le stockage hors ligne du navigateur, et revenir sur l'onglet
  ou tirer pour rafraîchir ne lance plus de lecture vouée à l'échec.

- **Article complet, textes qui manquaient** : les notes de bas de page
  s'affichent à la fin de l'article, les prix des guides d'achat de Frandroid
  et les noms des produits des Numériques, de Zoomit et de Frandroid
  reviennent, comme les
  intertitres qui commencent par « Comment… ». Un chapeau suivi du seul nom de
  l'auteur, ou un montant écrit dans un lien, ne disparaît plus. La mention
  publicitaire des Numériques et l'encart « Livres blancs » du Monde
  Informatique ne coupent plus le texte, un paragraphe de Wikipédia ne
  s'affiche plus deux fois, et le titre ne se répète plus en tête des articles
  en arabe, en russe ou en japonais. Dans les tests des Numériques, la note
  s'écrit (« 4,5 sur 5 ») au lieu d'une longue colonne d'étoiles.

- **Listes d'un article** : elles retrouvent leurs puces et leurs numéros.

- **Flux Reddit** : la photo d'une publication s'affiche en grand, au-dessus du
  texte.

- **Dans l'article** : toucher un appel de note mène à la note et y reste, même
  si des images se chargent encore. Une image à zones cliquables s'ouvre dans un nouvel
  onglet, un lien vide ne recharge plus FriRSS, un nom de fichier n'est plus
  affiché comme auteur, et la barre d'une citation arabe est du bon côté. En
  balayant, l'article suivant montre tout de suite ses étiquettes. Au clavier,
  ← et → font défiler un tableau large au lieu de changer d'article. Dans la
  liste, l'aperçu ne colle plus deux paragraphes. Un bloc de code dans une case
  de tableau garde ses retours à la ligne.

- **Noms d'étiquettes et de catégories** : une étiquette ou une catégorie
  nommée « constructor » ou « toString » remplaçait toute l'application par un
  message d'erreur. Tous les noms sont maintenant acceptés.

- **Étiquettes supprimées ou renommées** : une étiquette supprimée ne
  réapparaît plus, une étiquette renommée garde sa place dans votre ordre, et
  un renommage fait sur un autre appareil se voit aussi dans l'article ouvert.
  Si une action faite hors ligne recrée une étiquette supprimée ou renommée
  ailleurs, FriRSS le dit et mène à la gestion des étiquettes.

- **Mot de passe FreshRSS corrigé** : la liste, les flux et les compteurs se
  rechargent seuls. « Rafraîchir » ne dit plus « À jour » quand FreshRSS a
  refusé la connexion ou n'a pas répondu.

- **« Annuler »**, après « Tout lu », n'est plus chassé de l'écran par d'autres
  messages.

- **Compteurs hors ligne** : relancée sans réseau, l'application tient compte
  de tout ce qui a été lu avant de la fermer, et garde les totaux de Favoris et
  d'« À lire plus tard ».

- **Plusieurs comptes dans le même navigateur** : un compte pouvait recevoir,
  et enregistrer sous son nom, les réglages du compte précédent (titre, logo,
  ordre des catégories et des étiquettes, catégories de favoris). Chaque
  compte garde maintenant les siens, même avec deux onglets, et un compte neuf
  part des réglages d'origine. Un réglage changé hors ligne juste avant une
  déconnexion part à la connexion suivante au lieu d'être perdu.

- **Réglages derrière un portail** : quand le portail répondait par sa page de
  connexion, les réglages du compte pouvaient être remplacés sur le serveur.
  Et l'application n'accuse plus le mot de passe FreshRSS quand c'est la
  session du portail qui a expiré.

- **Thème Night** : il garde son violet « À lire plus tard » après un
  rechargement.

- **Icônes des flux** : après une longue coupure, elles reviennent
  d'elles-mêmes dès que le réseau est rétabli.

- **Fournisseurs d'IA** : après une suppression, le clavier reste à sa place,
  et le message « Champs obligatoires » disparaît dès la saisie.

- **Textes** : trois messages citaient des onglets de Préférences qui
  n'existent plus (dix langues) ; un nom de section est corrigé en chinois et
  deux phrases en allemand.

- **Tablette à l'horizontale** : le bas de la barre latérale et la dernière
  ligne d'un article étaient coupés par la barre du navigateur. Tout est
  visible. Sur iPad, tourner l'écran avec un article ouvert ne pousse plus le
  bouton « + » hors de la barre.

- **Retour Android après un rechargement** : un rechargement ne laisse plus de
  Retour sans effet.

- **Tourner l'appareil** garde la place dans l'article au lieu de revenir au
  début.

- **Un onglet resté ouvert pendant une mise à jour** : ouvrir les Préférences y
  affichait un écran d'erreur. La page se recharge maintenant une fois, seule,
  et rouvre l'article ; un texte en cours de saisie n'est jamais perdu, un
  message propose alors de recharger.

- **Tiroir du téléphone** : toucher la vue déjà affichée le ferme, et une bande
  grise ne reste plus au bord de la liste.

- **Au retour sur l'onglet**, la ligne que vous lisiez ne glisse plus quand des
  articles arrivent au-dessus. Après un changement de serveur, un rechargement
  rouvre bien la vue affichée. La mention « Échap : Retour à la grille » suit
  la disposition du flux.

- **Gestes faits hors ligne** : après une longue lecture hors ligne (plus de
  600 gestes), tout arrive chez FreshRSS ; la fin de la file se perdait. Ouvrir
  FriRSS pendant que son conteneur, ou celui de FreshRSS, est recréé derrière un
  proxy inverse ne perd plus rien non plus.
- **Favoris d'un flux** : toucher ★ sur un petit flux ne met plus son compteur
  de non-lus à 0.
- **Raccourcis** : sur Mac, dans Safari et Firefox, changer un raccourci à la
  souris enregistre bien la touche tapée. Une touche d'accent seule ne peut plus
  devenir un raccourci par erreur.
- **Saisie en chinois, japonais ou coréen** : Entrée et Échap servent d'abord à
  la saisie en cours, plus à la palette ni aux renommages.
- **Articles** : des passages qui disparaissaient sur certains sites
  s'affichent, une liste d'une seule ligne commençant par « 10-year » garde sa
  puce, un encadré « dialogue » ne recouvre plus le texte, et un article ne
  lance plus de son tout seul.
- **iPhone tenu couché** : l'îlot ne recouvre plus les boutons, les vignettes
  ni la fin des lignes.
- **Fermer une recherche** ramène la liste à l'endroit où vous l'aviez laissée.
- **Tablette, disposition bureau** : le bouton « + » pour ajouter un flux n'est
  plus caché derrière la liste.
- **App installée** : le logo du menu garde sa marge sous l'heure, sur iPhone et
  sur iPad.
- **« Ajouter un serveur »** : sur ordinateur et tablette couchée, le menu des
  Préférences ne passe plus par-dessus la fenêtre. Un clic dans le champ du mot
  de passe pouvait changer d'onglet. Sur Android, Retour ferme cette fenêtre
  sans fermer les Préférences.
- **Lecteurs d'écran** : une connexion refusée est annoncée.
- **Hors ligne** : fermer l'app juste après avoir fait des centaines de gestes
  n'en perd presque plus.
- **Connexion SSO** alors qu'un autre compte était ouvert : vous arrivez sur
  votre propre serveur, et non sur une erreur.
- **Non lus** : charger la suite ne saute plus d'article quand le dernier
  affiché a été lu (FreshRSS 1.31.0 ou plus ancien).
- **Garder sa place** : changer l'affichage de la liste (Aperçu, Standard,
  Compact) garde l'article que vous aviez en haut, et tourner l'appareil
  pendant qu'une recherche se ferme ne fait plus perdre la place.
- **Android** : Retour ferme la recherche au lieu de quitter FriRSS.
- **Vidéo YouTube** : elle continue quand vous tournez votre téléphone ou votre
  tablette.
- **Article complet** : un échec s'affiche là où vous lisez, sans perdre votre
  place. Une page « Ask HN » de Hacker News donne la question entière, sans la
  liste d'auteurs, et l'appel à s'abonner de Numerama ne ferme plus ses
  récapitulatifs. Un « {} » vide ne s'affiche plus avant le titre
  (conflagrate.software).
- **Vignettes** : un bouton « Tweet » ne sert plus d'image aux articles de
  Slashdot.
- **Mise en page** : dans les Préférences, chaque interrupteur est aligné sur son
  texte ; le bouton « + » reste visible quand la barre latérale est étroite ;
  sur un téléphone, quand trois colonnes ne laissent pas la place de lire,
  FriRSS en affiche deux ; le réglage ne change pas.
- **Safari sur iPhone** : la bande de l'heure suit un changement de thème sans
  recharger la page.

## Sécurité

- **Bibliothèques mises à jour** : `axios`, `domutils`, `css-what` et `semver`
  passent aux versions qui corrigent les failles annoncées en décembre 2026.
  L'image passe à Node 26.15.1, qui corrige une faille critique de Node.
- **Connexion SSO** : un lien piégé ne peut plus fermer votre session ni vous
  connecter au compte d'un autre.
- **Adresse d'un serveur** : une adresse qui contient un nom et un mot de passe
  est refusée, et le jeton de relève n'apparaît plus dans un message d'erreur.
- **Journal du conteneur** : l'adresse des articles lus n'y est plus gardée.
- **Requêtes et sauvegardes piégées** : le serveur y résiste mieux, et l'aperçu
  d'une sauvegarde masque aussi un mot de passe Redis écrit en paramètre ou sans
  schéma.
- **Adresses réservées** : le serveur refuse aussi d'appeler `192.0.0.0/24` (où
  Oracle Cloud place ses métadonnées) et les adresses à partir de `224.0.0.0`.
- **Première installation** : une restauration lancée en même temps que la
  création du premier compte ne peut plus remplacer ce compte.
