/**
 * `/products/cards/[cardRef]` page -- the Card_Details_View (Requirement 5).
 *
 * This route is protected by `middleware.ts`, which redirects any
 * unauthenticated request to `/login` before this component renders, so the
 * page itself assumes an authenticated session.
 *
 * The page is a thin server component that reads the `cardRef` route segment
 * and hands it to the `CardDetailsClient` client component, exactly as
 * `app/accounts/[accountNumber]/details/page.tsx` reads its `accountNumber`
 * segment. All data fetching happens in the browser against the same-origin BFF
 * endpoint (`GET /api/bff/cards/[cardRef]`), so the browser never talks to the
 * Sandbox_Gateway directly and never sees the Access_Token or Sandbox_Key
 * (Requirements 5.1, 9.8).
 */

import { CardDetailsClient } from './CardDetailsClient';

export const dynamic = 'force-dynamic';

interface CardDetailsPageProps {
  params: { cardRef: string };
}

export default function CardDetailsPage({ params }: CardDetailsPageProps) {
  // Mirror the account-details page's param access: the `[cardRef]` segment is
  // URL-encoded in the path, so decode it before handing it to the client.
  const cardRef = decodeURIComponent(params.cardRef);
  return <CardDetailsClient cardRef={cardRef} />;
}
