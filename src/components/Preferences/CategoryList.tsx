import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../ConfirmDialog';
import { useOnServerChange } from '../../hooks/useOnServerChange';
import { useFeedStore } from '../../stores/feedStore';
import { groupFeedsByCategory, isValidCategoryName, type CategoryGroup } from '../../lib/feedCategories';
import { useUiStore } from '../../stores/uiStore';
import type { Subscription } from '../../types';
import { categoryNameIssue, nameOf, nameOwners, type NameOwners } from '../../lib/labelNames';
import { PrefHeading, PrefIntro } from './prefsUi';
import NameRefusal from '../NameRefusal';
import { byData, focusFirstIfLost } from '../../lib/focusWhenLost';

/**
 * Gestion des catégories de flux.
 *
 * Ce qui est possible, et pourquoi : une catégorie n'est pas un objet stocké,
 * elle n'existe que **portée par ses flux**. On peut donc la renommer, la
 * supprimer, et y déplacer un flux — mais pas en créer une vide. En créer une
 * se fait en y déplaçant son premier flux, ce que le sélecteur propose sous
 * « nouvelle catégorie ». C'est la même limite du modèle Google Reader que
 * pour les catégories d'articles sauvegardés.
 *
 * Supprimer une catégorie ne supprime AUCUN flux : ils se retrouvent sans
 * catégorie, et l'interface le dit avant de demander confirmation.
 */
