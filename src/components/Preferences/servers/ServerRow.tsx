import { useId, useState, useRef, useEffect, type FormEvent, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../../ConfirmDialog';
import { hostnameOf, type DisplayServer } from '../../../lib/serverList';
import { PrefFold } from '../prefsUi';
import RefreshTokenField from './RefreshTokenField';
import ServerCredentialsForm from './ServerCredentialsForm';

interface ServerRowProps {
  server: DisplayServer;
  isActive: boolean;
  expanded: boolean;
  canDelete: boolean;
  onToggle: () => void;
  onSwitch: () => void;
  onRename: (name: string) => Promise<void>;
  onSetDefault: () => Promise<void>;
  onDelete: () => Promise<void>;
  onSaved: () => void;
}

/**
 * Un serveur dans l'écran de gestion. Repliée, la ligne montre l'essentiel et
 * bascule d'un tap ; dépliée, elle porte toutes les actions de gestion.
 * La connexion héritée (`synthetic`) se voit mais ne se gère pas : aucun
 * enregistrement en base ne lui correspond.
 */
export default function ServerRow({
  server, isActive, expanded, canDelete,
  onToggle, onSwitch, onRename, onSetDefault, onDelete, onSaved,
}: ServerRowProps) {
  const { t } = useTranslation();
  const panelId = `server-panel-${useId()}`;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(server.name || '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const renameButtonRef = useRef<HTMLButtonElement>(null);
  const wasRenaming = useRef(false);
  const [editingCredentials, setEditingCredentials] = useState(false);
  const credentialsButtonRef = useRef<HTMLButtonElement>(null);
  const wasEditingCredentials = useRef(false);

  // Même motif que le renommage : le formulaire démonté, le focus retombait
  // sur <body>.
  useEffect(() => {
    if (wasEditingCredentials.current && !editingCredentials) credentialsButtonRef.current?.focus();
    wasEditingCredentials.current = editingCredentials;
  }, [editingCredentials]);

  // Le formulaire de renommage se démonte quand `renaming` repasse à faux
  // (Échap ou Annuler) : le navigateur renvoie alors le focus sur
  // `document.body`, hors de l'arbre qui écoute Échap dans Preferences.tsx.
  // On le rend explicitement au bouton déclencheur, remonté à ce point du
  // rendu — d'où l'effet plutôt qu'un `.focus()` dans le gestionnaire.
  useEffect(() => {
    if (wasRenaming.current && !renaming) {
      renameButtonRef.current?.focus();
    }
    wasRenaming.current = renaming;
  }, [renaming]);

  // Les gestionnaires rejettent : sans ce relais, un renommage refusé ne
  // produisait rien à l'écran — six `catch { /* ignore */ }` dans l'ancien
  // menu contextuel. Tolérable dans un menu fugace, pas dans un écran de
  // gestion.
  async function run(action: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch {
      setError(t('servers.errorGeneric'));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const isDefault = !!server.is_default;

  return (
    <li className="rounded-lg overflow-hidden" style={{ border: '1px solid var(--panel-border)' }}>
      <div className="flex items-stretch">
        <button
          type="button"
          onClick={isActive ? onToggle : onSwitch}
          disabled={!!server.synthetic}
          title={isActive ? undefined : t('servers.switchTo')}
          className="flex-1 text-left px-3 py-2 min-h-[44px] flex flex-col justify-center gap-0.5 transition-colors hover-tint disabled:hover:bg-transparent min-w-0"
        >
          <span className="flex items-center gap-1.5 flex-wrap">
            <span className="text-sm font-medium truncate" style={{ color: 'var(--list-title)' }}>
              {server.name}
            </span>
            {isActive && <Badge label={t('servers.active')} accent />}
            {isDefault && <Badge label={t('servers.defaultBadge')} />}
          </span>
          <span className="text-xs truncate" style={{ color: 'var(--list-summary)' }}>
            {hostnameOf(server.url)}
            {server.freshrss_user ? ` · ${server.freshrss_user}` : ''}
          </span>
        </button>

        {!server.synthetic && (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={panelId}
            aria-label={expanded ? t('servers.collapse') : t('servers.expand')}
            className="w-11 flex-shrink-0 flex items-center justify-center transition-colors hover-tint"
            style={{ borderLeft: '1px solid var(--panel-border)', color: 'var(--list-summary)' }}
          >
            <svg
              className="w-4 h-4 transition-transform"
              style={{ transform: expanded ? 'rotate(90deg)' : 'none' }}
              fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}
      </div>

      {expanded && !server.synthetic && (
        <div id={panelId} className="px-3 py-3 space-y-3" style={{ borderTop: '1px solid var(--panel-border)', background: 'var(--panel-header-bg)' }}>
          {renaming ? (
            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                const name = renameValue.trim();
                if (!name || name === server.name) { setRenaming(false); return; }
                run(() => onRename(name)).then((ok) => { if (ok) setRenaming(false); });
              }}
              className="flex items-center gap-2 flex-wrap"
            >
              <input
                autoFocus
                type="text"
                aria-label={t('servers.rename')}
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setRenaming(false); } }}
                className="flex-1 min-w-[8rem] text-sm px-2.5 py-1.5 rounded-lg outline-none"
                style={{ border: '1px solid var(--accent)', color: 'var(--list-title)', background: 'var(--panel-bg)' }}
              />
              <button
                type="submit"
                disabled={busy}
                className="px-3 py-1.5 text-[13px] font-medium rounded-lg min-h-[44px] disabled:opacity-50"
                style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
              >
                {t('servers.rename')}
              </button>
              <RowAction label={t('sidebar.cancel')} onClick={() => setRenaming(false)} disabled={busy} />
            </form>
          ) : (
            <div className="flex items-center gap-2 flex-wrap">
              <RowAction buttonRef={renameButtonRef} label={t('servers.rename')} onClick={() => { setRenameValue(server.name || ''); setEditingCredentials(false); setRenaming(true); }} disabled={busy} />
              {!isDefault && (
                <RowAction label={t('servers.setDefault')} onClick={() => run(onSetDefault)} disabled={busy} />
              )}
              {!editingCredentials && (
                <RowAction
                  buttonRef={credentialsButtonRef}
                  label={t('servers.changeCredentials')}
                  // L'un ou l'autre : le renommage remplace la rangée de
                  // boutons, et le focus n'aurait plus où revenir.
                  onClick={() => { setRenaming(false); setEditingCredentials(true); }}
                  disabled={busy}
                />
              )}
            </div>
          )}

          {editingCredentials && (
            <ServerCredentialsForm
              server={server}
              isActive={isActive}
              onSaved={onSaved}
              onClose={() => setEditingCredentials(false)}
            />
          )}

          <PrefFold
            label={t('preferences.refresh.tokenShort')}
            value={t(server.has_refresh_token ? 'preferences.refresh.tokenStored' : 'preferences.refresh.tokenNone')}
          >
            <RefreshTokenField
              serverId={Number(server.id)}
              isActive={isActive}
              configured={!!server.has_refresh_token}
              onSaved={onSaved}
            />
          </PrefFold>

          <div className="pt-1" style={{ borderTop: '1px solid var(--panel-border)' }}>
            {/* Par la boîte de confirmation : en place, « Supprimer » se posait
                là où était le bouton qui l'ouvrait, et un double-clic validait. */}
            <ConfirmDialog
              open={confirmDelete}
              title={t('servers.confirmDelete', { name: server.name })}
              confirmLabel={t('servers.delete')}
              danger
              onConfirm={async () => { await run(onDelete); setConfirmDelete(false); }}
              onCancel={() => setConfirmDelete(false)}
            />
            <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  disabled={busy || !canDelete}
                  title={canDelete ? undefined : t('servers.cannotDeleteLast')}
                  className="px-3 py-1.5 text-[13px] font-medium rounded-lg min-h-[44px] transition-colors hover-tint disabled:opacity-50"
                  style={{ border: '1px solid var(--danger)', color: 'var(--danger)' }}
                >
                  {t('servers.delete')}
                </button>
                {!canDelete && (
                  <span className="block text-xs mt-1.5" style={{ color: 'var(--list-summary)' }}>
                    {t('servers.cannotDeleteLast')}
                  </span>
                )}
            </div>
          </div>

          {error && (
            <p className="text-xs" role="alert" style={{ color: 'var(--danger)' }}>
              {error}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

function Badge({ label, accent }: { label: string; accent?: boolean }) {
  return (
    <span
      className="text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded flex-shrink-0"
      style={
        accent
          ? { background: 'var(--accent)', color: 'var(--on-accent)' }
          : { border: '1px solid var(--panel-border)', color: 'var(--list-summary)' }
      }
    >
      {label}
    </span>
  );
}

function RowAction({
  label, onClick, disabled, buttonRef,
}: { label: string; onClick: () => void; disabled?: boolean; buttonRef?: Ref<HTMLButtonElement> }) {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="px-3 py-1.5 text-[13px] font-medium rounded-lg min-h-[44px] transition-colors hover-tint disabled:opacity-50"
      style={{ border: '1px solid var(--panel-border)', color: 'var(--list-title)' }}
    >
      {label}
    </button>
  );
}
