import { zodResolver } from '@hookform/resolvers/zod';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { CUSTOMER_CATEGORIES, type CustomerCategory } from '@eirs/shared';
import { get, patch, post, type Customer, type Page } from '../api';
import { Button, Card, Dialog, ErrorBox, Field, PageTitle, Select } from '../components/ui';
import { useCan } from '../session';

const CATEGORY_NAMES: Record<CustomerCategory, string> = {
  individual: 'Individual',
  business: 'Business',
  government: 'Government',
};

const opt = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v ? v : null));

// The same rules as the API's schemas (apps/api customers.controller), so errors match.
const CustomerForm = z.object({
  name: z.string().trim().min(1, 'Enter the name').max(255),
  code: opt(50),
  category: z.enum(CUSTOMER_CATEGORIES),
  tin: opt(20).refine((v) => v === null || /^[\d\s-]{9,20}$/.test(v), 'Enter the TIN digits'),
  branchCode: opt(5).refine((v) => v === null || /^\d{5}$/.test(v), 'Branch code is 5 digits'),
  addressLine: opt(255),
  barangay: opt(100),
  city: opt(100),
  province: opt(100),
  zip: opt(4).refine((v) => v === null || /^\d{4}$/.test(v), 'ZIP code is 4 digits'),
  email: opt(254).refine((v) => v === null || /^\S+@\S+\.\S+$/.test(v), 'Enter a valid email'),
});
type CustomerIn = z.input<typeof CustomerForm>;

const blank: CustomerIn = {
  name: '',
  code: '',
  category: 'individual',
  tin: '',
  branchCode: '',
  addressLine: '',
  barangay: '',
  city: '',
  province: '',
  zip: '',
  email: '',
};

const fill = (c: Customer): CustomerIn => ({
  name: c.name,
  code: c.code ?? '',
  category: c.category,
  tin: c.tin ?? '',
  branchCode: c.branchCode ?? '',
  addressLine: c.addressLine ?? '',
  barangay: c.barangay ?? '',
  city: c.city ?? '',
  province: c.province ?? '',
  zip: c.zip ?? '',
  email: c.email ?? '',
});

