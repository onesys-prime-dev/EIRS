import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { get, patch, post, type Branch, type Company, type Series } from '../api';
import {
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  ErrorBox,
  Field,
  Notice,
  PageTitle,
  Select,
  formatDateTime,
} from '../components/ui';
import { useCan } from '../session';

// The same rules as the API's schemas (apps/api company.controller), so errors match.
const opt = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : null));
const req = (max: number, what: string) => z.string().trim().min(1, `Enter the ${what}`).max(max);
const optDate = z
  .string()
  .optional()
  .transform((v) => (v ? v : null));

const CompanyForm = z.object({
  registeredName: req(255, 'registered name'),
  tradeName: opt(255),
  rdoCode: z.string().regex(/^\d{3,5}$/, 'RDO code is 3 to 5 digits'),
  addressLine: req(255, 'address'),
  barangay: opt(100),
  city: req(100, 'city or municipality'),
  province: req(100, 'province'),
  zip: z.string().regex(/^\d{4}$/, 'ZIP code is 4 digits'),
  vatRegistered: z.boolean(),
  businessStyle: opt(255),
  ptiNumber: opt(50),
  ptiDate: optDate,
  eisCertNumber: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || /^\d{8}$/.test(v), 'The EIS certificate number is 8 digits'),
  acknowledgementCertNo: opt(50),
  acknowledgementCertDate: optDate,
});
type CompanyIn = z.input<typeof CompanyForm>;

const day = (v: string | null) => (v ? v.slice(0, 10) : '');

export function CompanyPage() {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['company'], queryFn: () => get<Company>('/api/company') });
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const c = q.data;
  const f = useForm<CompanyIn, unknown, z.output<typeof CompanyForm>>({
    resolver: zodResolver(CompanyForm),
    values: c
      ? {
          registeredName: c.registeredName,
          tradeName: c.tradeName ?? '',
          rdoCode: c.rdoCode,
          addressLine: c.addressLine,
          barangay: c.barangay ?? '',
          city: c.city,
          province: c.province,
          zip: c.zip,
          vatRegistered: c.vatRegistered,
          businessStyle: c.businessStyle ?? '',
          ptiNumber: c.ptiNumber ?? '',
          ptiDate: day(c.ptiDate),
          eisCertNumber: c.eisCertNumber ?? '',
          acknowledgementCertNo: c.acknowledgementCertNo ?? '',
          acknowledgementCertDate: day(c.acknowledgementCertDate),
        }
      : undefined,
  });
  const readOnly = !can('company.manage');
  const e = f.formState.errors;

  return (
    <>
      <PageTitle>Company details</PageTitle>
      <ErrorBox error={q.error} />
      {c && (
        <form
          className="grid max-w-3xl gap-4"
          noValidate
          onSubmit={f.handleSubmit(async (v) => {
            setError(null);
            setSaved(false);
            try {
              await patch('/api/company', v);
              await qc.invalidateQueries({ queryKey: ['company'] });
              setSaved(true);
            } catch (err) {
              setError(err);
            }
          })}
        >
          <Card>
            <h2 className="mb-3 font-semibold">Registration</h2>
            <p className="mb-3 text-sm text-slate-600">
              TIN {c.tin}-{c.headOfficeBranchCode}. The TIN is set when the company is added and
              cannot be changed here.
            </p>
            <fieldset disabled={readOnly} className="grid gap-3 md:grid-cols-2">
              <Field
                label="Registered name"
                {...f.register('registeredName')}
                error={e.registeredName?.message}
              />
              <Field label="Trade name" {...f.register('tradeName')} error={e.tradeName?.message} />
              <Field
                label="RDO code"
                inputMode="numeric"
                {...f.register('rdoCode')}
                error={e.rdoCode?.message}
              />
              <Field
                label="Business style"
                {...f.register('businessStyle')}
                error={e.businessStyle?.message}
              />
              <Field
                label="Address (unit, building, street)"
                {...f.register('addressLine')}
                error={e.addressLine?.message}
              />
              <Field label="Barangay" {...f.register('barangay')} error={e.barangay?.message} />
              <Field label="City or municipality" {...f.register('city')} error={e.city?.message} />
              <Field label="Province" {...f.register('province')} error={e.province?.message} />
              <Field
                label="ZIP code"
                inputMode="numeric"
                {...f.register('zip')}
                error={e.zip?.message}
              />
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input type="checkbox" {...f.register('vatRegistered')} /> VAT-registered
              </label>
            </fieldset>
          </Card>
          <Card>
            <h2 className="mb-3 font-semibold">BIR permits</h2>
            <fieldset disabled={readOnly} className="grid gap-3 md:grid-cols-2">
              <Field
                label="Permit to Use (PTU/PTI) number"
                {...f.register('ptiNumber')}
                error={e.ptiNumber?.message}
              />
              <Field label="PTU/PTI date" type="date" {...f.register('ptiDate')} />
              <Field
                label="EIS certificate number"
                inputMode="numeric"
                {...f.register('eisCertNumber')}
                error={e.eisCertNumber?.message}
              />
              <Field
                label="Acknowledgement certificate number"
                {...f.register('acknowledgementCertNo')}
                error={e.acknowledgementCertNo?.message}
              />
              <Field
                label="Acknowledgement certificate date"
                type="date"
                {...f.register('acknowledgementCertDate')}
              />
              <p className="self-end pb-2 text-sm text-slate-600">
                BIR connection:{' '}
                {c.birEnvironment === 'fake' ? 'test server (not BIR)' : c.birEnvironment}
              </p>
            </fieldset>
          </Card>
          {saved && <Notice>Saved. The change is in the audit trail.</Notice>}
          <ErrorBox error={error} />
          {!readOnly && (
            <div>
              <Button type="submit" disabled={f.formState.isSubmitting || !f.formState.isDirty}>
                Save changes
              </Button>
            </div>
          )}
        </form>
      )}
    </>
  );
}

