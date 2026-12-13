# Tri par date de publication, en option — plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal :** un réglage « Trier par : date de réception / date de publication » ; avec la seconde et « Plus récents d'abord », la liste est exactement dans l'ordre des dates, sans que rien ne bouge dans ce qui est déjà affiché (issue #42).

**Architecture :** tout se passe dans le navigateur. Une lecture virtuelle derrière `getStreamContents` (modèle : « Toutes les étiquettes ») trie chaque page reçue de FreshRSS et retient en réserve les articles dont la place n'est pas encore sûre ; la suite opaque porte les identifiants retenus. L'ordre d'une vue gagne une troisième valeur, `published`, qui entre dans la clé des listes gardées : le compilateur désigne ainsi chaque endroit qui suppose l'ordre des identifiants.

**Tech Stack :** React 19, TypeScript, Zustand (`src/stores/feedStore.ts`), axios (`src/api/feeds.ts`), vitest. Aucun changement côté serveur.

**Spec :** `docs/superpowers/specs/2026-12-12-publication-date-sort-design.md` (commit 0379d5ad). La lire avant chaque tâche.

## Global Constraints

- Avec « date de réception » : mêmes requêtes, même ordre, mêmes clés de liste qu'avant. Tout test existant reste vert sans être modifié, sauf mention.
- `PAGE_SIZE` reste 50 ; aucune variable d'environnement, aucun fichier sous `server/`.
- Valeurs de la spec : au moins **20** articles rendus par étape tant qu'une suite existe ; réserve plafonnée à **2 000** ; tailles de lecture quand rien ne sort : **50, 200, 1 000**.
- « Plus anciens d'abord » reste en ordre de réception, quel que soit le réglage.
- Jamais de page vide accompagnée d'une suite.
- Interface en dix langues (`src/locales/*.json`) ; texte source en français et en anglais ci-dessous, les huit autres traduits à l'identique de sens.
- Tout JSX ou CSS nouveau passe d'abord par le skill de design `impeccable` ; l'identité visuelle ne change pas.
- `docs/FEATURES.md` et `docs/RELEASE-NEXT.md` dans le même commit que le code qu'ils décrivent.
- Avant chaque commit : gates `npm run typecheck && npm run lint && npx vitest run && npm run build`, puis le garde-fou de fuite du `CLAUDE.md` (sortie vide). Commits de style conventionnel, sans trailer `Co-Authored-By`, sans mention d'IA.
- Branche `dev`. Pousser seulement quand toutes les tâches sont faites et vérifiées.

## Review Focus

1. **Import massif** : un flux ajouté fait arriver d'un coup 300 articles datés d'il y a des mois. La liste doit s'ouvrir quand même (lectures plus grandes), dans l'ordre, sans page vide. → test en tâche 3.
2. **Réglage changé pendant qu'une liste est ouverte**, ou reçu d'un autre appareil entre deux pages : la suite de l'ancienne forme ne doit ni planter ni mélanger deux ordres. → tests en tâches 2 et 3.
3. **Identifiant qui n'est pas un horodatage**, ou date de publication absente : l'article est rangé sans faire échouer le tri. → test en tâche 1.
4. **Article retenu puis lu avant de sortir** (« tout marquer comme lu », autre appareil) : il ne réapparaît pas non lu ; dans « Non lus » il n'apparaît pas. → test en tâche 3.
5. **Liste gardée rouverte après un rechargement de la page** : la réserve portée par la suite est relue, aucun article retenu n'est perdu. → test en tâche 3.

---

## Structure des fichiers

| Fichier | Rôle |
|---|---|
| `src/lib/publishedOrder.ts` (nouveau) | Clé de tri, tri d'une page avec réserve, suite opaque. Pur, sans réseau. |
| `src/lib/effectiveOrder.ts` | Types `ArticleSort`, `ListOrder`, `effectiveListOrder`. |
| `src/lib/viewLists.ts` | Clé de vue avec `:published`. |
| `src/api/feeds.ts` | `publishedPage`, branchée dans `getStreamContents`. |
| `src/stores/uiStore.ts` | Réglage `articleSort`, synchronisé. |
| `src/stores/feedStore.ts` | `viewOrder` rend un `ListOrder` ; actualisation, marquages de plage. |
| `src/components/Preferences/ReadingTab.tsx` | Le réglage. |
| `src/components/ArticleList/ArticleList.tsx`, `ArticleCard.tsx` | Ligne « Ordre de réception », bulle de l'heure. |