/** `id` is a customer's ID to edit, 'new' to add, or null when closed. */
function CustomerDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const can = useCan();
  const [error, setError] = useState<unknown>(null);
  const isNew = id === 'new';
  // The full TIN is fetched only when the record is opened.
  const q = useQuery({
    queryKey: ['customer', id],
    queryFn: () => get<Customer>(`/api/customers/${id}`),
    enabled: id !== null && !isNew,
    gcTime: 0,
  });
  const f = useForm<CustomerIn, unknown, z.output<typeof CustomerForm>>({
    resolver: zodResolver(CustomerForm),
    values: !isNew && q.data ? fill(q.data) : blank,
  });
  const e = f.formState.errors;
  const readOnly = !can('customer.manage');
  const loading = !isNew && !q.data;

  function close() {
    setError(null);
    f.reset(blank);
    onClose();
  }

  async function done() {
    await qc.invalidateQueries({ queryKey: ['customers'] });
    close();
  }

  return (
    <Dialog open={id !== null} title={isNew ? 'Add a customer' : 'Customer'} onClose={close}>
      <ErrorBox error={q.error} />
      <form
        className="grid gap-3"
        noValidate
        onSubmit={f.handleSubmit(async (v) => {
          setError(null);
          try {
            if (isNew) await post('/api/customers', v);
            else await patch(`/api/customers/${id}`, v);
            await done();
          } catch (err) {
            setError(err);
          }
        })}
      >
        <fieldset disabled={readOnly || loading} className="grid gap-3">
          <Field label="Name" {...f.register('name')} error={e.name?.message} />
          <Select label="Type" {...f.register('category')}>
            {CUSTOMER_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_NAMES[c]}
              </option>
            ))}
          </Select>
          <Field
            label="TIN (optional)"
            inputMode="numeric"
            autoComplete="off"
            {...f.register('tin')}
            error={e.tin?.message}
          />
          <Field
            label="Branch code (optional)"
            inputMode="numeric"
            {...f.register('branchCode')}
            error={e.branchCode?.message}
            hint="00000 is the head office."
          />
          <Field label="Customer code (optional)" {...f.register('code')} />
          <Field label="Address" {...f.register('addressLine')} />
          <Field label="Barangay" {...f.register('barangay')} />
          <Field label="City or municipality" {...f.register('city')} />
          <Field label="Province" {...f.register('province')} />
          <Field
            label="ZIP code"
            inputMode="numeric"
            {...f.register('zip')}
            error={e.zip?.message}
          />
          <Field label="Email" type="email" {...f.register('email')} error={e.email?.message} />
        </fieldset>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          {!isNew && !readOnly && q.data && (
            <Button
              variant="secondary"
              onClick={() => {
                setError(null);
                patch(`/api/customers/${id}`, {
                  status: q.data.status === 'active' ? 'inactive' : 'active',
                })
                  .then(done)
                  .catch(setError);
              }}
            >
              {q.data.status === 'active' ? 'Make inactive' : 'Make active'}
            </Button>
          )}
          <Button variant="secondary" onClick={close}>
            {readOnly ? 'Close' : 'Cancel'}
          </Button>
          {!readOnly && (
            <Button type="submit" disabled={loading || f.formState.isSubmitting}>
              Save
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

export function CustomersPage() {
  const can = useCan();
  const [open, setOpen] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['customers', 'list'],
    queryFn: ({ pageParam }) =>
      get<Page<Customer>>(`/api/customers?limit=50${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor,
    enabled: term === '',
  });
  // Digits, spaces and dashes are a TIN; anything else is part of a name.
  const search = useQuery({
    queryKey: ['customers', 'search', term],
    queryFn: () =>
      post<{ items: Customer[] }>(
        '/api/customers/search',
        /^[\d\s-]+$/.test(term) ? { tin: term } : { name: term },
      ),
    enabled: term !== '',
  });
  const rows = term ? search.data?.items : list.data?.pages.flatMap((p) => p.items);

  return (
    <>
      <PageTitle
        actions={
          can('customer.manage') && <Button onClick={() => setOpen('new')}>Add customer</Button>
        }
      >
        Customers
      </PageTitle>
      <form
        className="mb-3 flex max-w-xl items-end gap-2"
        onSubmit={(ev) => {
          ev.preventDefault();
          setTerm(text.trim());
        }}
      >
        <div className="flex-1">
          <Field
            label="Search by name or TIN"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <Button type="submit">Search</Button>
        {term && (
          <Button
            variant="secondary"
            onClick={() => {
              setText('');
              setTerm('');
            }}
          >
            Clear
          </Button>
        )}
      </form>
      <ErrorBox error={list.error ?? search.error} />
      <Card>
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1">Name</th>
              <th>Code</th>
              <th>Type</th>
              <th>TIN</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows?.map((c) => (
              <tr key={c.id} className="border-t border-slate-100">
                <td className="py-2">{c.name}</td>
                <td className="font-mono">{c.code ?? '—'}</td>
                <td>{CATEGORY_NAMES[c.category]}</td>
                <td className="font-mono">{c.tin ?? '—'}</td>
                <td>{c.status === 'active' ? 'Active' : 'Inactive'}</td>
                <td className="text-right">
                  <Button variant="secondary" onClick={() => setOpen(c.id)}>
                    Open
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows?.length === 0 && <p className="py-2 text-sm text-slate-500">No customers found.</p>}
        {!term && list.hasNextPage && (
          <Button variant="secondary" onClick={() => void list.fetchNextPage()}>
            Show more
          </Button>
        )}
      </Card>
      <CustomerDialog id={open} onClose={() => setOpen(null)} />
    </>
  );
}
