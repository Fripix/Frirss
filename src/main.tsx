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

// Les icônes de flux que les versions précédentes gardaient dans le stockage
// du navigateur : le serveur les garde désormais (issue #37).
forgetLegacyFavicons();

// Preload the initial language (saved choice, else browser language; a no-op
// for FR) so the UI never flashes fallback strings before its chunk arrives.
loadLanguage(resolveInitialLanguage()).finally(render);
