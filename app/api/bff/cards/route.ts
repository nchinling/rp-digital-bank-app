/**
 * BFF endpoints for the signed-in customer's cards collection:
 *   - `GET  /api/bff/cards` — list the owned cards (Requirement 4.1).
 *   - `POST /api/bff/cards` — apply for a new card (Requirements 3.1, 4.5).
 *
 * Both require a valid session; when unauthenticated they respond 401 WITHOUT
 * calling the sandbox (`requireSession`). Credentials are resolved server-side
 * inside `sandboxClient` and never appear in the response; the respond helpers
 * forward only `status` + `error`/`data` (Requirements 6.1, 6.2, 6.4). The
 * client-supplied credential headers are never read here.
 */

import { createCard, listCards } from '@/lib/server/sandboxClient';
import type { CardApplicationRequest, CardProductCode } from '@/lib/types';
import {
  errorResponse,
  requireSession,
  respondFromMutationResult,
  respondFromResult,
} from '../_lib/respond';

// Reads session/cookies and (for POST) performs an outbound mutation; never
// statically optimized and always runs on the Node.js runtime.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** The card product codes the card-application form accepts (Requirement 3.2). */
const ACCEPTED_PRODUCT_CODES: readonly CardProductCode[] = ['CARD_CASHBACK', 'CARD_MILES'];

/**
 * The outcome of validating/parsing the card-application request body. Either a
 * clean, normalized {@link CardApplicationRequest} ready for the sandbox, or a
 * safe, machine-readable `error` code describing the first violation found.
 */
type ValidationOutcome =
  | { ok: true; value: CardApplicationRequest }
  | { ok: false; error: string };

/**
 * Validate and normalize an unknown, untrusted request body into a typed
 * {@link CardApplicationRequest} (server-side defence-in-depth, Requirement
 * 6.5). On the first violation it returns a safe `error` code that names the
 * offending field without echoing any user input:
 *   - body is not a JSON object                     -> `INVALID_PRODUCT_CODE`
 *   - `productCode` missing / not an accepted code  -> `INVALID_PRODUCT_CODE`
 *
 * Mirrors the client-side validation of the card-application form so an invalid
 * payload is rejected BEFORE any outbound call to the sandbox is made. The
 * normalized value carries exactly `{ productCode }`; the owner is derived
 * server-side from the Access_Token and is never part of the body.
 */
function validateCardApplicationBody(body: unknown): ValidationOutcome {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, error: 'INVALID_PRODUCT_CODE' };
  }

  const b = body as Record<string, unknown>;

  const productCode = b.productCode;
  if (
    typeof productCode !== 'string' ||
    !ACCEPTED_PRODUCT_CODES.includes(productCode as CardProductCode)
  ) {
    return { ok: false, error: 'INVALID_PRODUCT_CODE' };
  }

  return {
    ok: true,
    value: {
      productCode: productCode as CardProductCode,
    },
  };
}

export async function GET() {
  const unauthorized = await requireSession();
  if (unauthorized) return unauthorized;

  // `listCards` already degrades a non-array upstream payload to `[]`, so an
  // empty upstream array forwards to the browser as `[]`.
  const result = await listCards();
  return respondFromResult(result);
}

export async function POST(req: Request) {
  // 1. Require a valid session BEFORE touching the body or the sandbox.
  const unauthorized = await requireSession();
  if (unauthorized) return unauthorized;

  // 2. Parse the JSON body, tolerating a malformed/empty payload.
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return errorResponse(400, 'INVALID_BODY');
  }

  // 3. Validate server-side (defence-in-depth) before any outbound call.
  const validation = validateCardApplicationBody(rawBody);
  if (!validation.ok) {
    return errorResponse(400, validation.error);
  }

  // 4. Delegate to the sandbox client and map the outcome; a created card
  //    forwards 201. The UNKNOWN_PRODUCT/400, DUPLICATE_PRODUCT/409, 401/429/
  //    timeout/network branches flow through the shared mutation respond helper
  //    with their upstream code.
  const result = await createCard(validation.value);
  return respondFromMutationResult(result, { createdStatus: 201 });
}
