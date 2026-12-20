import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { Db } from './db';
import type { Command, DeviceStatus, Secrets, Settings } from './types';

export interface AppState {
  db: Db;
  settings: Settings;
  secrets: Secrets;
  command: Command;
  devices: DeviceStatus[];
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

export function isOnline(d: DeviceStatus | null | undefined): boolean {
  return !!d && Date.now() - d.lastSeen < ONLINE_MS;
}

export function deviceIcon(d: DeviceStatus): string {
  return d.kind === 'windows' ? '💻' : '📱';
}

export function deviceLabel(d: DeviceStatus): string {
  return d.name || (d.kind === 'windows' ? 'PC' : '태블릿');
}
