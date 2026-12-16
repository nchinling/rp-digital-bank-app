/**
 * BFF endpoint for one owned card's details: `GET /api/bff/cards/[cardRef]`.
 *
 * Proxies a single-card read to the sandbox (`GET /cards/{cardRef}`,
 * Requirement 5.1) and forwards only `status` + `error`/`data`. Requires a
 * valid session; when unauthenticated it responds 401 WITHOUT calling the
 * sandbox (`requireSession`), so an unauthenticated browser never triggers an
 * outbound call.
 *
 * A route match with an empty `cardRef` segment is a malformed request and is
 * rejected with 400 `INVALID_CARD_REF` BEFORE the sandbox is called, mirroring
 * the empty-segment guard on the existing `[payeeId]` route.
 *
 * An upstream 404 `CARD_NOT_FOUND` (a card the caller does not own is
 * indistinguishable from one that does not exist) needs no special-casing: it
 * flows through `respondFromResult`'s HTTP branch, which forwards the clamped
 * 404 status and the `CARD_NOT_FOUND` code unchanged.
 *
 * Security posture: the access token and the Sandbox_Key are resolved
 * server-side inside `sandboxClient` and never appear in the response
 * (Requirements 6.1, 6.2, 6.4). Client credential headers are never read.
 */

import { getCard } from '@/lib/server/sandboxClient';
import { errorResponse, requireSession, respondFromResult } from '../../_lib/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface RouteContext {
  params: { cardRef: string };
}

export async function GET(_req: Request, { params }: RouteContext) {
  const unauthorized = await requireSession();
  if (unauthorized) return unauthorized;

  const cardRef = params.cardRef?.trim();
  if (!cardRef) {
    // A route match with an empty segment is a malformed request; reject it
    // before touching the sandbox.
    return errorResponse(400, 'INVALID_CARD_REF');
  }

  // Delegate to the typed sandbox read and forward only `status` + `error`/
  // `data`. An upstream 404 `CARD_NOT_FOUND` forwards its clamped status + code
  // through the shared read mapping with no special-casing.
  const result = await getCard(cardRef);
  return respondFromResult(result);
}
