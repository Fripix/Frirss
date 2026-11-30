# 1.11.1 — en préparation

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

- **Enregistrer sur Instapaper** (discussion #36). Bouton « Enregistrer sur
  Instapaper » dans le volet de lecture (après « Partager », dans la feuille
  « … » au doigt, et dans la palette de commandes), masquable comme les autres
  dans Mise en page. Il n'apparaît que pour un compte qui a branché son jeton
  personnel dans Préférences → Compte → Instapaper : on crée une application
  sur son compte Instapaper (un titre suffit), on clique « Generate access
  token », on colle le jeton. Le jeton est vérifié avant d'être gardé, chiffré
  en base, jamais renvoyé au navigateur ; « Déconnecter » l'oublie. Seul le
  serveur parle à Instapaper, et ne lui envoie que l'adresse (débarrassée des
  marqueurs de suivi `utm_*`, `fbclid`…) et le titre de l'article : rien d'Instapaper ne se charge dans le navigateur. La sauvegarde
  emporte le jeton. Chaînes ajoutées : famille `instapaper.*`,
  `preferences.toolbars.items.instapaper`, `preferences.shortcuts.instapaper`.
  Raccourci clavier **`i`** (réassignable dans Préférences → Clavier) : il
  n'agit qu'une fois le jeton branché, sinon la touche reste au navigateur.

## Corrigé

- **Nom du flux coupé dans l'en-tête de l'article** (ordinateur) : avec une
  colonne de lecture étroite, la source devenait « CLO… » en même temps que
  l'auteur. C'est maintenant l'auteur qui se coupe d'abord ; le nom complet de
  la source s'affiche au survol.
- **Vignettes presque blanches en thème sombre** pendant leur chargement, dans
  la liste : elles prennent le gris de survol du thème, comme dans la grille.
- **Titres arabes, persans ou hébreux alignés à gauche dans la liste** : ils
  s'alignent à droite, comme dans l'article ouvert (titre et résumé).
