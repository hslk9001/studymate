// 선 아이콘 (24 칸 격자, currentColor 선). 이모지 대신 탭·기기·상태 표시에 쓴다.
// 안드로이드 앱(ui/Icons.kt)도 같은 path 를 쓴다.
import type { DeviceStatus } from './types';

export const ICON_PATHS = {
  mark: 'M12 4.5A7.5 7.5 0 1 1 4.64 10.57 M8.9 12.2l2 2 4.2-4.3', // 앱 아이콘과 같은 진행 고리 + 체크
  home: 'M4 10.2 12 3.8l8 6.4V19.4a.8.8 0 0 1-.8.8H15v-5.6H9v5.6H4.8a.8.8 0 0 1-.8-.8z',
  calendar: 'M5 5.5h14a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1z M4 10h16 M8.5 3.5v4 M15.5 3.5v4',
  photo: 'M5 4.5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z M4 16l4.5-4.5 4 4 2.5-2.5 5 5 M15.5 9v.01',
  camera: 'M4.8 7.8h2.8l1.8-2.6h5.2l1.8 2.6h2.8a.8.8 0 0 1 .8.8v10a.8.8 0 0 1-.8.8H4.8a.8.8 0 0 1-.8-.8v-10a.8.8 0 0 1 .8-.8z M12 16.6a3.4 3.4 0 1 0 0-6.8 3.4 3.4 0 0 0 0 6.8z',
  help: 'M5 4.5h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-7.5L7 20v-3.5H5a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z M9.8 8.6a2.3 2.3 0 1 1 3.1 2.2c-.5.2-.9.7-.9 1.3v.3 M12 14.4v.01',
  chart: 'M4 20h16 M7 16.5v-5 M12 16.5V6.5 M17 16.5v-8',
  settings: 'M4 7h9 M17.5 7H20 M4 17h2.5 M11 17h9 M15.2 9.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z M8.8 19.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z',
  book: 'M6.5 3.5H19v17H6.5A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5z M9 3.5v17 M12 8h4.5 M12 11.5h4.5',
  lock: 'M6.5 10.5h11a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7.5a1 1 0 0 1 1-1z M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7',
  unlock: 'M6.5 10.5h11a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7.5a1 1 0 0 1 1-1z M8.5 10.5V7.8a3.5 3.5 0 0 1 6.8-1.2',
  tablet: 'M6.5 3.5h11a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z M10.8 17.5h2.4',
  phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z M11 18h2',
  pc: 'M4 4.5h16a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1z M8.5 20h7 M12 16v4',
  users: 'M9.5 11a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z M3.8 19.5a5.7 5.7 0 0 1 11.4 0 M15.5 4.8a3.2 3.2 0 0 1 0 6 M17.5 14a5.7 5.7 0 0 1 2.7 5.5',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  x: 'M6.5 6.5l11 11 M17.5 6.5l-11 11',
  plus: 'M12 5.5v13 M5.5 12h13',
  alert: 'M12 4 21 19.5H3z M12 10v4 M12 16.8v.01',
  sparkle: 'M12 3.8l1.8 4.9 4.9 1.8-4.9 1.8-1.8 4.9-1.8-4.9-4.9-1.8 4.9-1.8z M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
  clock: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17z M12 7.5V12l3 2',
  bell: 'M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5z M10 20.5h4',
  share: 'M12 15V4 M8 7.5 12 4l4 3.5 M5.5 12.5v6a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6',
  chevL: 'M14.5 5.5 8 12l6.5 6.5',
  chevR: 'M9.5 5.5 16 12l-6.5 6.5',
  chevD: 'M6 9.5l6 6 6-6',
  chevU: 'M6 14.5l6-6 6 6',
  logout: 'M10 4.5H5.5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1H10 M15 8l4 4-4 4 M19 12H9.5',
  copy: 'M9 8.5h9.5a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1z M5.5 15.5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h9.5a1 1 0 0 1 1 1v.5',
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function Icon({ name, size = 20, class: cls }: { name: IconName; size?: number; class?: string }) {
  return (
    <svg
      class={`icon${cls ? ` ${cls}` : ''}`}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      stroke-width={1.8}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

export const deviceIconName = (d: Pick<DeviceStatus, 'kind'>): IconName => (d.kind === 'windows' ? 'pc' : d.kind === 'web' ? 'phone' : 'tablet');

export function DeviceIcon({ d, size = 16 }: { d: Pick<DeviceStatus, 'kind'>; size?: number }) {
  return <Icon name={deviceIconName(d)} size={size} />;
}
