/**
 * `/products/cards` page (Requirement 4) -- the Card_List_View, listing the
 * signed-in customer's cards, each linking to its details view at
 * `/products/cards/[cardRef]`.
 *
 * This is a thin server component shell mirroring `app/dashboard/page.tsx`:
 * route protection is enforced upstream by `middleware.ts` (any request without
 * a valid session is redirected to `/login` before this renders), so the page
 * simply mounts the `CardListClient`. All card data is fetched client-side from
 * the same-origin BFF read endpoint (`GET /api/bff/cards`) so the browser only
 * ever reaches the BFF and never the Sandbox_Gateway directly (Requirement 9.8).
 */

import { CardListClient } from './CardListClient';

// Protected, session-dependent view: never statically optimized.
export const dynamic = 'force-dynamic';

export default function CardListPage() {
  return <CardListClient />;
}
