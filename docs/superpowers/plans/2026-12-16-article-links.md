# Une adresse par article (#45) — plan de construction

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/?server=<id>&article=<décimal>` ouvre cet article dans FriRSS (en basculant de serveur au besoin), et l'adresse suit l'article ouvert sans toucher à l'historique.

**Architecture:** Un module pur lit et écrit le lien (`src/lib/articleLink.ts`). Une action du store ouvre un article par son numéro (`openArticleById`). Un hook (`src/hooks/useArticleLink.ts`), appelé dans `App.tsx`, consomme le lien en attente (bascule de serveur, messages) et recopie l'article ouvert dans l'adresse par `history.replaceState(history.state, …)`.

**Tech Stack:** React 19, Zustand, Vitest + Testing Library, i18next (10 langues).

**Spec:** `docs/superpowers/specs/2026-12-16-article-links-design.md`

## Global Constraints

- Jamais `pushState` ni `history.go` : seulement `history.replaceState(history.state, '', url)` ; l'état de l'entrée (`frirssDepth` du geste retour Android) est conservé tel quel.
- Forme écrite : `/?server=<id>&article=<décimal>` si le compte a plus d'un serveur, `/?article=<décimal>` s'il en a un, `/` sans article ouvert ou si l'id n'a pas de forme connue (`entryIdUsec` → `null`). `server` avant `article`.
- Formes lues pour `article` : décimal (`^[0-9]+$`) ou forme longue `tag:google.com,2005:reader/item/<hex>` (via `entryIdUsec`). Hexadécimal nu refusé (invalide).
- `server` lu : `^[0-9]+$`, sinon invalide. Bascule seulement vers un serveur présent dans `getServers()`.
- Messages (toast) : `toast.articleNotFound` (« Article introuvable »), `toast.articleOpenFailed` (« Impossible d'ouvrir l'article »), `toast.serverOpened` (« Serveur {{name}} ouvert »), dix langues (`src/locales/*.json`).
- Ouvrir par lien passe par `selectArticle` (marque lu).
- `sessionStorage` clé `frirss_pendingArticleLink` : écrite seulement au départ vers la connexion externe, effacée à la première lecture.
- Sans `article` dans l'adresse : aucun changement de comportement au démarrage.
- Commits neutres, style conventionnel, sans trailer ; garde-fou de fuite avant chaque commit (CLAUDE.md du projet).

## Review Focus

1. Lien vers un autre serveur du compte au démarrage : la bascule (`resetAndReload` vide `selectedArticle`) doit précéder l'ouverture — l'article doit être ouvert après, pas effacé.
2. L'utilisateur ouvre un autre article pendant le chargement du lien : le lien ne doit pas l'écraser.
3. Android : après une mise à jour d'adresse, `history.state` garde `frirssDepth`.
4. Lien d'un article déjà lu et absent de la liste affichée : il s'ouvre, la liste ne change pas.
5. Pendant l'attente du lien, l'adresse ne repasse pas à `/` (sinon un rechargement le perdrait).

---

### Task 1: Lire et écrire le lien

**Files:**
- Create: `src/lib/articleLink.ts`
- Test: `src/lib/articleLink.test.ts`

**Interfaces:**
- Produces:
  - `interface ArticleLink { article: string; server: string | null }` — `article` en décimal.
  - `parseArticleLink(search: string): ArticleLink | 'invalid' | null` — `null` sans paramètre `article`.
  - `formatArticleLink(articleId: string | null, serverId: string | number | null, serverCount: number): string`
  - `stashArticleLink(search: string): void` / `takeStashedArticleLink(): string | null` (clé `frirss_pendingArticleLink`, lue puis effacée).

- [ ] **Step 1: Write the failing tests**

```ts
const LONG = 'tag:google.com,2005:reader/item/0006460d1d494240';
it('reads a decimal link', () =>
  expect(parseArticleLink('?article=1765872000123456')).toEqual({ article: '1765872000123456', server: null }));
it('reads the server and the long form, encoded or not', () => {
  expect(parseArticleLink('?server=2&article=' + encodeURIComponent(LONG))).toEqual({ article: '1765872000123456', server: '2' });
  expect(parseArticleLink('?article=' + LONG)).toEqual({ article: '1765872000123456', server: null });
});
it('says nothing without an article', () => expect(parseArticleLink('?foo=1')).toBeNull());
it('refuses bare hex, empty and bad server', () => {
  expect(parseArticleLink('?article=0006460d1d494240')).toBe('invalid');
  expect(parseArticleLink('?article=')).toBe('invalid');
  expect(parseArticleLink('?server=abc&article=1')).toBe('invalid');
});
it('writes the server only when there are several', () => {
  expect(formatArticleLink(LONG, 2, 2)).toBe('/?server=2&article=1765872000123456');
  expect(formatArticleLink(LONG, 2, 1)).toBe('/?article=1765872000123456');
  expect(formatArticleLink(null, 2, 2)).toBe('/');
  expect(formatArticleLink('weird', 2, 2)).toBe('/');
});
it('keeps a stashed link for one read', () => {
  stashArticleLink('?article=5');
  expect(takeStashedArticleLink()).toBe('?article=5');
  expect(takeStashedArticleLink()).toBeNull();
});
it('stashes nothing without an article', () => {
  stashArticleLink('?x=1');
  expect(takeStashedArticleLink()).toBeNull();
});
```

- [ ] **Step 2: Run** `npx vitest run src/lib/articleLink.test.ts` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** in `src/lib/articleLink.ts` with `URLSearchParams` and `entryIdUsec`; a decimal `article` is checked by regex, not by `entryIdUsec` (which reads a slash-free id as decimal and would accept bare hex digits only if all-numeric — reject anything else). `sessionStorage` access wrapped in try/catch (private mode).
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `feat(links): read and write article links (#45)`.

### Task 2: Ouvrir un article par son numéro

**Files:**
- Modify: `src/stores/feedStore.ts` (type `FeedState` près de `selectArticle`, action près de `selectArticle`)
- Test: `src/stores/feedStore.openById.test.ts` (mocks comme `feedStore.appendNew.test.ts`)

**Interfaces:**
- Consumes: `getItemsByIds`, `normalizeArticle`, `entryIdUsec`, `isNetworkFailure`.
- Produces: `openArticleById(decimalId: string): Promise<'opened' | 'notFound' | 'failed' | 'abandoned'>` sur le store.

- [ ] **Step 1: Write the failing tests**

```ts
it('opens an article of the list without asking the server', async () => { /* articles contient l'id long de 1765872000123456 */
  expect(await useFeedStore.getState().openArticleById('1765872000123456')).toBe('opened');
  expect(api.getItemsByIds).not.toHaveBeenCalled();
  expect(useFeedStore.getState().selectedArticle?.id).toBe(LONG);
});
it('fetches an article missing from the list, and leaves the list alone', async () => {
  vi.mocked(api.getItemsByIds).mockResolvedValue([item]); // déjà lu
  expect(await open('1765872000123456')).toBe('opened');
  expect(api.getItemsByIds).toHaveBeenCalledWith(['1765872000123456']);
  expect(useFeedStore.getState().articles).toEqual(before);
});
it('says notFound on an empty answer', ...);            // [] → 'notFound', selectedArticle null
it('says failed on a network failure', ...);            // rejet réseau → 'failed'
it('abandons when the reader opened another article meanwhile', async () => {
  // getItemsByIds en attente ; selectArticle(autre) ; puis résolution
  expect(await pending).toBe('abandoned');
  expect(useFeedStore.getState().selectedArticle?.id).toBe(other.id);
});
it('abandons when the view changed meanwhile', ...);    // selectView(...) pendant l'attente
```

- [ ] **Step 2: Run** `npx vitest run src/stores/feedStore.openById.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** : chercher d'abord dans `articles` par `entryIdUsec(a.id) === decimalId` ; sinon `getItemsByIds([decimalId])`. Abandon : instantané `(selectedFeed?.id, filter, selectedArticle?.id)` avant la requête, comparé après. Ouverture par `selectArticle(normalizeArticle(item))`. Un refus serveur (non réseau) compte comme `'notFound'`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(links): open an article by its number (#45)`.

