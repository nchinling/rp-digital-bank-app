'use client';

/**
 * Card_Application_View form client component (task 7.1, Requirement 3).
 *
 * Renders the card-application form with a single product-code control offering
 * exactly `{ CARD_CASHBACK, CARD_MILES }` (the `CardProductCode` set), performs
 * FULL client-side validation BEFORE any request is sent (Requirement 3.2),
 * submits a valid application to the same-origin BFF (`POST /api/bff/cards`),
 * and renders the mutation outcome.
 *
 * It mirrors the reconciled open-account form pattern (field state, pure client
 * validation, the synchronous `SubmitGuard` single-flight guard, a
 * `postCardApplication` POST helper that maps a thrown `fetch` to the BFF's own
 * 504 TIMEOUT / 502 NETWORK transport statuses, outcome rendering, and
 * re-auth-once via `signIn`). The KEY DIFFERENCE is that it feeds the response
 * to the product-specific `mapProductOutcome` presentation layer (NOT the bare
 * `mapMutationOutcome`) so each forwarded `error` code renders a DISTINCT
 * `data-outcome` discriminator (Requirements 3.4, 3.5).
 *
 * Validation (Requirement 3.2): a missing, empty, or out-of-set `productCode`
 * produces a field-level error and the request is NOT sent. This mirrors the
 * server-side validator in `app/api/bff/cards/route.ts` (`INVALID_PRODUCT_CODE`)
 * so the client rejects exactly what the BFF would reject.
 *
 * Submit lifecycle:
 *   - A synchronous in-flight guard (`SubmitGuard`) ensures a repeated submit
 *     while a request is in flight issues at most one outbound `POST`, immune to
 *     React batching. The `submitting` state additionally disables the control
 *     so it is visibly disabled while in flight (Requirement 3.1, single-flight).
 *   - On a completed request the response `{ status, error?, message? }` is fed
 *     to the pure, total `mapProductOutcome` mapper to decide the outcome:
 *       201        -> success outcome showing the created Card's `cardRef`,
 *                     `productCode`, `rewardType`, `status`, and `creditLimit`
 *                     via `formatCurrency` (Requirement 3.3).
 *       400 UNKNOWN_PRODUCT / 409 DUPLICATE_PRODUCT
 *                  -> distinct outcome states that RETAIN the selection
 *                     (Requirements 3.4, 3.5).
 *       401        -> route to re-authentication via `signIn` (Requirement 3.6).
 *       429        -> rate-limit message, no auto-retry (Requirement 3.7).
 *       timeout /
 *       network /
 *       any other  -> generic retryable error, selection retained (3.8).
 *
 * On every non-success outcome the selected `productCode` is retained so the
 * customer can retry or re-choose (Requirements 3.4, 3.5, 3.8).
 *
 * Accessibility: the field has an associated `<label>`; on error it sets
 * `aria-invalid` and `aria-describedby` pointing at an inline `role="alert"`
 * message. The outcome region is rendered with `role="status"` for a success
 * outcome and `role="alert"` otherwise, and carries the stable
 * `data-outcome={presentation.dataOutcome}` discriminator.
 *
 * Data discipline: all I/O targets the same-origin `/api/bff/cards` only, never
 * the Sandbox_Gateway; no owner/identity field is ever sent in the body
 * (Requirements 3.1, 9.8).
 */

import { useCallback, useRef, useState } from 'react';
import { signIn } from 'next-auth/react';
import type { Card, CardApplicationRequest, CardProductCode } from '@/lib/types';
import {
  mapProductOutcome,
  type ProductPresentation,
} from '@/lib/transferPresentation';
import { SubmitGuard } from '@/lib/transferSubmit';
import { formatCurrency } from '@/lib/currency';

/** The card product codes the card-application form accepts (Requirement 3.2). */
const ACCEPTED_PRODUCT_CODES: readonly CardProductCode[] = ['CARD_CASHBACK', 'CARD_MILES'];

/** As-typed form values. `productCode` is kept as a free string so the
 * "missing / empty / out-of-set" rule can be enforced client-side before
 * narrowing. */
interface CardApplicationFormValues {
  productCode: string;
}

/** Field-level validation errors, keyed by field name (Requirement 3.2). */
interface CardApplicationFormErrors {
  productCode?: string;
}

const EMPTY_VALUES: CardApplicationFormValues = { productCode: '' };

