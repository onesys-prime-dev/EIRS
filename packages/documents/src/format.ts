/** Text formatting for printed documents. Amounts stay strings; no floating point. */

/** "1234567.5" → "1,234,567.50". Keeps any further decimals. */
export function amount(v: string): string {
  const negative = v.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? v.slice(1) : v).split('.');
  const groups: string[] = [];
  for (let end = whole.length; end > 0; end -= 3) {
    groups.unshift(whole.slice(Math.max(0, end - 3), end));
  }
  return `${negative ? '-' : ''}${groups.join(',') || '0'}.${fraction.padEnd(2, '0')}`;
}

/** 9 digits and a branch code → "123-456-789-00000". */
export function tin(digits: string, branchCode: string): string {
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6, 9)}-${branchCode}`;
}

const manila = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila',
  year: 'numeric',
  month: 'long',
  day: '2-digit',
});
export const longDate = (d: Date): string => manila.format(d);

const clock = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila',
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
});
/** "3:05 PM", Manila time. Built from the parts: locale data may join them with other spaces. */
export function clockTime(d: Date): string {
  const parts = clock.formatToParts(d);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const hour = Number(part('hour'));
  return `${hour % 12 || 12}:${part('minute')} ${hour < 12 ? 'AM' : 'PM'}`;
}
