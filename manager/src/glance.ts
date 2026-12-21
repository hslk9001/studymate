// 여러 사람 한눈에: 사람 고르기 메뉴에 오늘 인증 · 안 읽은 질문 · 켜져 있는지를 보여 준다
import { useEffect, useState } from 'preact/hooks';
import type { Hub } from './db';
import { isOnline } from './state';
import type { DeviceStatus, Person, Question, Schedule } from './types';
import { dateKey } from './util';

export interface Glance {
  online: boolean;
  locked: boolean;
  done: number;
  need: number;
  /** 답을 기다리는 질문 */
  open: number;
  /** 선생님 확인이 필요한 인증 (AI가 의심해서 넘긴 것) */
  escalated: number;
}

export function glanceOf(today: string, schedule: Schedule | null, devices: DeviceStatus[], questions: Question[]): Glance {
  const need = (schedule?.items ?? []).filter((it) => it.requirePhoto || it.kind === 'quiz');
  const dev = devices.find((d) => d.kind === 'android' && d.today?.date === today) ?? devices.find((d) => d.kind === 'web' && d.today?.date === today);
  const st = (id: string) => dev?.today.items[id]?.state ?? '';
  return {
    online: devices.some((d) => isOnline(d)),
    locked: devices.some((d) => isOnline(d) && d.locked),
    need: need.length,
    done: need.filter((it) => ['done', 'exempt'].includes(st(it.id))).length,
    open: questions.filter((q) => q.status === 'open' && q.answers.length === 0).length,
    escalated: need.filter((it) => st(it.id) === 'escalated').length,
  };
}

/** 지금 보고 있는 사람을 뺀 나머지 사람들 (사람이 2명 이상일 때만 듣는다) */
export function usePeopleGlance(hub: Hub, people: Person[], currentId: string): Map<string, Glance> {
  const [map, setMap] = useState<Map<string, Glance>>(new Map());
  const ids = people.map((p) => p.id).join(',');
  useEffect(() => {
    if (people.length < 2) {
      setMap(new Map());
      return;
    }
    const today = dateKey();
    const parts = new Map<string, { schedule: Schedule | null; devices: DeviceStatus[]; questions: Question[] }>();
    const unsubs: (() => void)[] = [];
    const update = (id: string) => {
      const p = parts.get(id)!;
      setMap((m) => new Map(m).set(id, glanceOf(today, p.schedule, p.devices, p.questions)));
    };
    for (const p of people) {
      const db = hub.person(p.id);
      parts.set(p.id, { schedule: null, devices: [], questions: [] });
      const set = (patch: Partial<{ schedule: Schedule | null; devices: DeviceStatus[]; questions: Question[] }>) => {
        parts.set(p.id, { ...parts.get(p.id)!, ...patch });
        update(p.id);
      };
      try {
        unsubs.push(db.watchSchedule(today, (schedule) => set({ schedule })));
        unsubs.push(db.watchDevices((devices) => set({ devices })));
        unsubs.push(db.watchQuestions((questions) => set({ questions }), 20));
      } catch {
        /* 한 사람이 안 돼도 나머지는 보여 준다 */
      }
    }
    return () => unsubs.forEach((u) => u());
  }, [hub, ids]);
  // 날짜가 바뀌면 다시 듣도록 currentId 는 키에 넣지 않는다 (지금 사람도 메뉴에 같이 보인다)
  void currentId;
  return map;
}

/** 지금 보고 있지 않은 사람들 중 봐야 할 것 (질문 + 선생님 확인) */
export function othersAttention(map: Map<string, Glance>, currentId: string): number {
  let n = 0;
  for (const [id, g] of map) if (id !== currentId) n += g.open + g.escalated;
  return n;
}