---

### Task 1 : le tri d'une page avec réserve (module pur)

**Files:**
- Create: `src/lib/publishedOrder.ts`
- Test: `src/lib/publishedOrder.test.ts`

**Interfaces:**
- Consumes: `entryIdUsec(articleId: string): string | null` de `src/lib/entryId.ts`.
- Produces:
  - `interface Dated { id: string; published?: number }` (`published` en secondes, comme `GReaderItem`)
  - `arrivalSec(id: string): number | null`
  - `sortKeySec(item: Dated): number`
  - `comparePublished(a: Dated, b: Dated): number` (clé décroissante, puis réception décroissante, puis `id`)
  - `releasePage<T extends Dated>(held: readonly T[], page: readonly T[], hasMore: boolean): { out: T[]; held: T[] }`
  - `encodePublishedCursor(cursor: { c: string; held: string[] }): string` ; `decodePublishedCursor(continuation: string | null): { c: string; held: string[] } | null` ; `isPublishedCursor(continuation: string | null): boolean`
  - `PUBLISHED_MIN_OUT = 20`, `PUBLISHED_HELD_MAX = 2000`, `PUBLISHED_READ_SIZES = [50, 200, 1000] as const`

- [ ] **Step 1 : écrire les tests qui échouent**

```ts
const id = (sec: number, n = 0) => `tag:google.com,2005:reader/item/${(BigInt(sec) * 1000000n + BigInt(n)).toString(16).padStart(16, '0')}`;

it('clé : la publication, bornée par la réception', () => {
  expect(sortKeySec({ id: id(1000), published: 900 })).toBe(900);
  expect(sortKeySec({ id: id(1000), published: 5000 })).toBe(1000); // daté après son arrivée
  expect(sortKeySec({ id: id(1000), published: 0 })).toBe(1000);    // date absente
  expect(sortKeySec({ id: id(1000) })).toBe(1000);
  expect(sortKeySec({ id: 'pas-un-horodatage', published: 900 })).toBe(900);
  expect(sortKeySec({ id: 'pas-un-horodatage' })).toBe(0);
});

it('retient ce dont la place n’est pas sûre', () => {
  // page en ordre de réception : arrivés à 1000, 990, 980 ; le premier est daté d’hier
  const page = [{ id: id(1000), published: 100 }, { id: id(990), published: 985 }, { id: id(980), published: 975 }];
  const r = releasePage([], page, true);
  expect(r.out.map((a) => a.published)).toEqual([985]);       // clé ≥ 980, le seuil
  expect(r.held.map((a) => a.published)).toEqual([975, 100]); // le dernier de la page reste toujours
});

it('sans suite, tout sort, trié', () => {
  const r = releasePage([{ id: id(1000), published: 100 }], [{ id: id(900), published: 890 }], false);
  expect(r.out.map((a) => a.published)).toEqual([890, 100]);
  expect(r.held).toEqual([]);
});

it('propriété : les pages bout à bout sont le tri complet', () => {
  // 500 jeux aléatoires à graine fixe : 0 à 400 articles, retards de 0 s à 30 jours,
  // 5 % datés après leur arrivée, 3 % sans date, tailles de page 1, 7, 50, 200.
  // Pour chacun : découper en pages par réception décroissante, enchaîner releasePage,
  // et attendre  concat(out) égal à [...tous].sort(comparePublished)  et  held final vide.
});

it('suite opaque : aller-retour et rejet', () => {
  const s = encodePublishedCursor({ c: 'abc', held: ['1', '2'] });
  expect(isPublishedCursor(s)).toBe(true);
  expect(decodePublishedCursor(s)).toEqual({ c: 'abc', held: ['1', '2'] });
  expect(decodePublishedCursor('abc')).toBeNull();
  expect(decodePublishedCursor('pub1:%7Bcass%C3%A9')).toBeNull();
  expect(decodePublishedCursor(null)).toBeNull();
});
```

- [ ] **Step 2 : lancer, vérifier l'échec** — `npx vitest run src/lib/publishedOrder.test.ts` → FAIL (module absent).

- [ ] **Step 3 : écrire `src/lib/publishedOrder.ts`**

Le seul algorithme que les signatures ne fixent pas :

