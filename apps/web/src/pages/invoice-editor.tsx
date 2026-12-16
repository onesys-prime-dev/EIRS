import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  DISCOUNT_CATEGORIES,
  DISCOUNT_CATEGORY_NAMES,
  moneyPattern,
  pricePattern,
  TAX_TYPES,
  type DiscountCategory,
  type TaxType,
} from '@eirs/shared';
import {
  del,
  errorText,
  get,
  patch,
  post,
  type Customer,
  type Draft,
  type DraftOptions,
  type Page,
  type Product,
  type TaxPreview,
} from '../api';
import {
  Button,
  Card,
  ConfirmDialog,
  ErrorBox,
  Field,
  Notice,
  PageTitle,
  Select,
} from '../components/ui';
import { useCan } from '../session';

const ID_TYPES: Record<DiscountCategory, string> = {
  SC: 'OSCA ID',
  PWD: 'PWD ID',
  NAC: 'National athlete or coach ID',
  SP: 'Solo Parent ID',
  SC_BNPC: 'OSCA ID',
  PWD_BNPC: 'PWD ID',
};

const REASONS: Record<string, string> = {
  not_eligible: 'the item does not qualify',
  excluded_item: 'the item is left out of this discount',
  promo_better: 'the promo price is lower, so the promo applies',
  no_rule: 'no approved rule applies (Settings → Tax)',
};

const TAX_NAMES: Record<TaxType, string> = {
  VATABLE: 'VATable',
  EXEMPT: 'VAT-exempt',
  ZERO_RATED: 'Zero-rated',
};

interface Line {
  key: string;
  productId: string | null;
  description: string;
  unit: string;
  qty: string;
  unitPrice: string;
  priceIncludesVat: boolean;
  taxType: TaxType;
  lineDiscount: string;
}

/** Claims point at lines by key, so removing a line never moves a claim to another item. */
interface Claim {
  key: string;
  category: DiscountCategory;
  idType: string;
  idNumber: string;
  holderName: string;
  childName: string;
  diners: string;
  lineKeys: string[];
}

interface Header {
  branchId: string;
  customerId: string | null;
  customerName: string;
  buyerName: string;
  buyerAddress: string;
  buyerTin: string;
  notes: string;
  referencesInvoiceId: string | null;
  referencesSerialNo: string;
}

const emptyHeader: Header = {
  branchId: '',
  customerId: null,
  customerName: '',
  buyerName: '',
  buyerAddress: '',
  buyerTin: '',
  notes: '',
  referencesInvoiceId: null,
  referencesSerialNo: '',
};

const newKey = () => crypto.randomUUID();

const freeLine = (): Line => ({
  key: newKey(),
  productId: null,
  description: '',
  unit: 'pc',
  qty: '1',
  unitPrice: '',
  priceIncludesVat: true,
  taxType: 'VATABLE',
  lineDiscount: '',
});

const discountOf = (l: Line) =>
  l.lineDiscount && Number(l.lineDiscount) !== 0 ? l.lineDiscount : undefined;

const lineReady = (l: Line) =>
  pricePattern.test(l.qty) &&
  Number(l.qty) > 0 &&
  pricePattern.test(l.unitPrice) &&
  (l.lineDiscount === '' || moneyPattern.test(l.lineDiscount));

const claimLines = (c: Claim, lines: Line[]) =>
  lines.flatMap((l, i) => (c.lineKeys.includes(l.key) ? [i + 1] : []));

/** A saved draft as editable state. */
function fromDraft(d: Draft): { header: Header; lines: Line[]; claims: Claim[] } {
  const lines = d.lines.map((l) => ({
    ...l,
    key: newKey(),
    lineDiscount: l.lineDiscount === '0' ? '' : l.lineDiscount,
  }));
  return {
    header: {
      branchId: d.branchId,
      customerId: d.customerId,
      customerName: d.customerName ?? '',
      buyerName: d.buyerName ?? '',
      buyerAddress: d.buyerAddress ?? '',
      buyerTin: d.buyerTin ?? '',
      notes: d.notes ?? '',
      referencesInvoiceId: d.referencesInvoiceId,
      referencesSerialNo: d.referencesSerialNo ?? '',
    },
    lines,
    claims: d.claims.map((c) => ({
      key: newKey(),
      category: c.category,
      idType: c.idType,
      idNumber: c.idNumber,
      holderName: c.holderName,
      childName: c.childName ?? '',
      diners: c.diners ? String(c.diners) : '',
      lineKeys: c.lineNos.flatMap((n) => (lines[n - 1] ? [lines[n - 1]!.key] : [])),
    })),
  };
}

