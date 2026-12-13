# 1.11.5 — en préparation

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

- **Trier par date de publication** : nouveau réglage « Trier par » dans
  Préférences → Lecture (date de réception ou date de publication). Avec la
  date de publication, un article arrivé en retard se range à sa date, pas en
  haut de la liste ; vaut pour « Récents d'abord ». Quand la liste reste dans
  l'ordre de réception (« Anciens d'abord », par exemple), une ligne
  « Ordre de réception » en tête de liste le dit. Dix langues.
- **L'heure exacte au survol** : sur la souris, survoler l'heure d'une ligne de
  la liste (ou d'une carte) montre la date et l'heure de publication, puis
  celles de réception. Dix langues.
