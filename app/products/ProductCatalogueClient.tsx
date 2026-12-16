'use client';

/**
 * Product_Catalogue_View client component (Requirement 1).
 *
 * Lists the four confirmed live bank products returned by the Sandbox_Gateway
 * `GET /catalogue` endpoint so the customer can decide which account or card to
 * open.
 *
 * Data access discipline (Requirement 9.8 / design "browser-to-BFF-only",
 * Property 9):
 *   - The browser ONLY ever calls the same-origin BFF endpoint
 *       GET /api/bff/catalogue
 *     It NEVER talks to the Sandbox_Gateway directly. The Access_Token and
 *     Sandbox_Key stay server-side inside the BFF (Requirement 6).
 *
 * Fetch strategy: a client component (not a server component) is used so the
 * view can present distinct loading / empty / rate-limit / error states with a
 * working retry and re-fetch in place without a full navigation, following the
 * canonical `RegionState` machine from `DashboardClient` / `AccountDetailsClient`.
 *
 * Per-region state machine: the single `catalogue` region is one of
 * `loading | ok | empty | error`. The fetch begins synchronously on mount so
 * the loading state is visible from first paint (satisfying the 300 ms bound in
 * Requirement 1.6 with no artificial delay).
 *
 * Presentation (Requirement 1.2-1.5):
 *  - For each entry, `displayName` and `category` are always rendered.
 *  - `rewardType` is rendered ONLY when present, otherwise omitted with no error.
 *  - `eligibilityThreshold` is rendered ONLY when present, formatted by the
 *    shared `formatCurrency(threshold, 'SGD')` as a two-decimal SGD amount, and
 *    otherwise omitted with no error.
 *  - Each DEPOSIT_ACCOUNT entry links to the Deposit_Product_Open_View
 *    (`/products/accounts/open`) and each CREDIT_CARD entry links to the
 *    Card_Application_View (`/products/cards/apply`).
 *
 * Error handling:
 *  - Zero entries -> EmptyState "no products available" (Requirement 1.7).
 *  - A non-array / malformed body, timeout, network failure, or any other
 *    non-401/429 status -> ErrorState with a retry that re-initiates the
 *    request (Requirements 1.8, 1.9).
 *  - A BFF `401` -> treat the customer as unauthenticated and route to
 *    re-authentication, once per mount (Requirement 1.10).
 *  - A BFF `429` -> rate-limit message with the retry control disabled and no
 *    auto-retry before at least 60 seconds (Requirement 1.11).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { signIn } from 'next-auth/react';
import type { ProductCatalogueEntry } from '@/lib/types';
import { formatCurrency } from '@/lib/currency';
import { AppHeader } from '@/app/components/AppHeader';
import { LoadingState } from '@/app/components/LoadingState';
import { ErrorState } from '@/app/components/ErrorState';
import { EmptyState } from '@/app/components/EmptyState';

/** A per-region fetch status. */
type RegionStatus = 'loading' | 'ok' | 'empty' | 'error';

interface RegionState<T> {
  status: RegionStatus;
  data?: T;
  /** Safe, user-facing error message (never raw upstream detail / secrets). */
  errorMessage?: string;
  /** False only for a 429, where retry must wait for a delay (Requirement 1.11). */
  canRetry: boolean;
}

const INITIAL: RegionState<ProductCatalogueEntry[]> = { status: 'loading', canRetry: true };

/** View-level per-request timeout cap (Requirement 1.9 / 9.4: 10 seconds). */
const VIEW_TIMEOUT_MS = 10_000;

/**
 * One-shot guard so a 401 triggers re-authentication AT MOST ONCE per mount
 * (Requirement 1.10). Mirrors the guard in `AccountDetailsClient`: without it a
 * re-render could call `signIn` repeatedly, churning the PKCE/state cookies and
 * causing "state mismatch" errors. The redirect reloads the page, so this
 * module flag naturally resets.
 */
let reauthInFlight = false;

/** Route the customer to re-authentication on a 401 (fires only once per load). */
function reauthenticate(): void {
  if (reauthInFlight) return;
  reauthInFlight = true;
  void signIn('keycloak', { callbackUrl: '/products' });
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
    return 'We could not reach the service. Please check your connection and try again.';
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    return 'You have made too many requests. Please wait a moment before retrying.';
  }
  return 'Something went wrong loading the product catalogue. Please try again.';
}

/**
 * Perform a same-origin BFF GET with a view-level timeout (Requirement 1.9).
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

/**
 * Resolve the open/apply destination for a catalogue entry by its category
 * (Requirement 1 + design): DEPOSIT_ACCOUNT -> Deposit_Product_Open_View,
 * CREDIT_CARD -> Card_Application_View.
 */
