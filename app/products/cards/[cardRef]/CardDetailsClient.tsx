'use client';

/**
 * Card_Details_View client component (Requirement 5.1-5.8, 9.1, 9.8).
 *
 * Renders a single owned Card's details -- the pre-masked `cardRef`, the
 * `productCode`, the `rewardType`, the `creditLimit` (via the shared
 * Currency_Formatter), and the `status` -- and NO other identifier (Requirement
 * 5.2). The view is strictly READ-ONLY: there is deliberately no control in
 * this view that creates, updates, or deletes the Card (Requirement 5.8).
 *
 * Mirrors `AccountDetailsClient`: same `RegionState` machine, same `bffGet`
 * normalization with a 10 s view-level timeout, the same reauth-once module
 * guard, and the same `messageForStatus` copy.
 *
 * Data access discipline (Requirement 9.8, design Property 9):
 *   - The browser ONLY ever calls the same-origin BFF endpoint:
 *       GET /api/bff/cards/[cardRef]
 *     It NEVER talks to the Sandbox_Gateway directly. The Access_Token and
 *     Sandbox_Key stay server-side in the BFF.
 *
 * Resilience:
 *   - A LoadingState shows while the request is in flight, from first paint
 *     (the fetch begins synchronously on mount, Requirement 5.3).
 *   - A 404 `CARD_NOT_FOUND` renders a DISTINCT "card not found or not owned"
 *     state showing NO card field values; a card the customer does not own is
 *     indistinguishable from one that does not exist (Requirement 5.4).
 *   - A timeout / network / other non-404/401/429 status shows a generic
 *     ErrorState with a retry that re-issues the SAME request and preserves the
 *     navigation context (Requirement 5.5); the view keeps running.
 *   - A 401 routes the customer to re-authentication once per mount and shows
 *     NO card field values (Requirement 5.6).
 *   - A 429 shows a rate-limit message with retry disabled, no auto-retry
 *     before a delay of at least 60 seconds (Requirement 5.7).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { signIn } from 'next-auth/react';
import type { Card } from '@/lib/types';
import { formatCurrency } from '@/lib/currency';
import { AppHeader } from '@/app/components/AppHeader';
import { EmptyState } from '@/app/components/EmptyState';
import { ErrorState } from '@/app/components/ErrorState';
import { LoadingState } from '@/app/components/LoadingState';

export interface CardDetailsClientProps {
  /** The pre-masked card reference from the route segment. */
  cardRef: string;
}

/** A simple async region status for a BFF-backed fetch. */
type Status = 'idle' | 'loading' | 'ok' | 'not-found' | 'error';

interface RegionState<T> {
  status: Status;
  data: T | null;
  /** Safe, user-facing error message (never raw upstream detail / secrets). */
  errorMessage?: string;
  /** False only for a 429, where retry must wait for a delay (Requirement 5.7). */
  canRetry: boolean;
}

function initialRegion<T>(): RegionState<T> {
  return { status: 'idle', data: null, canRetry: true };
}

/** View-level per-request timeout cap (Requirement 5.5: 10 seconds). */
const VIEW_TIMEOUT_MS = 10_000;

/**
 * One-shot guard so a 401 triggers re-authentication AT MOST ONCE per mount
 * (Requirement 5.6). Mirrors the guard in `AccountDetailsClient`: without it a
 * re-render could call `signIn` repeatedly, churning the PKCE/state cookies and
 * causing "state mismatch" errors. The redirect reloads the page, so this
 * module flag naturally resets.
 */
let reauthInFlight = false;

/**
 * Route the customer to re-authentication on a 401 (Requirement 5.6). Fires
 * only once per load; the callback returns the customer to this same view.
 */
function reauthenticate(): void {
  if (reauthInFlight) return;
  reauthInFlight = true;
  void signIn('keycloak', { callbackUrl: window.location.pathname });
}

/**
 * Map a browser-facing BFF error (status + `error` code only) to safe,
 * user-facing copy. The BFF forwards nothing secret, so this only ever sees a
 * numeric status and a machine-readable code.
 */
function messageForStatus(status: number, code: string | undefined): string {
  if (status === 504 || code === 'TIMEOUT') {
    return 'The request timed out. Please try again.';
  }
  if (status === 502 || code === 'NETWORK') {
    return 'We could not reach the bank. Please check your connection and try again.';
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    return 'You have made too many requests. Please wait a moment before retrying.';
  }
  return 'Something went wrong while loading. Please try again.';
}

/**
 * Perform a same-origin BFF GET with a view-level timeout (Requirement 5.5).
 * Returns a normalized shape so callers never touch raw responses. Secrets
 * cannot appear here because the BFF never forwards them.
 */
