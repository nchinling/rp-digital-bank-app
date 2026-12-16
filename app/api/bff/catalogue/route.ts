/**
 * BFF endpoint for the confirmed product catalogue:
 *   - `GET /api/bff/catalogue` — list the live products the signed-in customer
 *     may browse/open/apply for (Requirements 1.1, 1.8).
 *
 * Security posture: a valid session is required BEFORE any outbound call; when
 * unauthenticated this responds 401 WITHOUT calling the sandbox
 * (`requireSession`). The access token and Sandbox_Key are resolved entirely
 * server-side inside `sandboxClient` and are structurally absent from the
 * `SandboxResult`, so the respond helper forwards only `status` + `error`/`data`
 * to the browser (Requirements 6.1, 6.2, 6.4).
 *
 * Degradation: a non-array / malformed upstream OK body is already degraded to
 * `[]` by `getCatalogue` (`mapResult` + `Array.isArray`), or surfaced as a
 * retryable error by `sandboxFetch`/`normalizeResponse`; an upstream 401 maps to
 * `UNAUTHENTICATED` and 429 to `RATE_LIMITED` inside `respondFromResult`, so no
 * special-casing is needed here (Requirements 1.10, 1.11, 8.1).
 */

import { getCatalogue } from '@/lib/server/sandboxClient';
import { requireSession, respondFromResult } from '../_lib/respond';

// Reads session/cookies and performs an outbound read; never statically
// optimized and always runs on the Node.js runtime.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const unauthorized = await requireSession();
  if (unauthorized) return unauthorized;

  const result = await getCatalogue();
  return respondFromResult(result);
}