/** Waits for typing to pause before asking the server for totals. */
function useDebounced<T>(value: T, ms: number): T {
  const [late, setLate] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setLate(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return late;
}

function Picker<T extends { id: string }>({
  label,
  search,
  text,
  onPick,
}: {
  label: string;
  search: (term: string) => Promise<T[]>;
  text: (item: T) => string;
  onPick: (item: T) => void;
}) {
  const [term, setTerm] = useState('');
  const late = useDebounced(term.trim(), 300);
  const q = useQuery({
    queryKey: ['picker', label, late],
    queryFn: () => search(late),
    enabled: late.length > 1,
  });
  return (
    <div>
      <Field label={label} value={term} onChange={(e) => setTerm(e.target.value)} />
      <ErrorBox error={q.error} />
      {late.length > 1 && term && (
        <ul className="mt-1 max-h-48 overflow-auto rounded border border-slate-200 text-sm">
          {q.data?.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="w-full px-3 py-1 text-left hover:bg-blue-50"
                onClick={() => {
                  onPick(item);
                  setTerm('');
                }}
              >
                {text(item)}
              </button>
            </li>
          ))}
          {q.data?.length === 0 && <li className="px-3 py-1 text-slate-500">No matches.</li>}
        </ul>
      )}
    </div>
  );
}

const findProducts = (term: string) =>
  get<Page<Product>>(
    `/api/products?${new URLSearchParams({ q: term, status: 'active', limit: '20' }).toString()}`,
  ).then((p) => p.items);

const findCustomers = (term: string) =>
  post<{ items: Customer[] }>(
    '/api/customers/search',
    /^[\d\s-]+$/.test(term) ? { tin: term } : { name: term },
  ).then((r) => r.items.filter((c) => c.status === 'active'));

/** `/invoices/new` and `/drafts/:id`. The key starts a fresh editor when the address changes. */
export function InvoiceEditorPage() {
  const { id } = useParams();
  const [search] = useSearchParams();
  // "Add charges" on an invoice opens a new one that names it.
  const references = search.get('references');
  const addition = references ? { id: references, serialNo: search.get('serial') ?? '' } : null;
  return <Loader key={id ?? references ?? 'new'} id={id} addition={addition} />;
}

/** `/replacements/new`: a manual invoice entered and issued in one step. */
export function ReplacementEditorPage() {
  return <Editor replacement />;
}

type Addition = { id: string; serialNo: string } | null;

