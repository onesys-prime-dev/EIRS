import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router';
import { useCan, useMe } from '../session';

/** Small line icons (24x24, drawn here so no icon package is needed). */
const ICONS = {
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  invoice: 'M7 3h8l4 4v14H7zM15 3v4h4M10 12h6M10 16h6',
  memo: 'M7 3h8l4 4v14H7zM15 3v4h4M10 14h6',
  replace: 'M4 8h13l-3-3M20 16H7l3 3',
  sales: 'M6 7h12l1 13H5zM9 7a3 3 0 016 0',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  customers: 'M12 12a4 4 0 100-8 4 4 0 000 8M4 21a8 8 0 0116 0',
  products: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  reports: 'M4 20V10M10 20V4M16 20v-8M22 20H2',
  send: 'M22 2L11 13M22 2l-7 20-4-9-9-4z',
  approvals: 'M12 21a9 9 0 100-18 9 9 0 000 18M8 12l3 3 5-6',
  audit: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  company: 'M4 21V5l8-2v18M12 9h8v12M7 8h2M7 12h2M7 16h2M15 13h2M15 17h2',
  branches: 'M12 21s-7-6-7-11a7 7 0 0114 0c0 5-7 11-7 11zM12 12a2 2 0 100-4 2 2 0 000 4',
  series: 'M5 9h14M5 15h14M10 4L8 20M16 4l-2 16',
  tax: 'M19 5L5 19M7 9a2 2 0 100-4 2 2 0 000 4M17 19a2 2 0 100-4 2 2 0 000 4',
  users: 'M9 12a4 4 0 100-8 4 4 0 000 8M2 21a7 7 0 0114 0M17 11a3 3 0 100-6M22 21a6 6 0 00-4-5.6',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1',
  key: 'M8 15a4 4 0 100-8 4 4 0 000 8M11 12h10M18 12v3M15 12v2',
  bolt: 'M13 2L4 14h7l-1 8 9-12h-7z',
  download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  licence: 'M5 4h14v12H5zM9 20l3-3 3 3M8 8h8M8 12h5',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6L6 18',
} as const;
type IconName = keyof typeof ICONS;

