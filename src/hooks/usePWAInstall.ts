import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallPlatformHint = 'ios_safari' | 'android_chrome' | 'in_app_browser' | 'desktop';

function checkIsStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  const hasMatchMedia = typeof window.matchMedia === 'function';
  return (
    (hasMatchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    (hasMatchMedia && window.matchMedia('(display-mode: fullscreen)').matches) ||
    nav.standalone === true
  );
}

function detectInstallPlatform(): InstallPlatformHint {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent;
  if (/WhatsApp|FBAN|FBAV|Instagram|Line\/|Twitter|Snapchat/i.test(ua)) {
    return 'in_app_browser';
  }
  if (/iPad|iPhone|iPod/.test(ua)) {
    return 'ios_safari';
  }
  if (/Android/i.test(ua)) {
    return 'android_chrome';
  }
  return 'desktop';
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(checkIsStandalone);
  const [platform] = useState<InstallPlatformHint>(detectInstallPlatform);
  const isIos = platform === 'ios_safari';

  useEffect(() => {
    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(display-mode: standalone)')
        : null;
    const onDisplayChange = () => {
      if (checkIsStandalone()) setIsInstalled(true);
    };
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    media?.addEventListener?.('change', onDisplayChange);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);

    return () => {
      media?.removeEventListener?.('change', onDisplayChange);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  const promptInstall = useCallback(async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setDeferredPrompt(null);
      setIsInstalled(true);
      return true;
    }
    return false;
  }, [deferredPrompt]);

  return {
    isInstallable: !isInstalled,
    isNativePromptReady: Boolean(deferredPrompt),
    isInstalled,
    isIos,
    platform,
    promptInstall,
  };
}
