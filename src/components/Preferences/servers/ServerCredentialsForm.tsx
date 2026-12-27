import { useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { login as freshrssLogin } from '../../../api/auth';
import { updateServer } from '../../../api/backend';
import { serverConnectErrorKey } from '../../../lib/loginErrors';
import { useAuthStore } from '../../../stores/authStore';
import { useFeedStore } from '../../../stores/feedStore';
import type { DisplayServer } from '../../../lib/serverList';

interface ServerCredentialsFormProps {
  server: Pick<DisplayServer, 'id' | 'url' | 'freshrss_user'>;
  isActive: boolean;
  onSaved: () => void;
  onClose: () => void;
}

/** Au-delà, la vue se relit sans attendre la fin de la file d'attente. */
const QUEUE_WAIT_MS = 4000;

/** Le compte et le serveur ouverts, pour savoir s'ils ont changé entre-temps. */
const sessionNow = () => { const { backendToken, activeServerId } = useAuthStore.getState(); return `${backendToken}@${activeServerId}`; };

/**
 * Ressaisir le mot de passe d'API d'un serveur existant.
 *
 * Un mot de passe d'API changé côté FreshRSS ne se corrigeait qu'en supprimant
 * le serveur puis en le rajoutant : nouvel identifiant, donc nouvelle portée
 * hors ligne, et les actions en attente ne repartaient plus. Ici le serveur
 * garde son identifiant : FreshRSS éprouve d'abord les identifiants
 * (ClientLogin), puis le jeton obtenu remplace l'ancien.
 *
 * L'utilisateur ne change pas : un autre utilisateur sur le même serveur
 * garderait la même portée hors ligne, et la file, les listes et le cache du
 * premier seraient servis au second. Un autre utilisateur, c'est un autre
 * serveur à ajouter.
 */
export default function ServerCredentialsForm({ server, isActive, onSaved, onClose }: ServerCredentialsFormProps) {
  const { t } = useTranslation();
  const userId = useId();
  const passwordId = useId();
  const hintId = useId();
  const user = server.freshrss_user || '';
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user || !password) return;
    // Le bouton va se désactiver : le focus tomberait sur <body>, hors de portée
    // de l'Échap retenu ci-dessous, et les Préférences se fermeraient sur l'envoi.
    if (!(document.activeElement instanceof HTMLInputElement)) formRef.current?.focus();
    setBusy(true);
    setError('');
    setSaved(false);
    // Deux étapes, deux messages : FreshRSS peut refuser les identifiants, ou
    // les accepter et FriRSS échouer à les enregistrer. Le message de
    // connexion pour le second envoyait chercher la panne chez FreshRSS.
    let stage: 'login' | 'save' = 'login';
    try {
      const freshrssToken = await freshrssLogin(server.url, user, password);
      stage = 'save';
      await updateServer(Number(server.id), { freshrssToken });
      setPassword('');
      setSaved(true);
      const sendQueue = async () => {
        // Les actions gardées après un refus repartent sans attendre un
        // rechargement. Le jeton d'écriture suit seul les nouveaux
        // identifiants (le serveur le tient, `server/writeToken.ts`). Un
        // rejeu encore en vol sous l'ancien jeton reposerait le refus : il est
        // attendu d'abord (`replayQueue` rend celui en vol).
        await useFeedStore.getState().replayQueue().catch(() => {});
        useFeedStore.setState({ replayRefusedByServer: false });
        await useFeedStore.getState().replayQueue().catch(() => {});
      };
      const session = sessionNow();
      void (async () => {
        // La vue que le refus avait vidée se recharge sans « Réessayer », APRÈS
        // la file : lus avant, les compteurs ignoraient ces actions et
        // remontaient. Une file lente ou muette ne la retient pas. Le store
        // compare lui-même au serveur actif, qui a pu changer pendant l'envoi.
        const sent = isActive ? sendQueue().then(() => true) : Promise.resolve(true);
        const inTime = await Promise.race([sent, new Promise<false>((r) => { setTimeout(() => r(false), QUEUE_WAIT_MS); })]);
        await useFeedStore.getState().reloadAfterRepair(server.id).catch(() => {});
        if (inTime) return;
        await sent;
        // Déconnecté, ou autre serveur ouvert pendant l'envoi : rien à relire ici.
        if (sessionNow() === session) await useFeedStore.getState().syncCounts();
      })();
      onSaved();
    } catch (err) {
      setError(t(stage === 'login' ? serverConnectErrorKey(err) : 'servers.errorGeneric'));
      if (document.activeElement === formRef.current) passwordRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  const inputStyle = { border: '1px solid var(--panel-border)', color: 'var(--list-title)', background: 'var(--panel-bg)' };

  return (
    <form
      ref={formRef}
      tabIndex={-1}
      onSubmit={handleSubmit}
      // Pendant l'envoi, Annuler est désactivé : Échap aussi. Fermé, le
      // formulaire laissait la requête aboutir sans rien afficher.
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); if (!busy) onClose(); } }}
      className="space-y-2 outline-none"
    >
      <div>
        <label htmlFor={userId} className="block text-[13px] font-medium mb-1" style={{ color: 'var(--list-summary)' }}>
          {t('login.freshrssUser')}
        </label>
        <input
          id={userId}
          type="text"
          value={user}
          readOnly
          autoComplete="username"
          className="w-full text-sm px-2.5 py-1.5 rounded-lg outline-none opacity-70"
          style={inputStyle}
        />
      </div>
      <div>
        <label htmlFor={passwordId} className="block text-[13px] font-medium mb-1" style={{ color: 'var(--list-summary)' }}>
          {t('login.freshrssPassword')}
        </label>
        <input
          ref={passwordRef}
          id={passwordId}
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          aria-describedby={hintId}
          autoFocus
          required
          className="w-full text-sm px-2.5 py-1.5 rounded-lg outline-none focus:ring-2"
          style={inputStyle}
        />
        <p id={hintId} className="mt-1 text-[11px]" style={{ color: 'var(--list-summary)' }}>
          {t('login.freshrssPasswordHint')}
        </p>
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="submit"
          disabled={busy}
          aria-busy={busy}
          className="px-3 py-1.5 text-[13px] font-medium rounded-lg min-h-[44px] disabled:opacity-50"
          style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
        >
          {t('servers.credentialsSave')}
        </button>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="px-3 py-1.5 text-[13px] font-medium rounded-lg min-h-[44px] transition-colors hover-tint disabled:opacity-50"
          style={{ border: '1px solid var(--panel-border)', color: 'var(--list-title)' }}
        >
          {saved ? t('app.close') : t('sidebar.cancel')}
        </button>
      </div>
      {/* Montée en permanence, vide au repos (liveRegions.test). */}
      <p role="status" className={saved ? 'text-xs success-note' : 'sr-only'}>
        {saved ? t('servers.credentialsSaved') : ''}
      </p>
      {error && (
        <p role="alert" className="text-xs" style={{ color: 'var(--danger)' }}>
          {error}
        </p>
      )}
    </form>
  );
}
