import { useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { exportOpml, importOpml } from '../../api/feeds';
import { useOnServerChange } from '../../hooks/useOnServerChange';
import { isOffline } from '../../lib/network';
import { opmlFileName, readOpml } from '../../lib/opml';
import { displayServers } from '../../lib/serverList';
import { useAuthStore } from '../../stores/authStore';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import ConfirmDialog from '../ConfirmDialog';
import { PrefHeading, PrefIntro } from './prefsUi';

const BUTTON = 'px-3 py-1.5 min-h-[44px] text-[13px] font-medium rounded-md transition-colors hover-tint aria-disabled:opacity-50';
const BUTTON_STYLE = { border: '1px solid var(--panel-border)', color: 'var(--list-title)' };
/** Safari demande s'il faut télécharger : l'adresse doit vivre jusqu'à la réponse. */
const KEEP_URL_MS = 60_000;

const activeServer = () => String(useAuthStore.getState().activeServerId ?? '');

/**
 * Envoie le fichier, relit les abonnements, et rend le message qui dit ce qui
 * s'est passé. C'est la relecture qui compte : FreshRSS répond 400 quand il n'a
 * refusé qu'une partie, et l'échéance passe souvent avant la fin (`importOpml`).
 */
async function sendOpml(file: ArrayBuffer): Promise<{ key: string; count?: number; failed?: boolean }> {
  const server = activeServer();
  const before = new Set(useFeedStore.getState().subscriptions.map((s) => s.id));
  let status: number | undefined;
  let answered = true;
  try {
    await importOpml(file);
  } catch (err) {
    status = (err as { response?: { status?: number } }).response?.status;
    answered = status !== undefined && status !== 504;
  }
  // Un autre serveur ouvert entre-temps : ses flux ne disent rien de l'import.
  const read = activeServer() === server && !(await useFeedStore.getState().reloadAfterImport()) && activeServer() === server;
  const count = read ? useFeedStore.getState().subscriptions.filter((s) => !before.has(s.id)).length : 0;

  if (!answered) return isOffline() ? { key: 'preferences.opml.offline', failed: true } : { key: 'preferences.opml.noAnswer' };
  if (status === undefined) return !read ? { key: 'preferences.opml.done' } : count ? { key: 'preferences.opml.added', count } : { key: 'preferences.opml.nothingNew' };
  if (count) return status === 400 ? { key: 'preferences.opml.partial', count } : { key: 'preferences.opml.noAnswer' };
  return { key: status === 400 ? 'preferences.opml.refused' : status === 413 ? 'preferences.opml.tooLarge' : 'preferences.opml.importFailed', failed: true };
}

/** Sortir la liste des flux du serveur actif, ou en ajouter depuis un fichier OPML. */
export default function OpmlBlock() {
  const { t } = useTranslation();
  const servers = useAuthStore((s) => s.servers);
  const activeServerId = useAuthStore((s) => s.activeServerId);
  const serverUrl = useAuthStore((s) => s.serverUrl);
  const subscriptions = useFeedStore((s) => s.subscriptions);
  const pushToast = useUiStore((s) => s.pushToast);
  const [busy, setBusy] = useState<'export' | 'import' | null>(null);
  const [error, setError] = useState('');
  const [asked, setAsked] = useState<{ file: ArrayBuffer; urls: string[] } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useOnServerChange(() => { setAsked(null); setError(''); });

  const shown = displayServers(servers, activeServerId, serverUrl);
  const name = shown.length > 1 ? shown.find((s) => String(s.id) === String(activeServerId))?.name : undefined;
  const serverLine = name ? t('preferences.opml.server', { name }) : '';
  // L'adresse exacte, comme FreshRSS les compare.
  const there = new Set(subscriptions.map((s) => s.url));
  const known = asked ? asked.urls.filter((url) => there.has(url)).length : 0;

  /** Peut-on commencer ? Efface l'ancienne erreur, et dit si le réseau manque. */
  function ready(): boolean {
    if (busy) return false;
    setError(isOffline() ? t('preferences.opml.offline') : '');
    return !isOffline();
  }

  async function handleExport() {
    if (!ready()) return;
    setBusy('export');
    try {
      const url = URL.createObjectURL(new Blob([await exportOpml()], { type: 'text/x-opml' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = opmlFileName();
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), KEEP_URL_MS);
    } catch {
      setError(t('preferences.opml.exportFailed'));
    } finally {
      setBusy(null);
    }
  }

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    // Lu une fois pour toutes : le fichier envoyé est celui qui a été compté.
    const bytes = await file.arrayBuffer().catch(() => null);
    if (inputRef.current) inputRef.current.value = ''; // le même fichier doit pouvoir être repris
    const read = bytes ? readOpml(bytes) : { problem: 'invalid' as const };
    setError('problem' in read ? t(`preferences.opml.${read.problem}`) : '');
    setAsked(bytes && 'urls' in read ? { file: bytes, urls: read.urls } : null);
  }

  async function handleImport(file: ArrayBuffer) {
    setAsked(null);
    if (!ready()) return;
    setBusy('import');
    // Un message de l'application : l'import finit souvent Préférences fermées.
    const { key, count, failed } = await sendOpml(file);
    pushToast(t(key, { count }), failed ? { tone: 'error' } : undefined);
    setBusy(null);
  }

  return (
    <div className="space-y-3 mt-8">
      <div>
        <PrefHeading>{t('preferences.opml.title')}</PrefHeading>
        <PrefIntro>{t('preferences.opml.hint')}</PrefIntro>
        <PrefIntro>{t('preferences.opml.secret')}</PrefIntro>
        {serverLine && <PrefIntro><bdi>{serverLine}</bdi></PrefIntro>}
      </div>
      {/* `aria-disabled` et non `disabled` : le focus tomberait sur <body>. */}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={handleExport} aria-disabled={!!busy} aria-busy={busy === 'export'} className={BUTTON} style={BUTTON_STYLE}>
          {t('preferences.opml.export')}
        </button>
        <button type="button" onClick={() => { if (ready()) inputRef.current?.click(); }} aria-disabled={!!busy} aria-busy={busy === 'import'} className={BUTTON} style={BUTTON_STYLE}>
          {t('preferences.opml.import')}
        </button>
        {/* iOS ne connaît ni `.opml` ni `text/x-opml` et grise le fichier : seul
            `octet-stream` l'ouvre. Le contenu est vérifié ensuite (`readOpml`). */}
        <input ref={inputRef} type="file" accept=".opml,.xml,text/x-opml,text/xml,application/xml,application/octet-stream" aria-label={t('preferences.opml.import')} onChange={handleFile} className="hidden" />
      </div>
      {/* Montée en permanence, vide au repos (liveRegions.test). */}
      <p role="status" className={busy === 'import' ? 'text-[13px]' : 'sr-only'} style={{ color: 'var(--list-summary)' }}>
        {busy === 'import' ? t('preferences.opml.importing') : ''}
      </p>
      {error && <p role="alert" className="text-danger text-[13px]">{error}</p>}
      {asked && (
        <ConfirmDialog
          open
          title={t('preferences.opml.ask', { count: asked.urls.length })}
          message={serverLine || undefined}
          warning={t('preferences.opml.warning')}
          confirmLabel={t('preferences.themes.import')}
          // Sans promesse : la question se ferme, l'import prend jusqu'à une minute.
          onConfirm={() => { void handleImport(asked.file); }}
          onCancel={() => setAsked(null)}
        >
          {known > 0 && <p className="confirm-dialog__message">{t('preferences.opml.known', { count: known })}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}
