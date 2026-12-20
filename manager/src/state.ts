import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { Db } from './db';
import type { Command, DeviceStatus, Secrets, Settings } from './types';

export interface AppState {
  db: Db;
  settings: Settings;
  secrets: Secrets;
  command: Command;
  device: DeviceStatus | null;
  reloadSecrets: () => Promise<void>;
  toast: (msg: string, kind?: 'ok' | 'err') => void;
  go: (tab: Tab, opts?: { date?: string }) => void;
}

export type Tab = 'today' | 'schedule' | 'review' | 'settings';

export const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('no app state');
  return v;
}

export const ONLINE_MS = 3 * 60_000;

export function isOnline(d: DeviceStatus | null): boolean {
  return !!d && Date.now() - d.lastSeen < ONLINE_MS;
}
