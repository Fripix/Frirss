/**
 * Version de l'extraction d'articles. À MONTER chaque fois que le résultat de
 * l'extraction change pour une même page (`server/extract.ts`, ou son repli
 * navigateur `src/utils/extractContent.ts`).
 *
 * Elle entre dans la clé du cache Redis des extraits (`extractKey`) : un
 * extrait gardé par l'algorithme précédent n'est plus relu, il expire avec
 * `CACHE_TTL`. Sans elle, l'avis tronqué d'avant L-04/A-1 restait servi
 * jusqu'à 24 h, et le navigateur le recopiait dans son propre cache (A-2).
 *
 * Même valeur que `src/lib/extractVersion.ts` (le cache du navigateur) : le
 * serveur et le client ne partagent pas de code, `server/test/cache.test.ts`
 * vérifie qu'elles ne divergent pas.
 *
 * 1 : jusqu'à la 1.8.x (implicite, absent des clés et des extraits).
 * 2 : 1.9.0 — seuil de Readability à 500 (L-04), seconde passe sur le
 *     conteneur principal (A-1).
 * 3 : 1.9.0 — blocs étrangers (pied, rail, formulaires, fil d'Ariane,
 *     commentaires, « Related », crédits) retirés avant toute passe (M-04) :
 *     les extraits v2 pollués sont refaits.
 * 4 : 1.9.0 — la seconde passe n'est retenue que si elle rend 1,5 fois plus
 *     de texte (N-1) : les extraits v3 qui portaient un encart produit ou une
 *     ligne promotionnelle (Numerama) sont refaits.
 * 5 : 1.9.0 (troisième round) — images paresseuses résolues et boutons
 *     d'agrandissement déballés (A1), nouvelles familles de blocs étrangers
 *     (A3 : publicités, affiliation, formulaire d'abonnement, repli CodePen,
 *     colonne `#secondary`) : les extraits v4 aux images en cadre blanc ou
 *     encombrés de ces blocs sont refaits.
 * 6 : 1.9.0 (troisième round, suite) — corps réparti en blocs cousins réuni
 *     avant Readability (Ars Technica : chapeau perdu, ou notice de l'auteur
 *     et compteur de commentaires ramassés) ; termes de taxonomie
 *     (`tag-*`, `category-*`) ignorés et billet jamais jugé « court » (un
 *     billet WordPress court étiqueté `pwa` ou `ads` sortait entier) ; seuls
 *     les boutons d'agrandissement déballés (les icônes entraient) : les
 *     extraits v5 sont refaits.
 * 7 : 1.9.0 (vérification du troisième round, R3V-01) — la réunion du corps
 *     réparti est tout ou rien par `<article>`, et jamais d'une cellule de
 *     tableau à l'autre : les extraits v6 de Clubic réduits à un morceau du
 *     milieu (chapeau, moitié du texte et images perdus) sont refaits.
 * 8 : 1.9.0 (quatrième round) — un bloc invisible pour Readability
 *     (`noscript`, `[hidden]`, `aria-hidden`, `display:none`…) n'entre plus
 *     dans la réunion du corps réparti (B-01 : extraits v7 vides ou doublés) ;
 *     intertitres, images légendées et contenus intégrés entre deux blocs ne
 *     coupent plus la réunion (A4-01 : Clubic réduit à son dernier bloc) ;
 *     une liste seule est remise dans son article (A4-02 : gros avis du
 *     CERT-FR réduits à leurs références) ; voile de consentement, encart
 *     payant et bouton « retour en haut » retirés (A4-03). Rien n'ayant été
 *     déployé entre ces correctifs, une seule montée.
 * 9 : 1.9.0 (relecture des correctifs du quatrième round) — document
 *     complété comme le ferait le navigateur (`<head>` jamais fermé, contenu
 *     hors de `<body>` : RX-01) ; règles du voile, du bouton « retour en
 *     haut » et de l'encart payant resserrées (RX-02 à RX-04) ; voile de
 *     consentement retiré APRÈS Readability (V2-02 : les extraits v8 de
 *     Numerama avaient perdu leurs tweets intégrés). Les extraits v8 servis
 *     à l'instance de développement sont refaits.
 * 10 : 1.9.0 — rien n'est retiré d'un `<pre>` ni d'un `<code>`, et un
 *     contrôle posé dans du code (`<button>` Twoslash) devient son texte
 *     (REG-219 : un exemple entier perdu sur le blog de Node.js, un
 *     identifiant du code dès la 1.8.0) : les extraits v9 sont refaits.
 * 11 : 1.9.0 — garde de non-perte : ce que la page lue intacte garde dans le
 *     conteneur de l'article, avant le corps (chapeau, image et légende
 *     d'en-tête — The Verge, Ars Technica, blog de Google : REG-220), ou
 *     après lui quand le résultat est sous le seuil (REG-221), est remis ; et
 *     le sommaire de l'article n'est plus retiré (REG-222) : les extraits v10
 *     sont refaits.
 * 12 : 1.9.0 — deux exemplaires d'un même bloc qui se suivent n'en font plus
 *     qu'un (chapeau et photo d'en-tête de The Verge, une fois par mise en
 *     page : REG-225 ; légende de la visionneuse d'Ars Technica : REG-226) ;
 *     la garde de non-perte ne remet jamais ce que la page masque, ni une
 *     image que le résultat montre déjà à une autre taille : les extraits v11
 *     sont refaits.
 * 13 : 1.9.0 — la garde de non-perte ne relit plus la page intacte (le
 *     témoin) : la page vérifie Readability. Ce que le conteneur de l'article
 *     porte et que le résultat ne lit pas y est remis, sur preuve (JSON-LD,
 *     description), dans l'en-tête, dans un trou du corps, dans la suite de
 *     même gabarit (REG-229 à REG-231 : le corps entier des billets de
 *     Docker, les chapeaux de The Verge, la suite des dossiers de Clubic) ;
 *     un encadré dans le fil du texte n'est plus retiré (REG-232) ; une vidéo
 *     paresseuse prend son adresse (REG-233) : les extraits v12 sont refaits.
 * 14 : 1.9.0 — les médias de l'article : la question d'un `<details>` revient
 *     avec sa réponse (REG-239), une `<picture>` sans `<img>` prend celle de
 *     son `<noscript>` (REG-240), une vidéo intégrée derrière un voile prend
 *     son `data-src` (REG-241), un élément personnalisé montre la vidéo ou la
 *     citation de ses attributs (REG-242), un aperçu flou prend sa plus grande
 *     variante (REG-243), l'image d'en-tête dans un lien d'agrandissement
 *     revient (REG-244) : les extraits v13 sont refaits.
 * 15 : 1.9.0 — les photos et légendes d'un dossier rangées entre deux blocs
 *     de la suite du corps reviennent, et la légende d'une photo remise
 *     revient avec elle, même un crédit répété (REG-246) ; le logo du bouton
 *     « source préférée » de Google ne passe plus dans l'article (REG-247) :
 *     les extraits v14 sont refaits.
 * 16 : 1.12.0 — une page de plus de 2 Mo ne perd plus de texte quand
 *     « <script » est écrit hors d'un vrai script (valeur d'attribut,
 *     `<title>`, `<textarea>`, `<style>` : #43) ; un paragraphe dont le lien
 *     écrit sa propre adresse revient dans le corps (Docker, #6) ; la vidéo
 *     d'un `<lite-youtube>` est montrée (#17) : les extraits v15 sont refaits.
 * 17 : 1.12.0 — les noms d'attributs de la page sont lus en minuscules, comme
 *     le navigateur : le `srcSet` relatif d'un site Next.js devient absolu
 *     (photo d'en-tête cassée d'IamExpat), et le `srcset` d'une image remise
 *     par la garde n'est plus coupé à ses virgules (REG-343) : les extraits
 *     v16 sont refaits.
 * 18 : 1.12.0 (campagne r2) — les cartes de lien de Ghost (`kg-bookmark-card`)
 *     que Readability retire reviennent (selfh.st) ; un script retiré d'une
 *     page de plus de 2 Mo ne recolle plus le texte qui l'entoure
 *     (« 3<<script>…</script>Bob said… ») : les extraits v17 sont refaits.
 * 19 : 1.12.0 (campagne r3) — la vidéo d'un lecteur YouTube `video-id` (blog
 *     de Google) est montrée ; les sections qui suivent le corps sous un
 *     intertitre du corps reviennent (CERT-FR) ; l'intertitre écrit dans son
 *     ancre revient (Node.js) ; les infobulles Twoslash au survol sortent du
 *     code ; les adresses e-mail protégées par Cloudflare se lisent ; deux
 *     éléments d'en-tête remis ne se collent plus, et la date « petit écran »
 *     de Bulma ne double plus la date : les extraits v18 sont refaits.
 * 20 : 1.12.0 — un paragraphe `aria-hidden` que la page montre revient (Tom's
 *     Hardware) ; l'intertitre écrit dans son ancre `aria-hidden` garde son
 *     texte (JFrog Research) ; le texte réservé aux lecteurs d'écran d'un lien
 *     ne compte plus dans la part des liens (OpenAI) ; un bloc d'une section
 *     remise revient entier (CERT-FR) : les extraits v19 sont refaits.
 * 21 : 1.12.0 (campagne r2) — la citation Bluesky `aria-hidden` de Tom's
 *     Hardware revient ; un intertitre que le texte cite (Tailscale) aussi ;
 *     ni intertitre seul sur des liens (« Suivez-nous », « Email
 *     Newsletter »), ni seconde copie d'une section, ni `<h1>` du titre écrit
 *     avec des entités (Numerama) ; une case courte ne sort plus seule
 *     (CERT-FR) ; une ancre dont la cible est dans l'article y reste, sa
 *     cible comprise (Home Assistant) ; ni « (opens in a new window) »
 *     (OpenAI), ni infobulle au survol (Zoomit), ni logo « favoris » de
 *     Google (Les Numériques). Relecture comprise, rien n'ayant été déployé
 *     entre-temps : une seule montée. Les extraits v20 sont refaits.
 * 22 : 1.12.0 (vérification de la campagne r2) — l'encart « READ MORE » de
 *     The Register (articles de la même rubrique) ne s'affiche plus avant le
 *     texte : les extraits v21, servis à l'instance de test, sont refaits.
 * 23 : 1.12.0 (campagne r3) — un chapeau en intertitre suivi seulement de liens
 *     reste, comme le texte d'un lien dont la version visible est
 *     `aria-hidden` ; les prix écrits deux fois de Frandroid se lisent ;
 *     des intertitres et des notes de bas de page reviennent ; rien ne tombe
 *     plus dans un sommaire replié ; l'encart « Livres blancs » et le libellé
 *     « Publicité, votre contenu continue ci-dessous » sortent, comme le titre
 *     répété en arabe ou en russe et un paragraphe doublé de Wikipédia : les extraits v22 sont refaits.
 * 24 : 1.12.0 (vérification de la campagne r3) — un prix remis ne se colle plus au
 *     nom ni au lien voisin (« O2Feel JIM1 699,00 € », Frandroid) : les extraits
 *     v23, servis à l'instance de test, sont refaits.
 * 25 : 1.12.0 — la planche d'étoiles des Numériques, montrée entière, devient la
 *     note que la page écrit, et le nombre seul au-dessus du chapeau sort ; le
 *     nom d'un produit écrit en lien dans sa fiche revient à côté d'elle
 *     (Zoomit, Frandroid) : les extraits v24, servis à l'instance de test,
 *     sont refaits.
 * 26 : 1.12.0 — un prix remis revient avec l'intertitre de sa fiche et le nom du
 *     produit, même quand une phrase de l'article dit déjà cet intertitre
 *     (« Le moins cher », Frandroid) : les extraits v25, servis à l'instance de
 *     test, sont refaits.
 * 27 : 1.12.0 — un prix ou une note écrit deux fois dans un lien qui dit autre
 *     chose (« chez Untel à 349,00 € ») se lit : les extraits v26, servis à
 *     l'instance de test, sont refaits.
 * 28 : 1.12.0 — l'appel « S'abonner à Numerama+ » ne ferme plus les
 *     récapitulatifs de Numerama ; une page de Hacker News donne le texte de
 *     la question, pas des auteurs sans leur texte ; des accolades vides
 *     avant le titre n'ouvrent plus l'article (conflagrate.software) : les
 *     extraits v27, servis à l'instance de test, sont refaits.
 * 29 : 1.12.1 — les formules mathématiques (MathML) s'écrivent en texte dans
 *     l'extrait gardé par le navigateur, qui les effaçait : les extraits v28
 *     ont des trous dans leurs phrases, ils sont refaits. Avec elles, la
 *     dernière phrase des articles du blog de GitHub, et le corps de ceux de
 *     Docker hors du lien d'une carte ; une vidéo donnée dans un `<noscript>`.
 * 30 : 1.12.1 — les photos marquées `data-nosnippet` que Readability retire
 *     reviennent (carrousel d'OpenAI) : les extraits v29, servis à l'instance de
 *     test, sont refaits.
 * 31 : 1.12.1 — un mot de la phrase écrit dans un bouton se lit, et un
 *     intertitre fermé par la balise d'un autre niveau n'avale plus le texte
 *     qui suit : les extraits v30, servis à l'instance de test, sont refaits.
 */
export const EXTRACT_VERSION = 31;
