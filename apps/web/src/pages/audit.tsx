import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { get, post, type AuditItem } from '../api';
import { Button, Card, ErrorBox, Field, Notice, PageTitle, formatDateTime } from '../components/ui';
import { useCan } from '../session';

interface Page {
  items: AuditItem[];
  nextCursor: string | null;
}
interface VerifyResult {
  ok: boolean;
  checked: number;
  lastSeq: string;
  brokenAt?: string;
  reason?: string;
}

const NO_FILTER = { from: '', to: '', actor: '', action: '', entity: '' };

/** Audit trail search and "Verify chain" (module 11; SEC-AL-2). Read-only. */
export function AuditPage() {
  const can = useCan();
  const [draft, setDraft] = useState(NO_FILTER);
  const [filter, setFilter] = useState(NO_FILTER);
  const set = (key: keyof typeof NO_FILTER) => (e: { target: { value: string } }) =>
    setDraft({ ...draft, [key]: e.target.value });
  const [open, setOpen] = useState<string | null>(null);
  const q = useInfiniteQuery({
    queryKey: ['audit', filter],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '50' });
      if (pageParam) p.set('cursor', pageParam);
      for (const [key, value] of Object.entries(filter)) {
        if (value.trim()) p.set(key, value.trim());
      }
      return get<Page>(`/api/audit?${p.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const verify = useMutation({ mutationFn: () => post<VerifyResult>('/api/audit/verify') });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageTitle
        actions={
          can('audit.verify') && (
            <Button variant="secondary" disabled={verify.isPending} onClick={() => verify.mutate()}>
              Verify chain
            </Button>
          )
        }
      >
        Audit trail
      </PageTitle>
      <div className="mb-4 flex flex-col gap-3">
        {verify.data &&
          (verify.data.ok ? (
            <Notice>
              The chain is intact: {verify.data.checked} entries checked, up to number{' '}
              {verify.data.lastSeq}.
            </Notice>
          ) : (
            <p
              role="alert"
              className="rounded border border-red-400 bg-red-50 px-3 py-2 text-sm font-medium text-red-900"
            >
              The chain is broken at entry {verify.data.brokenAt}: {verify.data.reason}. Report this
              to your administrator and the EIRS provider now.
            </p>
          ))}
        <ErrorBox error={verify.error ?? q.error} />
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setFilter(draft);
          }}
        >
          <Field label="From" type="date" value={draft.from} onChange={set('from')} />
          <Field label="To" type="date" value={draft.to} onChange={set('to')} />
          <Field
            label="User"
            placeholder="name or email"
            value={draft.actor}
            onChange={set('actor')}
          />
          <Field
            label="Action"
            placeholder="for example user.invite"
            value={draft.action}
            onChange={set('action')}
          />
          <Field
            label="Record"
            placeholder="for example invoice"
            value={draft.entity}
            onChange={set('entity')}
          />
          <Button type="submit" variant="secondary">
            Filter
          </Button>
        </form>
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1">#</th>
              <th>When</th>
              <th>Who</th>
              <th>Action</th>
              <th>Record</th>
              <th>IP address</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <Fragment key={i.seq}>
                <tr className="border-t border-slate-100">
                  <td className="py-2 font-mono">
                    <button
                      type="button"
                      className="text-blue-700 underline"
                      aria-expanded={open === i.seq}
                      aria-label={`Details of entry ${i.seq}`}
                      onClick={() => setOpen(open === i.seq ? null : i.seq)}
                    >
                      {i.seq}
                    </button>
                  </td>
                  <td>{formatDateTime(i.occurredAt)}</td>
                  <td>
                    {i.actorName}
                    {(i.actorType === 'staff' || i.supportGrantId) && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">
                        our support staff
                      </span>
                    )}
                  </td>
                  <td className="font-mono">{i.action}</td>
                  <td>{i.entityType ? `${i.entityType} ${i.entityId?.slice(0, 8) ?? ''}` : '—'}</td>
                  <td>{i.ip ?? '—'}</td>
                </tr>
                {open === i.seq && (
                  <tr>
                    <td colSpan={6} className="bg-slate-50 p-3">
                      <div className="grid gap-3 md:grid-cols-2">
                        <div>
                          <p className="text-xs font-semibold text-slate-500">Before</p>
                          <pre className="text-xs whitespace-pre-wrap">
                            {JSON.stringify(i.before, null, 2) ?? '—'}
                          </pre>
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-slate-500">After</p>
                          <pre className="text-xs whitespace-pre-wrap">
                            {JSON.stringify(i.after, null, 2) ?? '—'}
                          </pre>
                        </div>
                      </div>
                      <p className="mt-2 font-mono text-xs break-all text-slate-500">
                        Row hash {i.rowHash}
                      </p>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        {q.hasNextPage && (
          <Button
            variant="secondary"
            className="mt-3"
            disabled={q.isFetchingNextPage}
            onClick={() => void q.fetchNextPage()}
          >
            Show older
          </Button>
        )}
        {!q.isPending && items.length === 0 && (
          <p className="text-sm text-slate-500">No entries.</p>
        )}
      </Card>
    </>
  );
}
