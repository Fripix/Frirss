import { useState, useEffect, type ReactNode, type FormEvent, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/authStore';
import { loadServers } from '../../hooks/useServerList';
import { useUiStore } from '../../stores/uiStore';
import Toaster from '../Toaster';
import {
  getAuthStatus,
  loginUser,
  registerUser,
  addServer as apiAddServer,
  updateServer,
  getOidcConfig,
  startOidcLogin,
  type OidcConfig,
} from '../../api/backend';
import { login as freshrssLogin } from '../../api/auth';
import { loginErrorKey, registerErrorKey, serverConnectErrorKey } from '../../lib/loginErrors';
import { serverAddress } from '../../lib/serverAddress';
import { useFeedStore } from '../../stores/feedStore';
import MatrixRain from './MatrixRain';
import RestoreFlow from '../backup/RestoreFlow';
import { shouldHideLocalLogin, isLocalFallbackUrl } from '../../lib/shouldHideLocalLogin';
import type { AuthStatus } from '../../types';
import { oidcErrorKey } from '../../lib/oidcFragment';

// ═════════════════════════════════════════════════════════════════════
// Shared shell — Matrix rain background + legibility vignette
// ═════════════════════════════════════════════════════════════════════
function LoginShell({ children }: { children: ReactNode }) {
  return (
    <div
      // `screen-min-height` : la hauteur de la coque (`--app-height` sur Android,
      // où Chrome fige le `100vh` de la feuille ; `100vh` en PWA iOS, où `dvh`
      // laisse une bande claire en bas).
      className="login-screen screen-min-height relative flex items-center justify-center px-4 overflow-hidden"
      style={{ background: 'var(--sidebar-bg)' }}
    >
      <MatrixRain />
      {/* Vignette keeps the form readable above the animation */}
      <div
        className="absolute inset-0"
        style={{
          zIndex: 1,
          background:
            'radial-gradient(circle at center, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0.82) 100%)',
        }}
      />
      <div className="relative w-full flex justify-center" style={{ zIndex: 2 }}>
        {children}
      </div>
    </div>
  );
}

/** Le script de secours, dans le guide public. */
const RESCUE_DOC = 'https://github.com/Fripix/Frirss/blob/main/docs/INSTALL.md#locked-out-of-every-admin-account';

interface LoginProps {
  oidcError?: string | null;
}

// ═════════════════════════════════════════════════════════════════════
// Main Login — orchestrates 2 steps: backend auth → FreshRSS server
// ═════════════════════════════════════════════════════════════════════
export default function Login({ oidcError }: LoginProps) {
  const backendToken = useAuthStore((s) => s.backendToken);

  // Ses propres messages : les dispositions de l'application, qui montent les
  // leurs, ne sont pas encore là (« la connexion ne tiendra pas », m2).
  return (
    <>
      {backendToken ? <ServerStep /> : <AuthStep oidcError={oidcError} />}
      <Toaster />
    </>
  );
}

interface AuthStepProps {
  oidcError?: string | null;
}

// ═════════════════════════════════════════════════════════════════════
// Step 1 — Login or Register to FriRSS backend
// ═════════════════════════════════════════════════════════════════════
function AuthStep({ oidcError }: AuthStepProps) {
  const { t } = useTranslation();
  const setBackendAuth = useAuthStore((s) => s.setBackendAuth);
  // Ramené ici par le serveur (session révoquée, expirée, mot de passe changé
  // ailleurs) : le dire, sans deviner laquelle de ces causes.
  const sessionEnded = useAuthStore((s) => s.sessionEnded);

  // 'restore' n'est proposé qu'à la toute première ouverture, quand aucun
  // compte n'existe : c'est le seul moment où il n'y a rien à écraser.
  const [mode, setMode] = useState<'login' | 'register' | 'restore'>('login');
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [oidc, setOidc] = useState<OidcConfig | null>(null);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // `oidcError === 'unavailable'` : le retour SSO a échoué faute de joindre le
  // serveur (voir `completeOidcReturn`), pas parce que le SSO a refusé.
  // `link_required` : un compte local porte cette adresse ; le rattachement
  // d'office par e-mail est retiré (1.8.0), il se fait depuis le compte.
  const oidcMessage = oidcError ? t(oidcErrorKey(oidcError)) : '';
  const [error, setError] = useState(oidcMessage || (sessionEnded ? t('login.sessionEnded') : ''));
  // L'erreur peut arriver après le montage (réessais du retour SSO) : la suivre.
  useEffect(() => {
    if (oidcMessage) setError(oidcMessage);
  }, [oidcMessage]);
  const [loading, setLoading] = useState(false);
  // Break-glass fallback: reach the local login form via ?local=1 or the
  // /local-login URL (no visible link — admins use the URL directly), so an
  // admin is never locked out if the identity provider is down or misconfigured.
  const forceLocal = typeof window !== 'undefined' && isLocalFallbackUrl(window.location);

  // Fetch auth status on mount
  useEffect(() => {
    getAuthStatus()
      .then((s) => {
        setStatus(s);
        // No users yet → force register mode
        if (!s.hasUsers) setMode('register');
      })
      .catch(() => setStatus({ hasUsers: false, registrationEnabled: true }));

    getOidcConfig()
      .then(setOidc)
      .catch(() => setOidc({ enabled: false }));
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');

    if (mode === 'register') {
      // Même forme que le serveur (`server/validate.ts`), en temps linéaire :
      // l'ancien motif revenait en arrière de façon quadratique.
      if (email.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) {
        return setError(t('login.errorEmailInvalid'));
      }
      if (password.length < 6) {
        return setError(t('login.errorPasswordShort'));
      }
      if (password !== confirmPassword) {
        return setError(t('login.errorPasswordMismatch'));
      }
    }

    setLoading(true);
    try {
      let data;
      if (mode === 'register') {
        data = await registerUser(username, password, displayName || undefined, email);
      } else {
        data = await loginUser(username, password);
      }
      // Stockage du navigateur plein : on entre quand même, mais un
      // rechargement déconnectera. Le dire, plutôt qu'une déconnexion muette
      // (campagne 1.11.2, m2).
      if (!setBackendAuth(data.token, data.user)) {
        useUiStore.getState().pushToast(t('login.notRemembered'), { tone: 'error' });
      }
    } catch (err) {
      const code = (err as { response?: { status?: number } }).response?.status;
      if (mode === 'register') {
        setError(t(registerErrorKey(err)));
      } else if (code === 409) {
        setError(t('login.errorUsernameTaken'));
      } else {
        // Ne pas mettre les identifiants en cause sans preuve : un 429 ou une
        // coupure réseau disaient « incorrects » et envoyaient l'utilisateur
        // retaper indéfiniment un mot de passe pourtant juste.
        setError(t(loginErrorKey(err)));
      }
    } finally {
      setLoading(false);
    }
  }

  const isRegister = mode === 'register';
  const canRegister = status?.registrationEnabled || !status?.hasUsers;
  const isFirstUser = status && !status.hasUsers;
  // SSO-only mode: hide the local form (with lockout guards in the helper).
  const hideLocal = shouldHideLocalLogin({
    oidcEnabled: !!oidc?.enabled,
    ssoOnly: !!oidc?.ssoOnly,
    hasUsers: !!status?.hasUsers,
    forceLocal,
    linkRequired: oidcError === 'link_required',
  });

  const errorLine = error
    ? <p role="alert" className="login-error text-xs text-center rounded-lg py-2 px-3">{error}</p>
    : null;

  return (
    <LoginShell>
      <div className="w-full max-w-sm">
        {/* Logo */}
        <div className="text-center mb-8">
          <img
            src="/logo_frirss.png"
            alt="FriRSS"
            className="w-16 h-16 rounded-2xl mx-auto mb-4 object-contain bg-white p-1.5 shadow-lg"
          />
          <h1 className="text-2xl font-bold text-white">{t('login.welcome')}</h1>
          <p className="mt-1 text-sm" style={{ color: 'var(--sidebar-text)' }}>
            {/* En mode connexion, le sous-titre disait « Connexion » entre
                « Bienvenue sur FriRSS » et le bouton « Se connecter » : trois
                fois la même chose, dont deux qui ne servent à rien. Il dit
                maintenant ce que l'application EST. En inscription et en
                restauration il porte une vraie information : on la garde. */}
            {mode === 'restore'
              ? t('backup.restoreTitle')
              : isRegister ? t('login.registerTitle') : t('login.tagline')}
          </p>
          {/* La note et la branche de restauration vivaient ici, posées à même
              l'animation de fond : trop peu contrastées pour être lues. Elles
              ont rejoint la surface que cet écran possède déjà — fond sombre
              translucide et flou d'arrière-plan — plutôt que d'inventer un
              encadré de plus. Le titre, lui, garde le fond pour lui seul : il
              est assez gros et assez clair pour le supporter. */}

          {/* Le mode restauration reçoit la même surface que le formulaire :
              corriger l'entrée en laissant la pièce qu'elle ouvre à nu sur
              l'animation ne serait qu'un demi-travail. `text-left` parce que
              l'en-tête est centré alors qu'un formulaire se lit aligné. */}
          {isFirstUser && mode === 'restore' && (
            <div
              className="mt-5 rounded-xl p-6 space-y-4 text-left shadow-2xl"
              style={{
                background: 'rgba(20,20,24,0.72)',
                border: '1px solid rgba(255,255,255,0.10)',
                backdropFilter: 'blur(10px)',
                WebkitBackdropFilter: 'blur(10px)',
                // RestoreFlow est partagé avec Préférences → Administration et
                // s'habille donc de la palette du panneau, qui est CLAIRE par
                // défaut (--list-title vaut #2c2d35, --panel-border #e8e8ec).
                // Posée telle quelle sur cette carte sombre, elle donnait du
                // texte presque noir sur fond presque noir et des bordures
                // blanches. On redéclare ici la même famille de jetons pour la
                // surface de cet écran : le composant n'a pas à savoir où il
                // est monté, c'est au contenant de décrire son propre fond.
                ...({
                  '--panel-bg': 'rgba(255,255,255,0.04)',
                  '--panel-border': 'rgba(255,255,255,0.14)',
                  '--panel-header-bg': 'rgba(255,255,255,0.06)',
                  '--list-title': '#e0e0dc',
                  '--list-summary': '#9a9c99',
                } as CSSProperties),
              }}
            >
              <RestoreFlow
                setup
                onRestored={() => {
                  // L'instance avait zéro compte quand cet écran a interrogé le serveur ;
                  // elle en a maintenant. Sans cette relecture, `isFirstUser` resterait vrai
                  // et l'écran continuerait de se croire en première installation — la
                  // bascule connexion/inscription resterait masquée jusqu'à un rechargement.
                  getAuthStatus().then(setStatus).catch(() => { /* l'écran de connexion reste utilisable */ });
                  setMode('login');
                }}
              />
              <button
                type="button"
                onClick={() => setMode('register')}
                className="text-xs font-semibold min-h-[44px]"
                style={{ color: 'var(--accent)' }}
              >
                {t('sidebar.cancel')}
              </button>
            </div>
          )}
        </div>

        {/* Form — masqué en mode restauration : son contenu (identifiants,
            SSO, bascule) ne s'applique pas et le panneau resterait vide, un
            cadre translucide sans rien dedans sous le flux de restauration. */}
        {/* Deux chemins s'ouvrent ici, et la question « lequel suis-je ? » se
            pose avant de remplir quoi que ce soit : la bifurcation précède donc
            le formulaire au lieu de le suivre. Même surface que la carte, en
            plus mince — une bande et une carte se lisent comme une hiérarchie,
            pas comme deux boîtes concurrentes. */}
        {isFirstUser && mode === 'register' && (
          <p
            className="mb-4 rounded-xl px-4 py-3 text-center text-xs shadow-2xl"
            style={{
              background: 'rgba(20,20,24,0.72)',
              border: '1px solid rgba(255,255,255,0.10)',
              backdropFilter: 'blur(10px)',
              WebkitBackdropFilter: 'blur(10px)',
              color: 'var(--sidebar-text-active)',
            }}
          >
            {t('login.restorePrompt')}{' '}
            <button
              type="button"
              onClick={() => setMode('restore')}
              className="inline-flex items-center min-h-[44px] font-semibold underline hover:brightness-125"
              style={{ color: 'var(--accent)' }}
            >
              {t('backup.restoreTitle')}
            </button>
          </p>
        )}

        {mode !== 'restore' && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl p-6 space-y-4 shadow-2xl"
          style={{
            background: 'rgba(20,20,24,0.72)',
            border: '1px solid rgba(255,255,255,0.10)',
            backdropFilter: 'blur(10px)',
            WebkitBackdropFilter: 'blur(10px)',
          }}
        >
          {/* Elle décrit une conséquence de CE formulaire : sa place est en
              tête de celui-ci, sur une surface lisible, et non flottante
              au-dessus. */}
          {isFirstUser && isRegister && (
            <p
              className="pb-4 text-xs"
              style={{ borderBottom: '1px solid rgba(255,255,255,0.10)', color: 'var(--sidebar-text-active)' }}
            >
              {t('login.firstUserHint')}
            </p>
          )}

          {!hideLocal && (
          <>
          <InputField
            id="username"
            label={t('login.username')}
            value={username}
            onChange={setUsername}
            placeholder="admin"
            required
            autoFocus
            verbatim
            autoComplete="username"
            // Seulement à l'inscription : les bornes du serveur (`accountFieldError`)
            // ne s'appliquent pas à un compte existant qui se connecte.
            maxLength={isRegister ? 64 : undefined}
          />

          {isRegister && (
            <InputField
              id="displayName"
              label={t('login.displayName')}
              value={displayName}
              onChange={setDisplayName}
              maxLength={128}
            />
          )}

          {isRegister && (
            <InputField
              id="email"
              label={t('login.email')}
              type="email"
              value={email}
              onChange={setEmail}
              placeholder={t('login.emailPlaceholder')}
              required
            />
          )}

          <InputField
            id="password"
            label={t('login.password')}
            type="password"
            value={password}
            onChange={setPassword}
            required
            maxLength={isRegister ? 1024 : undefined}
            // À l'inscription, le trousseau propose d'en créer un fort.
            autoComplete={isRegister ? 'new-password' : undefined}
          />

          {isRegister && (
            <InputField
              id="confirmPassword"
              label={t('login.confirmPassword')}
              type="password"
              value={confirmPassword}
              onChange={setConfirmPassword}
              required
              autoComplete="new-password"
            />
          )}

          {errorLine}

          <button
            type="submit"
            disabled={loading}
            className="w-full font-medium py-2.5 rounded-lg text-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed hover:brightness-110"
            style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
          >
            {loading
              ? (isRegister ? t('login.registering') : t('login.connecting'))
              : (isRegister ? t('login.register') : t('login.login'))}
          </button>
          {/* Repliée : l'écran tient sur un téléphone. Le même texte pour tous,
              qui ne dit pas si un compte existe. */}
          {!isRegister && !isFirstUser && (
            <details className="text-xs text-center" style={{ color: 'var(--sidebar-text)' }}>
              <summary className="cursor-pointer select-none py-3.5 -my-2">{t('login.forgotPassword')}</summary>
              <p className="pt-2">{t('login.forgotHelp')}</p>
              <a href={RESCUE_DOC} target="_blank" rel="noopener noreferrer" className="inline-block py-3.5 -mb-2 underline hover:brightness-125" style={{ color: 'var(--accent)' }}>
                {t('login.forgotAdmin')}
              </a>
            </details>
          )}
          </>
          )}

          {/* Sans formulaire local, le message d'échec (retour SSO refusé, session
              fermée) n'a plus de place dans le formulaire : il se met ici. */}
          {hideLocal && errorLine}

          {/* SSO / OIDC */}
          {oidc?.enabled && (
            <>
              {!hideLocal && (
              <div className="flex items-center gap-3">
                <div className="flex-1 h-px" style={{ background: 'rgba(255,255,255,0.12)' }} />
                <span className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--sidebar-category-text)' }}>
                  {t('login.orSeparator')}
                </span>
                <div className="flex-1 h-px" style={{ background: 'rgba(255,255,255,0.12)' }} />
              </div>
              )}
              <button
                type="button"
                onClick={startOidcLogin}
                className="w-full font-medium py-2.5 rounded-lg text-sm transition-all hover:brightness-110"
                style={{ background: 'rgba(255,255,255,0.1)', color: '#fff', border: '1px solid rgba(255,255,255,0.15)' }}
              >
                {t('login.ssoLogin', { provider: oidc.buttonLabel })}
              </button>
            </>
          )}

          {/* Toggle login ↔ register */}
          {!hideLocal && !isFirstUser && (
            <div className="text-center text-xs pt-1" style={{ color: 'var(--sidebar-text)' }}>
              {isRegister ? (
                <>
                  {t('login.hasAccount')}{' '}
                  <button type="button" className="underline hover:brightness-125" style={{ color: 'var(--accent)' }} onClick={() => { setMode('login'); setError(''); }}>
                    {t('login.backToLogin')}
                  </button>
                </>
              ) : canRegister ? (
                <>
                  {t('login.noAccount')}{' '}
                  <button type="button" className="underline hover:brightness-125" style={{ color: 'var(--accent)' }} onClick={() => { setMode('register'); setError(''); }}>
                    {t('login.createAccount')}
                  </button>
                </>
              ) : (
                <span style={{ color: 'var(--sidebar-category-text)' }}>{t('login.registrationDisabled')}</span>
              )}
            </div>
          )}
        </form>
        )}
      </div>
    </LoginShell>
  );
}

