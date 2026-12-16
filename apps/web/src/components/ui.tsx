import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError, errorText, get, post } from '../api';
import { passkeysSupported, stepUpWithPasskey } from '../passkeys';

/** Dates and times are shown in Asia/Manila (api-and-screens §5). */
const manila = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila',
  dateStyle: 'medium',
  timeStyle: 'short',
});
export function formatDateTime(v: string | null | undefined): string {
  return v ? manila.format(new Date(v)) : '—';
}

export function Button({
  variant = 'primary',
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' }) {
  const look = {
    primary: 'bg-blue-700 text-white hover:bg-blue-800',
    secondary: 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-100',
    danger: 'bg-red-700 text-white hover:bg-red-800',
  }[variant];
  return (
    <button
      type="button"
      className={`rounded px-3 py-2 text-sm font-medium focus:outline-2 focus:outline-offset-2 focus:outline-blue-600 disabled:opacity-50 ${look} ${className}`}
      {...rest}
    />
  );
}

export function Field({
  label,
  error,
  hint,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string; hint?: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? `${id}-msg` : undefined}
        className="rounded border border-slate-300 px-3 py-2 text-sm aria-invalid:border-red-600"
        {...input}
      />
      {(error ?? hint) && (
        <p id={`${id}-msg`} className={`text-xs ${error ? 'text-red-700' : 'text-slate-500'}`}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

export function Select({
  label,
  error,
  children,
  ...select
}: SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  error?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <select id={id} className="rounded border border-slate-300 px-3 py-2 text-sm" {...select}>
        {children}
      </select>
      {error && <p className="text-xs text-red-700">{error}</p>}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p
      role="alert"
      className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800"
    >
      {errorText(error)}
    </p>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="rounded border border-green-300 bg-green-50 px-3 py-2 text-sm text-green-900"
    >
      {children}
    </p>
  );
}

export function PageTitle({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-4">
      <h1 className="text-xl font-semibold">{children}</h1>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <section className={`rounded border border-slate-200 bg-white p-4 ${className}`}>
      {children}
    </section>
  );
}

/** Native <dialog>: focus is trapped and Escape closes it, with no extra library. */
export function Dialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="dialog-title"
      className="m-auto w-full max-w-md rounded border border-slate-300 p-0 backdrop:bg-black/40"
    >
      {open && (
        <div className="flex flex-col gap-4 p-5">
          <h2 id="dialog-title" className="text-lg font-semibold">
            {title}
          </h2>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** Every destructive or legal action names what happens before it runs (api-and-screens §5). */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <div className="text-sm">{message}</div>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant={danger ? 'danger' : 'primary'}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            onConfirm()
              .then(onClose)
              .catch(setError)
              .finally(() => setBusy(false));
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}

/**
 * Runs an action; if the server asks for step-up (password + code within 10 minutes), asks for
 * them, confirms, and runs the action again (SEC-AU-3).
 */
export function useStepUp() {
  const [pending, setPending] = useState<{
    run: () => Promise<void>;
    resolve: () => void;
    reject: (e: unknown) => void;
  } | null>(null);

  async function withStepUp(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'AUTH_STEP_UP_REQUIRED') throw e;
      await new Promise<void>((resolve, reject) => setPending({ run, resolve, reject }));
    }
  }

  const dialog = (
    <StepUpDialog
      open={pending !== null}
      onDone={async () => {
        const p = pending!;
        try {
          await p.run();
          p.resolve();
        } catch (e) {
          p.reject(e);
        } finally {
          setPending(null);
        }
      }}
      onCancel={() => {
        pending?.reject(new ApiError(403, 'AUTH_STEP_UP_REQUIRED', 'Cancelled.'));
        setPending(null);
      }}
    />
  );
  return { withStepUp, stepUpDialog: dialog };
}

/**
 * For a page whose content itself needs step-up: says so, and confirms on request. Other errors
 * are shown as usual.
 */
export function StepUpGate({ error, retry }: { error: unknown; retry: () => Promise<unknown> }) {
  const { withStepUp, stepUpDialog } = useStepUp();
  const [failed, setFailed] = useState<unknown>(null);
  if (!(error instanceof ApiError) || error.code !== 'AUTH_STEP_UP_REQUIRED') {
    return <ErrorBox error={error} />;
  }
  return (
    <Card className="mb-3">
      <p className="mb-2 text-sm">Confirm your password and code to see and change this page.</p>
      <Button
        onClick={() => {
          setFailed(null);
          // The first try fails as before, which opens the dialog; after it, the page loads.
          let first = true;
          void withStepUp(async () => {
            if (first) {
              first = false;
              throw error;
            }
            await retry();
          }).catch(setFailed);
        }}
      >
        Confirm it is you
      </Button>
      <ErrorBox error={failed} />
      {stepUpDialog}
    </Card>
  );
}

/** A secret the server will never send again. */
export function ShownOnce({ value, onClose }: { value: string | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const done = () => {
    setCopied(false);
    onClose();
  };
  return (
    <Dialog open={value !== null} title="Copy it now" onClose={done}>
      <p className="text-sm">
        This is shown only once. Put it straight into the system that will use it.
      </p>
      <code className="rounded bg-slate-100 p-2 text-sm break-all">{value}</code>
      <div className="flex justify-end gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            void navigator.clipboard.writeText(value ?? '').then(() => setCopied(true));
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button onClick={done}>Done</Button>
      </div>
    </Dialog>
  );
}

function StepUpDialog({
  open,
  onDone,
  onCancel,
}: {
  open: boolean;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const passkeys = useQuery({
    queryKey: ['passkeys'],
    queryFn: () => get<unknown[]>('/api/me/passkeys'),
    enabled: open,
  });
  const offered = passkeysSupported() && (passkeys.data?.length ?? 0) > 0;
  const confirm = (check: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    check()
      .then(async () => {
        setPassword('');
        setCode('');
        await onDone();
      })
      .catch(setError)
      .finally(() => setBusy(false));
  };
  return (
    <Dialog open={open} title="Confirm it is you" onClose={onCancel}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          confirm(() => post('/api/auth/step-up', { password, code }));
        }}
      >
        <p className="text-sm">
          This action needs your password and a new code from your authenticator.
        </p>
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <Field
          label="Code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          required
        />
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          {offered && (
            <Button
              variant="secondary"
              disabled={busy || !password}
              onClick={() => confirm(() => stepUpWithPasskey(password))}
            >
              Use a passkey instead of the code
            </Button>
          )}
          <Button type="submit" disabled={busy}>
            Confirm
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