```ts
export function releasePage<T extends Dated>(held: readonly T[], page: readonly T[], hasMore: boolean) {
  const pool = [...held, ...page].sort(comparePublished);
  if (!hasMore) return { out: pool, held: [] as T[] };
  // Le seuil : l'arrivée la plus ancienne de la page. Tout ce qui reste à charger est arrivé
  // avant, donc sa clé est strictement en dessous. Sans arrivée lisible, rien ne sort.
  const arrivals = page.map((a) => arrivalSec(a.id));
  if (!arrivals.length || arrivals.some((s) => s === null)) return { out: [] as T[], held: pool };
  const threshold = Math.min(...(arrivals as number[]));
  // Strictement au-dessus : l'article qui porte le seuil est l'ancre de la suite de FreshRSS,
  // il reste en réserve et sort avec la page suivante.
  return { out: pool.filter((a) => sortKeySec(a) > threshold), held: pool.filter((a) => sortKeySec(a) <= threshold) };
}
```

Suite opaque : préfixe `pub1:`, puis `encodeURIComponent(JSON.stringify(...))`, comme `encodeLabelCursors` (`src/lib/allLabelsStream.ts:62`).

- [ ] **Step 4 : lancer, vérifier le succès** — même commande → PASS.

- [ ] **Step 5 : commit** — `feat(list): page sort with a holding reserve for publication order`

---

### Task 2 : le réglage et la troisième valeur d'ordre

**Files:**
- Modify: `src/lib/effectiveOrder.ts`, `src/lib/viewLists.ts`, `src/stores/uiStore.ts` (autour de `articleOrder` : lignes 482, 1163, 1395, 1413, 1474), `src/stores/feedStore.ts` (`viewOrder`, ligne 286, et ses appelants)
- Test: `src/lib/effectiveOrder.test.ts`, `src/lib/viewLists.test.ts`, `src/stores/feedStore.articleOrder.test.ts`

**Interfaces:**
- Produces:
  - `type ArticleSort = 'received' | 'published'` ; `normalizeArticleSort(v: unknown): ArticleSort` (tout le reste vaut `'received'`)
  - `type ListOrder = ArticleOrder | 'published'`
  - `effectiveListOrder(order: ArticleOrder, sort: ArticleSort): ListOrder` → `'published'` seulement si `order === 'newest'` et `sort === 'published'`
  - `useUiStore` : `articleSort: ArticleSort`, `setArticleSort(sort: ArticleSort): void`, clé locale `frirss_articleSort`, clé de préférence synchronisée `articleSort`
  - `ViewAddress.order: ListOrder` ; `viewListKey` ajoute `:published` ; `parseViewKey` le relit
  - `viewOrder(feed): ListOrder` dans `feedStore.ts`

- [ ] **Step 1 : tests qui échouent**

```ts
expect(effectiveListOrder('newest', 'published')).toBe('published');
expect(effectiveListOrder('oldest', 'published')).toBe('oldest');
expect(effectiveListOrder('newest', 'received')).toBe('newest');
expect(normalizeArticleSort('published')).toBe('published');
expect(normalizeArticleSort('n-importe-quoi')).toBe('received');

const a = { scope: 's', feedId: 'feed/1', filter: 'unread' as const };
expect(viewListKey({ ...a, order: 'published' })).toBe('s|feed/1:unread:published');
expect(viewListKey({ ...a, order: 'newest' })).toBe('s|feed/1:unread');           // inchangé
expect(parseViewKey('s|feed/1:unread:published')).toEqual({ ...a, order: 'published' });
expect(viewListKeys('s', 'feed/1')).toHaveLength(12);
```

Dans `feedStore.articleOrder.test.ts` : avec `articleSort: 'published'` et un flux réglé sur « Plus anciens d'abord », la requête part avec `r=o` et sans traitement ; avec `articleSort: 'received'`, les paramètres envoyés sont ceux d'avant, à l'identique.

- [ ] **Step 2 : lancer, vérifier l'échec.**

- [ ] **Step 3 : implémenter.** `viewOrder` applique `effectiveListOrder(effectiveOrder(...), ui.articleSort)`. Puis `npm run typecheck` : chaque erreur désigne un endroit qui reçoit un ordre. Règle pour les résoudre dans cette tâche : partout où le code ne regarde que le **sens** (`order === 'oldest'`, paramètre `r=o`), `'published'` se comporte comme `'newest'`. Les endroits qui s'appuient sur l'ordre des identifiants reçoivent leur vrai traitement en tâche 4 ; d'ici là ils gardent le comportement de `'newest'` et portent un commentaire `// publié : tâche 4`. Les lister dans le message de commit.