export default function CategoryList() {
  const { t } = useTranslation();
  const subscriptions = useFeedStore((s) => s.subscriptions);
  const pushToast = useUiStore((s) => s.pushToast);
  const labels = useFeedStore((s) => s.labels);
  const categoryIds = useFeedStore((s) => s.categoryIds);
  const folderIds = useFeedStore((s) => s.folderIds);
  // Un seul espace de noms pour étiquettes et catégories : FreshRSS répondait
  // « OK » à un renommage vers un nom pris, et l'écran annonçait « Catégorie
  // renommée » sans que rien ne change (L-14).
  const owners = useMemo(() => nameOwners({ labels, categoryIds, folderIds }), [labels, categoryIds, folderIds]);

  const { categories, uncategorised } = useMemo(
    () => groupFeedsByCategory(subscriptions),
    [subscriptions]
  );

  const [expanded, setExpanded] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const allNames = useMemo(() => categories.map((c) => c.label), [categories]);

  // Où rendre le focus une fois la liste redessinée. Renommer change
  // l'identifiant de la ligne (`user/-/label/<nom>`) et déplacer emporte le
  // flux dans une catégorie repliée : leurs boutons disparaissaient sous le
  // focus, qui tombait sur <body> (Tab repartait de « Thème »). Des paires
  // (attribut, valeur), la première présente l'emporte (`focusWhenLost.ts`).
  const rootRef = useRef<HTMLDivElement>(null);
  const [focusAfter, setFocusAfter] = useState<{ targets: Array<[string, string]> } | null>(null);
  useEffect(() => {
    if (!focusAfter) return;
    focusFirstIfLost(focusAfter.targets.map(([attr, value]) => byData(rootRef.current, attr, value)));
  }, [focusAfter]);
  const focusNext = (...targets: Array<[string, string] | null>) =>
    setFocusAfter({ targets: targets.filter((x): x is [string, string] => !!x) });

  // Le flux déplacé quitte la catégorie dépliée : son sélecteur, s'il est
  // encore là (refus), sinon l'en-tête de la catégorie de départ, et en
  // dernier celle d'arrivée (celle de départ a disparu avec son dernier flux).
  // JAMAIS le sélecteur d'un flux voisin : sous Windows et Linux, ↑/↓ sur un
  // sélecteur fermé le change aussitôt, et les flux partaient l'un après
  // l'autre, une écriture FreshRSS par touche (relecture D1).
  async function moveFrom(group: CategoryGroup, feedId: string, name: string) {
    await run(
      () => useFeedStore.getState().moveFeedToCategory(feedId, name),
      'preferences.categories.moved'
    );
    focusNext(
      ['data-feed-move', feedId],
      ['data-cat-toggle', group.id],
      ['data-cat-toggle', `user/-/label/${name.trim()}`],
    );
  }

  // « Nouvelle catégorie » abandonnée : le flux n'a pas bougé, son sélecteur
  // revient à la place du champ.
  const cancelMove = (feedId: string) => focusNext(['data-feed-move', feedId]);

  // Le champ ouvert, ou la question validée dont la réponse tarde, passait à la
  // catégorie du même nom de l'autre serveur.
  useOnServerChange(() => { setRenaming(null); setConfirming(null); });

  async function run(action: () => Promise<boolean>, okKey: string) {
    setBusy(true);
    const ok = await action();
    setBusy(false);
    pushToast(ok ? t(okKey) : t('preferences.categories.failed'), ok ? undefined : { tone: 'error' });
    return ok;
  }

  const noneGroup: CategoryGroup = { id: '__none__', label: t('preferences.categories.none'), feeds: uncategorised };

  return (
    <div ref={rootRef} className="space-y-3">
      <div>
        <PrefHeading>{t('preferences.categories.title')}</PrefHeading>
        <PrefIntro>{t('preferences.categories.hint')}</PrefIntro>
      </div>

      {categories.length === 0 && uncategorised.length === 0 ? (
        <p className="text-[13px]" style={{ color: 'var(--list-time)' }}>
          {t('preferences.categories.empty')}
        </p>
      ) : (
        <div className="rounded-lg overflow-hidden" style={{ border: '1px solid var(--panel-border)' }}>
          {categories.map((group, index) => (
            <CategoryRow
              key={group.id}
              group={group}
              first={index === 0}
              names={allNames}
              owners={owners}
              busy={busy}
              expanded={expanded === group.id}
              renaming={renaming === group.id}
              confirming={confirming === group.id}
              onToggle={() => setExpanded((c) => (c === group.id ? null : group.id))}
              onStartRename={() => { setRenaming(group.id); setConfirming(null); }}
              onCancelRename={() => { setRenaming(null); focusNext(['data-cat-rename', group.id]); }}
              onRename={async (name) => {
                const ok = await run(
                  () => useFeedStore.getState().renameCategory(group.id, name),
                  'preferences.categories.renamed'
                );
                if (ok) setRenaming(null);
                // Renommée, la ligne revient sous son nouvel identifiant ;
                // refusée, le champ reste ouvert.
                focusNext(ok ? ['data-cat-rename', `user/-/label/${name.trim()}`] : ['data-cat-field', group.id]);
              }}
              onAskDelete={() => { setConfirming(group.id); setRenaming(null); }}
              onCancelDelete={() => setConfirming(null)}
              onDelete={async () => {
                const ok = await run(
                  () => useFeedStore.getState().deleteCategory(group.id),
                  'preferences.categories.deleted'
                );
                // La boîte se ferme dans les deux cas : un échec est dit par le toast de `run`.
                setConfirming(null);
                if (ok) {
                  setExpanded(null);
                  // La ligne part avec son bouton : l'en-tête de la catégorie
                  // suivante, de la précédente, sinon « Sans catégorie », où
                  // ses flux sont passés. Refusée, la boîte rend le focus à
                  // « Supprimer », resté là.
                  focusNext(
                    categories[index + 1] ? ['data-cat-toggle', categories[index + 1].id] : null,
                    index > 0 ? ['data-cat-toggle', categories[index - 1].id] : null,
                    ['data-cat-toggle', '__none__'],
                  );
                }
              }}
              onMove={(feedId, name) => moveFrom(group, feedId, name)}
              onCancelMove={cancelMove}
            />
          ))}

          {uncategorised.length > 0 && (
            <CategoryRow
              key="__none__"
              group={noneGroup}
              first={categories.length === 0}
              names={allNames}
              owners={owners}
              busy={busy}
              readOnly
              expanded={expanded === '__none__'}
              renaming={false}
              confirming={false}
              onToggle={() => setExpanded((c) => (c === '__none__' ? null : '__none__'))}
              onMove={(feedId, name) => moveFrom(noneGroup, feedId, name)}
              onCancelMove={cancelMove}
            />
          )}
        </div>
      )}
    </div>
  );
}

interface CategoryRowProps {
  group: CategoryGroup;
  first: boolean;
  names: string[];
  owners: NameOwners;
  busy: boolean;
  /** La pseudo-catégorie « sans catégorie » : ni renommable ni supprimable. */
  readOnly?: boolean;
  expanded: boolean;
  renaming: boolean;
  confirming: boolean;
  onToggle: () => void;
  onStartRename?: () => void;
  onCancelRename?: () => void;
  onRename?: (name: string) => void;
  onAskDelete?: () => void;
  onCancelDelete?: () => void;
  onDelete?: () => void;
  onMove: (feedId: string, categoryName: string) => void;
  onCancelMove: (feedId: string) => void;
}

