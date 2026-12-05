import { useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
}

export function PWAInstallButton({ compact = false, fullWidth = false }: PWAInstallButtonProps) {
  const { isInstallable, isNativePromptReady, isIos, promptInstall } = usePWAInstall();
  const [showIosGuide, setShowIosGuide] = useState(false);

  if (!isInstallable) return null;

  const handleClick = async () => {
    if (isNativePromptReady) {
      await promptInstall();
      return;
    }
    if (isIos) {
      setShowIosGuide(true);
    }
  };

  return (
    <div className={fullWidth ? 'relative w-full' : 'relative'}>
      <button
        type="button"
        onClick={() => void handleClick()}
        title="Install KlasVault for offline study access"
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-medium border border-blue-500/30 bg-blue-600/10 text-blue-600 dark:text-blue-400 hover:bg-blue-600/20 transition-colors cursor-pointer whitespace-nowrap ${
          compact ? 'px-2.5 py-1.5' : 'px-3 py-2'
        } ${fullWidth ? 'w-full' : ''}`}
      >
        {isIos ? <Smartphone className="w-3.5 h-3.5 shrink-0" /> : <Download className="w-3.5 h-3.5 shrink-0" />}
        <span>Install App</span>
      </button>

      {showIosGuide && (
        <div
          role="dialog"
          aria-label="Install KlasVault on iPhone or iPad"
          className="absolute right-0 top-full mt-2 w-72 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-2xl z-50 text-left"
        >
          <div className="flex items-start justify-between gap-2 mb-2">
            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Add KlasVault to Home Screen
            </span>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              aria-label="Close install instructions"
              className="p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-1.5 leading-relaxed">
            <li className="flex items-center gap-1.5">
              <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">1.</span>
              <span>Tap</span>
              <Share className="w-3.5 h-3.5 text-blue-500 inline shrink-0" />
              <span>Share in Safari</span>
            </li>
            <li className="flex items-center gap-1.5">
              <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">2.</span>
              <span>Tap &ldquo;Add to Home Screen&rdquo;</span>
            </li>
          </ol>
        </div>
      )}
    </div>
  );
}
