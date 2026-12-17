/**
 * BFF proxy endpoint: `GET|POST|DELETE /api/ai/consent` (AI assistant consent).
 *
 * Relays the signed-in user's assistant-consent status/grant/revoke to the
 * bank backend's `ai-assistant-service`, reached through the sandbox gateway at
 * `{SANDBOX_API_BASE_URL}/ai/consent`. The app NEVER calls SAFR or the backend
 * admin API directly (Requirement 2.5): every consent call goes through this
 * same-origin BFF, exactly like `/api/ai/chat`.
 *
 * Security posture (mirrors the BFF chat route):
 *   - Requires a valid NextAuth session; when unauthenticated it responds 401
 *     WITHOUT calling the backend (`requireSession`), so an unauthenticated
 *     browser never triggers an outbound call (Requirement 3.1).
 *   - The OIDC access token and the `X-Sandbox-Key` are resolved and injected
 *     strictly server-side inside the sandboxClient relays (via `buildHeaders`)
 *     and never appear in the response (Requirements 3.2, 6.1).
 *   - No request body is read: the identity is the session, so POST/DELETE need
 *     no payload.
 *   - Failures map to the app's standard `{ status, error }` envelope: 401
 *     session expired, 429 rate limited, 504 timeout, 502 network/unexpected,
 *     and a clamped upstream status otherwise — identical to the chat route.
 */

import { NextResponse } from 'next/server';
import {
  getAssistantConsent,
  grantAssistantConsent,
  revokeAssistantConsent,
} from '@/lib/server/sandboxClient';
import type { AssistantConsentResult } from '@/lib/types';
import { errorResponse, requireSession } from '../../bff/_lib/respond';

// Reads session/cookies and performs an outbound call; never statically
// optimized and always runs on the Node.js runtime (same as the BFF routes).
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Map a consent-call ERROR variant to the app's standard HTTP error envelope,
 * mirroring the chat route's switch: TIMEOUT -> 504, NETWORK -> 502, HTTP ->
 * clamped upstream status, UNEXPECTED (and anything else) -> 502. Only a
 * `status` + `error` code is ever returned.
 */
function errorFromReason(
  reason: 'NETWORK' | 'TIMEOUT' | 'UNEXPECTED' | 'HTTP',
  status: number | undefined,
): NextResponse {
  switch (reason) {
    case 'TIMEOUT':
      return errorResponse(504, 'TIMEOUT');
    case 'NETWORK':
      return errorResponse(502, 'NETWORK');
    case 'HTTP':
      return errorResponse(
        typeof status === 'number' && status >= 400 && status <= 599 ? status : 502,
        'CONSENT_ERROR',
      );
    case 'UNEXPECTED':
    default:
      return errorResponse(502, 'UNEXPECTED');
  }
}

/**
 * Map a status-carrying consent result (GET/POST) to HTTP: OK -> 200 with the
 * `{ consented, expiresAt? }` body; UNAUTHENTICATED -> 401; RATE_LIMITED ->
 * 429; ERROR -> the mapped status. A REVOKED result is not expected here, so it
 * is treated defensively as an unexpected upstream outcome (502).
 */
function respondFromConsentStatus(result: AssistantConsentResult): NextResponse {
  switch (result.kind) {
    case 'OK':
      return NextResponse.json(result.status_body, { status: 200 });
    case 'UNAUTHENTICATED':
      return errorResponse(401, 'UNAUTHENTICATED');
    case 'RATE_LIMITED':
      return errorResponse(429, 'RATE_LIMITED');
    case 'ERROR':
      return errorFromReason(result.reason, result.status);
    default:
      return errorResponse(502, 'UNEXPECTED');
  }
}

/** GET /api/ai/consent — the signed-in user's consent status. */
export async function GET() {
  const unauthorized = await requireSession();
  if (unauthorized) return unauthorized;

  const result = await getAssistantConsent();
  return respondFromConsentStatus(result);
}

/** POST /api/ai/consent — record (grant) the signed-in user's consent. */
export async function POST() {
  const unauthorized = await requireSession();
  if (unauthorized) return unauthorized;

  const result = await grantAssistantConsent();
  return respondFromConsentStatus(result);
}

/** DELETE /api/ai/consent — revoke the signed-in user's consent. */
export async function DELETE() {
  const unauthorized = await requireSession();
  if (unauthorized) return unauthorized;

  const result = await revokeAssistantConsent();
  switch (result.kind) {
    case 'REVOKED':
      // 204 No Content: a successful revoke carries no body.
      return new NextResponse(null, { status: 204 });
    case 'UNAUTHENTICATED':
      return errorResponse(401, 'UNAUTHENTICATED');
    case 'RATE_LIMITED':
      return errorResponse(429, 'RATE_LIMITED');
    case 'ERROR':
      return errorFromReason(result.reason, result.status);
    default:
      return errorResponse(502, 'UNEXPECTED');
  }
}