- [ ] **Step 4 : gates complets** → PASS. Les tests qui comptaient huit clés par flux passent à douze : c'est la seule modification de test existant attendue.

- [ ] **Step 5 : commit** — `feat(prefs): article sort criterion, published as a third list order`

---

### Task 3 : la lecture triée derrière `getStreamContents`

**Files:**
- Modify: `src/api/feeds.ts` (`getStreamContents`, ligne 79), `src/types/index.ts` (`GReaderStream`)
- Test: `src/api/feeds.published.test.ts` (même montage que `src/api/feeds.order.test.ts`)

**Interfaces:**
- Consumes: tout le bloc Produces de la tâche 1 ; `getItemsByIds(ids)` (`feeds.ts:417`).
- Produces:
  - `getStreamContents(..., { cacheOnly, order }: { cacheOnly?: boolean; order?: ListOrder })`
  - `GReaderStream.receptionOrder?: true` : la page n'est pas triée par publication alors que la vue le demandait.

Comportement de `publishedPage(streamId, count, continuation, excludeTag, cacheOnly)`, appelée quand `order === 'published'` :

1. `continuation` non nulle et sans préfixe `pub1:` → la vue a renoncé au tri : lecture ordinaire (`order: 'newest'`), résultat marqué `receptionOrder: true`.
2. Sinon décoder la suite. Les articles retenus sont **toujours relus** par `getItemsByIds` (état lu à jour, aucune mémoire à tenir) ; en `cacheOnly` avec une suite, rendre `null`.
3. Lire la page par l'appel ordinaire (`order: 'newest'`, qui traite déjà « Toutes les étiquettes »), avec `count` pour taille : la première lecture a ainsi l'adresse d'aujourd'hui, celle que le cache du serveur connaît. `null` en `cacheOnly` → `null`.
4. `releasePage`. Avec `excludeTag` « lu », écarter de la réserve les articles relus qui portent l'état lu.
5. Tant que moins de `PUBLISHED_MIN_OUT` articles sont sortis et qu'une suite existe : lire la suite et recommencer ; si **rien** n'est sorti, passer à la taille suivante de `PUBLISHED_READ_SIZES`. En `cacheOnly`, une seule lecture, et rendre `null` si rien ne sort.
6. Réserve au-delà de `PUBLISHED_HELD_MAX` → renoncer : rendre tout ce qui est en main trié par identifiant décroissant, la suite de FreshRSS **sans préfixe**, `receptionOrder: true`.
7. Chaque article rendu trié voit son `published` ramené à `sortKeySec` : l'heure affichée et les séparateurs de date suivent ainsi le tri sans autre changement.
8. Suite rendue : `encodePublishedCursor({ c, held })`, ou `null` quand le flux est fini (tout sort).

- [ ] **Step 1 : tests qui échouent** (client simulé qui sert un flux de N articles par pages, en réception décroissante, et `stream/items/contents` par identifiants)

```ts
it('enchaîne les pages jusqu’au bout : c’est le tri complet, sans doublon ni manque', …);   // 430 articles, retards mêlés
it('jamais de page vide avec une suite', …);                                               // vérifié sur chaque page du test précédent
it('import massif : 300 articles anciens arrivés ensemble en tête', …);                    // 1re page non vide, lectures de 50 puis 200 puis 1000
it('réserve au-delà de 2 000 : renonce, receptionOrder, suite sans préfixe', …);
it('suite sans préfixe : lecture ordinaire marquée receptionOrder', …);                    // réglage changé entre deux pages
it('reprise : les retenus sont relus par identifiants', …);                                // un appel stream/items/contents avec les ids de la suite
it('non-lus : un retenu lu entre-temps ne sort pas', …);
it('retenu lu entre-temps, vue « tous » : il sort avec l’état lu', …);
it('cache seul : première page triée, null avec une suite, null si rien ne sort', …);
it('published ramené à la clé pour un article daté après son arrivée', …);
it('« Toutes les étiquettes » : même résultat que le tri complet de la réunion', …);
it('order newest ou oldest : aucun appel de plus, réponse intacte', …);
```