const CARD_STYLE = {
  background: 'rgba(20,20,24,0.72)',
  border: '1px solid rgba(255,255,255,0.10)',
  backdropFilter: 'blur(10px)',
  WebkitBackdropFilter: 'blur(10px)',
};

// ═════════════════════════════════════════════════════════════════════
// Step 2 — Connect a FreshRSS server
// ═════════════════════════════════════════════════════════════════════
function ServerStep() {
  const { t } = useTranslation();
  const setFreshrssAuth = useAuthStore((s) => s.setFreshrssAuth);
  const logoutBackend = useAuthStore((s) => s.logoutBackend);
  const backendUser = useAuthStore((s) => s.backendUser);

  const [serverUrl, setServerUrl] = useState('');
  const [freshrssUser, setFreshrssUser] = useState('');
  const [freshrssPassword, setFreshrssPassword] = useState('');
  const [serverName, setServerName] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // 'failed' : la liste n'a pas pu être lue. Le formulaire aurait alors demandé
  // d'ajouter un serveur à un compte qui en a peut-être déjà un.
  const [existing, setExisting] = useState<'checking' | 'none' | 'failed'>('checking');

  // Check if user already has servers → auto-connect to default
  useEffect(() => {
    if (existing !== 'checking') return;
    let cancelled = false;
    // Posés aussi : la barre des serveurs sait tout de suite s'il y en a plusieurs.
    loadServers(() => !cancelled)
      .then((servers) => {
        if (cancelled) return;
        if (!servers) return setExisting('failed'); // une autre session a pris la place
        const defaultServer = servers.find((s) => s.is_default) || servers[0];
        if (defaultServer?.has_token) {
          // Auto-reconnect (token is injected server-side from the server id)
          setFreshrssAuth(defaultServer.id, defaultServer.url);
        } else {
          setExisting('none');
        }
      })
      .catch(() => {
        if (!cancelled) setExisting('failed');
      });
    return () => { cancelled = true; };
  }, [existing, setFreshrssAuth]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      // 1. Login to FreshRSS to get a token
      const normalizedUrl = serverAddress(serverUrl).replace(/\/+$/, '');
      // La session peut finir pendant une réponse lente, et un autre compte se
      // connecter : il recevait alors le serveur et le jeton du premier.
      const owner = useAuthStore.getState().backendUser?.id;
      const gone = () => {
        const now = useAuthStore.getState();
        return !now.backendToken || now.backendUser?.id !== owner;
      };
      const freshrssToken = await freshrssLogin(normalizedUrl, freshrssUser, freshrssPassword);
      if (gone()) return;

      // 2. Save server to backend DB
      const server = await apiAddServer({
        name: serverName || normalizedUrl,
        url: normalizedUrl,
        freshrssUser,
        freshrssToken,
      });

      if (gone()) return;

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
          if (gone()) return;
          useFeedStore.getState().setHasRefreshToken(true);
        } catch {
          // Not fatal: the server connection itself succeeded. Staying here
          // would leave the user re-submitting a server that already exists
          // (a retry would 409).
          useUiStore.getState().pushToast(t('servers.refreshTokenNotSaved'), { tone: 'error' });
        }
      }

      // 3. Set as active (token now lives only in the backend DB)
      if (gone()) return;
      setFreshrssAuth(server.id, normalizedUrl);
    } catch (err) {
      const duplicate = (err as { response?: { status?: number } }).response?.status === 409;
      setError(t(duplicate ? 'servers.errorDuplicate' : serverConnectErrorKey(err)));
    } finally {
      setLoading(false);
    }
  }

  if (existing === 'failed') {
    return (
      <LoginShell>
        <div className="w-full max-w-sm text-center rounded-xl p-6 space-y-4 shadow-2xl" style={CARD_STYLE}>
          <p role="alert" className="login-error text-xs rounded-lg py-2 px-3">{t('login.errorUnavailable')}</p>
          <button
            type="button"
            autoFocus
            onClick={() => setExisting('checking')}
            className="w-full font-medium py-2.5 rounded-lg text-sm transition-all hover:brightness-110"
            style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
          >
            {t('readingPane.retry')}
          </button>
          <button
            type="button"
            className="text-xs underline hover:brightness-125"
            style={{ color: 'var(--sidebar-category-text)' }}
            onClick={logoutBackend}
          >
            {t('sidebar.disconnect')}
          </button>
        </div>
      </LoginShell>
    );
  }

  if (existing === 'checking') {
    return (
      <LoginShell>
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-t-transparent rounded-full animate-spin mx-auto mb-3" style={{ borderColor: 'var(--accent)', borderTopColor: 'transparent' }} />
          <p className="text-sm" style={{ color: 'var(--sidebar-text)' }}>{t('app.loading')}</p>
        </div>
      </LoginShell>
    );
  }

  return (
    <LoginShell>
      <div className="w-full max-w-sm">
        {/* Header */}
        <div className="text-center mb-8">
          <div
            className="w-16 h-16 rounded-2xl mx-auto mb-4 flex items-center justify-center shadow-lg"
            style={{ background: 'var(--accent)' }}
          >
            <svg className="w-8 h-8 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14M12 5l7 7-7 7" />
            </svg>
          </div>
          <h1 className="text-2xl font-bold text-white">{t('login.serverTitle')}</h1>
          <p className="mt-1 text-sm" style={{ color: 'var(--sidebar-text)' }}>
            {t('login.serverHint')}
          </p>
          {backendUser && (
            <p className="mt-1 text-xs" style={{ color: 'var(--sidebar-category-text)' }}>
              {backendUser.display_name || backendUser.username}
            </p>
          )}
        </div>

        {/* Server form */}
        <form
          onSubmit={handleSubmit}
          className="rounded-xl p-6 space-y-4 shadow-2xl"
          style={CARD_STYLE}
        >
          <InputField
            id="serverUrl"
            label={t('login.serverUrl')}
            address
            value={serverUrl}
            onChange={setServerUrl}
            placeholder={t('login.serverPlaceholder')}
            required
            autoFocus
          />

          <InputField
            id="freshrssUser"
            label={t('login.freshrssUser')}
            value={freshrssUser}
            onChange={setFreshrssUser}
            placeholder="admin"
            required
            verbatim
          />

          <div>
            <InputField
              id="freshrssPassword"
              label={t('login.freshrssPassword')}
              type="password"
              value={freshrssPassword}
              onChange={setFreshrssPassword}
              required
            />
            <p className="mt-1 text-[10px]" style={{ color: 'var(--sidebar-category-text)' }}>
              {t('login.freshrssPasswordHint')}
            </p>
            <p className="mt-1 text-[10px]" style={{ color: 'var(--sidebar-category-text)' }}>
              {t('login.apiAccessHint')}
            </p>
          </div>

          <InputField
            id="serverName"
            label={t('login.serverName')}
            value={serverName}
            onChange={setServerName}
          />

          {/* Master token: optional, so it stays collapsed and out of the
              way of the three required fields above. But collapsed doesn't
              mean hidden from the warning — the field and its scope warning
              only appear together, so nobody can type the secret without
              seeing what it grants first. Same pattern as AddServerDialog
              and the Preferences > Refresh section, restyled for this screen's
              dark-glass surface. */}
          <details className="pt-1">
            <summary
              className="cursor-pointer text-xs font-medium select-none"
              style={{ color: 'var(--sidebar-text)' }}
            >
              {t('preferences.refresh.title')}
            </summary>
            <div className="mt-2 space-y-2">
              <input
                type="password"
                value={refreshToken}
                autoComplete="new-password"
                aria-label={t('preferences.refresh.tokenLabel')}
                placeholder={t('preferences.refresh.tokenLabel')}
                onChange={(e) => setRefreshToken(e.target.value)}
                className="w-full rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-gray-500"
                style={{
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.1)',
                }}
              />
              <p className="text-[11px]" style={{ color: 'var(--sidebar-category-text)' }}>
                {t('preferences.refresh.tokenHelp')}
              </p>
              <div
                className="px-3 py-2 rounded-lg text-xs flex items-start gap-2"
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
            <p role="alert" className="login-error text-xs text-center rounded-lg py-2 px-3">{error}</p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full font-medium py-2.5 rounded-lg text-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed hover:brightness-110"
            style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
          >
            {loading ? t('login.addingServer') : t('login.addServer')}
          </button>

          {/* Logout from backend */}
          <div className="text-center pt-1">
            <button
              type="button"
              className="text-xs underline hover:brightness-125"
              style={{ color: 'var(--sidebar-category-text)' }}
              onClick={logoutBackend}
            >
              {t('sidebar.disconnect')}
            </button>
          </div>
        </form>
      </div>
    </LoginShell>
  );
}

