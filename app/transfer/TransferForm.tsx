'use client';

/**
 * Transfer_Form client component (task 9.1, Requirement 5).
 *
 * Renders the money-transfer form with fields `fromAccount`, `toAccount`,
 * `amount`, and `description`, and performs FULL client-side validation BEFORE
 * any request is sent (Requirement 5.1-5.6). The source account is chosen from
 * the customer's own accounts, populated from the BFF (`GET /api/bff/accounts`)
 * so the "source must be owned" rule can be enforced client-side.
 *
 * Scope boundary: this task builds the form, its state, the validation logic
 * (delegated to the pure, exported `validateTransferForm`), and the account
 * selection. The actual submission (`POST /api/bff/transfers`), the in-flight
 * submit-disable guard, and outcome rendering via `TransferResultBanner` are
 * task 9.2. A clear seam is left for that: an optional `onValidSubmit` prop is
 * invoked with the validated values; when it is absent the submit is a no-op
 * (the form still runs validation and blocks invalid input). The component
 * only ever talks to same-origin `/api/bff/*`, never the sandbox directly.
 *
 * Accessibility: each field has an associated `<label>`; a field with an error
 * sets `aria-invalid` and `aria-describedby` pointing at an inline
 * `role="alert"` message so assistive technology announces it. The account
 * list has its own loading / error / empty states (reusing the shared
 * components) so the form degrades gracefully when accounts cannot be loaded.
 */

import { useCallback, useEffect, useState } from 'react';
import type { Account, Payee } from '@/lib/types';
import { LoadingState } from '@/app/components/LoadingState';
import { ErrorState } from '@/app/components/ErrorState';
import {
  MAX_DESCRIPTION_LENGTH,
  validateTransferForm,
  type TransferFormErrors,
  type TransferFormValues,
} from '@/lib/transferValidation';

/** Loading lifecycle for the owned-accounts list used by the source selector. */
type AccountsState =
  | { status: 'loading' }
  | { status: 'ready'; accounts: Account[] }
  | { status: 'error' };

/**
 * Loading lifecycle for the saved-payees list used to populate the "To account"
 * dropdown. A failed/empty load simply leaves the dropdown without payee
 * options; the "Other (enter manually)" option always lets the customer type a
 * destination account, so the form never depends on this read succeeding.
 */
type PayeesState =
  | { status: 'loading' }
  | { status: 'ready'; payees: Payee[] }
  | { status: 'error' };

/** Sentinel value for the "enter an account manually" dropdown option. */
const MANUAL_TO_ACCOUNT = '__manual__';

const EMPTY_VALUES: TransferFormValues = {
  fromAccount: '',
  toAccount: '',
  amount: '',
  description: '',
};

export interface TransferFormProps {
  /**
   * Seam for task 9.2. Invoked with the validated form values only after every
   * client-side rule passes. Task 9.1 leaves this optional; when omitted a
   * valid submission is a no-op (validation still runs and blocks invalid
   * input). Task 9.2 will supply a handler that POSTs to `/api/bff/transfers`.
   */
  onValidSubmit?: (values: TransferFormValues) => void;
  /** True while a submission started by `onValidSubmit` is in flight (9.2). */
  submitting?: boolean;
  /**
   * Optional external prefill for the "To account" field (task 8.1,
   * Requirements 5.5, 5.6 / Property 10). When the Payee_Picker selects a
   * Saved_Payee, `TransferContainer` passes that payee's destination account
   * here together with a monotonically increasing `prefillNonce`; each new
   * nonce sets `toAccount` to EXACTLY the supplied value. The nonce lets the
   * same destination be re-applied (e.g. after the customer edits the field
   * and re-selects the same payee) and keeps the field fully user-editable
   * afterwards — the prefill only applies on a nonce change, never on every
   * render. When omitted the form behaves exactly as before (no prefill).
   */
  prefillToAccount?: string;
  /** Changes whenever a new `prefillToAccount` selection should be applied. */
  prefillNonce?: number;
}

