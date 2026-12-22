import { useState } from 'react';
import { useNavigate } from 'react-router';
import { errorText, post } from '../api';
import { useMe, useSwitchContext } from '../session';
import { formatDateTime } from './ui';

/** Shown on every screen while our staff are inside a client's company under a support grant. */
export function SupportBanner() {
  const me = useMe();
  const navigate = useNavigate();
  const switchContext = useSwitchContext();
  const [error, setError] = useState<string | null>(null);
  const s = me.data?.support;
  if (!s) return null;

  async function leave() {
    setError(null);
    try {
      await post('/api/platform/support/leave');
      await switchContext();
      void navigate('/platform');
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <p
      role="note"
      className="flex flex-wrap items-center justify-center gap-3 bg-amber-500 px-4 py-1 text-center text-sm font-semibold text-black"
    >
      <span>
        SUPPORT ACCESS to {s.companyName} (ticket {s.ticketRef}) until {formatDateTime(s.endsAt)}.
        You can look, not change.
      </span>
      <button
        type="button"
        className="rounded bg-black px-2 py-0.5 text-white"
        onClick={() => void leave()}
      >
        Leave
      </button>
      {error && <span className="text-red-900">{error}</span>}
    </p>
  );
}
