import { useEffect, useState } from 'react';
import { sanitizeId } from '../types/vault';

export type ConnectivityTier = 'online' | 'limited' | 'offline';

export interface DataSaverSettings {
  lowDataMode: boolean;
  wifiOnlyDownloads: boolean;
  autoSyncOnReconnect: boolean;
}

export interface NetworkConnectionSnapshot {
  tier: ConnectivityTier;
  isOnline: boolean;
  effectiveType?: string;
  connectionType?: string;
  saveDataBrowserFlag: boolean;
  rttMs?: number;
  downlinkMbps?: number;
  isCellularLikely: boolean;
}

export interface DeviceStorageEstimate {
  supported: boolean;
  usageBytes: number;
  quotaBytes: number;
  availableBytes: number;
}

interface NetworkInformationLike {
  effectiveType?: string;
  type?: string;
  saveData?: boolean;
  rtt?: number;
  downlink?: number;
  addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
}

const DEFAULT_DATA_SAVER: DataSaverSettings = {
  lowDataMode: false,
  wifiOnlyDownloads: false,
  autoSyncOnReconnect: true,
};

function getNavigatorConnection(): NetworkInformationLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const nav = navigator as unknown as {
    connection?: NetworkInformationLike;
    mozConnection?: NetworkInformationLike;
    webkitConnection?: NetworkInformationLike;
  };
  return nav.connection || nav.mozConnection || nav.webkitConnection;
}

export function evaluateNetworkSnapshot(
  onlineOverride?: boolean,
  connOverride?: Partial<NetworkInformationLike>
): NetworkConnectionSnapshot {
  const isOnline =
    typeof onlineOverride === 'boolean'
      ? onlineOverride
      : typeof navigator !== 'undefined'
        ? navigator.onLine !== false
        : true;

  const conn = connOverride || getNavigatorConnection();
  const effectiveType = typeof conn?.effectiveType === 'string' ? conn.effectiveType : undefined;
  const connectionType = typeof conn?.type === 'string' ? conn.type : undefined;
  const saveDataBrowserFlag = Boolean(conn?.saveData);
  const rttMs = typeof conn?.rtt === 'number' && Number.isFinite(conn.rtt) ? conn.rtt : undefined;
  const downlinkMbps =
    typeof conn?.downlink === 'number' && Number.isFinite(conn.downlink)
      ? conn.downlink
      : undefined;

  if (!isOnline) {
    return {
      tier: 'offline',
      isOnline: false,
      effectiveType,
      connectionType,
      saveDataBrowserFlag,
      rttMs,
      downlinkMbps,
      isCellularLikely: false,
    };
  }

  const isWeakEffective =
    effectiveType === 'slow-2g' || effectiveType === '2g' || effectiveType === '3g';
  const isHighLatency = typeof rttMs === 'number' && rttMs >= 900;
  const isSlowDownlink = typeof downlinkMbps === 'number' && downlinkMbps > 0 && downlinkMbps < 0.7;

  const tier: ConnectivityTier =
    saveDataBrowserFlag || isWeakEffective || isHighLatency || isSlowDownlink
      ? 'limited'
      : 'online';

  const isCellularLikely =
    connectionType === 'cellular' || effectiveType === '2g' || effectiveType === 'slow-2g' || effectiveType === '3g';

  return {
    tier,
    isOnline: true,
    effectiveType,
    connectionType,
    saveDataBrowserFlag,
    rttMs,
    downlinkMbps,
    isCellularLikely,
  };
}

function dataSaverStorageKey(userId: string): string {
  return `klasvault_${sanitizeId(userId || 'guest', 'guest')}_data_saver_v1`;
}

export function loadDataSaverSettings(userId: string): DataSaverSettings {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_DATA_SAVER };
  }
  try {
    const raw = window.localStorage.getItem(dataSaverStorageKey(userId));
    if (!raw) return { ...DEFAULT_DATA_SAVER };
    const parsed = JSON.parse(raw) as Partial<DataSaverSettings>;
    return {
      lowDataMode: Boolean(parsed.lowDataMode),
      wifiOnlyDownloads: Boolean(parsed.wifiOnlyDownloads),
      autoSyncOnReconnect:
        typeof parsed.autoSyncOnReconnect === 'boolean' ? parsed.autoSyncOnReconnect : true,
    };
  } catch {
    return { ...DEFAULT_DATA_SAVER };
  }
}

export function saveDataSaverSettings(userId: string, settings: DataSaverSettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(dataSaverStorageKey(userId), JSON.stringify(settings));
  } catch {
    // Ignore storage quota failure
  }
}

export async function getDeviceStorageEstimate(): Promise<DeviceStorageEstimate> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.storage ||
    typeof navigator.storage.estimate !== 'function'
  ) {
    return { supported: false, usageBytes: 0, quotaBytes: 0, availableBytes: 0 };
  }
  try {
    const est = await navigator.storage.estimate();
    const usageBytes = Math.max(0, Number(est.usage || 0));
    const quotaBytes = Math.max(0, Number(est.quota || 0));
    return {
      supported: true,
      usageBytes,
      quotaBytes,
      availableBytes: Math.max(0, quotaBytes - usageBytes),
    };
  } catch {
    return { supported: false, usageBytes: 0, quotaBytes: 0, availableBytes: 0 };
  }
}

export function useNetworkSnapshot(): NetworkConnectionSnapshot {
  const [snapshot, setSnapshot] = useState<NetworkConnectionSnapshot>(() =>
    evaluateNetworkSnapshot()
  );

  useEffect(() => {
    const update = () => setSnapshot(evaluateNetworkSnapshot());
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const conn = getNavigatorConnection();
    conn?.addEventListener?.('change', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      conn?.removeEventListener?.('change', update);
    };
  }, []);

  return snapshot;
}
