import { Killzone } from '../types/trade.js';

interface Session {
  name: Killzone;
  startHour: number;
  startMin: number;
  endHour: number;
  endMin: number;
  crossesMidnight: boolean;
}

const SESSIONS: Session[] = [
  { name: 'asian',   startHour: 23, startMin: 0,  endHour: 7,  endMin: 0,  crossesMidnight: true  },
  { name: 'london',  startHour: 7,  startMin: 0,  endHour: 10, endMin: 0,  crossesMidnight: false },
  { name: 'ny_open', startHour: 14, startMin: 30, endHour: 17, endMin: 0,  crossesMidnight: false },
  { name: 'ny_pm',   startHour: 18, startMin: 30, endHour: 21, endMin: 0,  crossesMidnight: false },
];

export function getCurrentKillzone(date: Date): Killzone {
  const h = date.getUTCHours();
  const m = date.getUTCMinutes();
  const mins = h * 60 + m;

  for (const session of SESSIONS) {
    const start = session.startHour * 60 + session.startMin;
    const end = session.endHour * 60 + session.endMin;

    if (session.crossesMidnight) {
      if (mins >= start || mins < end) return session.name;
    } else {
      if (mins >= start && mins < end) return session.name;
    }
  }
  return 'off_session';
}

export function isInKillzone(date: Date): boolean {
  return getCurrentKillzone(date) !== 'off_session';
}
