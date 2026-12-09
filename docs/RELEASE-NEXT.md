# 1.11.4 — en préparation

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

## Amélioré

- **Lecture de l'article** : les légendes d'image sont plus petites et grisées,
  et ne se collent plus au paragraphe qui suit ; un titre long se répartit sur
  des lignes de longueur voisine au lieu de finir par un mot seul ; les sigles
  et dates que certains sites soulignaient en pointillé ne le sont plus.
- **Petits logos dans les vignettes** : un logo trop petit pour la vignette
  s'affiche à sa taille, centré, au lieu d'être agrandi et flou (liste et
  grille).
- **Vidéos dans l'article** : une vidéo qui annonce ses dimensions garde son
  format quand la colonne est plus étroite, sans bandes noires au-dessus et
  au-dessous.
- **« Mode Focus (article seul) »** remplace « Mode Focus (pleine largeur) »,
  dans toutes les langues : le mode masque la barre latérale et la liste, mais
  la colonne de lecture limitée, si elle est activée, reste limitée.
- **Chargement de la liste** : les lignes d'attente prennent la forme du mode
  choisi (vignette à la taille réglée en Aperçu, sans vignette en Standard, une
  seule ligne en Compact) : la liste ne saute plus quand les articles arrivent.
- **Préférences sur petit écran** : un libellé long de curseur passe à la
  ligne au lieu d'être coupé (en italien à 320 px, « Larghezza della
  colonna »). La section « Grille » est annoncée comme un groupe par les
  lecteurs d'écran.
- **Config nginx personnalisée** : si `FRIRSS_PORT` ne peut pas s'appliquer à
  une config nginx montée par vos soins, le conteneur s'arrête avec un message
  clair au lieu de passer « unhealthy » sans explication.

## Corrigé

- **Images déformées dans l'article** (issue #39) : une image dont la balise
  annonce de mauvaises dimensions (par exemple `width="1600" height="1200"`
  pour une image de 1600 × 889) s'affichait étirée. FriRSS réserve toujours sa
  place pendant le chargement, mais une fois l'image arrivée, c'est son vrai
  format qui compte, comme dans FreshRSS.
- **Titre de « Toutes les étiquettes » après un changement de langue** : il
  restait dans l'ancienne langue jusqu'au prochain changement de vue, et même
  après un redémarrage. Il suit désormais la langue choisie.
