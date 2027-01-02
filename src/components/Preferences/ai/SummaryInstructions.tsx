import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import {
  getAiSummaryProfiles, createAiSummaryProfile, updateAiSummaryProfile, deleteAiSummaryProfile, assignAiSummaryProfile,
  getAdminUsers, type AiSummaryProfile, type AiSummaryProfilesAdmin,
} from '../../../api/backend';
import { localeTag } from '../../../lib/localeTag';
import type { User } from '../../../types';
import { useAiStore } from '../../../stores/aiStore';
import ConfirmDialog from '../../ConfirmDialog';
import { BlockTitle } from './shared';
import { PrefGroupTitle, PrefIntro } from '../prefsUi';
import { inputClass, inputStyle, quietBtn } from './styles';

const KNOWN_ERRORS = new Set(['duplicate_name', 'invalid_name', 'invalid_name_chars', 'invalid_text', 'too_many_profiles']);
/** Le code d'erreur du serveur, s'il en a rendu un que cet écran sait dire. */
function errorCode(err: unknown): string | null {
  const code = axios.isAxiosError(err) ? (err.response?.data as { error?: unknown } | undefined)?.error : undefined;
  return typeof code === 'string' && KNOWN_ERRORS.has(code) ? code : null;
}

interface Draft { id: string | null; name: string; text: string }

/**
 * Bloc « Consignes de résumé », réservé à l'admin (issue #41). Il écrit des
 * consignes nommées — la langue, la longueur, la forme, le ton du résumé —
 * puis choisit, compte par compte, qui utilise laquelle. Un compte sans
 * consigne garde celle de FriRSS.
 *
 * - L'utilisateur n'écrit jamais de consigne : ce bloc n'est pas rendu pour
 *   lui, et ses routes lui sont fermées.
 * - Le serveur garde ses lignes techniques autour du texte de l'admin ;
 *   l'éditeur dit lesquelles et pourquoi (une page web peut cacher des phrases
 *   adressées à l'IA).
 * - La liste des comptes n'apparaît qu'avec au moins une consigne : sans
 *   elle, chaque liste déroulante n'aurait qu'un choix.
 * - Chargé à chaque affichage de la section, jamais pendant qu'elle est masquée.
 */
