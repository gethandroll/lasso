/** A time an ask can be set aside until: the word on the button and the ISO time it stands for. */
export type LaterTime = { label: string; until: string };

/** The next moment after `now` that the local clock reads `hour`:00. */
const nextAt = (now: Date, hour: number) => {
  const at = new Date(now);
  at.setHours(hour, 0, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return at;
};

/** The four times offered when an ask is set aside, soonest first, in the phone's time zone. */
export function laterTimes(now: Date): LaterTime[] {
  const hour = new Date(now.getTime() + 60 * 60_000);
  const week = new Date(now);
  week.setDate(week.getDate() + 7);
  week.setHours(8, 0, 0, 0);
  return [
    { label: '1 hour', until: hour.toISOString() },
    { label: 'This evening', until: nextAt(now, 18).toISOString() },
    { label: 'In the morning', until: nextAt(now, 8).toISOString() },
    { label: 'In a week', until: week.toISOString() },
  ];
}
