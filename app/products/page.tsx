/**
 * `/products` page (Requirement 1) -- the Product_Catalogue_View listing the
 * four confirmed live bank products the signed-in customer may open or apply
 * for.
 *
 * This is a thin server-component shell, mirroring `app/dashboard/page.tsx`:
 * route protection is enforced upstream by `middleware.ts` (any request without
 * a valid session is redirected to `/login` before this renders), so the page
 * simply mounts the `ProductCatalogueClient`. All catalogue data is fetched
 * client-side from the same-origin BFF read endpoint `GET /api/bff/catalogue`
 * so the browser only ever reaches the BFF and never the Sandbox_Gateway
 * directly (Requirement 9.8). Fetching client-side also lets the view manage
 * its own loading / empty / error / retry state per the design's per-region
 * `RegionState` machine.
 */

import { ProductCatalogueClient } from './ProductCatalogueClient';

// Protected, session-dependent view: never statically optimized.
export const dynamic = 'force-dynamic';

export default function ProductsPage() {
  return <ProductCatalogueClient />;
}
