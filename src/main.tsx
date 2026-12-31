import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { loadLanguage, resolveInitialLanguage } from './i18n';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import TopProgressBar from './components/TopProgressBar';
import UpdatePrompt from './components/UpdatePrompt';
import RefreshBanner from './components/RefreshBanner';
import './styles/index.css';
import { forgetLegacyFavicons } from './lib/localStore';
import { outerAuthGuard } from './api/outerAuthGuard';
import { watchNetwork } from './lib/network';
import { installImeKeys } from './lib/imeKeys';

function render() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
      {/* Fixed-position, layout-agnostic chrome mounted once above the app. */}
      <TopProgressBar />
      <UpdatePrompt />
      <RefreshBanner />
    </StrictMode>
  );
}

// Avant tout autre écouteur : Entrée et Échap d'une saisie chinoise, japonaise
// ou coréenne ne sont pas pour l'application.
installImeKeys();

// Les icônes de flux que les versions précédentes gardaient dans le stockage
// du navigateur : le serveur les garde désormais (issue #37).
forgetLegacyFavicons();

// Preload the initial language (saved choice, else browser language; a no-op
// for FR) so the UI never flashes fallback strings before its chunk arrives.
//
// Puis, de retour d'une connexion au proxy d'accès placé devant FriRSS (issue
// #47) : la sonde dit si elle a réussi, et rouvre la tentative automatique
// suivante. Après la langue : son bandeau d'échec est écrit dans la bonne.
// Un « hors ligne » annoncé par le navigateur se vérifie d'abord (`network.ts`).
const { ready } = watchNetwork();
Promise.allSettled([loadLanguage(resolveInitialLanguage()), ready]).then(() => {
  render();
  void outerAuthGuard.resume();
});