function Loader({ id, addition }: { id?: string; addition: Addition }) {
  const q = useQuery({
    queryKey: ['draft', id],
    queryFn: () => get<Draft>(`/api/drafts/${id}`),
    enabled: Boolean(id),
    // Holder details are not kept in the browser's cache after leaving.
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  if (id && !q.data) return <ErrorBox error={q.error} />;
  if (q.data && q.data.status !== 'draft') {
    return <Notice>This draft was already issued or discarded.</Notice>;
  }
  return <Editor id={id} draft={q.data} addition={addition} />;
}

function Editor({
  id,
  draft,
  addition,
  replacement = false,
}: {
  id?: string;
  draft?: Draft;
  addition?: Addition;
  replacement?: boolean;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const can = useCan();
  const [start] = useState(() =>
    draft
      ? fromDraft(draft)
      : {
          header: {
            ...emptyHeader,
            referencesInvoiceId: addition?.id ?? null,
            referencesSerialNo: addition?.serialNo ?? '',
          },
          lines: [],
          claims: [],
        },
  );
  const [manual, setManual] = useState({ no: '', date: '' });
  const [header, setHeader] = useState<Header>(start.header);
  const [lines, setLines] = useState<Line[]>(start.lines);
  const [claims, setClaims] = useState<Claim[]>(start.claims);
  const [error, setError] = useState<unknown>(null);
  // The first save moves from "new" to the draft's own address, which starts a new editor;
  // what to tell the user travels with the move.
  const moved = useLocation().state as { saved?: boolean; issueError?: string } | null;
  const carried = moved?.issueError;
  const [saved, setSaved] = useState(Boolean(moved?.saved));
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'issue' | 'discard' | null>(null);

  // A replacement has its own permission, so it has its own copies of these two endpoints.
  const base = replacement ? '/api/replacements' : null;
  const options = useQuery({
    queryKey: ['draft-options', base],
    queryFn: () => get<DraftOptions>(base ? `${base}/options` : '/api/drafts/options'),
  });
  const branches = options.data?.branches ?? [];
  const branchId = header.branchId || (branches.length === 1 ? branches[0]!.id : '');

  const setH = (part: Partial<Header>) => {
    setSaved(false);
    setHeader((h) => ({ ...h, ...part }));
  };
  const setLine = (key: string, part: Partial<Line>) => {
    setSaved(false);
    setLines((all) => all.map((l) => (l.key === key ? { ...l, ...part } : l)));
  };
  const setClaim = (key: string, part: Partial<Claim>) => {
    setSaved(false);
    setClaims((all) => all.map((c) => (c.key === key ? { ...c, ...part } : c)));
  };

  // ── live totals ──
  const previewBody =
    lines.length > 0 && lines.every(lineReady) && (!replacement || manual.date)
      ? {
          // The rates and rules of the day of the sale.
          date: replacement ? manual.date : undefined,
          lines: lines.map((l) =>
            l.productId
              ? {
                  productId: l.productId,
                  qty: l.qty,
                  unitPrice: l.unitPrice,
                  lineDiscount: discountOf(l),
                }
              : {
                  qty: l.qty,
                  unitPrice: l.unitPrice,
                  priceIncludesVat: l.priceIncludesVat,
                  taxType: l.taxType,
                  lineDiscount: discountOf(l),
                },
          ),
          claims: claims
            .filter((c) => claimLines(c, lines).length > 0)
            .map((c) => ({
              category: c.category,
              lineNos: claimLines(c, lines),
              diners: c.diners ? Number(c.diners) : undefined,
            })),
        }
      : null;
  const lateBody = useDebounced(previewBody ? JSON.stringify(previewBody) : '', 400);
  const preview = useQuery({
    queryKey: ['preview', lateBody],
    queryFn: () =>
      post<TaxPreview>(base ? `${base}/preview` : '/api/tax/preview', JSON.parse(lateBody)),
    enabled: lateBody !== '',
    gcTime: 0,
  });
  // Totals are shown only when they belong to what is on the screen now.
  const current =
    previewBody && lateBody === JSON.stringify(previewBody) ? preview.data : undefined;

  const body = () => ({
    branchId,
    customerId: header.customerId,
    buyerName: header.customerId ? null : header.buyerName || null,
    buyerAddress: header.customerId ? null : header.buyerAddress || null,
    buyerTin: header.customerId ? null : header.buyerTin || null,
    notes: header.notes || null,
    referencesInvoiceId: header.referencesInvoiceId,
    lines: lines.map((l) =>
      l.productId
        ? {
            productId: l.productId,
            qty: l.qty,
            unitPrice: l.unitPrice,
            lineDiscount: discountOf(l),
          }
        : {
            description: l.description,
            unit: l.unit,
            qty: l.qty,
            unitPrice: l.unitPrice,
            priceIncludesVat: l.priceIncludesVat,
            taxType: l.taxType,
            lineDiscount: discountOf(l),
          },
    ),
    claims: claims.map((c) => ({
      category: c.category,
      idType: c.idType,
      idNumber: c.idNumber,
      holderName: c.holderName,
      childName: c.childName || null,
      lineNos: claimLines(c, lines),
      diners: c.diners ? Number(c.diners) : null,
    })),
  });

  async function save(): Promise<string> {
    const d = id
      ? await patch<Draft>(`/api/drafts/${id}`, body())
      : await post<Draft>('/api/drafts', body());
    await qc.invalidateQueries({ queryKey: ['drafts'] });
    return d.id;
  }

  async function saveDraft() {
    setError(null);
    setBusy(true);
    try {
      const draftId = await save();
      setSaved(true);
      if (!id) void navigate(`/drafts/${draftId}`, { replace: true, state: { saved: true } });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function issueReplacement() {
    setError(null);
    setBusy(true);
    try {
      const { invoiceId } = await post<{ invoiceId: string }>('/api/replacements', {
        ...body(),
        manualInvoiceNo: manual.no,
        manualInvoiceDate: manual.date,
        expectedTotalDue: current?.totals.totalDue,
      });
      await qc.invalidateQueries({ queryKey: ['replacements'] });
      await qc.invalidateQueries({ queryKey: ['invoices'] });
      void navigate(`/invoices/${invoiceId}`, { replace: true });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function issue() {
    if (replacement) return issueReplacement();
    setError(null);
    setBusy(true);
    let draftId = id;
    try {
      draftId = await save();
      const { invoiceId } = await post<{ invoiceId: string }>(`/api/drafts/${draftId}/issue`, {
        expectedTotalDue: current?.totals.totalDue,
      });
      await qc.invalidateQueries({ queryKey: ['drafts'] });
      await qc.invalidateQueries({ queryKey: ['invoices'] });
      void navigate(`/invoices/${invoiceId}`, { replace: true });
    } catch (e) {
      // Keep working on the saved draft, so a second try does not make a copy.
      if (!id && draftId) {
        void navigate(`/drafts/${draftId}`, {
          replace: true,
          state: { issueError: errorText(e) },
        });
      } else setError(e);
    } finally {
      setBusy(false);
    }
  }

  const canSave = !busy && branchId !== '' && lines.length > 0;
  const manualReady = !replacement || (manual.no.trim() !== '' && manual.date !== '');

  return (
    <>
      <PageTitle>
        {replacement ? 'Replace a manual invoice' : id ? 'Draft invoice' : 'New invoice'}
      </PageTitle>
      {header.referencesInvoiceId && (
        <p className="mb-3 text-sm">
          Additional charges to invoice {header.referencesSerialNo}. The earlier invoice is not
          changed.
        </p>
      )}
      <ErrorBox error={options.error} />
      <div className="grid max-w-5xl gap-4">
        {replacement && (
          <Card className="grid gap-3 md:grid-cols-2">
            <Field
              label="Manual invoice number"
              value={manual.no}
              maxLength={50}
              onChange={(e) => setManual((m) => ({ ...m, no: e.target.value }))}
            />
            <Field
              label="Date on the manual invoice"
              type="date"
              value={manual.date}
              onChange={(e) => setManual((m) => ({ ...m, date: e.target.value }))}
            />
          </Card>
        )}
        <Card className="grid gap-3 md:grid-cols-2">
          <Select
            label="Branch"
            value={branchId}
            onChange={(e) => setH({ branchId: e.target.value })}
          >
            <option value="">Choose…</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.branchCode} {b.name}
              </option>
            ))}
          </Select>
          {header.customerId ? (
            <div className="text-sm">
              <p className="font-medium">Buyer</p>
              <p>{header.customerName}</p>
              <Button
                variant="secondary"
                onClick={() => setH({ customerId: null, customerName: '' })}
              >
                Change to walk-in
              </Button>
            </div>
          ) : (
            <Picker
              label="Saved customer (name or TIN)"
              search={findCustomers}
              text={(c) => `${c.name} ${c.tin ?? ''}`}
              onPick={(c) => setH({ customerId: c.id, customerName: c.name })}
            />
          )}
          {!header.customerId && (
            <>
              <Field
                label="Buyer name (optional)"
                value={header.buyerName}
                onChange={(e) => setH({ buyerName: e.target.value })}
              />
              <Field
                label="Buyer TIN (optional)"
                inputMode="numeric"
                autoComplete="off"
                value={header.buyerTin}
                onChange={(e) => setH({ buyerTin: e.target.value })}
              />
              <Field
                label="Buyer address (optional)"
                value={header.buyerAddress}
                onChange={(e) => setH({ buyerAddress: e.target.value })}
              />
            </>
          )}
          <Field
            label="Notes (printed)"
            value={header.notes}
            onChange={(e) => setH({ notes: e.target.value })}
          />
        </Card>

        <Card className="grid gap-3">
          <h2 className="font-semibold">Items</h2>
          {lines.map((l, i) => (
            <div key={l.key} className="grid gap-2 border-t border-slate-100 pt-2 md:grid-cols-6">
              <div className="md:col-span-2">
                <Field
                  label={`Line ${i + 1}`}
                  value={l.description}
                  disabled={l.productId !== null}
                  onChange={(e) => setLine(l.key, { description: e.target.value })}
                />
              </div>
              <Field
                label="Quantity"
                inputMode="decimal"
                value={l.qty}
                onChange={(e) => setLine(l.key, { qty: e.target.value })}
              />
              <Field
                label={`Unit price${l.priceIncludesVat ? '' : ' (before VAT)'}`}
                inputMode="decimal"
                value={l.unitPrice}
                onChange={(e) => setLine(l.key, { unitPrice: e.target.value })}
              />
              <Field
                label="Promo discount"
                inputMode="decimal"
                value={l.lineDiscount}
                onChange={(e) => setLine(l.key, { lineDiscount: e.target.value })}
              />
              <div className="text-sm">
                <p className="font-medium">Amount</p>
                <p className="py-2 font-mono">{current?.lines[i]?.total ?? '—'}</p>
              </div>
              {l.productId === null && (
                <>
                  <Field
                    label="Unit"
                    value={l.unit}
                    onChange={(e) => setLine(l.key, { unit: e.target.value })}
                  />
                  <Select
                    label="Tax type"
                    value={l.taxType}
                    onChange={(e) => setLine(l.key, { taxType: e.target.value as TaxType })}
                  >
                    {TAX_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {TAX_NAMES[t]}
                      </option>
                    ))}
                  </Select>
                  <label className="flex items-center gap-2 self-end pb-2 text-sm">
                    <input
                      type="checkbox"
                      checked={l.priceIncludesVat}
                      onChange={(e) => setLine(l.key, { priceIncludesVat: e.target.checked })}
                    />
                    Price includes VAT
                  </label>
                </>
              )}
              <div className="self-end pb-1">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSaved(false);
                    setLines((all) => all.filter((x) => x.key !== l.key));
                  }}
                >
                  Remove
                </Button>
              </div>
            </div>
          ))}
          <div className="grid items-end gap-3 md:grid-cols-2">
            <Picker
              label="Add a product (code or description)"
              search={findProducts}
              text={(p) => `${p.code} — ${p.description} (${p.unitPrice})`}
              onPick={(p) => {
                setSaved(false);
                setLines((all) => [
                  ...all,
                  {
                    key: newKey(),
                    productId: p.id,
                    description: p.description,
                    unit: p.unit,
                    qty: '1',
                    unitPrice: p.unitPrice,
                    priceIncludesVat: p.priceIncludesVat,
                    taxType: p.taxType,
                    lineDiscount: '',
                  },
                ]);
              }}
            />
            <div>
              <Button
                variant="secondary"
                onClick={() => {
                  setSaved(false);
                  setLines((all) => [...all, freeLine()]);
                }}
              >
                Add a typed item
              </Button>
              <p className="mt-1 text-xs text-slate-500">
                Typed items never qualify for a special discount.
              </p>
            </div>
          </div>
        </Card>

        <Card className="grid gap-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Special discounts</h2>
            <Button
              variant="secondary"
              onClick={() => {
                setSaved(false);
                setClaims((all) => [
                  ...all,
                  {
                    key: newKey(),
                    category: 'SC',
                    idType: ID_TYPES.SC,
                    idNumber: '',
                    holderName: '',
                    childName: '',
                    diners: '',
                    lineKeys: lines.filter((l) => l.productId).map((l) => l.key),
                  },
                ]);
              }}
            >
              Add discount claim
            </Button>
          </div>
          {claims.map((c, i) => (
            <div key={c.key} className="grid gap-2 border-t border-slate-100 pt-2 md:grid-cols-3">
              <Select
                label="Discount"
                value={c.category}
                onChange={(e) => {
                  const category = e.target.value as DiscountCategory;
                  setClaim(c.key, { category, idType: ID_TYPES[category] });
                }}
              >
                {DISCOUNT_CATEGORIES.map((k) => (
                  <option key={k} value={k}>
                    {DISCOUNT_CATEGORY_NAMES[k]}
                  </option>
                ))}
              </Select>
              <Field
                label="Holder's name"
                autoComplete="off"
                value={c.holderName}
                onChange={(e) => setClaim(c.key, { holderName: e.target.value })}
              />
              <Field
                label={`${c.idType} number`}
                autoComplete="off"
                value={c.idNumber}
                onChange={(e) => setClaim(c.key, { idNumber: e.target.value })}
              />
              {c.category === 'SP' && (
                <Field
                  label="Child's name"
                  autoComplete="off"
                  value={c.childName}
                  onChange={(e) => setClaim(c.key, { childName: e.target.value })}
                />
              )}
              <Field
                label="Diners sharing (group meals only)"
                inputMode="numeric"
                value={c.diners}
                onChange={(e) => setClaim(c.key, { diners: e.target.value.replace(/\D/g, '') })}
              />
              <fieldset className="text-sm md:col-span-3">
                <legend className="font-medium">Applies to</legend>
                {lines.map((l, n) => (
                  <label key={l.key} className="mr-4 inline-flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={c.lineKeys.includes(l.key)}
                      onChange={(e) =>
                        setClaim(c.key, {
                          lineKeys: e.target.checked
                            ? [...c.lineKeys, l.key]
                            : c.lineKeys.filter((k) => k !== l.key),
                        })
                      }
                    />
                    {n + 1}. {l.description || '(no description)'}
                  </label>
                ))}
              </fieldset>
              <div className="text-sm md:col-span-3">
                {current?.claims[i] && (
                  <>
                    <p>Discount: {current.claims[i].discount}</p>
                    {current.claims[i].notApplied.map((n) => (
                      <p key={n.lineNo} className="text-amber-800">
                        Line {n.lineNo}: {REASONS[n.reason] ?? n.reason}.
                      </p>
                    ))}
                  </>
                )}
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSaved(false);
                    setClaims((all) => all.filter((x) => x.key !== c.key));
                  }}
                >
                  Remove claim
                </Button>
              </div>
            </div>
          ))}
        </Card>

        <Card>
          <ErrorBox error={preview.error} />
          <dl className="ml-auto grid w-72 grid-cols-2 gap-1 text-sm">
            <dt>VATable sales</dt>
            <dd className="text-right font-mono">{current?.totals.vatableSales ?? '—'}</dd>
            <dt>VAT</dt>
            <dd className="text-right font-mono">{current?.totals.vatAmount ?? '—'}</dd>
            <dt>VAT-exempt sales</dt>
            <dd className="text-right font-mono">{current?.totals.vatExemptSales ?? '—'}</dd>
            <dt>Zero-rated sales</dt>
            <dd className="text-right font-mono">{current?.totals.zeroRatedSales ?? '—'}</dd>
            <dt>Special discount</dt>
            <dd className="text-right font-mono">{current?.totals.specialDiscount ?? '—'}</dd>
            <dt className="text-lg font-semibold">Total due (₱)</dt>
            <dd className="text-right font-mono text-lg font-semibold">
              {current?.totals.totalDue ?? '—'}
            </dd>
          </dl>
        </Card>

        {saved && <Notice>Draft saved.</Notice>}
        {carried && !error && (
          <p role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm">
            The draft is saved, but it was not issued. {carried}
          </p>
        )}
        <ErrorBox error={error} />
        <div className="flex gap-2">
          {(replacement || can('invoice.issue')) && (
            <Button
              disabled={!canSave || !current || !manualReady}
              onClick={() => setConfirm('issue')}
            >
              Issue invoice
            </Button>
          )}
          {!replacement && (
            <Button variant="secondary" disabled={!canSave} onClick={() => void saveDraft()}>
              Save draft
            </Button>
          )}
          {id && (
            <Button variant="secondary" disabled={busy} onClick={() => setConfirm('discard')}>
              Discard draft
            </Button>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirm === 'issue'}
        title="Issue this invoice?"
        message={`Total due ₱${current?.totals.totalDue ?? ''}. The next number is used, and an issued invoice cannot be changed.`}
        confirmLabel="Issue invoice"
        onClose={() => setConfirm(null)}
        onConfirm={issue}
      />
      <ConfirmDialog
        open={confirm === 'discard'}
        title="Discard this draft?"
        message="It will leave the list of drafts. No invoice number is used."
        confirmLabel="Discard"
        danger
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          await del(`/api/drafts/${id}`);
          await qc.invalidateQueries({ queryKey: ['drafts'] });
          void navigate('/invoices', { replace: true });
        }}
      />
    </>
  );
}