// ───────── branches ─────────

const BranchForm = z.object({
  branchCode: z
    .string()
    .regex(/^\d{5}$/, 'The branch code is 5 digits (from the BIR registration)'),
  name: req(255, 'name'),
  addressLine: req(255, 'address'),
  barangay: opt(100),
  city: req(100, 'city or municipality'),
  province: req(100, 'province'),
  zip: z.string().regex(/^\d{4}$/, 'ZIP code is 4 digits'),
});
type BranchIn = z.input<typeof BranchForm>;

function BranchDialog({ branch, onClose }: { branch: Branch | 'new' | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const isNew = branch === 'new';
  const b = branch && branch !== 'new' ? branch : null;
  const f = useForm<BranchIn, unknown, z.output<typeof BranchForm>>({
    resolver: zodResolver(BranchForm),
    values: b
      ? {
          branchCode: b.branchCode,
          name: b.name,
          addressLine: b.addressLine,
          barangay: b.barangay ?? '',
          city: b.city,
          province: b.province,
          zip: b.zip,
        }
      : {
          branchCode: '',
          name: '',
          addressLine: '',
          barangay: '',
          city: '',
          province: '',
          zip: '',
        },
  });
  const e = f.formState.errors;
  return (
    <Dialog open={branch !== null} title={isNew ? 'Add a branch' : 'Edit branch'} onClose={onClose}>
      <form
        className="grid gap-3"
        noValidate
        onSubmit={f.handleSubmit(async (v) => {
          setError(null);
          try {
            if (isNew) await post('/api/branches', v);
            else {
              const { branchCode: _code, ...rest } = v;
              await patch(`/api/branches/${b!.id}`, rest);
            }
            await qc.invalidateQueries({ queryKey: ['branches'] });
            onClose();
          } catch (err) {
            setError(err);
          }
        })}
      >
        <Field
          label="Branch code"
          inputMode="numeric"
          disabled={!isNew}
          {...f.register('branchCode')}
          error={e.branchCode?.message}
        />
        <Field label="Name" {...f.register('name')} error={e.name?.message} />
        <Field label="Address" {...f.register('addressLine')} error={e.addressLine?.message} />
        <Field label="Barangay" {...f.register('barangay')} />
        <Field label="City or municipality" {...f.register('city')} error={e.city?.message} />
        <Field label="Province" {...f.register('province')} error={e.province?.message} />
        <Field label="ZIP code" inputMode="numeric" {...f.register('zip')} error={e.zip?.message} />
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={f.formState.isSubmitting}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function useBranches() {
  return useQuery({ queryKey: ['branches'], queryFn: () => get<Branch[]>('/api/branches') });
}

export function BranchesPage() {
  const can = useCan();
  const qc = useQueryClient();
  const q = useBranches();
  const [editing, setEditing] = useState<Branch | 'new' | null>(null);
  const [toggle, setToggle] = useState<Branch | null>(null);
  const manage = can('company.manage');
  return (
    <>
      <PageTitle actions={manage && <Button onClick={() => setEditing('new')}>Add branch</Button>}>
        Branches
      </PageTitle>
      <ErrorBox error={q.error} />
      <Card>
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1">Code</th>
              <th>Name</th>
              <th>Address</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {q.data?.map((b) => (
              <tr key={b.id} className="border-t border-slate-100">
                <td className="py-2 font-mono">{b.branchCode}</td>
                <td>
                  {b.name}
                  {b.isHeadOffice && (
                    <span className="ml-2 rounded bg-slate-100 px-1 text-xs">Head office</span>
                  )}
                </td>
                <td>
                  {b.addressLine}, {b.city}
                </td>
                <td>{b.status === 'active' ? 'Active' : 'Inactive'}</td>
                <td className="flex justify-end gap-2 py-1">
                  {manage && (
                    <>
                      <Button variant="secondary" onClick={() => setEditing(b)}>
                        Edit
                      </Button>
                      {!b.isHeadOffice && (
                        <Button variant="secondary" onClick={() => setToggle(b)}>
                          {b.status === 'active' ? 'Make inactive' : 'Make active'}
                        </Button>
                      )}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <BranchDialog branch={editing} onClose={() => setEditing(null)} />
      <ConfirmDialog
        open={toggle !== null}
        title={
          toggle?.status === 'active' ? 'Make the branch inactive?' : 'Make the branch active?'
        }
        message={
          toggle?.status === 'active'
            ? `${toggle.name} will no longer be offered for new invoices. Its records stay.`
            : `${toggle?.name ?? ''} can be used again.`
        }
        confirmLabel="Yes, change it"
        onClose={() => setToggle(null)}
        onConfirm={async () => {
          await patch(`/api/branches/${toggle!.id}`, {
            status: toggle!.status === 'active' ? 'inactive' : 'active',
          });
          await qc.invalidateQueries({ queryKey: ['branches'] });
        }}
      />
    </>
  );
}

// ───────── number series ─────────

const SeriesForm = z
  .object({
    branchId: z.string().min(1, 'Choose a branch'),
    docType: z.enum(['INVOICE', 'CREDIT_MEMO']),
    prefix: z.string().regex(/^[A-Z0-9-]{0,10}$/, 'Up to 10 capital letters, digits or dashes'),
    padding: z.coerce.number<string>().int().min(4, 'At least 4').max(18, 'At most 18'),
    startNumber: z.coerce.number<string>().int().min(1, 'At least 1'),
    endNumber: z
      .string()
      .optional()
      .transform((v) => (v ? Number(v) : null))
      .refine((v) => v === null || (Number.isInteger(v) && v >= 1), 'A whole number'),
  })
  .refine((s) => s.endNumber === null || s.endNumber >= s.startNumber, {
    message: 'End must not be below start',
    path: ['endNumber'],
  });
type SeriesIn = z.input<typeof SeriesForm>;

const DOC_NAMES = { INVOICE: 'Invoice', CREDIT_MEMO: 'Credit memo' } as const;

function SeriesDialog({
  open,
  branches,
  onClose,
}: {
  open: boolean;
  branches: Branch[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const f = useForm<SeriesIn, unknown, z.output<typeof SeriesForm>>({
    resolver: zodResolver(SeriesForm),
    defaultValues: {
      branchId: '',
      docType: 'INVOICE',
      prefix: '',
      padding: '8',
      startNumber: '1',
      endNumber: '',
    },
  });
  const v = f.watch();
  const sample = `${v.prefix ?? ''}${String(v.startNumber || 1).padStart(Number(v.padding) || 8, '0')}`;
  const e = f.formState.errors;
  return (
    <Dialog open={open} title="Add a number series" onClose={onClose}>
      <form
        className="grid gap-3"
        noValidate
        onSubmit={f.handleSubmit(async (out) => {
          setError(null);
          try {
            await post('/api/series', out);
            await qc.invalidateQueries({ queryKey: ['series'] });
            f.reset();
            onClose();
          } catch (err) {
            setError(err);
          }
        })}
      >
        <Select label="Branch" {...f.register('branchId')} error={e.branchId?.message}>
          <option value="">Choose…</option>
          {branches
            .filter((b) => b.status === 'active')
            .map((b) => (
              <option key={b.id} value={b.id}>
                {b.branchCode} {b.name}
              </option>
            ))}
        </Select>
        <Select label="Document" {...f.register('docType')}>
          <option value="INVOICE">Invoice</option>
          <option value="CREDIT_MEMO">Credit memo</option>
        </Select>
        <Field label="Prefix" {...f.register('prefix')} error={e.prefix?.message} />
        <Field
          label="Digits"
          inputMode="numeric"
          {...f.register('padding')}
          error={e.padding?.message}
        />
        <Field
          label="First number"
          inputMode="numeric"
          {...f.register('startNumber')}
          error={e.startNumber?.message}
        />
        <Field
          label="Last number (optional)"
          inputMode="numeric"
          {...f.register('endNumber')}
          error={e.endNumber?.message}
          hint="Leave empty for no upper limit."
        />
        <p className="text-sm">
          First number will look like <span className="font-mono">{sample}</span>. Prefix, digits
          and first number cannot change after the first document.
        </p>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={f.formState.isSubmitting}>
            Add series
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function SeriesPage() {
  const can = useCan();
  const qc = useQueryClient();
  const branches = useBranches();
  const q = useQuery({ queryKey: ['series'], queryFn: () => get<Series[]>('/api/series') });
  const [adding, setAdding] = useState(false);
  const [closing, setClosing] = useState<Series | null>(null);
  const close = useMutation({
    mutationFn: (s: Series) => patch(`/api/series/${s.id}`, { status: 'closed' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['series'] }),
  });
  const manage = can('company.manage');
  const branchName = (id: string) => {
    const b = branches.data?.find((x) => x.id === id);
    return b ? `${b.branchCode} ${b.name}` : id.slice(0, 8);
  };
  return (
    <>
      <PageTitle actions={manage && <Button onClick={() => setAdding(true)}>Add series</Button>}>
        Number series
      </PageTitle>
      <ErrorBox error={q.error ?? branches.error} />
      <Card>
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1">Branch</th>
              <th>Document</th>
              <th>Format</th>
              <th>Next number</th>
              <th>Last number</th>
              <th>Status</th>
              <th>First used</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {q.data?.map((s) => (
              <tr key={s.id} className="border-t border-slate-100">
                <td className="py-2">{branchName(s.branchId)}</td>
                <td>{DOC_NAMES[s.docType]}</td>
                <td className="font-mono">
                  {s.prefix}
                  {'0'.repeat(s.padding)}
                </td>
                <td className="font-mono">{s.nextNumber}</td>
                <td className="font-mono">{s.endNumber ?? '—'}</td>
                <td>{s.status === 'active' ? 'Active' : 'Closed'}</td>
                <td>{formatDateTime(s.firstUsedAt)}</td>
                <td className="text-right">
                  {manage && s.status === 'active' && (
                    <Button variant="secondary" onClick={() => setClosing(s)}>
                      Close
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <SeriesDialog open={adding} branches={branches.data ?? []} onClose={() => setAdding(false)} />
      <ConfirmDialog
        open={closing !== null}
        title="Close this number series?"
        message="No more numbers will be issued from it. A closed series cannot be opened again; add a new series to continue issuing."
        confirmLabel="Close series"
        danger
        onClose={() => setClosing(null)}
        onConfirm={() => close.mutateAsync(closing!).then(() => undefined)}
      />
    </>
  );
}
