'use client';

/**
 * AI banking-assistant chat widget (Phase 2 - read + transfer confirmation).
 *
 * A floating circular button fixed at the bottom-right of every authenticated
 * page; clicking it toggles a chat panel with a scrollable message list, a
 * text input, and a send button. All traffic goes to the SAME-ORIGIN local
 * BFF route `/api/ai/chat` (NEVER the sandbox or the model provider directly).
 * The browser never holds the OIDC access token or the Sandbox_Key - those
 * stay server-side in the BFF, exactly like the app's other sandbox calls.
 *
 * Reply rendering by `type`:
 *   - 'message'          -> assistant bubble showing `reply` (and, when a
 *                           post-confirmation outcome carries `transferResult`,
 *                           a succinct outcome line);
 *   - 'error'            -> error-styled bubble showing `reply`;
 *   - 'confirm_transfer' -> a distinct confirmation CARD (not a bubble) showing
 *                           `humanSummary` + the structured `intent` fields and
 *                           Confirm / Cancel buttons. The widget NEVER
 *                           auto-confirms, and the text input is disabled while
 *                           a card is pending so the user must choose.
 *   - anything else      -> render `reply` if present, else a generic message.
 *   - 'consent_required' -> show the blocking T&C step (not an error bubble)
 *                           so the user can agree, then retry their message.
 *
 * Consent gate (Chat Consent UI spec): before a signed-in user may chat, they
 * must agree to the assistant Terms & Conditions. On first panel open the
 * widget reads consent status via the same-origin BFF `GET /api/ai/consent`
 * (never SAFR/the backend directly). Until the user has consented the chat
 * input is hidden/disabled and a blocking T&C card is shown; "I agree" POSTs
 * `/api/ai/consent` and reveals the chat. A header "Revoke access" control
 * DELETEs consent and returns to the T&C step. Any consent-status failure
 * fails closed in the UI (a friendly error + retry; no chatting).
 *
 * Transfer-confirmation handshake:
 *   - On a `confirm_transfer` reply the opaque `confirmationToken` is kept in
 *     component state ONLY (never shown in chat text). Confirm POSTs
 *     `{ confirmation: { confirmationToken, confirmed: true }, history }` (no
 *     message) and renders the outcome `message`. Cancel makes NO confirmed
 *     call: it dismisses the card, discards the token, and shows a short
 *     "Transfer cancelled" bubble.
 *
 * Accessibility: the launcher and panel use aria labels; the panel is a
 * labelled dialog; the message list is an aria-live log; focus moves to the
 * input when the panel opens; Escape closes the panel and returns focus to the
 * launcher. Input and send are disabled while a reply is awaited or a
 * confirmation card is pending.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AssistantChatReply,
  AssistantTransferIntent,
  ChatMessage,
  TransferConfirmationDecision,
} from '@/lib/types';

/** Keep the transcript sent upstream to the most recent turns. */
const MAX_HISTORY_TURNS = 10;

/** A rendered transcript entry: a chat turn plus a display variant. */
interface DisplayMessage extends ChatMessage {
  /** 'error' renders the error-styled bubble; otherwise a normal bubble. */
  variant: 'user' | 'assistant' | 'error';
}

/**
 * A pending transfer the assistant proposed and is awaiting the user's
 * decision on. The `token` is the opaque `confirmationToken` from the
 * `confirm_transfer` reply; it lives here in state ONLY and is never rendered
 * into the visible chat text.
 */
interface PendingConfirmation {
  token: string;
  humanSummary: string;
  intent: AssistantTransferIntent;
}

/**
 * Format the structured intent amount for display, tolerating a missing
 * amount/currency (the card still renders the other fields). Never throws.
 */
function formatIntentAmount(intent: AssistantTransferIntent): string {
  if (typeof intent.amount !== 'number' || !Number.isFinite(intent.amount)) {
    return '-';
  }
  const currency = intent.currency ?? '';
  try {
    return new Intl.NumberFormat('en-SG', {
      style: 'currency',
      currency: currency || 'SGD',
    }).format(intent.amount);
  } catch {
    return currency ? intent.amount.toFixed(2) + ' ' + currency : intent.amount.toFixed(2);
  }
}

/**
 * The consent gate state (Chat Consent UI spec):
 *   - 'unknown'   -> not yet checked (initial; triggers a lazy fetch on open);
 *   - 'loading'   -> the status call is in flight (non-interactive);
 *   - 'consented' -> the user has agreed; the normal chat is shown;
 *   - 'required'  -> the user has not agreed; the blocking T&C card is shown;
 *   - 'error'     -> the status/grant call failed; fail closed with a retry.
 */
