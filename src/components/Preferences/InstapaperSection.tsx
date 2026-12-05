import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { connectInstapaper, disconnectInstapaper, instapaperErrorCode } from '../../api/backend';
import { useInstapaperStore } from '../../stores/instapaperStore';
import { useUiStore } from '../../stores/uiStore';
import { sessionGuard } from '../../stores/authStore';
import { instapaperErrorKey } from '../../lib/instapaperErrors';
import { PrefHeading } from './prefsUi';

/** La page où l'on crée l'application qui donne le jeton (compte connecté requis). */
export const INSTAPAPER_CREATE_APP_URL = 'https://www.instapaper.com/developers/applications/create';

/**
 * Préférences → Compte → Instapaper : brancher son jeton personnel, pour le
 * bouton « Enregistrer sur Instapaper » du volet de lecture.
 *
 * Un jeton, jamais le mot de passe : les conditions de l'API d'Instapaper
 * interdisent de le garder, et un jeton se révoque chez Instapaper sans
 * toucher au compte. Pour tous les comptes, locaux ou SSO : c'est un service
 * tiers, sans rapport avec la façon dont on se connecte à FriRSS.
 */
export default function InstapaperSection() {
  const { t } = useTranslation();
  const status = useInstapaperStore((s) => s.status);
  const ids = { title: useId(), token: useId(), privacy: useId() };
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Relu à l'ouverture : un jeton branché ou retiré depuis un autre appareil
  // se voit ici, pas seulement au prochain démarrage.
  useEffect(() => { void useInstapaperStore.getState().load(); }, []);

  async function connect(e: FormEvent) {
    e.preventDefault();
    const clean = token.trim();
    if (!clean) return;
    setError('');
    setBusy(true);
    // Une réponse revenue après un changement de compte n'est plus la sienne :
    // elle ne doit pas poser l'état Instapaper du précédent chez le suivant.
    const stillOurs = sessionGuard();
    try {
      const status = await connectInstapaper(clean);
      if (!stillOurs()) return;
      useInstapaperStore.getState().set(status);
      setToken('');
      useUiStore.getState().pushToast(t('instapaper.connected'));
    } catch (err) {
      if (stillOurs()) setError(t(instapaperErrorKey(instapaperErrorCode(err))));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    const stillOurs = sessionGuard();
    try {
      const status = await disconnectInstapaper();
      if (stillOurs()) useInstapaperStore.getState().set(status);
    } catch {
      if (stillOurs()) useUiStore.getState().pushToast(t('instapaper.errors.unreachable'), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const field = 'w-full px-3 py-1.5 text-sm rounded-md';
  const fieldStyle = { border: '1px solid var(--panel-border)', color: 'var(--list-title)', background: 'var(--panel-header-bg)' };
  const muted = { color: 'var(--list-summary)' };
  const secondary = 'px-4 py-2 text-[13px] font-medium rounded-lg disabled:opacity-50 prefs-tap-btn hover-tint';
  const secondaryStyle = { border: '1px solid var(--panel-border)', color: 'var(--list-title)' };

  return (
    <section aria-labelledby={ids.title} className="space-y-2">
      <PrefHeading id={ids.title}>Instapaper</PrefHeading>
      {status?.connected ? (
        <>
          <p className="text-xs break-words" style={muted}>
            {status.username
              ? t('instapaper.connectedAs', { username: status.username })
              : t('instapaper.connectedNoName')}
          </p>
          <p id={ids.privacy} className="text-xs" style={muted}>{t('instapaper.privacy')}</p>
          <p className="text-xs" style={muted}>{t('instapaper.revokeHint')}</p>
          <button type="button" onClick={disconnect} disabled={busy} className={secondary} style={secondaryStyle}>
            {t('instapaper.disconnect')}
          </button>
        </>
      ) : (
        <>
          <p className="text-xs" style={muted}>{t('instapaper.intro')}</p>
          <ol className="text-xs list-decimal pl-5 space-y-1" style={muted}>
            <li>
              {t('instapaper.step1')}{' '}
              <a href={INSTAPAPER_CREATE_APP_URL} target="_blank" rel="noopener noreferrer"
                className="underline break-all" style={{ color: 'var(--accent)' }}>
                {t('instapaper.step1Link')}
              </a>
            </li>
            <li>{t('instapaper.step2')}</li>
            <li>{t('instapaper.step3')}</li>
          </ol>
          <p id={ids.privacy} className="text-xs" style={muted}>{t('instapaper.privacy')}</p>
          <form onSubmit={connect} className="space-y-2.5 max-w-xs" aria-describedby={ids.privacy}>
            <div>
              <label htmlFor={ids.token} className="block text-[13px] mb-1" style={muted}>{t('instapaper.tokenLabel')}</label>
              {/* `password` : un jeton ne s'affiche pas en clair à l'écran
                  (partage d'écran, regard par-dessus l'épaule). */}
              <input id={ids.token} type="password" autoComplete="off" spellCheck={false} required
                value={token} onChange={(e) => { setToken(e.target.value); setError(''); }}
                className={field} style={fieldStyle} />
            </div>
            {error && <p role="alert" className="text-[13px]" style={{ color: 'var(--danger)' }}>{error}</p>}
            <button
              type="submit"
              disabled={busy || !token.trim()}
              className="px-4 py-2 text-[13px] font-medium rounded-lg disabled:opacity-50 prefs-tap-btn"
              style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
            >
              {busy ? t('instapaper.connecting') : t('instapaper.connect')}
            </button>
          </form>
        </>
      )}
    </section>
  );
}