/**
 * Pure client-side validation mirroring the BFF's `validateCardApplicationBody`:
 * a `productCode` that is missing, empty/whitespace-only, or not one of the
 * accepted `CardProductCode` values yields a field error. Returns an errors
 * object; an empty object means the input is valid.
 */
function validateCardApplicationForm(
  values: CardApplicationFormValues,
): CardApplicationFormErrors {
  const errors: CardApplicationFormErrors = {};

  if (
    values.productCode.trim().length === 0 ||
    !ACCEPTED_PRODUCT_CODES.includes(values.productCode as CardProductCode)
  ) {
    errors.productCode = 'Select a card product.';
  }

  return errors;
}

/** Convert validated values into the typed request body the BFF expects —
 * exactly `{ productCode }`, no owner/identity field. */
function toCardApplicationRequest(
  values: CardApplicationFormValues,
): CardApplicationRequest {
  return { productCode: values.productCode as CardProductCode };
}

/**
 * The parsed outcome of a `POST /api/bff/cards` request: the `{ status, error?,
 * message? }` shape `mapProductOutcome` consumes, plus the created `Card` body
 * when the response is a 201 success (so the success state can render its
 * fields without a second read).
 */
interface CardApplicationOutcome {
  status: number;
  error?: string;
  message?: string;
  card?: Card;
}

/** Narrow an unknown parsed JSON body into a best-effort `Card` for the success
 * render. Fields are read defensively; a missing/non-string field degrades to a
 * safe default rather than throwing. */
function parseCardBody(data: unknown): Card | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const d = data as Record<string, unknown>;
  return {
    cardRef: typeof d.cardRef === 'string' ? d.cardRef : '',
    productCode: typeof d.productCode === 'string' ? d.productCode : '',
    rewardType: d.rewardType === 'MILES' ? 'MILES' : 'CASHBACK',
    creditLimit: typeof d.creditLimit === 'number' ? d.creditLimit : 0,
    status: typeof d.status === 'string' ? d.status : '',
  };
}

/**
 * POST a validated card application to the BFF and parse the response into the
 * `{ status, error?, message?, card? }` shape the outcome mapper consumes. A
 * thrown `fetch` is mapped to the BFF's own transport statuses (504 TIMEOUT /
 * 502 NETWORK) so a client-side failure routes to the generic retryable error.
 */
async function postCardApplication(
  body: CardApplicationRequest,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<CardApplicationOutcome> {
  const doFetch = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await doFetch('/api/bff/cards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: options.signal,
    });
  } catch (e) {
    const isAbort = e instanceof DOMException && e.name === 'AbortError';
    return isAbort ? { status: 504, error: 'TIMEOUT' } : { status: 502, error: 'NETWORK' };
  }

  // Parse the body once. On 201 it is the created Card; on an error it carries
  // `{ error?, message? }`. A missing/non-JSON body is tolerated — the HTTP
  // status alone still drives the outcome.
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    parsed = undefined;
  }

  if (res.status === 201) {
    return { status: 201, card: parseCardBody(parsed) };
  }

  let error: string | undefined;
  let message: string | undefined;
  if (parsed && typeof parsed === 'object') {
    const d = parsed as { error?: unknown; message?: unknown };
    if (typeof d.error === 'string') error = d.error;
    if (typeof d.message === 'string') message = d.message;
  }

  return { status: res.status, error, message };
}

export interface CardApplicationFormProps {
  /**
   * Test/seam hook for the outbound POST. Production callers omit it and the
   * component uses the same-origin `fetch` to `/api/bff/cards`.
   */
  fetchImpl?: typeof fetch;
}

