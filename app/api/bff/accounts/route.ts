/**
 * BFF endpoints for the signed-in customer's accounts collection:
 *   - `GET  /api/bff/accounts` — list owned accounts (Requirement 2.2).
 *   - `POST /api/bff/accounts` — open a new account (Requirements 2.1, 7.4, 7.5).
 *
 * Both require a valid session; when unauthenticated they respond 401 WITHOUT
 * calling the sandbox (`requireSession`). Credentials are resolved server-side
 * inside `sandboxClient` and never appear in the response; the respond helpers
 * forward only `status` + `error`/`data` (Requirements 6.1, 6.2, 6.4).
 *
 * The `POST` handler is reconciled to the confirmed `POST /accounts` contract
 * (Requirement 7): the request body is exactly `{ accountType }` — one of the
 * four `AccountType` values — with no `currency` field. The gateway derives the
 * owner from the Access_Token and ignores any currency/customer field.
 */

import { createAccount, listAccounts } from '@/lib/server/sandboxClient';
import type { AccountType, OpenAccountRequest } from '@/lib/types';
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

/** The four account types the open-account contract accepts (Requirement 7.1). */
const ACCEPTED_ACCOUNT_TYPES: readonly AccountType[] = [
  'SAVINGS',
  'CURRENT',
  'INVESTMENT',
  'TREASURES',
];

/**
 * The outcome of validating/parsing the open-account request body. Either a
 * clean, normalized {@link OpenAccountRequest} ready for the sandbox, or a
 * safe, machine-readable `error` code describing the first violation found.
 */
type ValidationOutcome =
  | { ok: true; value: OpenAccountRequest }
  | { ok: false; error: string };

/**
 * Validate and normalize an unknown, untrusted request body into a typed
 * {@link OpenAccountRequest} (server-side defence-in-depth, Requirements 7.4,
 * 7.5). On the first violation it returns a safe `error` code that names the
 * offending field without echoing any user input:
 *   - body is not a JSON object                      -> `INVALID_BODY`
 *   - `accountType` missing / not an accepted value  -> `INVALID_ACCOUNT_TYPE`
 *
 * Accepts the body only when `accountType` is one of the four `AccountType`
 * values; it does NOT check or require a `currency` field. The normalized value
 * is exactly `{ accountType }`, matching the confirmed `POST /accounts`
 * contract, so an invalid payload is rejected BEFORE any outbound call to the
 * sandbox is made.
 */
function validateOpenAccountBody(body: unknown): ValidationOutcome {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, error: 'INVALID_BODY' };
  }

  const b = body as Record<string, unknown>;

  const accountType = b.accountType;
  if (
    typeof accountType !== 'string' ||
    !ACCEPTED_ACCOUNT_TYPES.includes(accountType as AccountType)
  ) {
    return { ok: false, error: 'INVALID_ACCOUNT_TYPE' };
  }

  return {
    ok: true,
    value: { accountType: accountType as AccountType },
  };
}

export async function GET() {
  const unauthorized = await requireSession();
  if (unauthorized) return unauthorized;

  const result = await listAccounts();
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
  const validation = validateOpenAccountBody(rawBody);
  if (!validation.ok) {
    return errorResponse(400, validation.error);
  }

  // 4. Delegate to the sandbox client and map the outcome; a created account
  //    forwards 201. Each per-error-code state (UNKNOWN_PRODUCT/400,
  //    DUPLICATE_PRODUCT/409, NOT_ELIGIBLE/422, MIRROR_UNAVAILABLE/502,
  //    NO_CUSTOMER_REF/403) plus 401/429/timeout/network flows through the
  //    shared mutation respond helper with its upstream status + error code.
  const result = await createAccount(validation.value);
  return respondFromMutationResult(result, { createdStatus: 201 });
}