function CategoryRow({
  group, first, names, owners, busy, readOnly, expanded, renaming, confirming,
  onToggle, onStartRename, onCancelRename, onRename, onAskDelete, onCancelDelete, onDelete, onMove, onCancelMove,
}: CategoryRowProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(group.label);
  const refusalId = useId();
  // Le nom inchangé n'a pas de motif : le bouton est seulement grisé.
  const issue = draft.trim() !== group.label ? categoryNameIssue(draft, owners, group.id) : null;

  return (
    <div style={{ borderTop: first ? undefined : '1px solid var(--panel-border)' }}>
      {/* `group` est indispensable : sans lui, les actions ci-dessous portent
          `group-hover:opacity-100` sans jamais avoir de parent à survoler et
          restent invisibles pour toujours. Au doigt, `prefs-row-action` les
          affiche déjà via `@media (hover: none)`. */}
      <div className="group prefs-tap-row flex items-center gap-2 px-3 py-2" style={{ background: 'var(--panel-header-bg)' }}>
        <button
          onClick={onToggle}
          className="prefs-tap-btn flex items-center gap-2 min-w-0 flex-1 text-left"
          aria-expanded={expanded}
          data-cat-toggle={group.id}
        >
          <svg
            className={`w-3 h-3 flex-shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
            viewBox="0 0 20 20" fill="currentColor" style={{ color: 'var(--list-time)' }}
          >
            <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
          </svg>
          <span dir="auto" className="text-[13px] font-medium truncate" style={{ color: 'var(--list-title)' }}>
            {group.label}
          </span>
          <span className="text-xs tabular-nums flex-shrink-0" style={{ color: 'var(--list-time)' }}>
            {group.feeds.length}
          </span>
        </button>

        {/* Les boutons restent pendant la confirmation : la boîte rend le focus
            à celui qui l'a ouverte, qui doit donc exister encore. */}
        {!readOnly && !renaming && (
          <>
            <button
              // Un nom abandonné la fois d'avant ne revient pas.
              onClick={() => { setDraft(group.label); onStartRename?.(); }}
              data-cat-rename={group.id}
              disabled={busy}
              className="prefs-row-action prefs-tap-btn p-1 rounded opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
              style={{ color: 'var(--list-summary)' }}
              title={t('preferences.categories.rename')}
              aria-label={t('app.labelValue', { label: t('preferences.categories.rename'), value: group.label })}
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z" />
              </svg>
            </button>
            <button
              onClick={onAskDelete}
              disabled={busy}
              className="prefs-row-action prefs-tap-btn p-1 rounded opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
              style={{ color: 'var(--danger)' }}
              title={t('preferences.categories.delete')}
              aria-label={t('app.labelValue', { label: t('preferences.categories.delete'), value: group.label })}
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
              </svg>
            </button>
          </>
        )}
      </div>

      {renaming && (
        <div className="px-3 py-2" style={{ background: 'var(--panel-bg)' }}>
          <div className="flex items-center gap-2">
          <input
            autoFocus
            data-cat-field={group.id}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-invalid={!!issue || undefined}
            aria-describedby={refusalId}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !busy && isValidCategoryName(draft) && !issue) onRename?.(draft);
              if (e.key === 'Escape') { e.stopPropagation(); onCancelRename?.(); }
            }}
            aria-label={t('preferences.categories.rename')}
            className="flex-1 min-w-0 px-2.5 py-1.5 text-sm rounded-md"
            style={{ border: '1px solid var(--panel-border)', color: 'var(--list-title)', background: 'var(--panel-header-bg)' }}
          />
          <button
            onClick={() => onRename?.(draft)}
            disabled={busy || !isValidCategoryName(draft) || !!issue || draft.trim() === group.label}
            className="prefs-tap-btn px-2.5 py-1.5 text-[13px] font-medium rounded-md disabled:opacity-40"
            style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
          >
            {t('preferences.categories.save')}
          </button>
          <button
            onClick={onCancelRename}
            className="prefs-tap-btn px-2.5 py-1.5 text-[13px] rounded-md"
            style={{ color: 'var(--list-summary)' }}
          >
            {t('preferences.categories.cancel')}
          </button>
          </div>
          <NameRefusal id={refusalId} issue={issue} name={draft} />
        </div>
      )}

      {/* Par la boîte de confirmation, plus en place sous la ligne. Elle dit ce
          qui arrive aux flux : c'est la question que pose toute suppression de
          catégorie, et y répondre après coup est trop tard. */}
      <ConfirmDialog
        open={!!confirming}
        title={t('preferences.categories.deleteTitle', { name: group.label })}
        message={t('preferences.categories.deleteWarning', { count: group.feeds.length })}
        confirmLabel={t('preferences.categories.confirmDelete')}
        danger
        onConfirm={async () => { await onDelete?.(); }}
        onCancel={() => onCancelDelete?.()}
      />

      {expanded && (
        <div style={{ background: 'var(--panel-bg)' }}>
          {group.feeds.map((feed) => (
            <FeedRow
              key={feed.id}
              feed={feed}
              current={readOnly ? '' : group.label}
              names={names}
              owners={owners}
              busy={busy}
              onMove={onMove}
              onCancelMove={onCancelMove}
            />
          ))}
        </div>
      )}
    </div>
  );
}

const NEW_CATEGORY = '__new__';

function FeedRow({
  feed, current, names, owners, busy, onMove, onCancelMove,
}: {
  feed: Subscription; current: string; names: string[]; owners: NameOwners; busy: boolean;
  onMove: (id: string, name: string) => void; onCancelMove: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState('');
  const refusalId = useId();
  // Une « nouvelle » catégorie au nom d'une catégorie existante (même vide,
  // même autrement capitalisée) n'est pas un refus : le flux y va, sous son
  // nom exact. Au nom d'une étiquette, ou avec « / », refus et motif.
  const found = categoryNameIssue(draft, owners);
  const issue = found === 'category' ? null : found;
  const wanted = draft.trim().toLowerCase();
  const target = owners.categories.map(nameOf).find((n) => n.toLowerCase() === wanted) ?? draft.trim();
  const canMove = !busy && isValidCategoryName(draft) && !issue;
  const cancel = () => { setCreating(false); onCancelMove(feed.id); };

  return (
    <div style={{ borderTop: '1px solid var(--panel-border)' }}>
    {/* Sur un écran étroit, les deux boutons de « Nouvelle catégorie » passent
        sous le champ : à 320 px, ils ne tiennent pas à côté. */}
    <div className={`prefs-tap-row flex items-center gap-2 px-3 py-1.5 pl-8 ${creating ? 'flex-wrap' : ''}`}>
      <span dir="auto" className={`flex-1 text-left text-[13px] truncate ${creating ? 'min-w-[72px]' : 'min-w-0'}`} style={{ color: 'var(--list-title)' }}>
        {feed.title}
      </span>

      {creating ? (
        <>
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-invalid={!!issue || undefined}
            aria-describedby={refusalId}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && canMove) { onMove(feed.id, target); setCreating(false); }
              if (e.key === 'Escape') { e.stopPropagation(); cancel(); }
            }}
            placeholder={t('preferences.categories.newName')}
            aria-label={t('preferences.categories.newName')}
            className="w-40 px-2 py-1 text-[13px] rounded-md"
            style={{ border: '1px solid var(--panel-border)', color: 'var(--list-title)', background: 'var(--panel-header-bg)' }}
          />
          <div className="flex items-center gap-2 ml-auto">
            <button
              onClick={() => { if (canMove) { onMove(feed.id, target); setCreating(false); } }}
              disabled={!canMove}
              className="prefs-tap-btn px-2 py-1 text-[13px] font-medium rounded-md disabled:opacity-40"
              style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
            >
              {t('preferences.categories.move')}
            </button>
            <button
              onClick={cancel}
              className="prefs-tap-btn px-2 py-1 text-[13px] rounded-md"
              style={{ color: 'var(--list-summary)' }}
            >
              {t('preferences.categories.cancel')}
            </button>
          </div>
        </>
      ) : (
        <select
          value={current}
          data-feed-move={feed.id}
          disabled={busy}
          onChange={(e) => {
            if (e.target.value === NEW_CATEGORY) { setDraft(''); setCreating(true); return; }
            if (e.target.value !== current) onMove(feed.id, e.target.value);
          }}
          aria-label={t('app.labelValue', { label: t('preferences.categories.moveTo'), value: feed.title })}
          className="px-2 py-1 text-[13px] rounded-md flex-shrink-0 max-w-[45%]"
          style={{ border: '1px solid var(--panel-border)', color: 'var(--list-title)', background: 'var(--panel-header-bg)' }}
        >
          {/* Un flux sans catégorie n'a pas de valeur courante à sélectionner ;
              l'entrée vide sert d'invite et ne peut pas être rechoisie — le
              modèle n'offre pas de « retirer d'une catégorie ». */}
          {!current && <option value="">{t('preferences.categories.moveTo')}</option>}
          {names.map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
          <option value={NEW_CATEGORY}>{t('preferences.categories.newCategory')}</option>
        </select>
      )}
    </div>
      {creating && <NameRefusal id={refusalId} issue={issue} name={draft} spacing="-mt-0.5 pb-1.5 pl-8 pr-3" />}
    </div>
  );
}
