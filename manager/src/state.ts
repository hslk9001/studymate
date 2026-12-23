import { createContext } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';
import type { Db, Hub } from './db';
import type { Command, DeviceStatus, GlobalSettings, Person, Question, Secrets, Settings } from './types';
import { dateKey } from './util';

export interface AppState {
  /** 선생님 공간 (사람 목록, 공통 설정) */
  hub: Hub;
  people: Person[];
  global: GlobalSettings;
  hubSecrets: Secrets;
  /** 지금 보고 있는 사람 */
  person: Person;
  db: Db;
  settings: Settings;
  secrets: Secrets;
  command: Command;
  devices: DeviceStatus[];
  questions: Question[];
  reloadSecrets: () => Promise<void>;
  toast: (msg: string, kind?: 'ok' | 'err') => void;
  go: (tab: Tab, opts?: { date?: string; section?: string }) => void;
  selectPerson: (id: string, open?: { tab: Tab; section?: string }) => void;
  disconnect: () => void;
}

export type Tab = 'today' | 'schedule' | 'review' | 'qna' | 'report' | 'settings' | 'people';

export const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('no app state');
  return v;
}

/** 오늘 날짜. 앱을 켜 둔 채 자정이 지나면 바뀐다 */
export function useToday(): string {
  const [day, setDay] = useState(dateKey());
  useEffect(() => {
    const t = setInterval(() => setDay(dateKey()), 30_000);
    return () => clearInterval(t);
  }, []);
  return day;
}

export const ONLINE_MS = 3 * 60_000;

export function isOnline(d: DeviceStatus | null | undefined): boolean {
  // 학생 웹(아이폰·아이패드)은 화면을 열 때만 소식을 보내서 더 길게 본다
  const ms = d?.kind === 'web' ? 15 * 60_000 : ONLINE_MS;
  return !!d && Date.now() - d.lastSeen < ms;
}

export function deviceLabel(d: DeviceStatus): string {
  return d.name || (d.kind === 'windows' ? 'PC' : d.kind === 'web' ? '아이폰·아이패드' : '태블릿');
}

/** 감시·잠금을 할 수 있는 기기인가 (학생 웹은 못 한다) */
export const canMonitor = (d: Pick<DeviceStatus, 'kind'>) => d.kind !== 'web';