function entryHref(entry: ProductCatalogueEntry): string {
  return entry.category === 'CREDIT_CARD' ? '/products/cards/apply' : '/products/accounts/open';
}

/** Human-readable call to action per category. */
function entryCta(entry: ProductCatalogueEntry): string {
  return entry.category === 'CREDIT_CARD' ? 'Apply for this card' : 'Open this account';
}

export function ProductCatalogueClient() {
  const [catalogue, setCatalogue] = useState<RegionState<ProductCatalogueEntry[]>>(INITIAL);

  /** Load the product catalogue region (Requirement 1.1). */
  const loadCatalogue = useCallback(async () => {
    setCatalogue((prev) => ({ ...prev, status: 'loading', errorMessage: undefined }));
    const res = await bffGet<ProductCatalogueEntry[]>('/api/bff/catalogue');
    switch (res.kind) {
      case 'ok':
        // A non-array / malformed body is treated as an error state with retry
        // (Requirement 1.8); the BFF normally degrades a bad body to [], but
        // this view guards defensively so a non-array can never render as a
        // (mis)empty list.
        if (!Array.isArray(res.data)) {
          setCatalogue({
            status: 'error',
            canRetry: true,
            errorMessage: messageForStatus(502, undefined),
          });
          return;
        }
        if (res.data.length === 0) {
          setCatalogue({ status: 'empty', data: [], canRetry: true });
          return;
        }
        setCatalogue({ status: 'ok', data: res.data, canRetry: true });
        return;
      case 'unauthenticated':
        // Treat the customer as unauthenticated and route to re-authentication
        // (Requirement 1.10).
        reauthenticate();
        setCatalogue({
          status: 'error',
          canRetry: true,
          errorMessage: 'Your session has expired. Redirecting you to sign in…',
        });
        return;
      case 'rate-limited':
        // Rate-limit message with retry disabled; no automatic retry before a
        // delay of at least 60 seconds (Requirement 1.11).
        setCatalogue({
          status: 'error',
          canRetry: false,
          errorMessage: messageForStatus(429, 'RATE_LIMITED'),
        });
        return;
      case 'error':
        // Malformed body / timeout / network / any other status: generic error
        // with retry; the view keeps running and never crashes (Requirements
        // 1.8, 1.9).
        setCatalogue({
          status: 'error',
          canRetry: true,
          errorMessage: messageForStatus(res.status, res.code),
        });
        return;
    }
  }, []);

  // Initial load on mount. The fetch begins synchronously here so the loading
  // state is visible from first paint (Requirement 1.6), with no artificial
  // delay.
  const didInit = useRef(false);
  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    void loadCatalogue();
  }, [loadCatalogue]);

  return (
    <main aria-labelledby="catalogue-heading">
      {/* Shared navigation + single logout control. The catalogue is the
          Products destination in the header nav (task 10.1). */}
      <AppHeader active="products" />

      <header>
        <h1 id="catalogue-heading">Available products</h1>
      </header>

      <section aria-labelledby="catalogue-heading" aria-busy={catalogue.status === 'loading'}>
        {catalogue.status === 'loading' ? (
          <LoadingState label="Loading available products…" />
        ) : catalogue.status === 'error' ? (
          <ErrorState
            message={catalogue.errorMessage}
            canRetry={catalogue.canRetry}
            onRetry={() => void loadCatalogue()}
            retryLabel="Retry loading products"
          />
        ) : catalogue.status === 'empty' ? (
          <EmptyState
            title="No products available"
            description="There are no bank products available to you at this time."
          />
        ) : catalogue.data ? (
          <ul aria-label="Product catalogue">
            {catalogue.data.map((entry) => (
              <li key={entry.productCode} data-testid="product-item">
                <Link href={entryHref(entry)}>
                  <span data-testid="product-display-name">{entry.displayName}</span>
                  <span>{' · '}</span>
                  <span data-testid="product-category">{entry.category}</span>
                  {entry.rewardType ? (
                    <>
                      <span>{' · '}</span>
                      <span data-testid="product-reward-type">{entry.rewardType}</span>
                    </>
                  ) : null}
                  {entry.eligibilityThreshold !== undefined ? (
                    <>
                      <span>{' · '}</span>
                      <span data-testid="product-eligibility-threshold">
                        {formatCurrency(entry.eligibilityThreshold, 'SGD')}
                      </span>
                    </>
                  ) : null}
                  <span>{' · '}</span>
                  <span>{entryCta(entry)}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </main>
  );
}
