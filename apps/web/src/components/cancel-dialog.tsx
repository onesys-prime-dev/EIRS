import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { post } from '../api';
import { Button, Dialog, ErrorBox, Field } from './ui';

/** Cancelling an invoice or a memo: a reason is required, and the dialog says what happens. */
export function CancelDialog({
  what,
  url,
  refresh,
  open,
  onClose,
}: {
  what: 'invoice' | 'credit memo';
  url: string;
  /** Query keys to reload afterwards. */
  refresh: unknown[][];
  open: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setReason('');
    setError(null);
    onClose();
  };
  return (
    <Dialog open={open} title={`Cancel this ${what}?`} onClose={close}>
      <form
        className="grid gap-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          setBusy(true);
          setError(null);
          post(url, { reason })
            .then(async () => {
              await Promise.all(refresh.map((queryKey) => qc.invalidateQueries({ queryKey })));
              close();
            })
            .catch(setError)
            .finally(() => setBusy(false));
        }}
      >
        <p className="text-sm">
          The number stays used and the {what} stays on record, marked cancelled. This cannot be
          undone.
        </p>
        <Field label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} />
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={close}>
            Keep the {what}
          </Button>
          <Button type="submit" variant="danger" disabled={busy}>
            Cancel the {what}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
