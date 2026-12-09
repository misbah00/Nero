/** Human-readable cron summary for the UI. Mirrors the core helper. */
export function humanizeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length < 5) return cron;
  const [minute, hour, day, month, weekday] = parts;
  if (minute === undefined || hour === undefined) return cron;
  if (minute === '*' && hour === '*') return 'Every minute';
  if (/^\d+$/.test(minute) && hour === '*') return `Every hour at :${minute.padStart(2, '0')}`;
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour)) {
    const time = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
    if (day === '*' && month === '*' && weekday === '*') return `Every day at ${time}`;
    if (weekday !== '*') return `Weekly (day ${weekday}) at ${time}`;
    if (day !== '*' && month === '*') return `Monthly on day ${day} at ${time}`;
    if (day !== '*' && month !== '*') return `On ${month}/${day} at ${time}`;
  }
  if (minute.startsWith('*/')) return `Every ${minute.slice(2)} minutes`;
  return cron;
}
