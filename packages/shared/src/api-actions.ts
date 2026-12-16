/** What an API key may be allowed to do (api-and-screens §1). */
export const API_ACTIONS = [
  'invoice.issue',
  'invoice.read',
  'invoice.pdf',
  'invoice.cancel',
  'memo.issue',
  'product.read',
] as const;
export type ApiAction = (typeof API_ACTIONS)[number];