### Task 3: L'adresse suit l'article ouvert

**Files:**
- Create: `src/hooks/useArticleLink.ts`
- Modify: `src/App.tsx` (appel du hook **après** l'effet « Reload everything when the active FreshRSS server changes », avant le `return` de l'écran de connexion)
- Test: `src/hooks/useArticleLink.url.test.tsx`

**Interfaces:**
- Consumes: `formatArticleLink` (Task 1).
- Produces: `useArticleLink(): void` ; `isArticleLinkPending(): boolean` (module, faux tant que Task 4 n'existe pas).

- [ ] **Step 1: Write the failing tests** (`renderHook`, stores réels, `history.replaceState` espionné)

```ts
it('writes the open article into the address, keeping the entry state', () => {
  history.replaceState({ frirssDepth: 2 }, '', '/');
  act(() => useFeedStore.setState({ selectedArticle: art(LONG) }));
  expect(location.search).toBe('?article=1765872000123456');
  expect(history.state).toEqual({ frirssDepth: 2 });
});
it('adds the server when the account has several', ...);   // servers: [a, b], activeServerId 2 → '?server=2&article=…'
it('goes back to / when the article closes', ...);
it('writes nothing when the address is already right', ...); // replaceState non rappelé
it('does nothing while signed out', ...);                    // isAuthenticated false → adresse intacte
```

- [ ] **Step 2: Run** `npx vitest run src/hooks/useArticleLink.url.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement** l'effet de recopie (dépendances : id de `selectedArticle`, `activeServerId`, `servers.length`, `isAuthenticated`), sauté si `isArticleLinkPending()`. Appeler le hook dans `App.tsx`.
- [ ] **Step 4: Run** — Expected: PASS ; `npx vitest run src/hooks src/lib/historyLayers` vert.
- [ ] **Step 5: Commit** `feat(links): the address follows the open article (#45)`.

### Task 4: Ouvrir FriRSS avec un lien

**Files:**
- Modify: `src/hooks/useArticleLink.ts`, `src/App.tsx` (signal « vue de départ posée » dans le `.then` de `restoreSubscriptionsSnapshot`, après `selectView`/`openHome`), `src/api/backend.ts` (`startOidcLogin` appelle `stashArticleLink(location.search)` avant la redirection)
- Modify: `src/locales/{de,en,es,fr,it,nl,pl,pt,uk,zh}.json` (trois clés `toast.*`)
- Test: `src/hooks/useArticleLink.open.test.tsx`

**Interfaces:**
- Consumes: `parseArticleLink`, `takeStashedArticleLink` (Task 1) ; `openArticleById` (Task 2) ; `getServers`, `useAuthStore.switchServer`, `pushToast`.
- Produces: `markStartupViewReady(): void` (exporté du hook, appelé par `App.tsx`).

- [ ] **Step 1: Write the failing tests** (`getServers`, `openArticleById` mockés)

```ts
it('opens the linked article once the startup view is set', async () => {
  setUrl('?article=1765872000123456');
  render(); expect(openArticleById).not.toHaveBeenCalled();
  act(() => markStartupViewReady());
  await waitFor(() => expect(openArticleById).toHaveBeenCalledWith('1765872000123456'));
});
it('keeps the link in the address while it is pending', ...);          // Review Focus 5
it('switches to the named server, says so, then opens after the reload', async () => {
  setUrl('?server=2&article=1765872000123456'); activeServerId '1'; getServers → [{id:1},{id:2,name:'Travail'}]
  // switchServer(2) appelé, toast 'Serveur Travail ouvert', openArticleById appelé APRÈS que
  // activeServerId vaut '2' (resetAndReload espionné appelé avant)            — Review Focus 1
});
it('says not found for an unknown server', ...);                        // server=7 → toast articleNotFound, pas de bascule
it('says not found for an invalid link', ...);                          // '?article=zz' → toast articleNotFound
it('says not found / failed from openArticleById', ...);               // 'notFound' / 'failed' → toast correspondant
it('says nothing when abandoned', ...);                                 // 'abandoned' → aucun toast
it('takes the link stashed before an external sign-in, once', ...);     // stash '?article=5' → ouvert, puis plus rien
it('does nothing without a link', ...);                                 // aucun appel, aucun toast
```

- [ ] **Step 2: Run** `npx vitest run src/hooks/useArticleLink.open.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement** : le lien est lu une fois, au premier rendu authentifié (adresse, sinon `takeStashedArticleLink()`). Avec `server` : `getServers()` (échec → `articleOpenFailed`), serveur absent → `articleNotFound` ; autre que l'actif → `switchServer`, toast, et l'ouverture attend que `activeServerId` ait changé (l'effet de rechargement de `App.tsx` passe avant dans le même rendu). Sans bascule : attendre `markStartupViewReady()`. Puis `openArticleById` et le toast selon le résultat. `isArticleLinkPending()` vrai de la lecture à la fin.
- [ ] **Step 4: Run** — Expected: PASS ; `npx vitest run src/i18n.test.ts src/i18nPlurals.test.ts` vert.
- [ ] **Step 5: Commit** `feat(links): open FriRSS on a linked article (#45)`.

### Task 5: Documentation et vérification

**Files:**
- Modify: `docs/FEATURES.md` (section du panneau de lecture ou de l'application : formes du lien, bascule, messages, limites : Précédent/Suivant inchangés, iPhone ouvre Safari), `docs/RELEASE-NEXT.md` (« Ajouté », issue #45), `README.md` si sa liste de fonctions s'y prête.

- [ ] **Step 1:** Rédiger la doc ; vérifier `npx vitest run` sur les tests de doc (`featuresDoc`).
- [ ] **Step 2: Gates** `npm run typecheck && npm run lint && npx vitest run && npm run build` — Expected: tout vert.
- [ ] **Step 3:** Garde-fou de fuite, commit `docs: article links (#45)`, push `dev`, CI + Publish, redéploiement `frirss-test`.
- [ ] **Step 4: En vrai** (Oya sur `frirss-dev`) : ouvrir un article → adresse ; recharger → même article ; lien d'un article lu absent de la liste ; lien invalide → message ; si le compte de test a deux serveurs, lien vers l'autre → bascule + message. Safari simulé : lien ouvert depuis Safari.
