import { useState, useEffect, useId, useRef, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/authStore';
import {
  getAdminUsers, createAdminUser, updateAdminUser, deleteAdminUser, unlinkAdminUserSso,
  setAdminUserPassword, getAdminSettings, updateAdminSettings,
} from '../../api/backend';
import type { User } from '../../types';
import BackupBlock from './admin/BackupBlock';
import ConfirmDialog from '../ConfirmDialog';
import { PrefHeading } from './prefsUi';
import { useUiStore } from '../../stores/uiStore';
import { writeLocal } from '../../lib/localStore';
import { focusFirstIfLost } from '../../lib/focusWhenLost';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface AdminSettings {
  registrationEnabled?: boolean;
  loginAnimation?: string;
  oidcEnabled?: boolean;
  ssoOnly?: boolean;
  redirectUri?: string;
  oidcIssuer?: string;
  oidcClientId?: string;
  oidcButtonLabel?: string;
  oidcClientSecret?: string;
}

/* ── Small text input used in the admin create-user form ───────────── */
interface AdminInputProps {
  type?: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  maxLength?: number;
}
// L'exemple tient lieu de libellé visible dans ce formulaire serré : il est
// aussi le nom du champ (sans quoi seul le placeholder le nommait, mal
// annoncé). `autoComplete` : le compte qu'on CRÉE n'est pas celui de l'admin —
// sans « new-password », le navigateur y proposait ses propres identifiants.
function AdminInput({ type = 'text', placeholder, value, onChange, autoComplete, maxLength }: AdminInputProps) {
  return (
    <input
      type={type}
      maxLength={maxLength}
      placeholder={placeholder}
      aria-label={placeholder}
      autoComplete={autoComplete}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full px-3 py-1.5 text-sm rounded-md"
      style={{
        border: '1px solid var(--panel-border)',
        color: 'var(--list-title)',
        background: 'var(--panel-header-bg)',
      }}
    />
  );
}

/* ── Read-only value with a copy button (callback URL, break-glass URL…) ── */
function CopyField({ label, value, hint }: { label: string; value: string; hint?: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="text-[11px] font-medium mb-0.5 block" style={{ color: 'var(--list-summary)' }}>
        {label}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="text"
          readOnly
          value={value}
          onFocus={(e) => e.target.select()}
          className="flex-1 min-w-0 px-3 py-1.5 text-[13px] rounded-md font-mono"
          style={{ border: '1px solid var(--panel-border)', color: 'var(--list-title)', background: 'var(--panel-header-bg)' }}
        />
        <button
          type="button"
          onClick={() => {
            navigator.clipboard?.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }).catch(() => {});
          }}
          className="px-2.5 py-1.5 text-[13px] font-medium rounded-md flex-shrink-0 transition-colors"
          style={{ background: copied ? 'var(--accent)' : 'var(--panel-border)', color: copied ? 'var(--on-accent)' : 'var(--list-title)' }}
        >
          {copied ? `✓ ${t('admin.copied')}` : t('admin.copy')}
        </button>
      </div>
      {hint && (
        <p className="text-xs mt-1" style={{ color: 'var(--list-summary)' }}>{hint}</p>
      )}
    </div>
  );
}