function Icon({ name }: { name: IconName }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

function NavItem({ to, icon, children }: { to: string; icon: IconName; children: string }) {
  return (
    <NavLink
      to={to}
      end
      className={({ isActive }) =>
        `flex items-center gap-3 rounded-md border-l-2 px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
          isActive
            ? 'border-blue-600 bg-blue-50 font-medium text-blue-800'
            : 'border-transparent text-slate-700 hover:bg-slate-100 hover:text-slate-900'
        }`
      }
    >
      <Icon name={icon} />
      <span className="min-w-0 truncate">{children}</span>
    </NavLink>
  );
}

function Group({ title, children }: { title?: string; children: ReactNode[] }) {
  const shown = children.filter(Boolean);
  if (shown.length === 0) return null;
  return (
    <div className="mt-5 first:mt-0">
      {title && (
        <p className="mb-1 px-3 text-xs font-semibold tracking-wide text-slate-500 uppercase">
          {title}
        </p>
      )}
      <div className="grid gap-0.5">{shown}</div>
    </div>
  );
}

/** The side menu: grouped, with icons, always in view on a wide screen, a slide-in menu on a narrow one. */
export function Sidebar() {
  const can = useCan();
  const license = useMe().data?.license;
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  // Choosing a page closes the menu on a narrow screen.
  useEffect(() => setOpen(false), [pathname]);
  // The page you are on stays in view in a long menu.
  useEffect(() => {
    document.querySelector('#main-nav [aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls="main-nav"
        onClick={() => setOpen(true)}
        className="fixed bottom-4 left-4 z-20 flex items-center gap-2 rounded-full bg-blue-700 px-4 py-2 text-sm font-medium text-white shadow-lg md:hidden"
      >
        <Icon name="menu" /> Menu
      </button>
      {open && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/40 md:hidden"
          onClick={() => setOpen(false)}
          aria-hidden="true"
        />
      )}
      <nav
        id="main-nav"
        aria-label="Main"
        className={`${open ? 'translate-x-0' : '-translate-x-full'} fixed inset-y-0 left-0 z-40 w-64 shrink-0 overflow-y-auto border-r border-slate-200 bg-white p-3 transition-transform md:sticky md:top-0 md:z-auto md:h-screen md:w-60 md:translate-x-0 md:self-start`}
      >
        <button
          type="button"
          aria-label="Close menu"
          onClick={() => setOpen(false)}
          className="mb-2 ml-auto flex rounded p-1 text-slate-500 hover:bg-slate-100 md:hidden"
        >
          <Icon name="close" />
        </button>
        <Group>
          {[
            <NavItem key="home" to="/" icon="home">
              Home
            </NavItem>,
          ]}
        </Group>
        <Group title="Work">
          {[
            can('invoice.view') && (
              <NavItem key="invoices" to="/invoices" icon="invoice">
                Invoices
              </NavItem>
            ),
            can('invoice.view') && (
              <NavItem key="memos" to="/memos" icon="memo">
                Credit memos
              </NavItem>
            ),
            can('invoice.replace_manual') && (
              <NavItem key="replacements" to="/replacements" icon="replace">
                Replacements
              </NavItem>
            ),
            can('sales.view') && (
              <NavItem key="sales" to="/sales" icon="sales">
                Sales
              </NavItem>
            ),
            can('upload.create') && (
              <NavItem key="uploads" to="/uploads" icon="upload">
                Upload sales
              </NavItem>
            ),
          ]}
        </Group>
        <Group title="Records">
          {[
            can('customer.view') && (
              <NavItem key="customers" to="/customers" icon="customers">
                Customers
              </NavItem>
            ),
            can('product.view') && (
              <NavItem key="products" to="/products" icon="products">
                Products
              </NavItem>
            ),
          ]}
        </Group>
        <Group title="Reports and checks">
          {[
            can('report.view') && (
              <NavItem key="reports" to="/reports" icon="reports">
                Reports
              </NavItem>
            ),
            can('transmission.view') && (
              <NavItem key="transmissions" to="/transmissions" icon="send">
                BIR transmissions
              </NavItem>
            ),
            can('invoice.view') && (
              <NavItem key="approvals" to="/approvals" icon="approvals">
                Approvals
              </NavItem>
            ),
            can('audit.view') && (
              <NavItem key="audit" to="/audit" icon="audit">
                Audit trail
              </NavItem>
            ),
          ]}
        </Group>
        <Group title="Settings">
          {[
            can('company.view') && (
              <NavItem key="company" to="/settings/company" icon="company">
                Company
              </NavItem>
            ),
            can('company.view') && (
              <NavItem key="branches" to="/settings/branches" icon="branches">
                Branches
              </NavItem>
            ),
            can('company.view') && (
              <NavItem key="series" to="/settings/series" icon="series">
                Number series
              </NavItem>
            ),
            can('tax.view') && (
              <NavItem key="tax" to="/settings/tax" icon="tax">
                Tax
              </NavItem>
            ),
            can('user.view') && (
              <NavItem key="users" to="/settings/users" icon="users">
                Users and roles
              </NavItem>
            ),
            can('bir.manage') && (
              <NavItem key="bir" to="/settings/bir" icon="link">
                BIR connection
              </NavItem>
            ),
            can('apikey.manage') && (
              <NavItem key="api" to="/settings/api" icon="key">
                API keys
              </NavItem>
            ),
            can('webhook.manage') && (
              <NavItem key="webhooks" to="/settings/webhooks" icon="bolt">
                Webhooks
              </NavItem>
            ),
            can('export.full') && (
              <NavItem key="export" to="/settings/export" icon="download">
                Data export
              </NavItem>
            ),
            can('license.manage') && license && (
              <NavItem key="licence" to="/settings/license" icon="licence">
                Licence
              </NavItem>
            ),
          ]}
        </Group>
      </nav>
    </>
  );
}