async function bffGet<T>(
  url: string,
): Promise<
  | { kind: 'ok'; data: T }
  | { kind: 'unauthenticated' }
  | { kind: 'rate-limited' }
  | { kind: 'not-found' }
  | { kind: 'error'; status: number; code?: string }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VIEW_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      // Same-origin credentials carry the HTTP-only session cookie; no token
      // is ever read in the browser.
      credentials: 'same-origin',
      signal: controller.signal,
    });

    if (res.ok) {
      const data = (await res.json()) as T;
      return { kind: 'ok', data };
    }

    if (res.status === 401) return { kind: 'unauthenticated' };
    if (res.status === 429) return { kind: 'rate-limited' };
    if (res.status === 404) return { kind: 'not-found' };

    // Read the browser-safe error envelope { status, error } when present.
    let code: string | undefined;
    try {
      const body = (await res.json()) as { error?: string };
      code = body?.error;
    } catch {
      // Non-JSON error body; fall back to the status alone.
    }
    return { kind: 'error', status: res.status, code };
  } catch (e) {
    // AbortError (timeout) and connectivity failures both surface as a generic
    // error region; the message distinguishes timeout from network.
    const isAbort = e instanceof DOMException && e.name === 'AbortError';
    return { kind: 'error', status: isAbort ? 504 : 502, code: isAbort ? 'TIMEOUT' : 'NETWORK' };
  } finally {
    clearTimeout(timer);
  }
}

export function CardDetailsClient({ cardRef }: CardDetailsClientProps) {
  const [card, setCard] = useState<RegionState<Card>>(initialRegion<Card>());

  // Load the card details (Requirement 5.1, 5.2). Retry re-issues this exact
  // same request, preserving the navigation context (Requirement 5.5).
  const loadCard = useCallback(async () => {
    setCard((prev) => ({ ...prev, status: 'loading', errorMessage: undefined }));
    const res = await bffGet<Card>(`/api/bff/cards/${encodeURIComponent(cardRef)}`);
    switch (res.kind) {
      case 'ok':
        setCard({ status: 'ok', data: res.data, canRetry: true });
        return;
      case 'unauthenticated':
        // Treat the customer as unauthenticated and route to re-authentication
        // within 2 seconds, showing NO card field values (Requirement 5.6).
        reauthenticate();
        setCard({
          status: 'error',
          data: null,
          canRetry: true,
          errorMessage: 'Your session has expired. Redirecting you to sign in…',
        });
        return;
      case 'not-found':
        // Distinct "card not found or not owned" state showing NO card field
        // values; not-owned is indistinguishable from missing (Requirement 5.4).
        setCard({ status: 'not-found', data: null, canRetry: false });
        return;
      case 'rate-limited':
        // Rate-limit message with retry disabled; no automatic retry before a
        // delay of at least 60 seconds (Requirement 5.7).
        setCard({
          status: 'error',
          data: null,
          canRetry: false,
          errorMessage: messageForStatus(429, 'RATE_LIMITED'),
        });
        return;
      case 'error':
        // Timeout / network / any other non-404/401/429 status: generic error
        // with retry that re-issues the same request; the view keeps running
        // and never crashes (Requirement 5.5).
        setCard({
          status: 'error',
          data: null,
          canRetry: true,
          errorMessage: messageForStatus(res.status, res.code),
        });
        return;
    }
  }, [cardRef]);

  // Initial load on mount. The fetch begins synchronously here so the loading
  // state is visible from first paint (Requirement 5.3), with no artificial
  // delay.
  const didInit = useRef(false);
  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    void loadCard();
  }, [loadCard]);

  return (
    <main aria-labelledby="card-details-heading">
      {/* Reached by drilling into a card from the Card_List_View, so the Cards
          destination stays active (task 10.1). */}
      <AppHeader active="cards" />

      <h1 id="card-details-heading">Card details</h1>

      {/* --- Card details region (read-only, Requirement 5.2, 5.8) --- */}
      <section aria-label="Card details" aria-busy={card.status === 'loading'}>
        {card.status === 'loading' || card.status === 'idle' ? (
          <LoadingState label="Loading card details…" />
        ) : null}

        {card.status === 'not-found' ? (
          // Distinct not-found-or-not-owned state (Requirement 5.4): no card
          // field values are shown, and no retry affordance is offered since a
          // not-owned card is indistinguishable from a missing one.
          <EmptyState
            title="Card not found"
            description="This card could not be found, or it is not available to you."
          />
        ) : null}

        {card.status === 'ok' && card.data ? (
          <dl>
            <div>
              <dt>Card reference</dt>
              {/* The backend-masked cardRef is rendered VERBATIM -- never
                  unmasked, reconstructed, or altered (Requirement 5.2). */}
              <dd data-testid="card-ref">{card.data.cardRef}</dd>
            </div>
            <div>
              <dt>Product</dt>
              <dd data-testid="card-product-code">{card.data.productCode}</dd>
            </div>
            <div>
              <dt>Reward type</dt>
              <dd data-testid="card-reward-type">{card.data.rewardType}</dd>
            </div>
            <div>
              <dt>Credit limit</dt>
              <dd data-testid="card-credit-limit">
                {formatCurrency(card.data.creditLimit, 'SGD')}
              </dd>
            </div>
            <div>
              <dt>Status</dt>
              <dd data-testid="card-status">{card.data.status}</dd>
            </div>
          </dl>
        ) : null}

        {card.status === 'error' ? (
          <ErrorState
            message={card.errorMessage}
            onRetry={() => void loadCard()}
            canRetry={card.canRetry}
          />
        ) : null}
      </section>
    </main>
  );
}