export function CardApplicationForm({ fetchImpl }: CardApplicationFormProps) {
  const [values, setValues] = useState<CardApplicationFormValues>(EMPTY_VALUES);
  const [errors, setErrors] = useState<CardApplicationFormErrors>({});
  // After the first submit attempt, re-validate live on edit so the customer
  // sees errors clear as they fix them.
  const [attempted, setAttempted] = useState(false);

  // In-flight guard: the single synchronous source of truth for "a request is
  // in flight", immune to React batching so a double submit issues one POST.
  const guardRef = useRef<SubmitGuard>(new SubmitGuard());
  const [submitting, setSubmitting] = useState(false);

  // The presentation for the latest completed request, or null before the
  // first outcome. Drives the outcome region.
  const [presentation, setPresentation] = useState<ProductPresentation | null>(null);
  // The created Card for a success outcome, or null otherwise.
  const [createdCard, setCreatedCard] = useState<Card | null>(null);

  const setProductCode = useCallback(
    (value: string) => {
      setValues((prev) => {
        const next = { ...prev, productCode: value };
        if (attempted) setErrors(validateCardApplicationForm(next));
        return next;
      });
    },
    [attempted],
  );

  /** Run one card-application request cycle, guarded to one in-flight POST. */
  const runCardApplication = useCallback(
    async (body: CardApplicationRequest) => {
      if (!guardRef.current.begin()) return;

      setSubmitting(true);
      // Clear any prior outcome so a retry does not briefly show a stale banner.
      setPresentation(null);
      setCreatedCard(null);

      try {
        const outcome = await postCardApplication(body, { fetchImpl });
        const next = mapProductOutcome(outcome);

        // 401 -> route to re-authentication rather than rendering a banner
        // (Requirement 3.6).
        if (next.requiresReauth) {
          void signIn('keycloak', { callbackUrl: '/products/cards/apply' });
          return;
        }

        setPresentation(next);

        // On success, surface the created Card's fields (Requirement 3.3) and
        // clear the selection so the control is ready for the next application.
        if (next.isSuccess) {
          setCreatedCard(outcome.card ?? null);
          setValues(EMPTY_VALUES);
          setErrors({});
          setAttempted(false);
        }
        // On every non-success outcome the selection is RETAINED (the values
        // state is untouched), satisfying Requirements 3.4, 3.5, 3.8.
      } finally {
        guardRef.current.end();
        setSubmitting(false);
      }
    },
    [fetchImpl],
  );

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setAttempted(true);

      const nextErrors = validateCardApplicationForm(values);
      setErrors(nextErrors);

      // Any violation: show the field-level error and DO NOT send the request
      // (Requirement 3.2).
      if (Object.keys(nextErrors).length > 0) return;

      void runCardApplication(toCardApplicationRequest(values));
    },
    [values, runCardApplication],
  );

  /** Retry seam for a retryable outcome: re-send the retained selection. */
  const handleRetry = useCallback(() => {
    const nextErrors = validateCardApplicationForm(values);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    void runCardApplication(toCardApplicationRequest(values));
  }, [values, runCardApplication]);

  const isError = presentation
    ? presentation.severity === 'error' || presentation.severity === 'warning'
    : false;
  const showRetry = presentation ? presentation.canRetry && !presentation.isRateLimit : false;

  return (
    <div>
      <form onSubmit={handleSubmit} noValidate aria-label="Apply for a card">
        {/* Card product — CARD_CASHBACK | CARD_MILES. */}
        <div>
          <label htmlFor="card-application-product">Card product</label>
          <select
            id="card-application-product"
            name="productCode"
            value={values.productCode}
            onChange={(e) => setProductCode(e.target.value)}
            disabled={submitting}
            aria-invalid={errors.productCode ? true : undefined}
            aria-describedby={errors.productCode ? 'card-application-product-error' : undefined}
          >
            <option value="">Select a card product</option>
            {ACCEPTED_PRODUCT_CODES.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
          {errors.productCode ? (
            <p id="card-application-product-error" role="alert">
              {errors.productCode}
            </p>
          ) : null}
        </div>

        <button type="submit" disabled={submitting}>
          {submitting ? 'Applying…' : 'Apply for card'}
        </button>
      </form>

      {presentation ? (
        <div
          role={isError ? 'alert' : 'status'}
          aria-live={isError ? 'assertive' : 'polite'}
          data-outcome={presentation.dataOutcome}
        >
          <p>
            <strong>{presentation.title}</strong>
          </p>
          <p>{presentation.message}</p>

          {/* Success: show the created Card's fields (Requirement 3.3). */}
          {presentation.isSuccess && createdCard ? (
            <dl>
              <div>
                <dt>Card reference</dt>
                <dd>{createdCard.cardRef}</dd>
              </div>
              <div>
                <dt>Product</dt>
                <dd>{createdCard.productCode}</dd>
              </div>
              <div>
                <dt>Reward type</dt>
                <dd>{createdCard.rewardType}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>{createdCard.status}</dd>
              </div>
              <div>
                <dt>Credit limit</dt>
                <dd>{formatCurrency(createdCard.creditLimit, 'SGD')}</dd>
              </div>
            </dl>
          ) : null}

          {showRetry ? (
            <button type="button" onClick={handleRetry}>
              Retry
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
