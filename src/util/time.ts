/** Parses "+2", "-5:30", "UTC+1" into minutes east of UTC. */
export function parseOffset(raw: string | null): number | null {
  if (!raw) return 0;
  const m = raw.trim().replace(/^(utc|gmt)/i, '').match(/^([+-]?)(\d{1,2})(?::?(\d{2}))?$/);
  if (!m) return null;
  const mins = Number(m[2]) * 60 + Number(m[3] ?? 0);
  if (mins > 14 * 60) return null;
  return m[1] === '-' ? -mins : mins;
}

/**
 * Parses a start time: "now", "in 2h", "90m", "1h30m", "18:30" (next time it's
 * 18:30), "2026-12-01 18:30", a Discord timestamp or Unix seconds. Clock times
 * are read in the given UTC offset (minutes). Returns ms, or null.
 */
export function parseStart(raw: string, offsetMin: number, now = Date.now()): number | null {
  const s = raw.trim().toLowerCase();
  if (s === 'now') return now;
  const discord = s.match(/^<t:(\d{9,11})(?::\w)?>$/) ?? s.match(/^(\d{10})$/);
  if (discord) return Number(discord[1]) * 1000;
  const rel = s.replace(/^in\s+/, '');
  if (/^(\d+\s*(d|days?|h|hrs?|hours?|m|mins?|minutes?)\s*)+$/.test(rel)) {
    let ms = 0;
    for (const [, n, unit] of rel.matchAll(/(\d+)\s*(d|days?|h|hrs?|hours?|m|mins?|minutes?)/g)) {
      ms += Number(n) * (unit!.startsWith('d') ? 86_400_000 : unit!.startsWith('h') ? 3_600_000 : 60_000);
    }
    return now + ms;
  }
  const shift = offsetMin * 60_000;
  const clock = s.match(/^(\d{1,2})[:.](\d{2})$/);
  if (clock) {
    const [h, m] = [Number(clock[1]), Number(clock[2])];
    if (h > 23 || m > 59) return null;
    const local = new Date(now + shift);
    let t = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), h, m) - shift;
    if (t < now - 60_000) t += 86_400_000;
    return t;
  }
  const full = s.match(/^(\d{4})-(\d{2})-(\d{2})[ t](\d{1,2})[:.](\d{2})$/);
  if (full) {
    const [y, mo, d, h, m] = full.slice(1).map(Number) as [number, number, number, number, number];
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || m > 59) return null;
    return Date.UTC(y, mo - 1, d, h, m) - shift;
  }
  return null;
}