interface InputFieldProps {
  id: string;
  label: string;
  type?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  autoFocus?: boolean;
  maxLength?: number;
  /** Un identifiant : tapé tel quel, sans majuscule ni correction du clavier. */
  verbatim?: boolean;
  /** L'adresse d'un serveur : schéma ajouté en quittant le champ (`serverAddress`). Pas
   *  `type="url"` : le navigateur refuserait l'envoi avant qu'on ait pu l'ajouter. */
  address?: boolean;
  autoComplete?: string;
}

// ═════════════════════════════════════════════════════════════════════
// Shared input field component
// ═════════════════════════════════════════════════════════════════════
function InputField({ id, label, type = 'text', value, onChange, placeholder, required, autoFocus, maxLength, verbatim, address, autoComplete }: InputFieldProps) {
  const { t } = useTranslation();
  // Voir le mot de passe qu'on tape. Posé ici plutôt qu'à chaque appel : les
  // quatre champs de mot de passe de cet écran passent tous par ce composant.
  const [revealed, setRevealed] = useState(false);
  const isPassword = type === 'password';
  const inputType = isPassword && revealed ? 'text' : type;

  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium mb-1.5" style={{ color: 'var(--sidebar-text)' }}>
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={inputType}
          maxLength={maxLength}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={address ? () => onChange(serverAddress(value)) : undefined}
          inputMode={address ? 'url' : undefined}
          required={required}
          autoFocus={autoFocus}
          autoComplete={autoComplete ?? (isPassword ? 'current-password' : address ? 'url' : undefined)}
          {...(verbatim || address ? { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } : {})}
          className={`w-full rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-gray-500 ${isPassword ? 'pr-11' : ''}`}
          style={{
            background: 'rgba(255,255,255,0.06)',
            border: '1px solid rgba(255,255,255,0.1)',
          }}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setRevealed((r) => !r)}
            aria-label={t('login.showPassword')}
            aria-pressed={revealed}
            title={revealed ? t('login.hidePassword') : t('login.showPassword')}
            className="absolute right-1 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center rounded-lg transition-colors"
            style={{ color: 'var(--sidebar-text)' }}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
              {revealed ? (
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
              ) : (
                <>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                </>
              )}
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
