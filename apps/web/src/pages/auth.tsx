import { zodResolver } from '@hookform/resolvers/zod';
import QRCode from 'qrcode';
import { useEffect, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { z } from 'zod';
import { post } from '../api';
import { VersionLine } from '../components/Layout';
import { Button, Card, ErrorBox, Field, Notice } from '../components/ui';
import { passkeysSupported, signInWithPasskey } from '../passkeys';
import { useMe, useResetCache } from '../session';

const PASSWORD_HINT =
  'At least 12 characters. Long phrases are good; common passwords are refused.';
const Email = z.string().trim().email('Enter a valid email');
const NewPassword = z.string().min(12, 'At least 12 characters').max(128, 'At most 128 characters');

function AuthFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 p-4">
      <Card className="w-full max-w-sm">
        <h1 className="mb-4 text-xl font-semibold">{title}</h1>
        {children}
      </Card>
      <p className="text-xs text-slate-500">
        <VersionLine />
      </p>
    </div>
  );
}

/** Reads the token from the URL fragment: fragments are never sent to the server or its logs. */
function useHashToken(): string {
  const loc = useLocation();
  return loc.hash.startsWith('#') ? decodeURIComponent(loc.hash.slice(1)) : '';
}

// ───────── login ─────────

const LoginForm = z.object({ email: Email, password: z.string().min(1, 'Enter your password') });

export function LoginPage() {
  const navigate = useNavigate();
  const reset = useResetCache();
  const [error, setError] = useState<unknown>(null);
  const f = useForm<z.infer<typeof LoginForm>>({ resolver: zodResolver(LoginForm) });
  return (
    <AuthFrame title="Sign in to EIRS">
      <form
        className="flex flex-col gap-3"
        noValidate
        onSubmit={f.handleSubmit(async (v) => {
          setError(null);
          try {
            const r = await post<{ mfaEnrolRequired: boolean; passkey: boolean }>(
              '/api/auth/login',
              v,
            );
            reset();
            await navigate(r.mfaEnrolRequired ? '/welcome' : '/login/mfa', {
              state: { passkey: r.passkey },
            });
          } catch (e) {
            setError(e);
          }
        })}
      >
        <Field
          label="Email"
          type="email"
          autoComplete="username"
          {...f.register('email')}
          error={f.formState.errors.email?.message}
        />
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          {...f.register('password')}
          error={f.formState.errors.password?.message}
        />
        <ErrorBox error={error} />
        <Button type="submit" disabled={f.formState.isSubmitting}>
          Sign in
        </Button>
        <Link to="/password/forgot" className="text-sm text-blue-700 underline">
          Forgot password?
        </Link>
      </form>
    </AuthFrame>
  );
}

// ───────── two-step code ─────────

export function MfaPage() {
  const navigate = useNavigate();
  const reset = useResetCache();
  const [useRecovery, setUseRecovery] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const offered = (useLocation().state as { passkey?: boolean } | null)?.passkey === true;
  return (
    <AuthFrame title="Two-step verification">
      {offered && passkeysSupported() && (
        <Button
          variant="secondary"
          className="mb-3 w-full"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            signInWithPasskey()
              .then(() => {
                reset();
                return navigate('/');
              })
              .catch(setError)
              .finally(() => setBusy(false));
          }}
        >
          Use a passkey
        </Button>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          setBusy(true);
          setError(null);
          post(
            '/api/auth/mfa',
            useRecovery ? { recoveryCode: value.trim() } : { code: value.trim() },
          )
            .then(() => {
              reset();
              return navigate('/');
            })
            .catch((e: unknown) => {
              setError(e);
              setValue('');
            })
            .finally(() => setBusy(false));
        }}
      >
        {useRecovery ? (
          <Field
            label="Recovery code"
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            hint="Each recovery code works once."
            required
          />
        ) : (
          <Field
            label="Code from your authenticator app"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            required
            autoFocus
          />
        )}
        <ErrorBox error={error} />
        <Button type="submit" disabled={busy}>
          Continue
        </Button>
        <button
          type="button"
          className="text-left text-sm text-blue-700 underline"
          onClick={() => {
            setUseRecovery(!useRecovery);
            setValue('');
          }}
        >
          {useRecovery ? 'Use a code from the app' : 'Use a recovery code instead'}
        </button>
        <Link to="/login" className="text-sm text-blue-700 underline">
          Back to sign in
        </Link>
      </form>
    </AuthFrame>
  );
}

