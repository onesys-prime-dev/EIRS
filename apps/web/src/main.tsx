import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createBrowserRouter, Outlet, RouterProvider, useNavigate } from 'react-router';
import { onSessionExpired } from './api';
import { Layout } from './components/Layout';
import { SupportBanner } from './components/support-banner';
import { AuditPage } from './pages/audit';
import {
  ChooseCompanyPage,
  ForgotPage,
  InvitePage,
  LoginPage,
  MfaPage,
  ResetPage,
  WelcomePage,
} from './pages/auth';
import { BranchesPage, CompanyPage, SeriesPage } from './pages/company';
import { CustomersPage } from './pages/customers';
import { DashboardPage } from './pages/dashboard';
import { InvoiceEditorPage, ReplacementEditorPage } from './pages/invoice-editor';
import { InvoiceViewPage } from './pages/invoice-view';
import { ApiKeysPage, WebhooksPage } from './pages/integration';
import { ApprovalsPage } from './pages/approvals';
import { BirSettingsPage, TransmissionsPage } from './pages/bir';
import { ExportPage } from './pages/export';
import { LicensePage } from './pages/license';
import { InvoicesPage } from './pages/invoices';
import { MePage } from './pages/me';
import {
  BackupsPage,
  CompaniesPage,
  PlatformHome,
  PlatformLayout,
  ReleasePage,
  StatusPage,
  SupportPage,
} from './pages/platform';
import { MemosPage, MemoViewPage, NewMemoPage } from './pages/memos';
import { ReplacementsPage } from './pages/replacements';
import { ReportsPage } from './pages/reports';
import { SalesPage } from './pages/sales';
import { ProductsPage } from './pages/products';
import { TaxPage } from './pages/tax';
import { UploadsPage } from './pages/uploads';
import { UsersPage } from './pages/users';
import {
  RequireCompany,
  RequirePermission,
  RequirePlatformPermission,
  RequireSession,
  RequireStaff,
} from './session';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true, staleTime: 15_000 } },
});

/** When any call says the session ended, clear cached data and go to the login screen. */
function Root() {
  const navigate = useNavigate();
  useEffect(
    () =>
      onSessionExpired(() => {
        queryClient.clear();
        void navigate('/login', { replace: true });
      }),
    [navigate],
  );
  return <Outlet />;
}

/** A session; staff inside a client's company are told so on every screen. */
function SignedIn() {
  return (
    <>
      <SupportBanner />
      <RequireSession />
    </>
  );
}

function NotFound() {
  return <p className="p-6 text-sm">Page not found.</p>;
}