- [ ] **Step 2 : lancer, vérifier l'échec** — `npx vitest run src/api/feeds.published.test.ts`.
- [ ] **Step 3 : implémenter** `publishedPage` et l'aiguillage dans `getStreamContents`.
- [ ] **Step 4 : lancer, vérifier le succès**, puis gates complets.
- [ ] **Step 5 : commit** — `feat(list): publication-ordered stream reading`

---

### Task 4 : la liste — état, actualisation, raccourcis

**Files:**
- Modify: `src/lib/viewLists.ts` (`ViewList`), `src/stores/feedStore.ts` (`loadArticles` 2228, `loadMore` 2380, `silentRefresh` 3895, `prefetchView` 1851, `persistCurrentView` 519), `src/lib/refreshMerge.ts`, `src/components/ArticleList/ArticleList.tsx` (position de la liste, ligne 646)
- Test: `src/stores/feedStore.publishedOrder.test.ts`, `src/lib/refreshMerge.test.ts`

**Interfaces:**
- Consumes: `GReaderStream.receptionOrder`, `isPublishedCursor`, `arrivalSec`.
- Produces:
  - `ViewList.receptionOrder?: true`, gardé en mémoire (`memSet`) et hors connexion (`listPut`) avec la liste
  - état du store `listReceptionOrder: boolean` : la vue demande le tri par publication mais la liste affichée est en ordre de réception (renoncement, liste préparée hors connexion, ou « Plus anciens d'abord » avec `articleSort === 'published'`)
  - `noteListAtTop(atTop: boolean): void` exportée de `feedStore.ts`, appelée par `ArticleList` à chaque défilement
  - `dropGoneRows<T extends { id: string }>(shown: readonly T[], page: readonly T[]): T[]` dans `refreshMerge.ts`

Règles (spec, « Ce qui change dans une liste triée par publication ») :

- `loadArticles`, `loadMore`, `prefetchView` rangent `receptionOrder` avec la liste et tiennent `listReceptionOrder` à jour.
- `silentRefresh` sur une vue `published` : si la liste est en haut (`noteListAtTop(true)`) et qu'aucun article n'est ouvert, elle se remplace par la page relue ; sinon `mergeRefreshedPage` n'est pas appelée : `dropGoneRows` retire les lignes affichées arrivées **après** le dernier article reçu de la page relue (réserve comprise) et absentes de cette page, l'article ouvert reste (`keepOpenRow`), la suite et `newInView` ne sont pas touchés.
- `fallbackSources` / `rowsPast` (`viewLists.ts:87-113`) et le complément de liste (`listTopUp.ts`) ne s'appliquent pas à une vue `published`.
- Une liste préparée pour le hors-connexion, affichée sous une vue `published`, s'affiche telle quelle avec `listReceptionOrder: true`.
- Remplacer chaque commentaire `// publié : tâche 4` posé en tâche 2 par son traitement ; il n'en reste aucun (`grep -rn "tâche 4" src` vide).

- [ ] **Step 1 : tests qui échouent**

```ts
it('retour d’onglet, liste en haut, rien d’ouvert : la liste est remplacée', …);
it('retour d’onglet, liste défilée : aucune ligne ne change de place, les lues ailleurs partent, la suite reste', …);
it('retour d’onglet, article ouvert : il reste à sa place', …);
it('la pastille n’est pas remise à zéro quand la liste n’a pas été rechargée', …);
it('renoncement : listReceptionOrder vrai, gardé en mémoire et relu au retour sur la vue', …);
it('« Plus anciens d’abord » avec articleSort published : listReceptionOrder vrai, requêtes d’avant', …);
it('réglage basculé : la liste gardée sous l’autre critère n’est pas reprise', …);
it('dropGoneRows : ne retire que ce que la page couvre', …);
```

- [ ] **Step 2 : lancer, vérifier l'échec.**
- [ ] **Step 3 : implémenter.**
- [ ] **Step 4 : gates complets** → PASS.
- [ ] **Step 5 : commit** — `feat(list): refresh and kept lists for publication order`

---

### Task 5 : « Tout lu au-dessus / en dessous »

**Files:**
- Modify: `src/stores/feedStore.ts` (`markReadRelative`, ligne 3082)
- Create: `src/lib/publishedRange.ts`
- Test: `src/lib/publishedRange.test.ts`, `src/stores/feedStore.markRange.test.ts` (cas ajoutés)

**Interfaces:**
- Consumes: `decodePublishedCursor`, `isOlderEntry`, `exclusiveOlderThanEntryId`, `entryIdUsec`.
- Produces: `publishedRange(shown: readonly { id: string }[], continuation: string | null, clickedId: string, direction: 'above' | 'below'): { ids: string[]; olderThanId: string | null } | null`
  - `above` : les identifiants des lignes affichées avant la ligne cliquée ; `olderThanId: null`.
  - `below` : les lignes affichées après elle et les retenus de la suite ; `olderThanId` = l'identifiant le plus anciennement arrivé parmi lignes affichées et retenus quand une suite existe (tout ce qui est arrivé strictement avant lui est encore à charger, donc en dessous), `null` sinon.
  - `null` si la ligne cliquée n'est pas dans la liste.

Dans `markReadRelative`, pour une vue `published` dont la liste n'est pas `receptionOrder` : le prédicat `touche(a)` devient « `a.id` est dans `ids`, ou `olderThanId` est posé et `a` est arrivé strictement avant » ; l'envoi marque `ids` par lots (le chemin de « au-dessus » aujourd'hui) puis, si `olderThanId` est posé, `markAllAsRead(streamId, exclusiveOlderThanEntryId(olderThanId))`. Le reste (rollback, corpus, autres vues, file hors ligne) reste piloté par `touche` et par les identifiants confirmés, sans autre changement.

- [ ] **Step 1 : tests qui échouent**

```ts
// liste affichée, triée par publication : B(arr 990, pub 985), C(arr 970, pub 965) ; retenu : A(arr 1000, pub 100) ; suite présente
expect(publishedRange([B, C], cursor(['A']), 'B', 'below')).toEqual({ ids: ['C', 'A'], olderThanId: 'C' });
expect(publishedRange([B, C], cursor(['A']), 'C', 'above')).toEqual({ ids: ['B'], olderThanId: null });
expect(publishedRange([B, C], null, 'B', 'below')).toEqual({ ids: ['C'], olderThanId: null }); // liste finie
expect(publishedRange([B, C], null, 'absent', 'below')).toBeNull();
```

Dans `feedStore.markRange.test.ts` : sur une liste où l'ordre de publication contredit l'ordre de réception, « en dessous » ne marque pas la ligne arrivée plus tôt mais affichée au-dessus, et marque la ligne arrivée plus tard mais affichée en dessous ; le retour en arrière rend exactement les mêmes lignes ; avec « date de réception », les appels réseau sont ceux d'avant.

- [ ] **Step 2 : lancer, vérifier l'échec.**
- [ ] **Step 3 : implémenter.**
- [ ] **Step 4 : gates complets** → PASS.
- [ ] **Step 5 : commit** — `feat(list): mark above and below follow the publication order` avec le passage de `docs/FEATURES.md` sur les marquages de plage réécrit (lignes 2384 à 2400, qui disent « JAMAIS sa date de publication »).

---

### Task 6 : le réglage à l'écran et la ligne « Ordre de réception »

**Files:**
- Modify: `src/components/Preferences/ReadingTab.tsx` (sous le `PrefRow` de `articleOrder`, ligne 59), `src/components/ArticleList/ArticleList.tsx`, `src/locales/*.json` (dix fichiers), `docs/FEATURES.md`, `docs/RELEASE-NEXT.md`
- Test: `src/components/Preferences/ReadingTab.test.tsx` (ou le test existant de l'onglet), `src/components/ArticleList/ArticleList.receptionNote.test.tsx`

**Interfaces:**
- Consumes: `articleSort`, `setArticleSort`, `listReceptionOrder`.

Textes (les huit autres langues suivent le sens) :

| Clé | fr | en |
|---|---|---|
| `preferences.general.articleSort` | Trier par | Sort by |
| `preferences.general.articleSortReceived` | Date de réception | Date received |
| `preferences.general.articleSortPublished` | Date de publication | Date published |
| `preferences.general.articleSortHint` | Avec la date de publication, un article arrivé en retard se range à sa date, pas en haut de la liste. Vaut pour « Plus récents d'abord ». | With date published, an article that arrives late is placed at its date, not at the top of the list. Applies to "Newest first". |
| `list.receptionOrderNote` | Ordre de réception | Received order |

- [ ] **Step 1 : charger le skill `impeccable`** pour la ligne d'en-tête et le `PrefRow` ; ils reprennent les composants existants (`PrefRow`, `Segmented`).
- [ ] **Step 2 : tests qui échouent** — le `Segmented` « Trier par » montre la valeur du store, `setArticleSort('published')` est appelée au clic et la liste se recharge (sauf en tirage aléatoire, comme `articleOrder`) ; la ligne « Ordre de réception » s'affiche quand `listReceptionOrder` est vrai, jamais pendant une recherche ou un tirage, jamais avec `articleSort === 'received'`.
- [ ] **Step 3 : implémenter**, dix langues.
- [ ] **Step 4 : gates complets** → PASS ; le test de parité des langues reste vert.
- [ ] **Step 5 : commit** — `feat(prefs): sort by date received or date published` avec `docs/FEATURES.md` et `docs/RELEASE-NEXT.md`.

---

### Task 7 : l'heure exacte au survol

**Files:**
- Modify: `src/components/ArticleList/ArticleList.tsx` (lignes 2224 et 2300), `src/components/ArticleList/ArticleCard.tsx` (ligne 87), `src/lib/timeAgo.ts` ou un voisin, `src/locales/*.json`, `docs/FEATURES.md`, `docs/RELEASE-NEXT.md`
- Test: `src/lib/exactTimes.test.ts`, un cas dans le test de ligne existant

**Interfaces:**
- Consumes: `arrivalSec`.
- Produces: `exactTimesTip(article: { id: string; published: number }, t, locale): string` (`published` en millisecondes, comme `Article`) → deux lignes, « Publié le … » puis « Reçu le … » ; la seconde est omise si l'identifiant n'est pas un horodatage.

| Clé | fr | en |
|---|---|---|
| `list.publishedAt` | Publié le {date} | Published {date} |
| `list.receivedAt` | Reçu le {date} | Received {date} |

(Reprendre la syntaxe d'interpolation et le formatage de date déjà utilisés dans `src/locales` et dans le volet de lecture.)

- [ ] **Step 1 : tests qui échouent** — texte de la bulle pour un article ordinaire, pour un identifiant illisible ; l'élément de l'heure porte `data-tip` et aucun `title`.
- [ ] **Step 2 : implémenter** ; la bulle passe par `data-tip` (`src/components/HoverTip.tsx`).
- [ ] **Step 3 : tactile** — ouvrir un article dans le volet de lecture (`src/components/ReadingPane`) : s'il ne montre pas déjà la date et l'heure exactes de publication, les y ajouter et le tester ; sinon le noter dans le message de commit.
- [ ] **Step 4 : gates complets** → PASS.
- [ ] **Step 5 : commit** — `feat(list): exact published and received times on hover`.

---

### Task 8 : vérification en vrai et clôture

- [ ] **Step 1 : relire `docs/FEATURES.md`** pour tout ce que les tâches 2 à 7 ont changé (prose relue, pas seulement complétée) ; `docs/RELEASE-NEXT.md` à jour ; `docs/TESTING.md` si un parcours est ajouté.
- [ ] **Step 2 : gates complets et garde-fou de fuite**, puis pousser `dev` et vérifier `gh run list --branch dev --limit 2` (CI **et** Publish image).
- [ ] **Step 3 : banc** — un parcours avec des flux datés à rebours (fixtures `gen-dated.mjs`), copie `.bak-<date>` de tout fichier du banc modifié.
- [ ] **Step 4 : instance de test, vrai navigateur** (Oya, puis Safari du simulateur) :
  - avec « Date de réception » : relever les heures des 50 premières lignes, constater les sauts (le désordre de l'issue) ;
  - avec « Date de publication » : les heures descendent sur 300 lignes chargées au défilement ; comparer l'ordre des 100 premiers titres au menu « Date de publication 9→1 » de l'interface web de FreshRSS (écarts attendus : seulement les articles datés après leur arrivée) ;
  - « Tout lu au-dessus » puis annuler, sur une ligne dont un voisin est arrivé dans l'autre ordre ;
  - retour sur l'onglet après un défilement : rien ne bouge ;
  - « Plus anciens d'abord » : la ligne « Ordre de réception » est là ;
  - téléphone : ouverture d'une liste, défilement, tirer pour recharger.
- [ ] **Step 5 : compte rendu** au propriétaire (ce qui a été vérifié, ce qui ne l'a pas été) et brouillon de réponse à l'issue #42, en anglais, dans sa voix, à lui soumettre avant tout envoi.
