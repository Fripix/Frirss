import { useState, useId, useEffect, useRef, type FormEvent, type ReactEventHandler } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../../hooks/useFocusTrap';
import { useBackLayer } from '../../../hooks/useAndroidBack';
import { useTranslation } from 'react-i18next';
import { addServer as apiAddServer, updateServer } from '../../../api/backend';
import { login as freshrssLogin } from '../../../api/auth';
import { serverConnectErrorKey } from '../../../lib/loginErrors';
import { serverAddress } from '../../../lib/serverAddress';
import { useFeedStore } from '../../../stores/feedStore';
import { useUiStore } from '../../../stores/uiStore';
import type { ServerConnection } from '../../../types';

interface AddServerDialogProps {
  onClose: () => void;
  onAdded: (server: ServerConnection) => void;
  /** Le serveur a été créé alors que la fenêtre était déjà fermée : la liste est à relire. */
  onAddedAfterClose?: () => void;
}

// ═════════════════════════════════════════════════════════════════════
// Modal to connect a new FreshRSS server (reuses the login ServerStep logic)
// ═════════════════════════════════════════════════════════════════════
export default function AddServerDialog({ onClose, onAdded, onAddedAfterClose }: AddServerDialogProps) {
  const { t } = useTranslation();
  const [serverUrl, setServerUrl] = useState('');
  const [freshrssUser, setFreshrssUser] = useState('');
  const [freshrssPassword, setFreshrssPassword] = useState('');
  const [serverName, setServerName] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true);
  // Android : le retour ferme la fenêtre, pas les Préférences derrière elle.
  useBackLayer(true, onClose);

  // Échap ferme cette boîte, et elle seule — quel que soit le focus. Ouverte
  // depuis les Préférences, le focus reste sur le bouton qui l'a ouverte, hors
  // de la boîte : un `onKeyDown` sur la boîte ne voyait pas la touche, qui
  // atteignait le gestionnaire du panneau et le fermait, identifiants saisis
  // compris. Écoute du document en capture + `stopPropagation`, comme
  // `AddFeedDialog` : la touche ne descend plus jusqu'au panneau.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    }
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  // Annuler, Échap ou les Préférences fermées démontent la fenêtre, sans arrêter
  // la connexion en cours : la suite relit ce drapeau avant de créer le
  // serveur, puis avant d'y basculer.
  const closedRef = useRef(false);
  useEffect(() => {
    closedRef.current = false;
    return () => { closedRef.current = true; };
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const normalizedUrl = serverAddress(serverUrl).replace(/\/+$/, '');
      const freshrssToken = await freshrssLogin(normalizedUrl, freshrssUser, freshrssPassword);
      if (closedRef.current) return;
      const server = await apiAddServer({
        name: serverName || normalizedUrl,
        url: normalizedUrl,
        freshrssUser,
        freshrssToken,
      });
      if (closedRef.current) return onAddedAfterClose?.();
      // Master token is optional and saved separately: POST /api/servers
      // deliberately doesn't accept it (see updateServer call below). The
      // server itself is already created and usable at this point, so a
      // failed save here must not abort the flow — but it also must not be
      // reported as configured. If it fails, hasRefreshToken simply stays
      // false (its real, backend-confirmed value), and a message says where to
      // type the token again.
      if (refreshToken) {
        try {
          await updateServer(server.id, { refreshToken });
          if (!closedRef.current) useFeedStore.getState().setHasRefreshToken(true);
        } catch {
          // Not fatal: the server connection itself succeeded. Staying here
          // would leave the user re-submitting a server that already exists
          // (a retry would 409).
          useUiStore.getState().pushToast(t('servers.refreshTokenNotSaved'), { tone: 'error' });
        }
      }
      if (closedRef.current) return onAddedAfterClose?.();
      // Hand back the created server. The token stays in the backend; the
      // server is now usable (has_token) and switchable by id.
      onAdded({ ...server, has_token: true });
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response?.status;
      if (status === 409) {
        setError(t('servers.errorDuplicate'));
      } else {
        setError(t(serverConnectErrorKey(err)));
      }
      setLoading(false);
    }
  }

  // Sous <body>, comme `AddFeedDialog` : le corps des Préférences (`isolate`)
  // l'enfermait dans sa couche, et le menu des sections passait devant elle.
  return createPortal(
    // Plus haute que l'écran (téléphone couché, texte agrandi), elle défile avec le
    // voile. `m-auto` la centre ; `items-center` laisserait le haut hors d'atteinte.
    <div
      className="fixed inset-0 z-[200] flex overflow-y-auto overscroll-contain p-4"
      style={{ background: 'rgba(0,0,0,0.5)' }}
    >
      {/* Pas de fermeture au clic sur le fond : elle perdait l'adresse,
          l'identifiant et le mot de passe saisis. Annuler ou Échap ferment. */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="m-auto w-full max-w-sm rounded-xl p-6 shadow-2xl"
        style={{ background: 'var(--panel-bg)', border: '1px solid var(--panel-border)' }}
      >
        <h2 id={titleId} className="text-lg font-bold mb-1" style={{ color: 'var(--list-title)' }}>
          {t('servers.addTitle')}
        </h2>
        <p className="text-[13px] mb-4" style={{ color: 'var(--list-summary)' }}>
          {t('login.serverHint')}
        </p>

        <form onSubmit={handleSubmit} className="space-y-3">
          <Field
            label={t('login.serverUrl')}
            address
            value={serverUrl}
            onChange={setServerUrl}
            placeholder={t('login.serverPlaceholder')}
            required
            autoFocus
          />
          <Field
            label={t('login.freshrssUser')}
            value={freshrssUser}
            onChange={setFreshrssUser}
            placeholder="admin"
            required
            verbatim
          />
          <div>
            <Field
              label={t('login.freshrssPassword')}
              type="password"
              value={freshrssPassword}
              onChange={setFreshrssPassword}
              required
            />
            <p className="mt-1 text-[11px]" style={{ color: 'var(--list-summary)' }}>
              {t('login.freshrssPasswordHint')}
            </p>
            <p className="mt-1 text-[11px]" style={{ color: 'var(--list-summary)' }}>
              {t('login.apiAccessHint')}
            </p>
          </div>
          <Field
            label={t('login.serverName')}
            value={serverName}
            onChange={setServerName}
          />

          {/* Master token: optional, so it stays collapsed and out of the
              way of the three required fields above. But collapsed doesn't
              mean hidden from the warning — the field and its scope warning
              only appear together, so nobody can type the secret without
              seeing what it grants first. */}
          <details className="pt-1">
            <summary
              className="cursor-pointer text-[13px] font-medium select-none"
              style={{ color: 'var(--list-summary)' }}
            >
              {t('preferences.refresh.title')}
            </summary>
            <div className="mt-2 space-y-2">
              <input
                type="password"
                value={refreshToken}
                autoComplete="new-password"
                placeholder={t('preferences.refresh.tokenLabel')}
                aria-label={t('preferences.refresh.tokenLabel')}
                onChange={(e) => setRefreshToken(e.target.value)}
                className="w-full rounded-lg px-3 py-2 text-sm"
                style={{
                  background: 'var(--panel-header-bg)',
                  border: '1px solid var(--panel-border)',
                  color: 'var(--list-title)',
                }}
              />
              <p className="text-xs" style={{ color: 'var(--list-summary)' }}>
                {t('preferences.refresh.tokenHelp')}
              </p>
              <div
                className="px-3 py-2 rounded-lg text-[13px] flex items-start gap-2"
                style={{ background: 'var(--danger-light)', color: 'var(--danger)', border: '1px solid var(--danger)' }}
              >
                <svg className="w-4 h-4 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
                </svg>
                <span>{t('preferences.refresh.scopeWarning')}</span>
              </div>
            </div>
          </details>

          {error && (
            <p role="alert" className="danger-note text-[13px] text-center rounded-lg py-2 px-3">{error}</p>
          )}

          <div className="flex gap-2 justify-end pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 text-sm rounded-lg transition-colors hover-tint"
              style={{ color: 'var(--list-summary)' }}
            >
              {t('sidebar.cancel')}
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-4 py-2 text-sm font-medium rounded-lg transition-all disabled:opacity-50 hover:brightness-110"
              style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
            >
              {loading ? t('login.addingServer') : t('login.addServer')}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

interface FieldProps {
  label: string;
  type?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  autoFocus?: boolean;
  /** Un identifiant : tapé tel quel, sans majuscule ni correction du clavier (comme `Login.tsx`). */
  verbatim?: boolean;
  /** L'adresse d'un serveur : schéma ajouté en quittant le champ (comme `Login.tsx`). */
  address?: boolean;
}

function Field({ label, type = 'text', value, onChange, placeholder, required, autoFocus, verbatim, address }: FieldProps) {
  const id = useId();
  const handleChange: ReactEventHandler<HTMLInputElement> = (e) =>
    onChange((e.target as HTMLInputElement).value);
  return (
    <div>
      <label htmlFor={id} className="block text-[13px] font-medium mb-1.5" style={{ color: 'var(--list-summary)' }}>
        {label}
      </label>
      <input
        id={id}
        type={type}
        placeholder={placeholder}
        value={value}
        onChange={handleChange}
        onBlur={address ? () => onChange(serverAddress(value)) : undefined}
        inputMode={address ? 'url' : undefined}
        required={required}
        autoFocus={autoFocus}
        autoComplete={type === 'password' ? 'current-password' : address ? 'url' : undefined}
        {...(verbatim || address ? { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } : {})}
        className="w-full rounded-lg px-3 py-2 text-sm"
        style={{
          background: 'rgba(0,0,0,0.04)',
          border: '1px solid var(--panel-border)',
          color: 'var(--list-title)',
        }}
      />
    </div>
  );
}
