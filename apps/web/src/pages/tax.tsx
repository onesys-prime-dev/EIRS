import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  DISCOUNT_CATEGORY_NAMES,
  ELIGIBLE_FLAGS,
  manilaDate,
  moneyPattern,
  SEED_DISCOUNT_RULES,
  type DiscountCategory,
} from '@eirs/shared';
import { get, post, type DiscountRuleRow, type TaxRates } from '../api';
import {
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  ErrorBox,
  Field,
  PageTitle,
  Select,
} from '../components/ui';
import { useCan } from '../session';

/** "0.120000" → "12%". Moves the decimal point as text, with no floating point. */
function percent(rate: string): string {
  const [whole = '0', frac = ''] = rate.split('.');
  const digits = `${whole}${frac.padEnd(6, '0')}`;
  const int = digits.slice(0, -4).replace(/^0+(?=\d)/, '');
  const rest = digits.slice(-4).replace(/0+$/, '');
  return `${int}${rest ? `.${rest}` : ''}%`;
}

/** "12.5" → "0.125000"; null when it is not a percentage from 0 to 100. */
function fromPercent(p: string): string | null {
  const [whole = '', frac = '', ...more] = p.trim().split('.');
  const ok = /^\d{1,3}$/.test(whole) && /^\d{0,4}$/.test(frac) && more.length === 0;
  if (!ok) return null;
  const digits = `${whole.padStart(3, '0')}${frac.padEnd(4, '0')}`;
  // Seven digits of ten-thousandths of a percent; 100% is 1000000.
  if (digits > '1000000') return null;
  return `${digits.slice(0, 1)}.${digits.slice(1)}`;
}

function RateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [value, setValue] = useState('');
  const [from, setFrom] = useState('');
  const [problem, setProblem] = useState<string>();
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog open={open} title="New VAT rate" onClose={onClose}>
      <form
        className="grid gap-3"
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          setError(null);
          const vatRate = fromPercent(value);
          setProblem(vatRate && from ? undefined : 'Enter the percentage and the start date.');
          if (!vatRate || !from) return;
          post('/api/tax/rates', { vatRate, effectiveFrom: from })
            .then(async () => {
              await qc.invalidateQueries({ queryKey: ['tax'] });
              onClose();
            })
            .catch(setError);
        }}
      >
        <p className="text-sm">
          Use this only when the law changes the rate. A rate cannot be edited or removed once
          added. Issued documents keep the rate of their day.
        </p>
        <Field
          label="VAT rate (%)"
          inputMode="decimal"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <Field
          label="Applies from"
          type="date"
          min={manilaDate()}
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          error={problem}
        />
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit">Add rate</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A company's own version of a rule. It keeps the category's VAT treatment and covered items. */
function RuleDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [category, setCategory] = useState<DiscountCategory>('SC');
  const [rate, setRate] = useState('');
  const [cap, setCap] = useState('');
  const [from, setFrom] = useState('');
  const [problem, setProblem] = useState<string>();
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog open={open} title="New discount rule" onClose={onClose}>
      <form
        className="grid gap-3"
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          setError(null);
          const base = SEED_DISCOUNT_RULES.find((r) => r.category === category)!;
          const fraction = fromPercent(rate);
          const capOk = cap === '' || (moneyPattern.test(cap) && !cap.startsWith('-'));
          const ok = Boolean(fraction && from && capOk);
          setProblem(ok ? undefined : 'Enter the percentage, the start date and a valid cap.');
          if (!ok) return;
          post('/api/tax/discount-rules', {
            category,
            rate: fraction,
            vatExempt: base.vatExempt,
            eligibleFlag: base.eligibleFlag,
            excludedFlags: base.excludedFlags,
            capAmount: cap || null,
            effectiveFrom: from,
          })
            .then(async () => {
              await qc.invalidateQueries({ queryKey: ['tax'] });
              onClose();
            })
            .catch(setError);
        }}
      >
        <p className="text-sm">
          The new rule keeps the VAT treatment and the covered items of the category. It applies
          after it is approved.
        </p>
        <Select
          label="Category"
          value={category}
          onChange={(e) => setCategory(e.target.value as DiscountCategory)}
        >
          {Object.entries(DISCOUNT_CATEGORY_NAMES).map(([k, name]) => (
            <option key={k} value={k}>
              {name}
            </option>
          ))}
        </Select>
        <Field
          label="Discount (%)"
          inputMode="decimal"
          value={rate}
          onChange={(e) => setRate(e.target.value)}
        />
        <Field
          label="Largest discount per sale (optional)"
          inputMode="decimal"
          value={cap}
          onChange={(e) => setCap(e.target.value)}
        />
        <Field
          label="Applies from"
          type="date"
          min={manilaDate()}
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          error={problem}
        />
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit">Add rule</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function TaxPage() {
  const can = useCan();
  const qc = useQueryClient();
  const manage = can('tax.manage');
  const rates = useQuery({
    queryKey: ['tax', 'rates'],
    queryFn: () => get<TaxRates>('/api/tax/rates'),
  });
  const rules = useQuery({
    queryKey: ['tax', 'rules'],
    queryFn: () => get<DiscountRuleRow[]>('/api/tax/discount-rules'),
  });
  const [adding, setAdding] = useState<'rate' | 'rule' | null>(null);
  const [approving, setApproving] = useState<DiscountRuleRow | null>(null);
  // A system default that the company has already approved is not offered again.
  const added = new Set(
    rules.data?.filter((r) => !r.system).map((r) => `${r.category}|${r.effectiveFrom}`),
  );
  const shown = rules.data?.filter(
    (r) => !r.system || !added.has(`${r.category}|${r.effectiveFrom}`),
  );
  const status = (r: DiscountRuleRow) =>
    r.inForce ? 'In use' : r.active ? 'Approved, not in use today' : 'Not approved';

  return (
    <>
      <PageTitle>Tax</PageTitle>
      <ErrorBox error={rates.error ?? rules.error} />
      <div className="grid gap-4">
        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">
              VAT rate today: {rates.data?.current ? percent(rates.data.current) : '—'}
            </h2>
            {manage && (
              <Button variant="secondary" onClick={() => setAdding('rate')}>
                New rate
              </Button>
            )}
          </div>
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1">Rate</th>
                <th>Applies from</th>
                <th>Set by</th>
              </tr>
            </thead>
            <tbody>
              {rates.data?.items.map((r) => (
                <tr key={r.id} className="border-t border-slate-100">
                  <td className="py-2">{percent(r.vatRate)}</td>
                  <td>{r.effectiveFrom}</td>
                  <td>{r.system ? 'System default' : 'Your company'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">Special discounts</h2>
            {manage && (
              <Button variant="secondary" onClick={() => setAdding('rule')}>
                New rule
              </Button>
            )}
          </div>
          <p className="mb-3 text-sm text-slate-600">
            A discount is given only after your company approves its rule. Have your accountant
            check the rate and start date first.
          </p>
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1">Category</th>
                <th>Discount</th>
                <th>VAT</th>
                <th>Cap per sale</th>
                <th>Covers</th>
                <th>From</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown?.map((r) => (
                <tr key={r.id} className="border-t border-slate-100 align-top">
                  <td className="py-2">{DISCOUNT_CATEGORY_NAMES[r.category]}</td>
                  <td>{percent(r.rate)}</td>
                  <td>{r.vatExempt ? 'Exempt' : 'Charged'}</td>
                  <td>{r.capAmount ?? '—'}</td>
                  <td className="max-w-xs">
                    {(ELIGIBLE_FLAGS as Record<string, string>)[r.eligibleFlag]}
                  </td>
                  <td>{r.effectiveFrom}</td>
                  <td>{status(r)}</td>
                  <td className="py-1 text-right">
                    {manage && !r.active && (
                      <Button variant="secondary" onClick={() => setApproving(r)}>
                        Approve
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      {/* The key remounts each dialog, so it opens empty every time. */}
      <RateDialog
        key={adding === 'rate' ? 'rate-open' : 'rate'}
        open={adding === 'rate'}
        onClose={() => setAdding(null)}
      />
      <RuleDialog
        key={adding === 'rule' ? 'rule-open' : 'rule'}
        open={adding === 'rule'}
        onClose={() => setAdding(null)}
      />
      <ConfirmDialog
        open={approving !== null}
        title="Approve this discount rule?"
        message={
          approving &&
          `${DISCOUNT_CATEGORY_NAMES[approving.category]}: ${percent(approving.rate)}, from ${approving.effectiveFrom}. Invoices will use it. Your name is recorded as the approver, and an approval cannot be withdrawn; a later rule replaces it.`
        }
        confirmLabel="Approve rule"
        onClose={() => setApproving(null)}
        onConfirm={async () => {
          await post(`/api/tax/discount-rules/${approving!.id}/approve`);
          await qc.invalidateQueries({ queryKey: ['tax'] });
        }}
      />
    </>
  );
}