/* ── Admin Tab ─────────────────────────────────────────────────────── */
export default function AdminTab({ active = true }: { active?: boolean }) {
  const { t } = useTranslation();
  const currentUser = useAuthStore((s) => s.backendUser);
  const [users, setUsers] = useState<User[]>([]);
  const [settings, setSettings] = useState<AdminSettings>({});
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  // L'action sur un compte en attente de confirmation. Les pastilles « Admin »
  // et « Actif » agissaient au premier clic, et « Supprimer » validait au
  // second clic d'un double-clic : tout passe désormais par `ConfirmDialog`.
  const [pending, setPending] = useState<{ kind: 'promote' | 'demote' | 'activate' | 'deactivate' | 'delete' | 'unlinkSso'; user: User } | null>(null);
  const pushToast = useUiStore((s) => s.pushToast);
  // La carte du compte supprimé part avec son bouton : le focus tombait sur
  // <body> (Tab repartait de « Theme »). Il va à la carte qui prend sa place,
  // à la précédente si c'était la dernière — son bouton Supprimer, à défaut
  // (son propre compte n'en a pas) son premier bouton utilisable.
  const usersRef = useRef<HTMLDivElement>(null);
  const [focusCard, setFocusCard] = useState<{ index: number } | null>(null);
  useEffect(() => {
    if (!focusCard) return;
    const cards = usersRef.current?.children;
    if (!cards?.length) return;
    const card = cards[Math.min(Math.max(focusCard.index, 0), cards.length - 1)];
    focusFirstIfLost([
      card.querySelector<HTMLElement>('[data-admin-delete]'),
      card.querySelector<HTMLElement>('button:not([disabled])'),
    ]);
  }, [focusCard]);
  const [saved, setSaved] = useState(false);
  const [oidcForm, setOidcForm] = useState<Record<string, string>>({});
  // Une saisie SSO pas encore enregistrée : la relecture au retour sur la
  // section l'effaçait.
  const oidcDirty = useRef<Record<string, string> | null>(null);
  const oidcIds = useId();

  // New-user form
  const emptyNewUser = { username: '', displayName: '', email: '', password: '', role: 'user' };
  const [newUser, setNewUser] = useState(emptyNewUser);
  const [createError, setCreateError] = useState('');
  const [creating, setCreating] = useState(false);

  // Per-user password reset
  const [pwUserId, setPwUserId] = useState<number | null>(null);
  const [pwValue, setPwValue] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwSaving, setPwSaving] = useState(false);
  const [pwDone, setPwDone] = useState(false);

  // Per-user profile edit (display name + email)
  const [editUserId, setEditUserId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState({ displayName: '', email: '' });
  const [editError, setEditError] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  // L'éditeur ouvert (profil ou mot de passe) au départ d'une requête : la
  // réponse ne ferme que lui, pas celui d'un autre compte ouvert depuis.
  const editSeq = useRef(0);

  // La section reste montée une fois visitée : revenir dessus doit être
  // instantané. On revalide donc à chaque retour, mais sans toucher à
  // `loading` — repasser par l'écran vide annulerait le bénéfice, et les
  // données affichées restent valables le temps de l'aller-retour.
  useEffect(() => {
    if (!active) return;
    Promise.all([getAdminUsers(), getAdminSettings()])
      .then(([u, s]) => {
        setUsers(u);
        setSettings(s as AdminSettings);
        if (!oidcDirty.current) {
          setOidcForm({
            oidcIssuer: (s.oidcIssuer as string) || '',
            oidcClientId: (s.oidcClientId as string) || '',
            oidcClientSecret: '',
            oidcButtonLabel: (s.oidcButtonLabel as string) || 'Authentik',
          });
        }
        setLoadFailed(false);
      })
      // Sans ce `catch`, un échec affichait « 0 utilisateur » comme une liste vide.
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [active]);

  // Appelée par la boîte de confirmation. Un échec le dit : le compte n'est
  // pas changé, et rien ne doit laisser croire le contraire.
  async function runPending() {
    if (!pending) return;
    const { kind, user } = pending;
    try {
      if (kind === 'delete') {
        await deleteAdminUser(user.id);
        setFocusCard({ index: users.findIndex((u) => u.id === user.id) });
        setUsers((prev) => prev.filter((u) => u.id !== user.id));
      } else if (kind === 'unlinkSso') {
        await unlinkAdminUserSso(user.id);
        setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, sso_linked: false } : u)));
      } else {
        const patch = kind === 'promote' || kind === 'demote'
          ? { role: kind === 'promote' ? 'admin' : 'user' }
          : { active: kind === 'activate' };
        const updated = await updateAdminUser(user.id, patch);
        setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      }
    } catch {
      pushToast(t('admin.errorUpdate'), { tone: 'error' });
    } finally {
      setPending(null);
    }
  }

  function togglePwEditor(user: User) {
    editSeq.current++;
    setPwSaving(false);
    setEditSaving(false);
    setPwError('');
    setPwDone(false);
    setPwValue('');
    setEditUserId(null);
    setPwUserId((prev) => (prev === user.id ? null : user.id));
  }

  function toggleEditor(user: User) {
    editSeq.current++;
    setPwSaving(false);
    setEditSaving(false);
    setEditError('');
    setPwUserId(null);
    setEditUserId((prev) => {
      if (prev === user.id) return null;
      setEditDraft({ displayName: user.display_name || '', email: user.email || '' });
      return user.id;
    });
  }

  async function saveProfile(user: User) {
    setEditError('');
    if (editDraft.email && !EMAIL_RE.test(editDraft.email)) {
      return setEditError(t('admin.errorEmailInvalid'));
    }
    const seq = editSeq.current;
    setEditSaving(true);
    try {
      // Un champ vidé part vide : tu, il laissait l'ancienne valeur, et
      // l'éditeur se fermait comme si elle avait été effacée.
      const updated = await updateAdminUser(user.id, {
        displayName: editDraft.displayName.trim(),
        email: editDraft.email.trim(),
      });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      if (editSeq.current === seq) setEditUserId(null);
    } catch {
      if (editSeq.current === seq) setEditError(t('admin.errorUpdate'));
      else pushToast(t('admin.errorUpdate'), { tone: 'error' });
    } finally {
      if (editSeq.current === seq) setEditSaving(false);
    }
  }

  async function savePassword(user: User) {
    setPwError('');
    if (pwValue.length < 6) {
      return setPwError(t('admin.errorPasswordShort'));
    }
    const seq = editSeq.current;
    setPwSaving(true);
    try {
      await setAdminUserPassword(user.id, pwValue);
      if (editSeq.current === seq) {
        setPwUserId(null);
        setPwValue('');
      }
      setPwDone(true);
      setTimeout(() => setPwDone(false), 2500);
    } catch {
      if (editSeq.current === seq) setPwError(t('admin.errorPasswordReset'));
      else pushToast(t('admin.errorPasswordReset'), { tone: 'error' });
    } finally {
      if (editSeq.current === seq) setPwSaving(false);
    }
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setCreateError('');
    if (newUser.username.trim().length < 3) {
      return setCreateError(t('admin.errorUsernameShort'));
    }
    if (!EMAIL_RE.test(newUser.email)) {
      return setCreateError(t('admin.errorEmailInvalid'));
    }
    if (newUser.password.length < 6) {
      return setCreateError(t('admin.errorPasswordShort'));
    }
    setCreating(true);
    try {
      const created = await createAdminUser({
        username: newUser.username.trim(),
        password: newUser.password,
        email: newUser.email.trim(),
        displayName: newUser.displayName.trim() || undefined,
        role: newUser.role,
      });
      setUsers((prev) => [...prev, created]);
      setNewUser(emptyNewUser);
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response?.status;
      setCreateError(
        status === 409
          ? t('admin.errorUsernameTaken')
          : t('admin.errorCreate')
      );
    } finally {
      setCreating(false);
    }
  }

  /** Écrit un réglage. Refusé, il le dit et l'écran garde la valeur du serveur. */
  async function saveSettings(patch: AdminSettings): Promise<boolean> {
    try {
      await updateAdminSettings(patch as Record<string, unknown>);
      return true;
    } catch {
      pushToast(t('admin.errorUpdate'), { tone: 'error' });
      return false;
    }
  }

  async function applySettings(patch: AdminSettings): Promise<boolean> {
    const ok = await saveSettings(patch);
    if (ok) setSettings((s) => ({ ...s, ...patch }));
    return ok;
  }

  const toggleRegistration = () => applySettings({ registrationEnabled: !settings.registrationEnabled });
  const toggleSso = () => applySettings({ oidcEnabled: !settings.oidcEnabled });
  const setSsoOnly = (next: boolean) => applySettings({ ssoOnly: next });

  async function changeLoginAnimation(v: string) {
    if (v === settings.loginAnimation) return;
    // Refresh the client cache so the next login uses the new choice immediately
    if (await applySettings({ loginAnimation: v })) writeLocal('frirss_loginAnimation', v);
  }

  function editOidc(key: string, value: string) {
    const next = { ...oidcForm, [key]: value };
    oidcDirty.current = next;
    setOidcForm(next);
  }

  async function saveOidc() {
    const sent = oidcDirty.current;
    const payload = { ...oidcForm };
    if (!payload.oidcClientSecret) delete payload.oidcClientSecret;
    if (!(await saveSettings(payload))) return;
    // Ce qui a été tapé pendant l'envoi reste à enregistrer.
    if (oidcDirty.current === sent) oidcDirty.current = null;
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  if (loading) {
    return <p className="text-[13px]" style={{ color: 'var(--list-summary)' }}>{t('app.loading')}</p>;
  }

  // Cinq groupes sans rapport entre eux : on vient ici pour l'un d'eux, jamais
  // pour lire la page. Chacun a son titre de sous-partie (`PrefHeading`), que
  // la navigation de gauche liste : la hiérarchie se fait par le type et
  // l'espace, pas par des filets qui auraient le poids des encadrés.
  const rowStyle = { background: 'var(--panel-header-bg)', border: '1px solid var(--panel-border)' };

  return (
    <div className="space-y-10">
      {/* ── Users ──────────────────────────────────────────── */}
      <div>
        <PrefHeading navLabel={t('admin.users')}>
          {t('admin.users')} — {t('admin.userCount', { count: users.length })}
          {pwDone && (
            <span className="ml-2 text-[13px] font-normal" style={{ color: 'var(--accent)' }}>
              {t('admin.passwordUpdated')}
            </span>
          )}
        </PrefHeading>
        {loadFailed && (
          <p role="alert" className="text-[13px] mb-2" style={{ color: 'var(--danger)' }}>{t('admin.errorLoad')}</p>
        )}
        <div ref={usersRef} className="space-y-1">
          {users.map((user) => {
            const isSelf = user.id === currentUser?.id;
            return (
              <div
                key={user.id}
                className="rounded-md text-sm"
                style={rowStyle}
              >
              <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                {/* Name + provider badge. Une largeur de départ, jamais zéro : sinon
                    les boutons ne passaient pas à la ligne, et l'adresse
                    s'écrivait lettre sous lettre (REG-627). */}
                <div className="grow shrink basis-20 min-w-0">
                  {/* Un `truncate` sur un <span> en ligne ne coupe rien : le nom
                      passe dans un flex dont il est l'enfant rétractable. */}
                  <div className="flex items-baseline gap-1 min-w-0">
                    <span className="font-medium truncate min-w-0" title={user.display_name || user.username} style={{ color: 'var(--list-title)' }}>
                      {user.display_name || user.username}
                    </span>
                    {isSelf && (
                      <span className="shrink-0 text-[11px]" style={{ color: 'var(--accent)' }}>{t('admin.you')}</span>
                    )}
                  </div>
                  <div className="text-[11px] flex gap-2 mt-0.5 flex-wrap min-w-0" style={{ color: 'var(--list-summary)' }}>
                    <span className="min-w-0 break-all">@{user.username}</span>
                    {user.email && <span className="min-w-0 break-all">{user.email}</span>}
                    {/* Un compte local lié s'ouvre aussi par le SSO : c'est ici que
                        l'admin le voit (rattachement d'office d'avant 1.8.0,
                        ou session volée). */}
                    <span style={{
                      color: user.auth_provider === 'oidc' || user.sso_linked ? 'var(--accent)' : 'var(--list-time)',
                    }}>
                      {user.auth_provider === 'oidc' ? t('admin.oidc') : user.sso_linked ? t('admin.authModeLocalSso') : t('admin.local')}
                    </span>
                  </div>
                </div>

                {/* Les boutons passent ensemble sous le nom quand la place manque. */}
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                {/* Role badge — bascule après confirmation */}
                <button
                  onClick={() => !isSelf && setPending({ kind: user.role === 'admin' ? 'demote' : 'promote', user })}
                  disabled={isSelf}
                  // Le mot affiché d'abord : la commande vocale appelle un bouton par
                  // ce qu'on y lit (« Admin »), l'action ensuite.
                  aria-label={isSelf ? undefined : t('app.labelValue', {
                    label: t(user.role === 'admin' ? 'admin.admin' : 'admin.user'),
                    value: t(user.role === 'admin' ? 'admin.demoteUserName' : 'admin.promoteUserName', { name: user.display_name || user.username }),
                  })}
                  className="text-[11px] font-medium px-2 py-0.5 rounded-full"
                  style={{
                    background: user.role === 'admin' ? 'var(--accent)' : 'var(--panel-border)',
                    color: user.role === 'admin' ? 'var(--on-accent)' : 'var(--list-title)',
                    opacity: isSelf ? 0.5 : 1,
                    cursor: isSelf ? 'default' : 'pointer',
                  }}
                  title={user.role === 'admin' ? t('admin.demoteUser') : t('admin.promoteAdmin')}
                >
                  {user.role === 'admin' ? t('admin.admin') : t('admin.user')}
                </button>

                {/* Active toggle */}
                {!isSelf && (
                  <button
                    onClick={() => setPending({ kind: user.active ? 'deactivate' : 'activate', user })}
                    aria-label={t('app.labelValue', {
                      label: t(user.active ? 'admin.active' : 'admin.inactive'),
                      value: t(user.active ? 'admin.deactivateUser' : 'admin.activateUser', { name: user.display_name || user.username }),
                    })}
                    title={t(user.active ? 'admin.deactivateUser' : 'admin.activateUser', { name: user.display_name || user.username })}
                    className="text-[11px] px-2 py-0.5 rounded-full"
                    style={{
                      background: user.active ? 'var(--accent-glow)' : 'color-mix(in srgb, var(--danger) 15%, transparent)',
                      color: user.active ? 'var(--accent)' : 'var(--danger)',
                    }}
                  >
                    {user.active ? t('admin.active') : t('admin.inactive')}
                  </button>
                )}

                {/* Edit profile (display name + email) */}
                <button
                  onClick={() => toggleEditor(user)}
                  className="p-1 rounded hover-tint inline-flex"
                  style={{ color: editUserId === user.id ? 'var(--accent)' : 'var(--list-summary)' }}
                  title={t('admin.editUser')}
                  aria-label={t('admin.editUserName', { name: user.display_name || user.username })}
                  aria-expanded={editUserId === user.id}
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L6.832 19.82a4.5 4.5 0 01-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 011.13-1.897L16.863 4.487zm0 0L19.5 7.125" />
                  </svg>
                </button>

                {/* Reset password (local users only) */}
                {user.auth_provider === 'local' && (
                  <button
                    onClick={() => togglePwEditor(user)}
                    className="p-1 rounded hover-tint inline-flex"
                    style={{ color: pwUserId === user.id ? 'var(--accent)' : 'var(--list-summary)' }}
                    title={t('admin.resetPassword')}
                    aria-label={t('admin.resetPasswordName', { name: user.display_name || user.username })}
                    aria-expanded={pwUserId === user.id}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 5.25a3 3 0 013 3m3 0a6 6 0 01-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1121.75 8.25z" />
                    </svg>
                  </button>
                )}

                {/* Délier le SSO (compte local seulement : un compte qui n'a que le
                    SSO n'aurait plus aucun moyen de s'ouvrir) */}
                {user.auth_provider === 'local' && user.sso_linked && (
                  <button
                    onClick={() => setPending({ kind: 'unlinkSso', user })}
                    className="p-1 rounded hover-tint inline-flex"
                    style={{ color: 'var(--list-summary)' }}
                    title={t('admin.unlinkSsoName', { name: user.display_name || user.username })}
                    aria-label={t('admin.unlinkSsoName', { name: user.display_name || user.username })}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13.181 8.68a4.503 4.503 0 011.903 6.405m-9.768-2.782L3.56 14.06a4.5 4.5 0 006.364 6.365l3.129-3.129m5.614-5.615l1.757-1.757a4.5 4.5 0 00-6.364-6.365l-4.5 4.5c-.258.26-.479.541-.661.84m1.903 6.405a4.495 4.495 0 01-1.242-.88 4.483 4.483 0 01-1.062-1.683m6.587 2.345l5.907 5.907m-5.907-5.907L8.898 8.898M2.991 2.99L8.898 8.9" />
                    </svg>
                  </button>
                )}

                {/* Delete */}
                {!isSelf && (
                  <button
                    onClick={() => setPending({ kind: 'delete', user })}
                    data-admin-delete
                    className="p-1 rounded hover-danger-tint inline-flex"
                    style={{ color: 'var(--danger)' }}
                    title={t('admin.deleteUser')}
                    aria-label={t('admin.deleteUserName', { name: user.display_name || user.username })}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
                </div>
              </div>

              {/* Inline profile editor */}
              {editUserId === user.id && (
                <div className="px-3 pb-2 pt-0 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <AdminInput
                      placeholder={t('admin.fieldDisplayName')}
                      value={editDraft.displayName}
                      onChange={(v) => setEditDraft((d) => ({ ...d, displayName: v }))}
                    />
                    <AdminInput
                      type="email"
                      placeholder={t('admin.fieldEmail')}
                      value={editDraft.email}
                      onChange={(v) => setEditDraft((d) => ({ ...d, email: v }))}
                    />
                    <button
                      onClick={() => saveProfile(user)}
                      disabled={editSaving}
                      className="text-xs font-medium px-3 py-1.5 rounded-md whitespace-nowrap"
                      style={{ background: 'var(--accent)', color: 'var(--on-accent)', opacity: editSaving ? 0.6 : 1 }}
                    >
                      {editSaving ? t('admin.saving') : t('admin.save')}
                    </button>
                    <button
                      onClick={() => toggleEditor(user)}
                      className="text-xs px-2 py-1.5 rounded-md"
                      style={{ color: 'var(--list-summary)' }}
                    >
                      {t('admin.cancel')}
                    </button>
                  </div>
                  {editError && (
                    <p className="text-xs" style={{ color: 'var(--danger)' }}>{editError}</p>
                  )}
                </div>
              )}

              {/* Inline password editor */}
              {pwUserId === user.id && (
                <div className="px-3 pb-2 pt-0 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <AdminInput
                      type="password"
                      placeholder={t('admin.newPassword')}
                      value={pwValue}
                      onChange={setPwValue}
                    />
                    <button
                      onClick={() => savePassword(user)}
                      disabled={pwSaving}
                      className="text-xs font-medium px-3 py-1.5 rounded-md whitespace-nowrap"
                      style={{ background: 'var(--accent)', color: 'var(--on-accent)', opacity: pwSaving ? 0.6 : 1 }}
                    >
                      {pwSaving ? t('admin.saving') : t('admin.setPassword')}
                    </button>
                    <button
                      onClick={() => togglePwEditor(user)}
                      className="text-xs px-2 py-1.5 rounded-md"
                      style={{ color: 'var(--list-summary)' }}
                    >
                      {t('admin.cancel')}
                    </button>
                  </div>
                  {pwError && (
                    <p className="text-xs" style={{ color: 'var(--danger)' }}>{pwError}</p>
                  )}
                </div>
              )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── Create user ────────────────────────────────────── */}
      <div>
        <PrefHeading>
          {t('admin.createUser')}
        </PrefHeading>
        <form onSubmit={handleCreateUser} className="space-y-2 p-3 rounded-md" style={rowStyle}>
          <div className="grid grid-cols-2 gap-2">
            <AdminInput
              autoComplete="off"
              placeholder={t('admin.fieldUsername')}
              maxLength={64}
              value={newUser.username}
              onChange={(v) => setNewUser((u) => ({ ...u, username: v }))}
            />
            <AdminInput
              placeholder={t('admin.fieldDisplayName')}
              maxLength={128}
              value={newUser.displayName}
              onChange={(v) => setNewUser((u) => ({ ...u, displayName: v }))}
            />
            <AdminInput
              type="email"
              placeholder={t('admin.fieldEmail')}
              value={newUser.email}
              onChange={(v) => setNewUser((u) => ({ ...u, email: v }))}
            />
            <AdminInput
              type="password"
              autoComplete="new-password"
              placeholder={t('admin.fieldPassword')}
              maxLength={1024}
              value={newUser.password}
              onChange={(v) => setNewUser((u) => ({ ...u, password: v }))}
            />
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label={t('admin.role')}
              value={newUser.role}
              onChange={(e) => setNewUser((u) => ({ ...u, role: e.target.value }))}
              className="px-2 py-1.5 text-sm rounded-md"
              style={{
                border: '1px solid var(--panel-border)',
                color: 'var(--list-title)',
                background: 'var(--panel-header-bg)',
              }}
            >
              <option value="user">{t('admin.user')}</option>
              <option value="admin">{t('admin.admin')}</option>
            </select>
            <button
              type="submit"
              disabled={creating}
              className="px-3 py-1.5 text-[13px] font-medium rounded-md disabled:opacity-50"
              style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
            >
              {creating ? t('admin.creating') : t('admin.create')}
            </button>
            {createError && (
              <span className="text-xs" style={{ color: 'var(--danger)' }}>{createError}</span>
            )}
          </div>
        </form>
      </div>

      {/* ── Registration toggle ────────────────────────────── */}
      <div>
        <PrefHeading>
          {t('admin.registration')}
        </PrefHeading>
        <button
          onClick={toggleRegistration}
          className="flex items-center gap-2 px-3 py-2 rounded-md text-[13px] w-full"
          style={rowStyle}
        >
          <div
            className="w-8 h-4 rounded-full relative transition-colors"
            data-switch={settings.registrationEnabled ? 'on' : 'off'}
            style={{ background: settings.registrationEnabled ? 'var(--accent)' : 'var(--panel-border)' }}
          >
            <div
              className="w-3.5 h-3.5 rounded-full bg-white absolute top-0.5 transition-all"
              style={{ left: settings.registrationEnabled ? '17px' : '1px' }}
            />
          </div>
          <span style={{ color: 'var(--list-title)' }}>
            {settings.registrationEnabled ? t('admin.registrationOpen') : t('admin.registrationClosed')}
          </span>
        </button>
      </div>

      {/* ── Login animation ────────────────────────────────── */}
      <div>
        <PrefHeading navLabel={t('preferences.navShort.loginAnimation')}>
          {t('admin.loginAnimation')}
        </PrefHeading>
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'none', label: t('admin.animNone') },
            { id: 'portal', label: t('admin.animPortal') },
            { id: 'scanline', label: t('admin.animScanline') },
          ].map((opt) => {
            const active = (settings.loginAnimation || 'portal') === opt.id;
            return (
              <button
                key={opt.id}
                onClick={() => changeLoginAnimation(opt.id)}
                data-chosen={active || undefined}
                className="px-3 py-1.5 text-[13px] font-medium rounded-lg transition-colors"
                style={{
                  background: active ? 'var(--accent)' : 'var(--panel-header-bg)',
                  color: active ? 'var(--on-accent)' : 'var(--list-title)',
                  border: active ? '1px solid var(--accent)' : '1px solid var(--panel-border)',
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── SSO Configuration ──────────────────────────────── */}
      <div>
        <PrefHeading navLabel={t('preferences.navShort.sso')}>
          {t('admin.ssoConfig')}
        </PrefHeading>

        {/* SSO toggle */}
        <button
          onClick={toggleSso}
          className="flex items-center gap-2 px-3 py-2 rounded-md text-[13px] w-full mb-2"
          style={rowStyle}
        >
          <div
            className="w-8 h-4 rounded-full relative transition-colors"
            data-switch={settings.oidcEnabled ? 'on' : 'off'}
            style={{ background: settings.oidcEnabled ? 'var(--accent)' : 'var(--panel-border)' }}
          >
            <div
              className="w-3.5 h-3.5 rounded-full bg-white absolute top-0.5 transition-all"
              style={{ left: settings.oidcEnabled ? '17px' : '1px' }}
            />
          </div>
          <span style={{ color: 'var(--list-title)' }}>
            {settings.oidcEnabled ? t('admin.ssoEnabled') : t('admin.ssoDisabled')}
          </span>
        </button>

        {/* OIDC fields */}
        {settings.oidcEnabled && (
          <div className="space-y-2 mt-2">
            {settings.redirectUri && (
              <CopyField
                label={t('admin.redirectUri')}
                value={settings.redirectUri}
                hint={t('admin.redirectUriHint')}
              />
            )}
            {[
              { key: 'oidcIssuer', label: t('admin.oidcIssuer'), placeholder: 'https://auth.example.com/application/o/frirss/' },
              { key: 'oidcClientId', label: t('admin.oidcClientId') },
              { key: 'oidcClientSecret', label: t('admin.oidcClientSecret'), type: 'password', placeholder: '••••••••' },
              { key: 'oidcButtonLabel', label: t('admin.oidcButtonLabel') },
            ].map((field) => (
              <div key={field.key}>
                <label htmlFor={`${oidcIds}-${field.key}`} className="text-[11px] font-medium mb-0.5 block" style={{ color: 'var(--list-summary)' }}>
                  {field.label}
                </label>
                <input
                  id={`${oidcIds}-${field.key}`}
                  autoComplete={field.type === 'password' ? 'new-password' : 'off'}
                  type={field.type || 'text'}
                  value={oidcForm[field.key] || ''}
                  onChange={(e) => editOidc(field.key, e.target.value)}
                  placeholder={field.placeholder || ''}
                  className="w-full px-3 py-1.5 text-sm rounded-md"
                  style={{
                    border: '1px solid var(--panel-border)',
                    color: 'var(--list-title)',
                    background: 'var(--panel-header-bg)',
                  }}
                />
              </div>
            ))}
            <div className="flex items-center gap-2 pt-1">
              <button
                onClick={saveOidc}
                className="px-3 py-1.5 text-[13px] font-medium rounded-md"
                style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
              >
                {t('admin.save')}
              </button>
              {saved && (
                <span
                  className="text-[13px] font-semibold px-2.5 py-1 rounded-full"
                  style={{ background: 'var(--accent-glow)', color: 'var(--accent)' }}
                >
                  ✓ {t('admin.saved')}
                </span>
              )}
            </div>

            {/* Authentication mode: Local + SSO vs SSO only */}
            <div className="pt-3 mt-1 space-y-2" style={{ borderTop: '1px solid var(--panel-border)' }}>
              <label className="text-[11px] font-medium block" style={{ color: 'var(--list-summary)' }}>
                {t('admin.authMode')}
              </label>
              {/* Segmented control — plain buttons, so a single click always
                  registers (unlike a native radio nested in a label). */}
              <div
                className="flex gap-1 p-0.5 rounded-lg"
                role="radiogroup"
                style={{ background: 'var(--panel-header-bg)', border: '1px solid var(--panel-border)' }}
              >
                {[
                  { only: false, label: t('admin.authModeLocalSso') },
                  { only: true, label: t('admin.authModeSsoOnly') },
                ].map((opt) => {
                  const selected = !!settings.ssoOnly === opt.only;
                  return (
                    <button
                      key={String(opt.only)}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setSsoOnly(opt.only)}
                      className="flex-1 px-3 py-1.5 text-sm font-medium rounded-md transition-colors"
                      style={{
                        background: selected ? 'var(--accent)' : 'transparent',
                        color: selected ? 'var(--on-accent)' : 'var(--list-title)',
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs" style={{ color: 'var(--list-summary)' }}>
                {t('admin.authModeHint')}
              </p>
              <CopyField
                label={t('admin.breakGlassUrl')}
                value={`${window.location.origin}/?local=1`}
              />
            </div>
          </div>
        )}
      </div>

      <BackupBlock />

      {pending && (() => {
        const name = pending.user.display_name || pending.user.username;
        const copy = {
          promote: { title: 'admin.confirmPromoteTitle', message: 'admin.confirmPromoteMessage', confirm: 'admin.confirmPromote', danger: false },
          demote: { title: 'admin.confirmDemoteTitle', message: undefined, confirm: 'admin.confirmDemote', danger: true },
          activate: { title: 'admin.confirmActivateTitle', message: undefined, confirm: 'admin.confirmActivate', danger: false },
          deactivate: { title: 'admin.confirmDeactivateTitle', message: 'admin.confirmDeactivateMessage', confirm: 'admin.confirmDeactivate', danger: true },
          delete: { title: 'admin.confirmDeleteTitle', message: undefined, confirm: 'admin.confirmDelete', danger: true },
          unlinkSso: { title: 'admin.confirmUnlinkSsoTitle', message: 'admin.confirmUnlinkSsoMessage', confirm: 'admin.confirmUnlinkSso', danger: false },
        }[pending.kind];
        return (
          <ConfirmDialog
            open
            title={t(copy.title, { name })}
            message={copy.message ? t(copy.message, { name }) : undefined}
            warning={pending.kind === 'delete' ? t('admin.confirmDeleteWarning') : undefined}
            confirmLabel={t(copy.confirm)}
            danger={copy.danger}
            onConfirm={runPending}
            onCancel={() => setPending(null)}
          />
        );
      })()}
    </div>
  );
}
