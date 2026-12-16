'use client';

/**
 * Deposit_Product_Open_View form client component (task 6.2, Requirement 2).
 *
 * Renders the deposit-product open form with a single account-type control
 * offering EXACTLY the deposit subset `{ INVESTMENT, TREASURES }` (a strict
 * subset of `AccountType`), performs FULL client-side validation BEFORE any
 * request is sent (Requirement 2.2), submits a valid request to the same-origin
 * BFF (`POST /api/bff/accounts`), and renders the mutation outcome.
 *
 * It is a focused sibling of the reconciled open-account form
 * (`app/accounts/open/OpenAccountForm.tsx`) restricted to the two deposit
 * products, and mirrors the card-application form
 * (`app/products/cards/apply/CardApplicationForm.tsx`): it feeds the response to
 * the product-specific `mapProductOutcome` presentation layer (NOT the bare
 * `mapMutationOutcome`) so each forwarded `error` code renders a DISTINCT
 * `data-outcome` discriminator (Requirements 2.5-2.9), and parses the 201
 * response body into the created `Account` so the success state can render its
 * fields without a second read.
 *
 * Validation (Requirement 2.2): a missing or out-of-set `accountType` produces a
 * field-level error and the request is NOT sent. The form collects NO currency
 * value and sends none — the body is exactly `{ accountType }` (Requirement
 * 2.3); the gateway derives the owner from the Access_Token.
 *
 * Submit lifecycle:
 *   - A synchronous in-flight guard (`SubmitGuard`) ensures a repeated submit
 *     while a request is in flight issues at most one outbound `POST`, immune to
 *     React batching (Requirement 2.13). The `submitting` state additionally
 *     disables the control so it is visibly disabled while in flight.
 *   - On a completed request the response `{ status, error?, message? }` is fed
 *     to the pure, total `mapProductOutcome` mapper to decide the outcome:
 *       201        -> success outcome showing the created Account's
 *                     `accountNumber`, `accountType`, `status`, and `balance`
 *                     formatted via `formatCurrency(balance, currency)` using
 *                     the RETURNED `currency` (Requirements 2.4, 2.11).
 *       400 UNKNOWN_PRODUCT / 409 DUPLICATE_PRODUCT / 422 NOT_ELIGIBLE /
 *       502 MIRROR_UNAVAILABLE / 403 NO_CUSTOMER_REF
 *                  -> distinct outcome states (Requirements 2.5-2.9).
 *       401        -> route to re-authentication via `signIn` (Requirement 2.10).
 *       429        -> rate-limit message, no auto-retry (Requirement 2.12).
 *       timeout /
 *       network /
 *       any other  -> generic retryable error (Requirement 2.12).
 *
 * Accessibility: the field has an associated `<label>`; on error it sets
 * `aria-invalid` and `aria-describedby` pointing at an inline `role="alert"`
 * message. The outcome region is rendered with `role="status"` for a success
 * outcome and `role="alert"` otherwise, and carries the stable
 * `data-outcome={presentation.dataOutcome}` discriminator.
 *
 * Data discipline: all I/O targets the same-origin `/api/bff/accounts` only,
 * never the Sandbox_Gateway (Requirements 9.1, 9.8).
 */

import { useCallback, useRef, useState } from 'react';
import { signIn } from 'next-auth/react';
import type { Account, AccountType, OpenAccountRequest } from '@/lib/types';
import {
  mapProductOutcome,
  type ProductPresentation,
} from '@/lib/transferPresentation';
import { SubmitGuard } from '@/lib/transferSubmit';
import { formatCurrency } from '@/lib/currency';

/**
 * The deposit account types this form accepts — EXACTLY the subset
 * `{ INVESTMENT, TREASURES }` of `AccountType` (Requirement 2.1). Declared with
 * an explicit `AccountType[]` element type so a typo or a non-`AccountType`
 * value fails to type-check.
 */
const DEPOSIT_ACCOUNT_TYPES: readonly AccountType[] = ['INVESTMENT', 'TREASURES'];

/** As-typed form values. `accountType` is kept as a free string so the
 * "missing / out-of-set" rule can be enforced client-side before narrowing to
 * `AccountType`. */
interface DepositOpenFormValues {
  accountType: string;
}

