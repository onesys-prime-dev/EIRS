/** What the screens say about an e-document (system-design §8.3). */
export function transmissionLabel(status: string): string {
  switch (status) {
    case 'pending':
    case 'sending':
      return 'Issued, waiting for BIR';
    case 'received':
      return 'Sent to BIR, awaiting registration';
    case 'registered':
      return 'Transmitted';
    case 'retrying':
      return 'Transmission failed (retrying)';
    case 'failed_needs_action':
      return 'Transmission failed (needs action)';
    case 'cancelled':
      return 'Cancelled: not to be sent';
    default:
      return status;
  }
}

/** The least advanced of an invoice's e-documents is the one shown for the invoice. */
const ORDER = [
  'failed_needs_action',
  'retrying',
  'pending',
  'sending',
  'received',
  'registered',
  'cancelled',
];
export function leastAdvanced(statuses: string[]): string | null {
  let worst: string | null = null;
  for (const s of statuses) {
    if (worst === null || ORDER.indexOf(s) < ORDER.indexOf(worst)) worst = s;
  }
  return worst;
}
