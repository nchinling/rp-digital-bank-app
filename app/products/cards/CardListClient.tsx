'use client';

/**
 * Card_List_View client component (Requirement 4.1-4.8, 9.1, 9.8).
 *
 * Lists the signed-in customer's cards, each row showing the pre-masked
 * `cardRef`, the `productCode`, the `rewardType` (CASHBACK or MILES), the
 * `creditLimit` via the shared Currency_Formatter, and the `status`, and
 * linking to that card's Card_Details_View at `/products/cards/[cardRef]`
 * keyed by the masked `cardRef` (Requirement 4.2).
 *
 * Masked-ref invariant (Requirement 4.3): the `cardRef` arrives PRE-MASKED
 * from the backend (all characters except the last four replaced by `*`) and
 * is rendered VERBATIM -- this view never unmasks, reconstructs, or otherwise
 * alters it. The displayed row text is the exact string from the response; the
 * link href uses `encodeURIComponent(cardRef)` only for URL safety, which does
 * not change the displayed value.
 *
 * Data access discipline (Requirement 9.8 / design "browser-to-BFF-only",
 * Property 9):
 *   - The browser ONLY ever calls the same-origin BFF endpoint:
 *       GET /api/bff/cards
 *     It NEVER talks to the Sandbox_Gateway directly. The access token and
 *     Sandbox_Key stay server-side inside the BFF.
 *
 * Per-region state machine (mirrors `DashboardClient` / `AccountDetailsClient`):
 * the single `cards` region is one of `loading` / `ok` / `empty` / `error`.
 * Shared presentational components render the loading, empty, and error states
 * (Requirement 9.1). The loading state renders from first paint -- the fetch
 * begins synchronously on mount -- which satisfies the "within 300 ms" bound
 * in Requirement 4.4 (no artificial delay).
 *
 * Error handling:
 *  - A BFF `401` routes the customer to re-authentication once per mount
 *    (Requirement 4.7).
 *  - A `429` surfaces a rate-limit message with the retry control disabled so
 *    there is no immediate auto-retry (Requirement 4.8).
 *  - A timeout / network / any other non-401/429 status renders an `ErrorState`
 *    with a retry action that re-initiates the request (Requirement 4.6). The
 *    view keeps running on error and never crashes.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { signIn } from 'next-auth/react';
import type { Card } from '@/lib/types';
import { formatCurrency } from '@/lib/currency';
import { AppHeader } from '@/app/components/AppHeader';
import { EmptyState } from '@/app/components/EmptyState';
import { ErrorState } from '@/app/components/ErrorState';
import { LoadingState } from '@/app/components/LoadingState';

/** A simple async region status for a BFF-backed fetch. */
type Status = 'idle' | 'loading' | 'ok' | 'empty' | 'error';

interface RegionState<T> {
  status: Status;
  data: T | null;
  /** Safe, user-facing error message (never raw upstream detail / secrets). */
  errorMessage?: string;
  /** False only for a 429, where retry must wait for a delay (Requirement 4.8). */
  canRetry: boolean;
}

function initialRegion<T>(): RegionState<T> {
  return { status: 'idle', data: null, canRetry: true };
}

/** View-level per-request timeout cap (Requirement 4.6 / 9.4: 10 seconds). */
const VIEW_TIMEOUT_MS = 10_000;

/**
 * One-shot guard so a 401 triggers re-authentication AT MOST ONCE per mount
 * (Requirement 4.7). Mirrors the guard in `AccountDetailsClient`: without it a
 * re-render could call `signIn` repeatedly, churning the PKCE/state cookies and
 * causing "state mismatch" errors. The redirect reloads the page, so this
 * module flag naturally resets.
 */
let reauthInFlight = false;

/**
 * Route the customer to re-authentication on a 401 (Requirement 4.7). Fires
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
 * Perform a same-origin BFF GET with a view-level timeout (Requirement 4.6).
 * Returns a normalized shape so callers never touch raw responses. Secrets
 * cannot appear here because the BFF never forwards them.
 */