type ConsentState = 'unknown' | 'loading' | 'consented' | 'required' | 'error';

/** Map a BFF error status/code to safe, user-facing copy (shared by both paths). */
function messageForHttpError(status: number, code: string | undefined): string {
  if (status === 401) {
    return 'Your session has expired. Please sign in again to keep chatting.';
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    return 'Too many requests. Please wait a moment and try again.';
  }
  if (status === 504 || code === 'TIMEOUT') {
    return 'The assistant took too long to respond. Please try again.';
  }
  return 'Sorry, something went wrong reaching the assistant. Please try again.';
}

export function ChatWidget() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<PendingConfirmation | null>(null);

  // Consent gate state. Starts 'unknown'; the first panel open triggers a lazy
  // status fetch. `consentError` holds inline copy for a failed grant/revoke.
  const [consent, setConsent] = useState<ConsentState>('unknown');
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);

  const launcherRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const tncRef = useRef<HTMLDivElement | null>(null);

  const consented = consent === 'consented';

  // Move focus into the input when the panel opens (accessibility) - but only
  // once the user has consented, since otherwise there is no input to focus.
  useEffect(() => {
    if (open && consented) inputRef.current?.focus();
  }, [open, consented]);

  // Move focus to the T&C card when it becomes the active surface, so keyboard
  // and screen-reader users land on the consent decision (accessibility).
  useEffect(() => {
    if (open && consent === 'required') tncRef.current?.focus();
  }, [open, consent]);

  // Keep the message list scrolled to the newest turn / card.
  useEffect(() => {
    if (open && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages, open, sending, pending]);

  const closePanel = useCallback(() => {
    setOpen(false);
    launcherRef.current?.focus();
  }, []);

  const onPanelKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closePanel();
      }
    },
    [closePanel],
  );

  /**
   * Read the consent status from the same-origin BFF `GET /api/ai/consent`.
   * Sets 'loading' while in flight, then 'consented' / 'required' from the
   * `{ consented }` body, or 'error' on a 401 (re-auth needed) or any other
   * failure. Fails closed: any non-200 leaves the chat gated. Shared by the
   * first-open effect and the error-state "Try again" control.
   */
  const checkConsent = useCallback(async () => {
    setConsent('loading');
    setConsentError(null);
    try {
      const res = await fetch('/api/ai/consent', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        setConsentError(
          'Your session has expired. Please sign in again to use the assistant.',
        );
        setConsent('error');
        return;
      }
      if (!res.ok) {
        setConsentError(null);
        setConsent('error');
        return;
      }
      const data = (await res.json()) as { consented?: boolean };
      setConsent(data?.consented === true ? 'consented' : 'required');
    } catch {
      setConsentError(null);
      setConsent('error');
    }
  }, []);

  // Lazily check consent the first time the panel opens (and whenever it is
  // re-opened while still 'unknown'), so closed-widget pages make no extra
  // call (design decision: consent is fetched in the widget, not the gate).
  useEffect(() => {
    if (open && consent === 'unknown') {
      void checkConsent();
    }
  }, [open, consent, checkConsent]);

  /**
   * Grant consent via `POST /api/ai/consent`. On success reveal the chat
   * ('consented'); on failure show an inline error and stay gated ('required').
   */
  const agreeConsent = useCallback(async () => {
    if (consentBusy) return;
    setConsentBusy(true);
    setConsentError(null);
    try {
      const res = await fetch('/api/ai/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (!res.ok) {
        setConsentError(
          res.status === 401
            ? 'Your session has expired. Please sign in again to use the assistant.'
            : 'We could not record your agreement. Please try again.',
        );
        setConsent('required');
        return;
      }
      setConsent('consented');
    } catch {
      setConsentError('We could not record your agreement. Please try again.');
      setConsent('required');
    } finally {
      setConsentBusy(false);
    }
  }, [consentBusy]);

  /**
   * Decline consent locally ("Not now"): make NO call, keep the chat gated.
   * The user can agree next time or later in the same session.
   */
  const declineConsent = useCallback(() => {
    setConsentError(null);
    setConsent('required');
  }, []);

  /**
   * Revoke consent via `DELETE /api/ai/consent`. On success return to the
   * gated T&C state and clear the transcript + any pending card; on failure
   * show an inline error and leave the chat as-is.
   */
  const revokeConsent = useCallback(async () => {
    if (consentBusy) return;
    setConsentBusy(true);
    setConsentError(null);
    try {
      const res = await fetch('/api/ai/consent', {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (!res.ok && res.status !== 204) {
        setConsentError(
          res.status === 401
            ? 'Your session has expired. Please sign in again.'
            : 'We could not revoke access. Please try again.',
        );
        return;
      }
      // Return to the gated state and drop any conversation/pending card.
      setMessages([]);
      setPending(null);
      setInput('');
      setConsent('required');
    } catch {
      setConsentError('We could not revoke access. Please try again.');
    } finally {
      setConsentBusy(false);
    }
  }, [consentBusy]);

  /**
   * Build the upstream history from the current transcript: user/assistant
   * turns only (error bubbles excluded), trimmed to the last ~10 turns. The
   * confirmationToken is NEVER part of any transcript content, so it can never
   * leak into history.
   */
  const buildHistory = useCallback(
    (extra: DisplayMessage[] = []): ChatMessage[] =>
      [...messages, ...extra]
        .filter((m) => m.variant === 'user' || m.variant === 'assistant')
        .map((m) => ({ role: m.role, content: m.content }))
        .slice(-MAX_HISTORY_TURNS),
    [messages],
  );

  /**
   * Apply a successful backend reply to the transcript / pending-card state.
   * Shared by the message-send path and the confirm path so both render
   * replies identically.
   */
  const applyReply = useCallback((data: AssistantChatReply) => {
    const replyText = typeof data.reply === 'string' ? data.reply : '';

    if (data.type === 'consent_required') {
      // State drifted (e.g. consent expired/revoked server-side): show the
      // blocking T&C step rather than an error bubble, so the user can agree
      // and then retry. The user's last typed message was already optimistically
      // added to the transcript by `send`, so after agreeing they can re-type /
      // resend it (we deliberately re-prompt rather than auto-replaying, which
      // keeps the flow simple and avoids sending a stale turn).
      setConsentError(null);
      setConsent('required');
      return;
    }

    if (data.type === 'confirm_transfer') {
      // Show the proposal as a confirmation CARD (not a bubble). Keep the
      // opaque token in state only. If the backend omitted a token we cannot
      // safely confirm, so fall back to a plain assistant bubble.
      if (typeof data.confirmationToken === 'string' && data.confirmationToken.length > 0) {
        setPending({
          token: data.confirmationToken,
          humanSummary:
            data.humanSummary || replyText || 'Please review this transfer before it is made.',
          intent: data.intent ?? {},
        });
      } else {
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: replyText || 'I could not prepare that transfer. Please try again.',
            variant: 'assistant',
          },
        ]);
      }
      return;
    }

    if (data.type === 'error') {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: replyText || 'Sorry, I ran into a problem.',
          variant: 'error',
        },
      ]);
      return;
    }

    // 'message' (and any other type) -> an assistant bubble. For a
    // post-confirmation outcome the backend describes the result in `reply`;
    // when a structured `transferResult.outcome` is present we append a
    // succinct outcome line.
    let content = replyText || "I can't do that yet.";
    const outcome = data.transferResult?.outcome;
    if (typeof outcome === 'string' && outcome.length > 0) {
      content = content + '\n\nOutcome: ' + outcome;
    }
    setMessages((prev) => [
      ...prev,
      { role: 'assistant', content, variant: 'assistant' },
    ]);
  }, []);

  /**
   * POST one turn to the BFF and render the outcome. `body` is either a
   * message turn `{ message, history }` or a confirmation turn
   * `{ confirmation, history }`. Transport/HTTP errors render an error bubble
   * using the shared status->copy mapping (401 re-auth, 429 back-off,
   * 5xx/timeout). Returns nothing; all effects are state updates.
   */
  const postTurn = useCallback(
    async (body: {
      message?: string;
      confirmation?: TransferConfirmationDecision;
      history: ChatMessage[];
    }) => {
      setSending(true);
      try {
        const res = await fetch('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify(body),
        });

        if (!res.ok) {
          let code: string | undefined;
          try {
            const errBody = (await res.json()) as { error?: string };
            code = errBody?.error;
          } catch {
            // Non-JSON error body; fall back to the status alone.
          }
          setMessages((prev) => [
            ...prev,
            {
              role: 'assistant',
              content: messageForHttpError(res.status, code),
              variant: 'error',
            },
          ]);
          return;
        }

        const data = (await res.json()) as AssistantChatReply;
        applyReply(data);
      } catch {
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content:
              'We could not reach the assistant. Check your connection and try again.',
            variant: 'error',
          },
        ]);
      } finally {
        setSending(false);
      }
    },
    [applyReply],
  );

  /** Send the typed message as a normal chat turn. */
  const send = useCallback(async () => {
    const text = input.trim();
    // Guard: no empty sends, none while awaiting a reply, none while a
    // confirmation card is pending (the user must Confirm/Cancel first), and
    // none until the user has consented (the gate must be cleared first).
    if (text.length === 0 || sending || pending || !consented) return;

    const userTurn: DisplayMessage = { role: 'user', content: text, variant: 'user' };
    const history = buildHistory([userTurn]);

    // Optimistically show the user's turn and clear the input.
    setMessages((prev) => [...prev, userTurn]);
    setInput('');

    await postTurn({ message: text, history });
  }, [input, sending, pending, consented, buildHistory, postTurn]);

  /** Confirm the pending transfer: POST confirmed:true with the opaque token. */
  const confirmTransfer = useCallback(async () => {
    if (!pending || sending) return;
    const token = pending.token;
    const summary = pending.humanSummary;

    // Record the decision in the visible transcript WITHOUT the token, so
    // follow-up questions have context but the token never appears in chat.
    const decisionTurn: DisplayMessage = {
      role: 'user',
      content: 'Yes, confirm the transfer.',
      variant: 'user',
    };
    // History carries the proposal summary (as an assistant turn) + the user's
    // confirmation, so the backend/model keep context.
    const history = buildHistory([
      { role: 'assistant', content: summary, variant: 'assistant' },
      decisionTurn,
    ]);

    // Dismiss the card and show the user's decision bubble.
    setPending(null);
    setMessages((prev) => [...prev, decisionTurn]);

    await postTurn({
      confirmation: { confirmationToken: token, confirmed: true },
      history,
    });
  }, [pending, sending, buildHistory, postTurn]);

  /**
   * Cancel the pending transfer locally: make NO confirmed call, discard the
   * token, dismiss the card, and show a short cancelled bubble. (The backend
   * treats a non-confirmed decision as a no-op, so a server round-trip is
   * unnecessary.)
   */
  const cancelTransfer = useCallback(() => {
    if (!pending) return;
    setPending(null);
    setMessages((prev) => [
      ...prev,
      { role: 'assistant', content: 'Transfer cancelled.', variant: 'assistant' },
    ]);
    inputRef.current?.focus();
  }, [pending]);

  const onInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void send();
      }
    },
    [send],
  );

  // The text input is disabled while a reply is in flight OR a confirmation
  // card is pending (the user must choose Confirm/Cancel first) OR the user has
  // not consented (the consent gate must be cleared before chatting).
  const inputDisabled = sending || pending !== null || !consented;

  return (
    <>
      {/* Floating launcher - fixed bottom-right. */}
      <button
        ref={launcherRef}
        type="button"
        className="chat-launcher"
        aria-label={open ? 'Close banking assistant' : 'Open banking assistant'}
        aria-expanded={open}
        aria-controls="chat-panel"
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">{open ? '\u2715' : '\uD83D\uDCAC'}</span>
      </button>

      {open ? (
        <div
          id="chat-panel"
          className="chat-panel"
          role="dialog"
          aria-label="Banking assistant"
          aria-modal="false"
          onKeyDown={onPanelKeyDown}
        >
          <div className="chat-panel-header">
            <h2 className="chat-panel-title">Banking assistant</h2>
            <div className="chat-panel-header-actions">
              {consented ? (
                <button
                  type="button"
                  className="chat-revoke"
                  aria-label="Revoke assistant access"
                  onClick={() => void revokeConsent()}
                  disabled={consentBusy}
                >
                  {consentBusy ? 'Revoking...' : 'Revoke access'}
                </button>
              ) : null}
              <button
                type="button"
                className="chat-close"
                aria-label="Close banking assistant"
                onClick={closePanel}
              >
                <span aria-hidden="true">{'\u2715'}</span>
              </button>
            </div>
          </div>

          {/* Consent gate: loading status. */}
          {consent === 'loading' || consent === 'unknown' ? (
            <div className="chat-consent-loading" role="status">
              Checking...
            </div>
          ) : null}

          {/* Consent gate: status/grant failed - fail closed with a retry. */}
          {consent === 'error' ? (
            <div className="chat-consent-error" role="alert">
              <p>
                {consentError ??
                  'We could not check your assistant settings. Please try again.'}
              </p>
              <button
                type="button"
                className="chat-consent-retry"
                onClick={() => void checkConsent()}
              >
                Try again
              </button>
            </div>
          ) : null}

          {/* Consent gate: blocking Terms & Conditions card. */}
          {consent === 'required' ? (
            <div
              ref={tncRef}
              tabIndex={-1}
              className="chat-consent-card"
              role="group"
              aria-labelledby="chat-consent-title"
              data-testid="consent-tnc-card"
            >
              <h3 id="chat-consent-title" className="chat-consent-title">
                Before we start
              </h3>
              <p className="chat-consent-intro">
                To help you, the assistant needs your permission. With your agreement it can:
              </p>
              <ul className="chat-consent-list">
                <li>View your profile and personal details</li>
                <li>View your accounts and balances</li>
                <li>View your transactions</li>
                <li>Categorise your spending</li>
                <li>Make transfers that you confirm first</li>
              </ul>
              <p className="chat-consent-limits">
                Transfers are limited to 500 per transaction and 2,000 per day. This
                authorisation lasts 3 months and you can revoke it at any time.
              </p>
              {consentError ? (
                <p className="chat-consent-inline-error" role="alert">
                  {consentError}
                </p>
              ) : null}
              <div className="chat-consent-actions">
                <button
                  type="button"
                  className="chat-consent-agree"
                  onClick={() => void agreeConsent()}
                  disabled={consentBusy}
                >
                  {consentBusy ? 'Saving...' : 'I agree'}
                </button>
                <button
                  type="button"
                  className="chat-consent-decline"
                  onClick={declineConsent}
                  disabled={consentBusy}
                >
                  Not now
                </button>
              </div>
            </div>
          ) : null}

          {/* Normal chat - only once the user has consented. */}
          {consented ? (
          <div
            ref={listRef}
            className="chat-messages"
            role="log"
            aria-live="polite"
            aria-label="Conversation"
          >
            {messages.length === 0 && !pending ? (
              <p className="chat-empty" role="status">
                Hi! Ask me about your accounts, balances, or recent transactions.
              </p>
            ) : (
              messages.map((m, i) => (
                <div
                  key={i}
                  className={
                    'chat-bubble ' +
                    (m.variant === 'user'
                      ? 'chat-bubble-user'
                      : m.variant === 'error'
                        ? 'chat-bubble-error'
                        : 'chat-bubble-assistant')
                  }
                >
                  <span className="chat-bubble-role">
                    {m.variant === 'user' ? 'You' : 'Assistant'}
                  </span>
                  <span>{m.content}</span>
                </div>
              ))
            )}

            {/* Transfer confirmation card (distinct from a chat bubble). */}
            {pending ? (
              <div
                className="chat-confirm-card"
                role="group"
                aria-label="Confirm transfer"
                data-testid="confirm-transfer-card"
              >
                <p className="chat-confirm-title">Confirm transfer</p>
                <p className="chat-confirm-summary">{pending.humanSummary}</p>
                <dl className="chat-confirm-details">
                  <div>
                    <dt>From</dt>
                    <dd data-testid="confirm-from">{pending.intent.fromAccount ?? '-'}</dd>
                  </div>
                  <div>
                    <dt>To</dt>
                    <dd data-testid="confirm-to">{pending.intent.toAccount ?? '-'}</dd>
                  </div>
                  <div>
                    <dt>Amount</dt>
                    <dd data-testid="confirm-amount">{formatIntentAmount(pending.intent)}</dd>
                  </div>
                  {pending.intent.description ? (
                    <div>
                      <dt>Description</dt>
                      <dd data-testid="confirm-description">{pending.intent.description}</dd>
                    </div>
                  ) : null}
                </dl>
                <div className="chat-confirm-actions">
                  <button
                    type="button"
                    className="chat-confirm-yes"
                    onClick={() => void confirmTransfer()}
                    disabled={sending}
                  >
                    {sending ? 'Confirming...' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    className="chat-confirm-no"
                    onClick={cancelTransfer}
                    disabled={sending}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}

            {sending ? (
              <div className="chat-bubble chat-bubble-assistant" aria-hidden="true">
                <span className="chat-bubble-role">Assistant</span>
                <span className="chat-typing">Thinking...</span>
              </div>
            ) : null}
          </div>
          ) : null}

          {/* The input row is shown only once the user has consented, so
              chatting is impossible while the gate is loading/required/error. */}
          {consented ? (
          <form
            className="chat-input-row"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <label htmlFor="chat-input" className="sr-only">
              Message the banking assistant
            </label>
            <input
              id="chat-input"
              ref={inputRef}
              className="chat-input"
              type="text"
              autoComplete="off"
              placeholder={
                pending ? 'Choose Confirm or Cancel above...' : 'Ask about your accounts...'
              }
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onInputKeyDown}
              disabled={inputDisabled}
              aria-busy={sending}
            />
            <button
              type="submit"
              className="chat-send"
              disabled={inputDisabled || input.trim().length === 0}
            >
              {sending ? 'Sending...' : 'Send'}
            </button>
          </form>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
