# 1.11.3 — en préparation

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

- **Toutes les étiquettes** (discussion #7) : cliquer sur le nom de la section
  « Étiquettes » de la barre latérale ouvre une seule liste avec tous les
  articles qui portent au moins une étiquette, comme une catégorie ouverte. La
  flèche à gauche replie la section (avant, le nom ne faisait que replier).
  Chaînes ajoutées : `sidebar.allLabels`, `sidebar.expandLabels`,
  `sidebar.collapseLabels`.
- **Icône du flux dans l'article** (issue #38) : l'en-tête de l'article ouvert
  montre l'icône du site devant le nom du flux, comme la barre latérale et la
  liste, sur ordinateur et sur téléphone.

## Corrigé

- **Changement de compte sans déconnexion** : quand un retour de connexion SSO
  ouvre la session d'un autre compte alors que le navigateur gardait encore la
  précédente, les choix IA (résumé automatique, fournisseurs, avertissements de
  coût déjà vus) et la connexion Instapaper du compte précédent sont désormais
  oubliés, comme après une déconnexion. Le même utilisateur qui se reconnecte
  garde ses réglages. Une réponse Instapaper revenue après le changement de
  compte est ignorée.

## Sécurité

- **DOMPurify 3.5.1** (avant 3.4.17), la bibliothèque qui nettoie le HTML des
  articles : corrige GHSA-qm7q-q8h9-jg8q et GHSA-hrxw-jjj6-2g2j, deux
  contournements de l'option `SAFE_FOR_TEMPLATES`. FriRSS n'utilise pas cette
  option (`src/lib/parsedDocument.ts`) : il n'était pas exposé ; la mise à jour
  remet à zéro l'audit des dépendances et le scan de l'image.