async function bffGet<T>(
  url: string,
): Promise<
  | { kind: 'ok'; data: T }
  | { kind: 'unauthenticated' }
  | { kind: 'rate-limited' }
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

export function CardListClient() {
  const [cards, setCards] = useState<RegionState<Card[]>>(initialRegion<Card[]>());

  // Load the customer's cards (Requirement 4.1, 4.2).
  const loadCards = useCallback(async () => {
    setCards((prev) => ({ ...prev, status: 'loading', errorMessage: undefined }));
    const res = await bffGet<Card[]>('/api/bff/cards');
    switch (res.kind) {
      case 'ok': {
        // A successful empty array renders the empty state "no cards"
        // (Requirement 4.5); one or more cards render the list.
        const list = Array.isArray(res.data) ? res.data : [];
        if (list.length === 0) {
          setCards({ status: 'empty', data: [], canRetry: true });
          return;
        }
        setCards({ status: 'ok', data: list, canRetry: true });
        return;
      }
      case 'unauthenticated':
        // Treat the customer as unauthenticated and route to re-authentication
        // (Requirement 4.7).
        reauthenticate();
        setCards({
          status: 'error',
          data: null,
          canRetry: true,
          errorMessage: 'Your session has expired. Redirecting you to sign in…',
        });
        return;
      case 'rate-limited':
        // Rate-limit message with retry disabled; no automatic retry before a
        // delay of at least 60 seconds (Requirement 4.8).
        setCards({
          status: 'error',
          data: null,
          canRetry: false,
          errorMessage: messageForStatus(429, 'RATE_LIMITED'),
        });
        return;
      case 'error':
        // Timeout / network / any other status: generic error with retry; the
        // view keeps running and never crashes (Requirement 4.6).
        setCards({
          status: 'error',
          data: null,
          canRetry: true,
          errorMessage: messageForStatus(res.status, res.code),
        });
        return;
    }
  }, []);

  // Initial load on mount. The fetch begins synchronously here so the loading
  // state is visible from first paint (Requirement 4.4), with no artificial
  // delay.
  const didInit = useRef(false);
  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    void loadCards();
  }, [loadCards]);

  return (
    <main aria-labelledby="card-list-heading">
      {/* The Card_List_View is the Cards destination in the header nav
          (task 10.1). */}
      <AppHeader active="cards" />

      <h1 id="card-list-heading">Your cards</h1>

      <section aria-label="Card list" aria-busy={cards.status === 'loading'}>
        {cards.status === 'loading' || cards.status === 'idle' ? (
          <LoadingState label="Loading your cards…" />
        ) : null}

        {cards.status === 'empty' ? (
          <EmptyState
            title="No cards"
            description="You do not have any cards to display yet."
          />
        ) : null}

        {cards.status === 'ok' && cards.data ? (
          <ul aria-label="Cards">
            {cards.data.map((card) => (
              <li key={card.cardRef} data-testid="card-item">
                <Link href={`/products/cards/${encodeURIComponent(card.cardRef)}`}>
                  {/* The masked cardRef is rendered VERBATIM (Requirement 4.3). */}
                  <span data-testid="card-ref">{card.cardRef}</span>
                  <span>{' · '}</span>
                  <span data-testid="card-product-code">{card.productCode}</span>
                  <span>{' · '}</span>
                  <span data-testid="card-reward-type">{card.rewardType}</span>
                  <span>{' · '}</span>
                  <span data-testid="card-credit-limit">
                    {formatCurrency(card.creditLimit, 'SGD')}
                  </span>
                  <span>{' · '}</span>
                  <span data-testid="card-status">{card.status}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}

        {cards.status === 'error' ? (
          <ErrorState
            message={cards.errorMessage}
            onRetry={() => void loadCards()}
            canRetry={cards.canRetry}
          />
        ) : null}
      </section>
    </main>
  );
}
