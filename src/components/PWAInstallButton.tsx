import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Download, ExternalLink, MoreVertical, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
  label?: string;
}

export function PWAInstallButton({
  compact = false,
  fullWidth = false,
  label = 'Install App',
}: PWAInstallButtonProps) {
  const { isInstallable, isNativePromptReady, isInstalled, isIos, platform, promptInstall } =
    usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  useEffect(() => {
    if (!showGuideModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowGuideModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showGuideModal]);

  if (isInstalled) {
    if (compact) return null;
    return (
      <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 px-2 py-1">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>App Installed on Device</span>
      </div>
    );
  }

  if (!isInstallable) return null;

  const handleClick = async () => {
    if (isNativePromptReady) {
      const accepted = await promptInstall();
      if (accepted) return;
    }
    setShowGuideModal(true);
  };

  return (
    <div className={fullWidth ? 'relative w-full' : 'relative'}>
      <button
        type="button"
        onClick={() => void handleClick()}
        title="Install KlasVault on your phone for offline access & direct WhatsApp Share"
        className={`kv-pressable min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-full text-xs sm:text-sm font-medium border border-blue-200 dark:border-blue-500/35 bg-blue-50/80 dark:bg-[#2563EB]/15 text-[#2563EB] dark:text-blue-400 hover:bg-blue-100/80 dark:hover:bg-[#2563EB]/25 transition-colors cursor-pointer whitespace-nowrap ${
          compact ? 'px-4 text-xs' : 'px-4.5'
        } ${fullWidth ? 'w-full rounded-xl' : ''}`}
      >
        {isIos ? (
          <Smartphone className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <Download className="w-3.5 h-3.5 shrink-0" />
        )}
        <span>{label}</span>
      </button>

      {showGuideModal &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Install KlasVault on your device"
            onClick={() => setShowGuideModal(false)}
            className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          >
          <div
            onClick={(e) => e.stopPropagation()}
            className="kv-sheet-up sm:kv-scale-in w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-2xl p-5 sm:p-6 space-y-4 text-left"
          >
            <div className="sm:hidden w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto -mt-1 mb-2" />

            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Install KlasVault on Your Device
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Opens instantly offline and adds KlasVault to your Share menu.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                aria-label="Close install instructions"
                className="kv-pressable min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {platform === 'in_app_browser' ? (
              <ol className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 space-y-2.5 leading-relaxed">
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#2563EB] dark:text-blue-400">1.</span>
                  <span>
                    You are currently inside an in-app browser (like WhatsApp or Instagram). Tap the top-right{' '}
                    <MoreVertical className="w-3.5 h-3.5 inline text-slate-500" /> menu and choose{' '}
                    <span className="font-semibold">Open in Chrome / Safari</span>
                    <ExternalLink className="w-3 h-3 inline ml-1 text-slate-400" />.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#2563EB] dark:text-blue-400">2.</span>
                  <span>
                    Then tap <span className="font-semibold">Install App</span> or Chrome&apos;s{' '}
                    <span className="font-semibold">Add to Home screen</span> to unlock WhatsApp Share → KlasVault.
                  </span>
                </li>
              </ol>
            ) : platform === 'ios_safari' ? (
              <ol className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 space-y-2.5 leading-relaxed">
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#2563EB] dark:text-blue-400">1.</span>
                  <span>
                    Tap the <Share className="w-3.5 h-3.5 inline text-[#2563EB] mx-0.5" />{' '}
                    <span className="font-semibold">Share</span> icon at the bottom of Safari.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#2563EB] dark:text-blue-400">2.</span>
                  <span>
                    Scroll down and tap <span className="font-semibold">Add to Home Screen</span>, then tap{' '}
                    <span className="font-semibold">Add</span>.
                  </span>
                </li>
              </ol>
            ) : platform === 'android_chrome' ? (
              <ol className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 space-y-2.5 leading-relaxed">
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#2563EB] dark:text-blue-400">1.</span>
                  <span>
                    Tap the <MoreVertical className="w-3.5 h-3.5 inline text-slate-500" /> menu in the top-right corner of Chrome / Edge.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#2563EB] dark:text-blue-400">2.</span>
                  <span>
                    Tap <span className="font-semibold">Install app</span> (or{' '}
                    <span className="font-semibold">Add to Home screen</span> → <span className="font-semibold">Install</span>) so KlasVault appears in WhatsApp&apos;s Share menu.
                  </span>
                </li>
              </ol>
            ) : (
              <ol className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 space-y-2.5 leading-relaxed">
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#2563EB] dark:text-blue-400">1.</span>
                  <span>
                    In Chrome or Edge desktop, click the <Download className="w-3.5 h-3.5 inline text-[#2563EB]" />{' '}
                    <span className="font-semibold">Install</span> icon on the right side of the address bar.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#2563EB] dark:text-blue-400">2.</span>
                  <span>
                    Or open Chrome&apos;s <MoreVertical className="w-3.5 h-3.5 inline text-slate-500" /> menu →{' '}
                    <span className="font-semibold">Cast, save, and share</span> →{' '}
                    <span className="font-semibold">Install KlasVault</span>.
                  </span>
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuideModal(false)}
              className="kv-pressable w-full min-h-[44px] rounded-xl text-sm font-semibold bg-[#2563EB] text-white hover:bg-blue-700 cursor-pointer"
            >
              Got It
            </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
