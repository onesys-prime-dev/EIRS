/** What a client can be told about (system-design §10.2). Payloads carry IDs and statuses only. */
export const WEBHOOK_EVENTS = [
  'invoice.cancelled',
  'invoice.transmitted',
  'invoice.transmission_failed',
  'memo.transmitted',
  'memo.transmission_failed',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
