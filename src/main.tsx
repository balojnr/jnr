import './lib/polyfills';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

if (typeof window !== 'undefined') {
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || '');
    const stack = reason instanceof Error ? reason.stack || '' : '';
    if (
      msg.includes('WebSocket closed without opened') ||
      msg.includes('send was called before connect') ||
      stack.includes('@vite/client')
    ) {
      event.preventDefault();
    }
  });
}

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  if (import.meta.env.PROD) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloadingForSwUpdate = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloadingForSwUpdate) {
        reloadingForSwUpdate = true;
        window.location.reload();
      }
    });
    registerSW({
      immediate: true,
      onRegisterError(error) {
        console.warn('Service worker registration warning:', error);
      },
    });
  } else {
    navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => {
        for (const registration of registrations) {
          void registration.unregister();
        }
      })
      .catch(() => {
        // Ignore service worker cleanup errors in restricted contexts
      });
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
