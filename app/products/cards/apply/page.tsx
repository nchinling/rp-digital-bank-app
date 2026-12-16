/**
 * `/products/cards/apply` page — hosts the CardApplicationForm (task 7.1,
 * Requirement 3).
 *
 * This route is protected by the middleware (an unauthenticated request is
 * redirected to `/login`), so the page itself assumes a signed-in customer. It
 * is a thin server component that provides page chrome (the shared `AppHeader`
 * and a heading) and renders the `CardApplicationForm` client component, which
 * owns the field state, the full client-side validation (Requirement 3.2), the
 * submission to `POST /api/bff/cards`, and the outcome rendering (Requirements
 * 3.3, 3.4, 3.5, 3.6, 3.7, 3.8).
 *
 * The `AppHeader` `active` prop is set to `"cards"` — this card-application
 * surface lives under the `/products/cards/` tree and is reached from the
 * Card_List_View / Cards nav destination, so the Cards nav item stays active
 * (task 10.1).
 *
 * The page is `force-dynamic`: it is a protected, session-dependent view that
 * must never be statically optimized.
 */

import { AppHeader } from '@/app/components/AppHeader';
import { CardApplicationForm } from './CardApplicationForm';

// Protected, session-dependent view: never statically optimized.
export const dynamic = 'force-dynamic';

export default function CardApplicationPage() {
  return (
    <main>
      <AppHeader active="cards" />
      <h1>Apply for a card</h1>
      <CardApplicationForm />
    </main>
  );
}
