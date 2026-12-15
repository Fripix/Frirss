# Raccourci « Tout marquer comme lu » (discussion #40)

## Intention

Un lecteur parcourt les titres d'un flux sans ouvrir les articles. Il veut une touche
pour tout marquer comme lu et passer au flux suivant. Le bouton « Tout lu », la
commande de la palette et l'option « Après Tout marquer comme lu, passer au suivant »
(issue #35) existent déjà : il ne manque que la touche directe.

## Décidé par le propriétaire (15 décembre 2026)

- Un raccourci réglable « Tout marquer comme lu », **Maj+A** par défaut.
- Il fait exactement ce que fait le bouton : même confirmation si elle est activée,
  même annulation, même passage au suivant si l'option est allumée.
- Il n'agit que là où le bouton existe (pas dans Favoris ni À lire plus tard) ;
  ailleurs la touche reste au navigateur. Une touche maintenue ne relance rien.
- Listé dans Préférences → Clavier et dans l'aide-mémoire ; pas dans la barre de
  raccourcis du bas (pleine).
- Une lettre qui demande Maj s'affiche « ⇧A » : aujourd'hui `a` et Maj+A s'affichent
  tous deux « A ».

## Approches

1. **Faire exécuter par la liste sa propre commande** (retenue) : le raccourci passe
   par le mécanisme que la palette utilise déjà (`toolbarCommands.ts`). Aucune
   condition recopiée, aucune seconde confirmation à tenir.
2. Appeler le store directement : il faudrait recopier la confirmation, le cas hors
   ligne et la règle « pas dans Favoris ». Écartée.

## Choix du constructeur

- La casse d'une lettre suit la touche Maj et non le verrouillage des majuscules, au
  déclenchement comme dans l'éditeur de raccourcis. Sans cela, verrou allumé, un
  simple `a` vaudrait Maj+A.
- Un compte qui a déjà donné Maj+A à une autre action garde son réglage : le nouveau
  raccourci arrive sans touche (règle existante).

## Tests

Touche, répétition, verrou des majuscules, vue sans « Tout lu », modificateurs, touche
réassignée, touche par défaut déjà prise, affichage « ⇧A ».