export function TransferForm({
  onValidSubmit,
  submitting = false,
  prefillToAccount,
  prefillNonce,
}: TransferFormProps) {
  const [accountsState, setAccountsState] = useState<AccountsState>({ status: 'loading' });
  const [payeesState, setPayeesState] = useState<PayeesState>({ status: 'loading' });
  // Whether the "To account" field is in manual free-text mode (the customer
  // chose "Other" in the dropdown, or a prefilled value is not a saved payee).
  const [manualToAccount, setManualToAccount] = useState(false);
  const [values, setValues] = useState<TransferFormValues>(EMPTY_VALUES);
  const [errors, setErrors] = useState<TransferFormErrors>({});
  // Whether a submit has been attempted; after the first attempt we re-validate
  // live on edit so the customer sees errors clear as they fix them.
  const [attempted, setAttempted] = useState(false);

  /**
   * Load the customer's owned accounts from the BFF (same-origin, never the
   * gateway). Extracted so the error state's retry can re-run it.
   */
  const loadAccounts = useCallback(async () => {
    setAccountsState({ status: 'loading' });
    try {
      const res = await fetch('/api/bff/accounts', {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        setAccountsState({ status: 'error' });
        return;
      }
      const data = (await res.json()) as Account[];
      setAccountsState({ status: 'ready', accounts: Array.isArray(data) ? data : [] });
    } catch {
      setAccountsState({ status: 'error' });
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  /**
   * Load the customer's saved payees from the BFF (same-origin) to populate the
   * "To account" dropdown. A failure is non-fatal: the dropdown simply offers
   * no saved payees and the customer can still enter an account manually.
   */
  const loadPayees = useCallback(async () => {
    setPayeesState({ status: 'loading' });
    try {
      const res = await fetch('/api/bff/payees', {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        setPayeesState({ status: 'error' });
        return;
      }
      const data = (await res.json()) as Payee[];
      setPayeesState({ status: 'ready', payees: Array.isArray(data) ? data : [] });
    } catch {
      setPayeesState({ status: 'error' });
    }
  }, []);

  useEffect(() => {
    void loadPayees();
  }, [loadPayees]);

  const ownedAccounts =
    accountsState.status === 'ready' ? accountsState.accounts : undefined;

  const savedPayees = payeesState.status === 'ready' ? payeesState.payees : [];

  /** Update one field, and re-validate live once a submit has been attempted. */
  const setField = useCallback(
    <K extends keyof TransferFormValues>(field: K, value: TransferFormValues[K]) => {
      setValues((prev) => {
        const next = { ...prev, [field]: value };
        if (attempted) {
          setErrors(validateTransferForm(next, ownedAccounts));
        }
        return next;
      });
    },
    [attempted, ownedAccounts],
  );

  /**
   * Apply an external "To account" prefill when a new Payee_Picker selection
   * arrives (keyed on `prefillNonce` so it fires once per selection, not on
   * every render). The field stays fully editable afterwards. When a submit
   * has already been attempted, re-validate live so the destination error
   * clears as the prefill fills it (Requirements 5.5, 5.6 / Property 10).
   */
  useEffect(() => {
    if (prefillNonce === undefined || prefillToAccount === undefined) return;
    // If the prefilled destination is not one of the saved payees, drop into
    // manual mode so the value is still shown and editable.
    const isSavedPayee = savedPayees.some(
      (p) => p.destinationAccount === prefillToAccount,
    );
    setManualToAccount(!isSavedPayee);
    setValues((prev) => {
      const next = { ...prev, toAccount: prefillToAccount };
      if (attempted) {
        setErrors(validateTransferForm(next, ownedAccounts));
      }
      return next;
    });
    // `attempted` / `ownedAccounts` are read for live re-validation but the
    // prefill is intentionally driven solely by a change in `prefillNonce`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillNonce]);

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setAttempted(true);

      const nextErrors = validateTransferForm(values, ownedAccounts);
      setErrors(nextErrors);

      // Any violation: show field-level errors and DO NOT send the request
      // (Requirement 5.1-5.6).
      if (Object.keys(nextErrors).length > 0) return;

      // Valid: hand off to the submission seam (task 9.2). When no handler is
      // wired yet, this is intentionally a no-op.
      onValidSubmit?.(values);
    },
    [values, ownedAccounts, onValidSubmit],
  );

  const descriptionLength = values.description.length;

  return (
    <form onSubmit={handleSubmit} noValidate aria-label="Transfer money">
      {/* Source account — chosen from the customer's own accounts. */}
      <div>
        <label htmlFor="transfer-from">From account</label>
        {accountsState.status === 'loading' ? (
          <LoadingState label="Loading your accounts…" />
        ) : accountsState.status === 'error' ? (
          <ErrorState
            message="We couldn't load your accounts. Please try again."
            onRetry={() => void loadAccounts()}
          />
        ) : accountsState.accounts.length === 0 ? (
          <p role="status">You have no accounts available to transfer from.</p>
        ) : (
          <select
            id="transfer-from"
            name="fromAccount"
            value={values.fromAccount}
            onChange={(e) => setField('fromAccount', e.target.value)}
            disabled={submitting}
            aria-invalid={errors.fromAccount ? true : undefined}
            aria-describedby={errors.fromAccount ? 'transfer-from-error' : undefined}
          >
            <option value="">Select a source account</option>
            {accountsState.accounts.map((account) => (
              <option key={account.accountNumber} value={account.accountNumber}>
                {account.accountNumber} · {account.type} · {account.currency}{' '}
                {account.balance.toFixed(2)}
              </option>
            ))}
          </select>
        )}
        {errors.fromAccount ? (
          <p id="transfer-from-error" role="alert">
            {errors.fromAccount}
          </p>
        ) : null}
      </div>

      {/* Destination account — choose a saved payee from the dropdown, or pick
          "Other" to enter an account number manually. Either way the submitted
          value is `toAccount`, so validation is unchanged. */}
      <div>
        <label htmlFor="transfer-to">To account</label>
        <select
          id="transfer-to"
          name="toAccountSelect"
          value={manualToAccount ? MANUAL_TO_ACCOUNT : values.toAccount}
          onChange={(e) => {
            const selected = e.target.value;
            if (selected === MANUAL_TO_ACCOUNT) {
              // Switch to manual entry and clear any saved-payee value so the
              // text input starts empty.
              setManualToAccount(true);
              setField('toAccount', '');
            } else {
              setManualToAccount(false);
              setField('toAccount', selected);
            }
          }}
          disabled={submitting}
          aria-invalid={errors.toAccount ? true : undefined}
          aria-describedby={errors.toAccount ? 'transfer-to-error' : undefined}
        >
          <option value="">Select a saved payee</option>
          {savedPayees.map((payee) => (
            <option key={payee.id} value={payee.destinationAccount}>
              {payee.label} · {payee.destinationAccount}
            </option>
          ))}
          <option value={MANUAL_TO_ACCOUNT}>Other (enter account manually)…</option>
        </select>

        {/* Manual destination-account entry, shown only when "Other" is chosen
            (or a prefilled value is not a saved payee). */}
        {manualToAccount ? (
          <input
            id="transfer-to-manual"
            name="toAccount"
            type="text"
            inputMode="text"
            autoComplete="off"
            placeholder="Enter destination account number"
            value={values.toAccount}
            onChange={(e) => setField('toAccount', e.target.value)}
            disabled={submitting}
            aria-label="Destination account number"
            aria-invalid={errors.toAccount ? true : undefined}
            aria-describedby={errors.toAccount ? 'transfer-to-error' : undefined}
            style={{ marginTop: '8px' }}
          />
        ) : null}

        {errors.toAccount ? (
          <p id="transfer-to-error" role="alert">
            {errors.toAccount}
          </p>
        ) : null}
      </div>

      {/* Amount — validated as typed text (numeric, > 0, in range, <=2 dp). */}
      <div>
        <label htmlFor="transfer-amount">Amount</label>
        <input
          id="transfer-amount"
          name="amount"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={values.amount}
          onChange={(e) => setField('amount', e.target.value)}
          disabled={submitting}
          aria-invalid={errors.amount ? true : undefined}
          aria-describedby={errors.amount ? 'transfer-amount-error' : undefined}
        />
        {errors.amount ? (
          <p id="transfer-amount-error" role="alert">
            {errors.amount}
          </p>
        ) : null}
      </div>

      {/* Description — optional, 0..140 chars. */}
      <div>
        <label htmlFor="transfer-description">Description (optional)</label>
        <textarea
          id="transfer-description"
          name="description"
          value={values.description}
          onChange={(e) => setField('description', e.target.value)}
          disabled={submitting}
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={
            errors.description ? 'transfer-description-error' : 'transfer-description-hint'
          }
        />
        <p id="transfer-description-hint">
          {descriptionLength}/{MAX_DESCRIPTION_LENGTH}
        </p>
        {errors.description ? (
          <p id="transfer-description-error" role="alert">
            {errors.description}
          </p>
        ) : null}
      </div>

      <button type="submit" disabled={submitting}>
        {submitting ? 'Sending…' : 'Send transfer'}
      </button>
    </form>
  );
}
