import { zodResolver } from '@hookform/resolvers/zod';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import {
  ELIGIBLE_FLAGS,
  EXCLUDED_FLAGS,
  pricePattern,
  PRODUCT_FLAGS,
  TAX_TYPES,
  type TaxType,
} from '@eirs/shared';
import { get, patch, post, type Page, type Product } from '../api';
import { Button, Card, Dialog, ErrorBox, Field, PageTitle, Select } from '../components/ui';
import { useCan } from '../session';

const TAX_NAMES: Record<TaxType, string> = {
  VATABLE: 'VATable',
  EXEMPT: 'VAT-exempt',
  ZERO_RATED: 'Zero-rated',
};

const ProductForm = z.object({
  code: z.string().trim().min(1, 'Enter a code').max(50),
  description: z.string().trim().min(1, 'Enter a description').max(500),
  unit: z.string().trim().min(1, 'Enter a unit').max(20),
  unitPrice: z
    .string()
    .trim()
    .regex(pricePattern, 'A price with up to 4 decimals')
    .refine((s) => !s.startsWith('-'), 'The price cannot be negative'),
  priceIncludesVat: z.boolean(),
  taxType: z.enum(TAX_TYPES),
  discountFlags: z.array(z.enum(PRODUCT_FLAGS)),
});
type ProductIn = z.input<typeof ProductForm>;

const blank: ProductIn = {
  code: '',
  description: '',
  unit: 'pc',
  unitPrice: '',
  priceIncludesVat: true,
  taxType: 'VATABLE',
  discountFlags: [],
};

function ProductDialog({
  product,
  onClose,
}: {
  product: Product | 'new' | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const can = useCan();
  const [error, setError] = useState<unknown>(null);
  const p = product && product !== 'new' ? product : null;
  const f = useForm<ProductIn, unknown, z.output<typeof ProductForm>>({
    resolver: zodResolver(ProductForm),
    values: p
      ? {
          code: p.code,
          description: p.description,
          unit: p.unit,
          unitPrice: p.unitPrice,
          priceIncludesVat: p.priceIncludesVat,
          taxType: p.taxType,
          discountFlags: p.discountFlags,
        }
      : blank,
  });
  const e = f.formState.errors;
  const readOnly = !can('product.manage');

  function close() {
    setError(null);
    f.reset(blank);
    onClose();
  }

  async function done() {
    await qc.invalidateQueries({ queryKey: ['products'] });
    close();
  }

  const flagBoxes = (flags: Record<string, string>) =>
    Object.entries(flags).map(([value, label]) => (
      <label key={value} className="flex items-start gap-2 text-sm">
        <input type="checkbox" value={value} {...f.register('discountFlags')} /> {label}
      </label>
    ));

  return (
    <Dialog
      open={product !== null}
      title={product === 'new' ? 'Add a product or service' : 'Product or service'}
      onClose={close}
    >
      <form
        className="grid gap-3"
        noValidate
        onSubmit={f.handleSubmit(async (v) => {
          setError(null);
          try {
            if (p) await patch(`/api/products/${p.id}`, v);
            else await post('/api/products', v);
            await done();
          } catch (err) {
            setError(err);
          }
        })}
      >
        <fieldset disabled={readOnly} className="grid gap-3">
          <Field label="Code" {...f.register('code')} error={e.code?.message} />
          <Field
            label="Description"
            {...f.register('description')}
            error={e.description?.message}
          />
          <Field label="Unit" {...f.register('unit')} error={e.unit?.message} />
          <Field
            label="Unit price"
            inputMode="decimal"
            {...f.register('unitPrice')}
            error={e.unitPrice?.message}
          />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" {...f.register('priceIncludesVat')} /> The price includes VAT
          </label>
          <Select label="Tax type" {...f.register('taxType')}>
            {TAX_TYPES.map((t) => (
              <option key={t} value={t}>
                {TAX_NAMES[t]}
              </option>
            ))}
          </Select>
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-sm font-medium">Qualifies for a discount as</legend>
            {flagBoxes(ELIGIBLE_FLAGS)}
          </fieldset>
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-sm font-medium">
              Left out of discounts because it is
            </legend>
            {flagBoxes(EXCLUDED_FLAGS)}
          </fieldset>
        </fieldset>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          {p && !readOnly && (
            <Button
              variant="secondary"
              onClick={() => {
                setError(null);
                patch(`/api/products/${p.id}`, {
                  status: p.status === 'active' ? 'inactive' : 'active',
                })
                  .then(done)
                  .catch(setError);
              }}
            >
              {p.status === 'active' ? 'Make inactive' : 'Make active'}
            </Button>
          )}
          <Button variant="secondary" onClick={close}>
            {readOnly ? 'Close' : 'Cancel'}
          </Button>
          {!readOnly && (
            <Button type="submit" disabled={f.formState.isSubmitting}>
              Save
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

export function ProductsPage() {
  const can = useCan();
  const [open, setOpen] = useState<Product | 'new' | null>(null);
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['products', term],
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ limit: '50' });
      if (term) q.set('q', term);
      if (pageParam) q.set('cursor', pageParam);
      return get<Page<Product>>(`/api/products?${q.toString()}`);
    },
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor,
  });
  const rows = list.data?.pages.flatMap((p) => p.items);

  return (
    <>
      <PageTitle
        actions={
          can('product.manage') && <Button onClick={() => setOpen('new')}>Add product</Button>
        }
      >
        Products and services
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
            label="Search by code or description"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <Button type="submit">Search</Button>
      </form>
      <ErrorBox error={list.error} />
      <Card>
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1">Code</th>
              <th>Description</th>
              <th>Unit</th>
              <th className="text-right">Price</th>
              <th className="pl-4">Tax type</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows?.map((p) => (
              <tr key={p.id} className="border-t border-slate-100">
                <td className="py-2 font-mono">{p.code}</td>
                <td>{p.description}</td>
                <td>{p.unit}</td>
                <td className="text-right font-mono">
                  {p.unitPrice}
                  {!p.priceIncludesVat && <span className="text-slate-500"> + VAT</span>}
                </td>
                <td className="pl-4">{TAX_NAMES[p.taxType]}</td>
                <td>{p.status === 'active' ? 'Active' : 'Inactive'}</td>
                <td className="text-right">
                  <Button variant="secondary" onClick={() => setOpen(p)}>
                    Open
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows?.length === 0 && <p className="py-2 text-sm text-slate-500">No products found.</p>}
        {list.hasNextPage && (
          <Button variant="secondary" onClick={() => void list.fetchNextPage()}>
            Show more
          </Button>
        )}
      </Card>
      <ProductDialog product={open} onClose={() => setOpen(null)} />
    </>
  );
}