// Routes from api-and-screens §5.
const router = createBrowserRouter([
  {
    element: <Root />,
    children: [
      { path: '/login', element: <LoginPage /> },
      { path: '/login/mfa', element: <MfaPage /> },
      { path: '/welcome', element: <WelcomePage /> },
      { path: '/password/forgot', element: <ForgotPage /> },
      { path: '/password/reset', element: <ResetPage /> },
      { path: '/invite', element: <InvitePage /> },
      {
        element: <SignedIn />,
        children: [
          { path: '/choose-company', element: <ChooseCompanyPage /> },
          {
            // Our own staff (Mode B). The API answers 404 to anyone else.
            element: <RequireStaff />,
            children: [
              {
                element: <PlatformLayout />,
                children: [
                  { path: '/platform', element: <PlatformHome /> },
                  {
                    element: <RequirePlatformPermission permission="platform.companies" />,
                    children: [{ path: '/platform/companies', element: <CompaniesPage /> }],
                  },
                  {
                    element: <RequirePlatformPermission permission="platform.status" />,
                    children: [{ path: '/platform/status', element: <StatusPage /> }],
                  },
                  {
                    element: <RequirePlatformPermission permission="platform.backups" />,
                    children: [{ path: '/platform/backups', element: <BackupsPage /> }],
                  },
                  {
                    element: (
                      <RequirePlatformPermission permission="platform.support_grant.request" />
                    ),
                    children: [{ path: '/platform/support', element: <SupportPage /> }],
                  },
                  {
                    element: <RequirePlatformPermission permission="platform.version" />,
                    children: [{ path: '/platform/release', element: <ReleasePage /> }],
                  },
                ],
              },
            ],
          },
          {
            element: <RequireCompany />,
            children: [
              {
                element: <Layout />,
                children: [
                  { path: '/', element: <DashboardPage /> },
                  { path: '/me', element: <MePage /> },
                  {
                    element: <RequirePermission permission="invoice.view" />,
                    children: [
                      { path: '/invoices', element: <InvoicesPage /> },
                      { path: '/invoices/:id', element: <InvoiceViewPage /> },
                      { path: '/memos', element: <MemosPage /> },
                      { path: '/memos/:id', element: <MemoViewPage /> },
                    ],
                  },
                  {
                    element: <RequirePermission permission="memo.issue" />,
                    children: [{ path: '/invoices/:id/memo', element: <NewMemoPage /> }],
                  },
                  {
                    element: <RequirePermission permission="sales.view" />,
                    children: [{ path: '/sales', element: <SalesPage /> }],
                  },
                  {
                    element: <RequirePermission permission="report.view" />,
                    children: [
                      { path: '/reports', element: <ReportsPage /> },
                      { path: '/reports/:report', element: <ReportsPage /> },
                    ],
                  },
                  {
                    element: <RequirePermission permission="invoice.replace_manual" />,
                    children: [
                      { path: '/replacements', element: <ReplacementsPage /> },
                      { path: '/replacements/new', element: <ReplacementEditorPage /> },
                    ],
                  },
                  {
                    element: <RequirePermission permission="invoice.create" />,
                    children: [
                      { path: '/invoices/new', element: <InvoiceEditorPage /> },
                      { path: '/drafts/:id', element: <InvoiceEditorPage /> },
                    ],
                  },
                  {
                    element: <RequirePermission permission="customer.view" />,
                    children: [{ path: '/customers', element: <CustomersPage /> }],
                  },
                  {
                    element: <RequirePermission permission="product.view" />,
                    children: [{ path: '/products', element: <ProductsPage /> }],
                  },
                  {
                    element: <RequirePermission permission="tax.view" />,
                    children: [{ path: '/settings/tax', element: <TaxPage /> }],
                  },
                  {
                    element: <RequirePermission permission="audit.view" />,
                    children: [{ path: '/audit', element: <AuditPage /> }],
                  },
                  {
                    element: <RequirePermission permission="company.view" />,
                    children: [
                      { path: '/settings/company', element: <CompanyPage /> },
                      { path: '/settings/branches', element: <BranchesPage /> },
                      { path: '/settings/series', element: <SeriesPage /> },
                    ],
                  },
                  {
                    element: <RequirePermission permission="user.view" />,
                    children: [{ path: '/settings/users', element: <UsersPage /> }],
                  },
                  {
                    element: <RequirePermission permission="upload.create" />,
                    children: [{ path: '/uploads', element: <UploadsPage /> }],
                  },
                  {
                    element: <RequirePermission permission="apikey.manage" />,
                    children: [{ path: '/settings/api', element: <ApiKeysPage /> }],
                  },
                  {
                    element: <RequirePermission permission="bir.manage" />,
                    children: [{ path: '/settings/bir', element: <BirSettingsPage /> }],
                  },
                  {
                    element: <RequirePermission permission="invoice.view" />,
                    children: [{ path: '/approvals', element: <ApprovalsPage /> }],
                  },
                  {
                    element: <RequirePermission permission="transmission.view" />,
                    children: [{ path: '/transmissions', element: <TransmissionsPage /> }],
                  },
                  {
                    element: <RequirePermission permission="webhook.manage" />,
                    children: [{ path: '/settings/webhooks', element: <WebhooksPage /> }],
                  },
                  {
                    element: <RequirePermission permission="export.full" />,
                    children: [{ path: '/settings/export', element: <ExportPage /> }],
                  },
                  {
                    element: <RequirePermission permission="license.manage" />,
                    children: [{ path: '/settings/license', element: <LicensePage /> }],
                  },
                  { path: '*', element: <NotFound /> },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
]);

// When this file is reloaded during development, reuse the same root instead of starting React twice.
const kept = import.meta.hot?.data as { root?: Root } | undefined;
const root = kept?.root ?? createRoot(document.getElementById('root')!);
if (kept) kept.root = root;
root.render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