/** Field-level validation errors, keyed by field name (Requirement 2.2). */
interface DepositOpenFormErrors {
  accountType?: string;
}

const EMPTY_VALUES: DepositOpenFormValues = { accountType: '' };

/**
 * Pure client-side validation mirroring the BFF's `validateOpenAccountBody`,
 * further restricted to the deposit subset: an `accountType` that is missing or
 * not one of `{ INVESTMENT, TREASURES }` yields a field error. Returns an
 * errors object; an empty object means the input is valid.
 */
function validateDepositOpenForm(values: DepositOpenFormValues): DepositOpenFormErrors {
  const errors: DepositOpenFormErrors = {};

  if (
    values.accountType.trim().length === 0 ||
    !DEPOSIT_ACCOUNT_TYPES.includes(values.accountType as AccountType)
  ) {
    errors.accountType = 'Select a deposit product.';
  }

  return errors;
}

/** Convert validated values into the typed request body the BFF expects —
 * exactly `{ accountType }`, no currency / customer / other field. */
function toOpenAccountRequest(values: DepositOpenFormValues): OpenAccountRequest {
  return { accountType: values.accountType as AccountType };
}

/**
 * The parsed outcome of a `POST /api/bff/accounts` request: the `{ status,
 * error?, message? }` shape `mapProductOutcome` consumes, plus the created
 * `Account` body when the response is a 201 success (so the success state can
 * render its fields without a second read).
 */
interface DepositOpenOutcome {
  status: number;
  error?: string;
  message?: string;
  account?: Account;
}

/**
 * Narrow an unknown parsed JSON body into a best-effort `Account` for the
 * success render. The wire body of `POST /accounts` is the created Account
 * `{ accountNumber, accountType, currency, balance, status }`; fields are read
 * defensively so a missing/non-matching field degrades to a safe default rather
 * than throwing. The wire `accountType` maps onto the domain `Account.type`.
 */
function parseAccountBody(data: unknown): Account | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const d = data as Record<string, unknown>;
  const type = DEPOSIT_ACCOUNT_TYPES.includes(d.accountType as AccountType)
    ? (d.accountType as AccountType)
    : 'INVESTMENT';
  return {
    accountNumber: typeof d.accountNumber === 'string' ? d.accountNumber : '',
    type,
    balance: typeof d.balance === 'number' ? d.balance : 0,
    currency: typeof d.currency === 'string' ? d.currency : '',
    status: typeof d.status === 'string' ? d.status : undefined,
  };
}

/**
 * POST a validated open-account request to the BFF and parse the response into
 * the `{ status, error?, message?, account? }` shape the outcome mapper
 * consumes. A thrown `fetch` is mapped to the BFF's own transport statuses (504
 * TIMEOUT / 502 NETWORK) so a client-side failure routes to the generic
 * retryable error.
 */
