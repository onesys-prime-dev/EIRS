/** Business dates are Philippine dates (UTC+8 all year; system-design §3.4). */
export function manilaDate(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}