// ───────── first sign-in: set up the authenticator ─────────

export function WelcomePage() {
  const navigate = useNavigate();
  const reset = useResetCache();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    post<{ otpauthUri: string; secret: string }>('/api/auth/mfa/enrol')
      .then(async (r) => {
        const qr = await QRCode.toDataURL(r.otpauthUri, { margin: 1, width: 200 });
        if (live) setSetup({ secret: r.secret, qr });
      })
      .catch((e: unknown) => live && setError(e));
    return () => {
      live = false;
    };
  }, []);

  if (codes) {
    return (
      <AuthFrame title="Save your recovery codes">
        <div className="flex flex-col gap-3 text-sm">
          <p>
            Each code signs you in once if you lose your phone. Store them somewhere safe; they are
            shown only now.
          </p>
          <ul className="grid grid-cols-2 gap-1 rounded bg-slate-100 p-3 font-mono">
            {codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <Button
            onClick={() => {
              reset();
              void navigate('/');
            }}
          >
            I have saved them
          </Button>
        </div>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="Set up two-step verification">
      <div className="flex flex-col gap-3 text-sm">
        <p>
          Scan this with an authenticator app (for example Google Authenticator or Microsoft
          Authenticator), then enter the 6-digit code it shows.
        </p>
        {setup && (
          <>
            <img
              src={setup.qr}
              alt="QR code for your authenticator app"
              width={200}
              height={200}
              className="self-center"
            />
            <details>
              <summary className="cursor-pointer text-blue-700">
                Cannot scan? Enter this key
              </summary>
              <code className="break-all">{setup.secret}</code>
            </details>
          </>
        )}
        <form
          className="flex flex-col gap-3"
          onSubmit={(ev) => {
            ev.preventDefault();
            setBusy(true);
            setError(null);
            post<{ recoveryCodes: string[] }>('/api/auth/mfa/confirm', { code: code.trim() })
              .then((r) => setCodes(r.recoveryCodes))
              .catch(setError)
              .finally(() => setBusy(false));
          }}
        >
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
          <Button type="submit" disabled={busy || !setup}>
            Turn on two-step verification
          </Button>
        </form>
      </div>
    </AuthFrame>
  );
}

// ───────── forgot, reset, invite ─────────

export function ForgotPage() {
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const f = useForm<{ email: string }>({ resolver: zodResolver(z.object({ email: Email })) });
  return (
    <AuthFrame title="Forgot password">
      {done ? (
        <Notice>
          If the email belongs to an active account, a reset link is on its way. It works for 30
          minutes.
        </Notice>
      ) : (
        <form
          className="flex flex-col gap-3"
          noValidate
          onSubmit={f.handleSubmit(async (v) => {
            setError(null);
            try {
              await post('/api/auth/password/forgot', v);
              setDone(true);
            } catch (e) {
              setError(e);
            }
          })}
        >
          <Field
            label="Email"
            type="email"
            autoComplete="username"
            {...f.register('email')}
            error={f.formState.errors.email?.message}
          />
          <ErrorBox error={error} />
          <Button type="submit" disabled={f.formState.isSubmitting}>
            Send reset link
          </Button>
        </form>
      )}
      <Link to="/login" className="mt-3 block text-sm text-blue-700 underline">
        Back to sign in
      </Link>
    </AuthFrame>
  );
}

const SetPassword = z
  .object({ password: NewPassword, confirm: z.string() })
  .refine((v) => v.password === v.confirm, {
    message: 'The passwords do not match',
    path: ['confirm'],
  });

function SetPasswordForm({
  submitLabel,
  withName,
  onSubmit,
}: {
  submitLabel: string;
  withName?: boolean;
  onSubmit: (v: { password: string; name?: string }) => Promise<void>;
}) {
  const [error, setError] = useState<unknown>(null);
  const schema = withName
    ? SetPassword.and(z.object({ name: z.string().trim().max(255).optional() }))
    : SetPassword;
  const f = useForm<{ password: string; confirm: string; name?: string }>({
    resolver: zodResolver(schema),
  });
  return (
    <form
      className="flex flex-col gap-3"
      noValidate
      onSubmit={f.handleSubmit(async (v) => {
        setError(null);
        try {
          await onSubmit({ password: v.password, name: v.name || undefined });
        } catch (e) {
          setError(e);
        }
      })}
    >
      {withName && (
        <Field label="Your name (optional change)" autoComplete="name" {...f.register('name')} />
      )}
      <Field
        label="New password"
        type="password"
        autoComplete="new-password"
        hint={PASSWORD_HINT}
        {...f.register('password')}
        error={f.formState.errors.password?.message}
      />
      <Field
        label="Repeat the password"
        type="password"
        autoComplete="new-password"
        {...f.register('confirm')}
        error={f.formState.errors.confirm?.message}
      />
      <ErrorBox error={error} />
      <Button type="submit" disabled={f.formState.isSubmitting}>
        {submitLabel}
      </Button>
    </form>
  );
}

export function ResetPage() {
  const token = useHashToken();
  const [done, setDone] = useState(false);
  return (
    <AuthFrame title="Choose a new password">
      {done ? (
        <Notice>
          Your password was changed and your other sessions were ended.{' '}
          <Link to="/login" className="underline">
            Sign in
          </Link>
          .
        </Notice>
      ) : token ? (
        <SetPasswordForm
          submitLabel="Change password"
          onSubmit={async (v) => {
            await post('/api/auth/password/reset', { token, password: v.password });
            setDone(true);
          }}
        />
      ) : (
        <p className="text-sm">This link is not complete. Open the link from the email again.</p>
      )}
    </AuthFrame>
  );
}

export function InvitePage() {
  const token = useHashToken();
  const [done, setDone] = useState(false);
  return (
    <AuthFrame title="Welcome to EIRS">
      {done ? (
        <Notice>
          Your account is ready.{' '}
          <Link to="/login" className="underline">
            Sign in
          </Link>{' '}
          and set up two-step verification.
        </Notice>
      ) : token ? (
        <SetPasswordForm
          withName
          submitLabel="Create my account"
          onSubmit={async (v) => {
            await post('/api/auth/invite/accept', { token, ...v });
            setDone(true);
          }}
        />
      ) : (
        <p className="text-sm">
          This link is not complete. Open the link from the invitation again.
        </p>
      )}
    </AuthFrame>
  );
}

// ───────── choose company ─────────

export function ChooseCompanyPage() {
  const me = useMe();
  const navigate = useNavigate();
  const reset = useResetCache();
  const [error, setError] = useState<unknown>(null);
  if (me.data?.activeCompanyId) return <Navigate to="/" replace />;
  const list = me.data?.memberships ?? [];
  return (
    <AuthFrame title="Choose a company">
      {list.length === 0 ? (
        <p className="text-sm">
          Your account is not linked to any company yet. Ask your administrator.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.map((m) => (
            <li key={m.companyId}>
              <Button
                variant="secondary"
                className="w-full text-left"
                onClick={() => {
                  setError(null);
                  post('/api/me/company', { companyId: m.companyId })
                    .then(() => {
                      reset();
                      return navigate('/');
                    })
                    .catch(setError);
                }}
              >
                {m.companyName}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorBox error={error} />
    </AuthFrame>
  );
}