async function postOpenAccount(
  body: OpenAccountRequest,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<DepositOpenOutcome> {
  const doFetch = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await doFetch('/api/bff/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: options.signal,
    });
  } catch (e) {
    const isAbort = e instanceof DOMException && e.name === 'AbortError';
    return isAbort ? { status: 504, error: 'TIMEOUT' } : { status: 502, error: 'NETWORK' };
  }

  // Parse the body once. On 201 it is the created Account; on an error it
  // carries `{ error?, message? }`. A missing/non-JSON body is tolerated — the
  // HTTP status alone still drives the outcome.
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    parsed = undefined;
  }

  if (res.status === 201) {
    return { status: 201, account: parseAccountBody(parsed) };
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

export interface DepositProductOpenFormProps {
  /**
   * Test/seam hook for the outbound POST. Production callers omit it and the
   * component uses the same-origin `fetch` to `/api/bff/accounts`.
   */
  fetchImpl?: typeof fetch;
}

export function DepositProductOpenForm({ fetchImpl }: DepositProductOpenFormProps) {
  const [values, setValues] = useState<DepositOpenFormValues>(EMPTY_VALUES);
  const [errors, setErrors] = useState<DepositOpenFormErrors>({});
  // After the first submit attempt, re-validate live on edit so the customer
  // sees errors clear as they fix them.
  const [attempted, setAttempted] = useState(false);

  // In-flight guard: the single synchronous source of truth for "a request is
  // in flight", immune to React batching so a double submit issues one POST
  // (Requirement 2.13).
  const guardRef = useRef<SubmitGuard>(new SubmitGuard());
  const [submitting, setSubmitting] = useState(false);

  // The presentation for the latest completed request, or null before the
  // first outcome. Drives the outcome region.
  const [presentation, setPresentation] = useState<ProductPresentation | null>(null);
  // The created Account for a success outcome, or null otherwise.
  const [createdAccount, setCreatedAccount] = useState<Account | null>(null);

  const setAccountType = useCallback(
    (value: string) => {
      setValues((prev) => {
        const next = { ...prev, accountType: value };
        if (attempted) setErrors(validateDepositOpenForm(next));
        return next;
      });
    },
    [attempted],
  );

  /** Run one open-account request cycle, guarded to one in-flight POST. */
  const runOpenAccount = useCallback(
    async (body: OpenAccountRequest) => {
      if (!guardRef.current.begin()) return;

      setSubmitting(true);
      // Clear any prior outcome so a retry does not briefly show a stale banner.
      setPresentation(null);
      setCreatedAccount(null);

      try {
        const outcome = await postOpenAccount(body, { fetchImpl });
        const next = mapProductOutcome(outcome);

        // 401 -> route to re-authentication rather than rendering a banner
        // (Requirement 2.10).
        if (next.requiresReauth) {
          void signIn('keycloak', { callbackUrl: '/products/accounts/open' });
          return;
        }

        setPresentation(next);

        // On success, surface the created Account's fields (Requirements 2.4,
        // 2.11) and clear the selection so the control is ready for the next
        // open.
        if (next.isSuccess) {
          setCreatedAccount(outcome.account ?? null);
          setValues(EMPTY_VALUES);
          setErrors({});
          setAttempted(false);
        }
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

      const nextErrors = validateDepositOpenForm(values);
      setErrors(nextErrors);

      // Any violation: show the field-level error and DO NOT send the request
      // (Requirement 2.2).
      if (Object.keys(nextErrors).length > 0) return;

      void runOpenAccount(toOpenAccountRequest(values));
    },
    [values, runOpenAccount],
  );

  /** Retry seam for a retryable outcome: re-send the current selection. */
  const handleRetry = useCallback(() => {
    const nextErrors = validateDepositOpenForm(values);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    void runOpenAccount(toOpenAccountRequest(values));
  }, [values, runOpenAccount]);

  const isError = presentation
    ? presentation.severity === 'error' || presentation.severity === 'warning'
    : false;
  const showRetry = presentation ? presentation.canRetry && !presentation.isRateLimit : false;

  return (
    <div>
      <form onSubmit={handleSubmit} noValidate aria-label="Open a deposit product">
        {/* Deposit product — INVESTMENT | TREASURES. */}
        <div>
          <label htmlFor="deposit-account-type">Deposit product</label>
          <select
            id="deposit-account-type"
            name="accountType"
            value={values.accountType}
            onChange={(e) => setAccountType(e.target.value)}
            disabled={submitting}
            aria-invalid={errors.accountType ? true : undefined}
            aria-describedby={errors.accountType ? 'deposit-account-type-error' : undefined}
          >
            <option value="">Select a deposit product</option>
            {DEPOSIT_ACCOUNT_TYPES.map((accountType) => (
              <option key={accountType} value={accountType}>
                {accountType}
              </option>
            ))}
          </select>
          {errors.accountType ? (
            <p id="deposit-account-type-error" role="alert">
              {errors.accountType}
            </p>
          ) : null}
        </div>

        <button type="submit" disabled={submitting}>
          {submitting ? 'Opening…' : 'Open deposit product'}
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

          {/* Success: show the created Account's fields (Requirements 2.4, 2.11). */}
          {presentation.isSuccess && createdAccount ? (
            <dl>
              <div>
                <dt>Account number</dt>
                <dd>{createdAccount.accountNumber}</dd>
              </div>
              <div>
                <dt>Account type</dt>
                <dd>{createdAccount.type}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>{createdAccount.status}</dd>
              </div>
              <div>
                <dt>Balance</dt>
                <dd>{formatCurrency(createdAccount.balance, createdAccount.currency)}</dd>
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
