import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/tokens.css';
import './styles/app.css';
import '@atomic-editor/editor/styles.css';
import './styles/lava.css';

const container = document.getElementById('root');
if (!container) throw new Error('missing #root element');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Service worker лежит в dist/sw.js (генерируется scripts/build-sw.mjs).
// В dev-режиме Vite его нет, поэтому регистрируем только production-сборку.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  // A new SW (skipWaiting + clients.claim) takes over an already-open PWA.
  // Reload once so the page uses the fresh bundle instead of staying on old JS.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) window.location.reload();
  });
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js').catch((error: unknown) => {
      console.warn('Lava: service worker registration failed', error);
    });
  });
}