export default function SummaryInstructions({ active }: { active: boolean }) {
  const { t, i18n } = useTranslation();
  const uid = useId();
  const [data, setData] = useState<AiSummaryProfilesAdmin | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editorError, setEditorError] = useState('');
  const [blockError, setBlockError] = useState('');
  // Un enregistrement en cours : un second clic créait une seconde consigne.
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  // L'éditeur ouvert au départ d'un enregistrement : la réponse ne ferme que lui.
  const editSeq = useRef(0);
  const [saved, setSaved] = useState(false);
  const [toDelete, setToDelete] = useState<AiSummaryProfile | null>(null);
  // Les comptes dont l'attribution est en route : leur liste attend la réponse.
  const [assigning, setAssigning] = useState<ReadonlySet<number>>(new Set());
  const [assignError, setAssignError] = useState('');
  const nameRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const addRef = useRef<HTMLButtonElement | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  // Où rendre le focus quand ce qui le portait disparaît (éditeur fermé, ligne
  // supprimée) : sans cela il tombait sur la page, et Échap ne fermait plus
  // les Préférences. `'add'` : le bouton « Nouvelle consigne », démonté tant
  // que l'éditeur est ouvert.
  const focusAfter = useRef<HTMLElement | 'add' | null>(null);
  const reloadConfig = () => { void useAiStore.getState().load(); };

  // Dépend de `active` seul : recharger au changement de langue écraserait une saisie.
  useEffect(() => {
    if (!active) return;
    let stale = false;
    Promise.all([getAiSummaryProfiles(), getAdminUsers()])
      .then(([d, u]) => { if (!stale) { setData(d); setUsers(u); setLoadFailed(false); } })
      .catch(() => { if (!stale) setLoadFailed(true); });
    return () => { stale = true; };
  }, [active]);

  // L'éditeur qui s'ouvre prend le focus sur son premier champ.
  const editingKey = draft ? draft.id ?? 'new' : null;
  useEffect(() => { if (editingKey) nameRef.current?.focus(); }, [editingKey]);

  // Après chaque rendu : le focus demandé est rendu dès que sa cible existe.
  useEffect(() => {
    const target = focusAfter.current;
    if (!target) return;
    if (draft) {
      // Une ligne supprimée pendant qu'un éditeur est ouvert : le focus y retourne.
      if (target === 'add') { focusAfter.current = null; nameRef.current?.focus(); }
      return;
    }
    focusAfter.current = null;
    const wanted = target !== 'add' && target.isConnected ? target : addRef.current;
    const el = wanted && !wanted.hasAttribute('disabled')
      ? wanted
      : sectionRef.current?.querySelector<HTMLElement>('button:not(:disabled)');
    el?.focus();
  });

  const fmt = (n: number) => {
    try { return new Intl.NumberFormat(localeTag(i18n?.language ?? '') || undefined).format(n); } catch { return String(n); }
  };
  const muted = 'var(--list-summary)';
  const labelClass = 'block text-[13px] mb-1';
  const rowBtn = `${quietBtn} min-h-[32px] hover-tint`;

  if (loadFailed && !data) {
    return (
      <section className="space-y-3">
        <BlockTitle>{t('ai.instructions.title')}</BlockTitle>
        <p role="alert" className="text-[13px]" style={{ color: 'var(--danger)' }}>{t('ai.instructions.loadFailed')}</p>
      </section>
    );
  }

  const profiles = data?.profiles ?? [];
  const assignments = data?.assignments ?? {};
  const limits = data?.limits ?? { maxProfiles: 20, maxNameChars: 40, maxTextChars: 2000 };
  const usedBy = (id: string) => Object.values(assignments).filter((p) => p === id).length;
  const atLimit = profiles.length >= limits.maxProfiles;

  function open(profile: AiSummaryProfile | null, opener: HTMLElement) {
    editSeq.current++;
    openerRef.current = opener;
    setEditorError('');
    setBlockError('');
    setSaved(false);
    setDraft(profile ? { id: profile.id, name: profile.name, text: profile.text } : { id: null, name: '', text: data?.defaultText ?? '' });
  }
  function close() {
    // Le focus revient d'où l'éditeur a été ouvert ; pour une nouvelle
    // consigne, au bouton d'ajout, qui se remonte à la fermeture.
    editSeq.current++;
    focusAfter.current = openerRef.current ?? 'add';
    setDraft(null);
    setEditorError('');
  }

  const name = draft?.name.trim() ?? '';
  const text = draft?.text.trim() ?? '';
  const tooLong = text.length > limits.maxTextChars;
  const canSave = !!draft && !saving && name.length > 0 && name.length <= limits.maxNameChars && text.length > 0 && !tooLong;

  async function save() {
    if (!draft || !canSave || savingRef.current) return;
    const seq = editSeq.current;
    savingRef.current = true;
    setSaving(true);
    setEditorError('');
    try {
      const profile = draft.id === null
        ? await createAiSummaryProfile({ name, text })
        : await updateAiSummaryProfile(draft.id, { name, text });
      setData((d) => d && {
        ...d,
        profiles: draft.id === null ? [...d.profiles, profile] : d.profiles.map((p) => (p.id === profile.id ? profile : p)),
      });
      if (editSeq.current === seq) {
        setSaved(true);
        close();
      }
      // Le texte de sa propre consigne a pu changer : rien à recharger côté
      // curseur, mais la configuration reste la source de « longueur fixée ».
      reloadConfig();
    } catch (err) {
      // Clés écrites en toutes lettres : la couverture des traductions les lit dans le source.
      const code = errorCode(err);
      const say = editSeq.current === seq ? setEditorError : setBlockError;
      say(code === 'too_many_profiles' ? t('ai.instructions.limit', { max: limits.maxProfiles })
        : code === 'invalid_name' ? t('ai.instructions.errors.invalid_name', { max: limits.maxNameChars })
        : code === 'invalid_name_chars' ? t('ai.instructions.errors.invalid_name_chars')
          : code === 'invalid_text' ? t('ai.instructions.errors.invalid_text', { max: limits.maxTextChars })
            : code === 'duplicate_name' ? t('ai.instructions.errors.duplicate_name')
              : t('ai.instructions.errors.generic'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function remove(profile: AiSummaryProfile) {
    setToDelete(null);
    setBlockError('');
    try {
      await deleteAiSummaryProfile(profile.id);
      setData((d) => d && {
        ...d,
        profiles: d.profiles.filter((p) => p.id !== profile.id),
        assignments: Object.fromEntries(Object.entries(d.assignments).filter(([, id]) => id !== profile.id)),
      });
      if (draft?.id === profile.id) setDraft(null);
      // La confirmation a rendu le focus au bouton « Supprimer » de la ligne, qui disparaît.
      focusAfter.current = 'add';
      reloadConfig();
    } catch {
      setBlockError(t('ai.instructions.errors.generic'));
    }
  }

  async function assign(user: User, profileId: string | null) {
    setAssignError('');
    setAssigning((s) => new Set(s).add(user.id));
    try {
      await assignAiSummaryProfile(user.id, profileId);
      // Seule la ligne de CE compte change : la réponse porte toute la table
      // telle que le serveur la voyait alors, et deux réponses revenues dans
      // le désordre remettaient l'ancienne valeur d'un autre compte.
      setData((d) => {
        if (!d) return d;
        const next = { ...d.assignments };
        if (profileId === null) delete next[String(user.id)];
        else next[String(user.id)] = profileId;
        return { ...d, assignments: next };
      });
      reloadConfig();
    } catch {
      // La liste n'a pas bougé : elle montre toujours ce que le serveur a gardé.
      setAssignError(t('ai.instructions.errors.generic'));
    } finally {
      setAssigning((s) => { const n = new Set(s); n.delete(user.id); return n; });
    }
  }

  const editedName = draft?.id ? profiles.find((p) => p.id === draft.id)?.name ?? '' : '';
  const editedInUse = !!draft?.id && usedBy(draft.id) > 0;
  const deleteCount = toDelete ? usedBy(toDelete.id) : 0;

  return (
    <section ref={sectionRef} className="space-y-3">
      <BlockTitle>{t('ai.instructions.title')}</BlockTitle>
      <PrefIntro>{t('ai.instructions.intro')}</PrefIntro>

      {blockError && <p role="alert" className="text-[13px]" style={{ color: 'var(--danger)' }}>{blockError}</p>}

      {profiles.length > 0 && (
        <ul className="rounded-lg" style={{ border: '1px solid var(--panel-border)' }}>
          {profiles.map((p, i) => {
            const n = usedBy(p.id);
            return (
              <li key={p.id} className="px-3 py-2.5" style={i === 0 ? undefined : { borderTop: '1px solid var(--panel-border)' }}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <div className="min-w-0 flex-1 basis-40">
                    <span dir="auto" title={p.name} className="block text-sm font-semibold truncate text-left" style={{ color: 'var(--list-title)' }}>{p.name}</span>
                    <span className="block text-xs" style={{ color: muted }}>
                      {n === 0 ? t('ai.instructions.usedByNone') : t('ai.instructions.usedBy', { count: n })}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 ml-auto -mr-1.5">
                    <button type="button" aria-label={`${t('ai.admin.edit')} — ${p.name}`} onClick={(e) => open(p, e.currentTarget)} className={rowBtn} style={{ color: 'var(--list-title)' }}>{t('ai.admin.edit')}</button>
                    <button type="button" aria-label={`${t('ai.admin.delete')} — ${p.name}`} onClick={() => setToDelete(p)} className={rowBtn} style={{ color: 'var(--danger)' }}>{t('ai.admin.delete')}</button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {draft ? (
        <div role="group" aria-labelledby={`${uid}-editor`} className="space-y-4 rounded-lg p-3 sm:p-4" style={{ border: '1px solid var(--panel-border)' }}>
          <h4 id={`${uid}-editor`} dir="auto" className="text-sm font-semibold break-words" style={{ color: 'var(--list-title)' }}>
            {draft.id ? t('ai.instructions.editTitle', { name: editedName }) : t('ai.instructions.add')}
          </h4>
          <div>
            <label htmlFor={`${uid}-name`} className={labelClass} style={{ color: muted }}>{t('ai.instructions.name')}</label>
            <input
              ref={nameRef} id={`${uid}-name`} type="text" dir="auto" value={draft.name} maxLength={limits.maxNameChars} autoComplete="off"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className={inputClass} style={inputStyle}
            />
          </div>
          <div>
            <label htmlFor={`${uid}-text`} className={labelClass} style={{ color: muted }}>{t('ai.instructions.text')}</label>
            {/* Pas de `maxLength` : un texte collé trop long serait coupé sans
                rien dire. Le compteur le signale et « Enregistrer » attend. */}
            <textarea
              id={`${uid}-text`} dir="auto" rows={8} value={draft.text} spellCheck
              aria-describedby={`${uid}-count ${uid}-decide`} aria-invalid={tooLong || undefined}
              onChange={(e) => setDraft({ ...draft, text: e.target.value })}
              className={`${inputClass} block resize-y leading-relaxed min-h-[8rem]`} style={inputStyle}
            />
            <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <button
                type="button" onClick={() => setDraft({ ...draft, text: data?.defaultText ?? '' })}
                className={`${quietBtn} -ml-2.5 min-h-[32px] hover-tint`} style={{ color: 'var(--list-title)' }}
              >
                {t('ai.instructions.reset')}
              </button>
              <span id={`${uid}-count`} className="ml-auto text-xs tabular-nums" style={{ color: tooLong ? 'var(--danger)' : muted }}>
                {`${fmt(text.length)} / ${fmt(limits.maxTextChars)}`}
              </span>
            </div>
          </div>
          <div className="space-y-2 text-xs max-w-prose" style={{ color: muted }}>
            <p id={`${uid}-decide`}>{t('ai.instructions.youDecide')}</p>
            <p>
              <strong className="block font-semibold" style={{ color: 'var(--list-title)' }}>{t('ai.instructions.fixedTitle')}</strong>
              {t('ai.instructions.fixedBody')}
            </p>
            {editedInUse && <p>{t('ai.instructions.regenNote')}</p>}
          </div>
          {editorError && <p role="alert" className="text-[13px]" style={{ color: 'var(--danger)' }}>{editorError}</p>}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button type="button" onClick={() => void save()} disabled={!canSave} className="prefs-tap-btn disabled:opacity-60 disabled:cursor-default px-4 py-1.5 min-h-[32px] text-[13px] font-semibold rounded-md cursor-pointer" style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}>{t('ai.admin.save')}</button>
            <button type="button" onClick={close} className={`${quietBtn} min-h-[32px] hover-tint`} style={{ color: 'var(--list-title)' }}>{t('ai.instructions.cancel')}</button>
          </div>
        </div>
      ) : data && (
        <div>
          <button
            ref={addRef} type="button" onClick={(e) => open(null, e.currentTarget)} disabled={atLimit}
            aria-describedby={atLimit ? `${uid}-limit` : undefined}
            className="prefs-tap-btn inline-flex items-center gap-1.5 pl-2.5 pr-3 py-1.5 min-h-[32px] text-[13px] font-semibold rounded-md cursor-pointer hover-tint disabled:opacity-40 disabled:cursor-default"
            style={{ border: '1px solid var(--panel-border)', color: 'var(--list-title)' }}
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true"><path strokeLinecap="round" d="M12 5v14M5 12h14" /></svg>
            {t('ai.instructions.add')}
          </button>
          {atLimit && <p id={`${uid}-limit`} className="text-xs mt-1.5" style={{ color: muted }}>{t('ai.instructions.limit', { max: limits.maxProfiles })}</p>}
        </div>
      )}
      {/* Région montée en permanence, vide au repos : née avec son texte, elle
          n'était souvent pas annoncée (liveRegions.test). */}
      <span role="status" className={saved && !draft ? 'block text-[13px] success-note' : 'sr-only'}>{saved && !draft ? t('ai.admin.saved') : ''}</span>

      {profiles.length > 0 && users.length > 0 && (
        <div>
          <PrefGroupTitle>{t('ai.instructions.whoTitle')}</PrefGroupTitle>
          {/* Ici, pas en tête du bloc : avec beaucoup de consignes et de comptes,
              l'erreur d'une attribution restait hors de l'écran. */}
          {assignError && <p role="alert" className="text-[13px] mb-2" style={{ color: 'var(--danger)' }}>{assignError}</p>}
          <ul className="rounded-lg" style={{ border: '1px solid var(--panel-border)' }}>
            {users.map((u, i) => {
              const inactive = u.active === 0 || u.active === false;
              // Un nom affiché fait d'espaces ne laisse pas une ligne sans nom.
              const shown = u.display_name?.trim() || u.username;
              return (
                <li key={u.id} className="px-3 py-2" style={i === 0 ? undefined : { borderTop: '1px solid var(--panel-border)' }}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <div className="flex items-baseline gap-2 min-w-0 flex-1 basis-32">
                      <label htmlFor={`${uid}-user-${u.id}`} dir="auto" title={shown} className="text-sm truncate min-w-0" style={{ color: 'var(--list-title)', opacity: inactive ? 0.6 : 1 }}>{shown}</label>
                      {inactive && <span className="flex-shrink-0 text-xs" style={{ color: muted }}>{t('ai.instructions.inactive')}</span>}
                    </div>
                    <select
                      id={`${uid}-user-${u.id}`} value={assignments[String(u.id)] ?? ''} disabled={assigning.has(u.id)}
                      onChange={(e) => void assign(u, e.target.value || null)}
                      className={`${inputClass} !w-auto flex-1 basis-44 min-w-0 max-w-full disabled:opacity-60`} style={inputStyle}
                    >
                      <option value="">{t('ai.instructions.original')}</option>
                      {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <ConfirmDialog
        open={toDelete !== null}
        title={t('ai.instructions.deleteTitle', { name: toDelete?.name ?? '' })}
        warning={toDelete ? (deleteCount === 0 ? t('ai.instructions.deleteNone') : t('ai.instructions.deleteWarning', { count: deleteCount })) : undefined}
        confirmLabel={t('ai.admin.delete')}
        danger
        onConfirm={() => (toDelete ? void remove(toDelete) : undefined)}
        onCancel={() => setToDelete(null)}
      />
    </section>
  );
}
