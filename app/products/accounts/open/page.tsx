/**
 * `/products/accounts/open` page — hosts the DepositProductOpenForm (task 6.2,
 * Requirement 2).
 *
 * This route is protected by the middleware (an unauthenticated request is
 * redirected to `/login`), so the page itself assumes a signed-in customer. It
 * is a thin server component that provides page chrome (the shared `AppHeader`
 * and a heading) and renders the `DepositProductOpenForm` client component,
 * which owns the field state, the full client-side validation (Requirement
 * 2.2), the submission to `POST /api/bff/accounts`, and the outcome rendering
 * (Requirements 2.4-2.12).
 *
 * The `AppHeader` `active` prop is set to `"products"` — the deposit-open
 * surface is reached from the Product_Catalogue_View (`/products`), so the
 * Products nav destination stays active (task 10.1).
 *
 * The page is `force-dynamic`: it is a protected, session-dependent view that
 * must never be statically optimized.
 */

import { AppHeader } from '@/app/components/AppHeader';
import { DepositProductOpenForm } from './DepositProductOpenForm';

// Protected, session-dependent view: never statically optimized.
export const dynamic = 'force-dynamic';

export default function DepositProductOpenPage() {
  return (
    <main>
      <AppHeader active="products" />
      <h1>Open a deposit product</h1>
      <DepositProductOpenForm />
    </main>
  );
}
