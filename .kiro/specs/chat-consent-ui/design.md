# Design: Chat Consent UI (rp-digital-bank-app)

## Overview
Add a consent gate to the existing assistant chat. The gate checks consent status on open,
shows a blocking T&C step for users who have not opted in, records consent via a new
same-origin BFF route, supports revoke, and handles a backend `consent_required` chat
reply. No direct SAFR/backend-admin calls from the browser; everything goes through the BFF
(mirroring `app/api/ai/chat/route.ts`).

## Components

### lib/server/sandboxClient.ts - add consent relays
Add functions mirroring `chatWithAssistant`:
- `getAssistantConsent()` -> GET {SANDBOX_API_BASE_URL}/ai/consent (bearer + X-Sandbox-Key server-side)
- `grantAssistantConsent()` -> POST {SANDBOX_API_BASE_URL}/ai/consent
- `revokeAssistantConsent()` -> DELETE {SANDBOX_API_BASE_URL}/ai/consent
Each returns the same typed outcome union used by chatWithAssistant (OK/UNAUTHENTICATED/
RATE_LIMITED/ERROR) so the route maps them consistently. Never expose token/key.

### app/api/ai/consent/route.ts - new BFF route
- `GET`    -> requireSession; getAssistantConsent(); forward `{ consented, expiresAt? }`.
- `POST`   -> requireSession; grantAssistantConsent(); forward result.
- `DELETE` -> requireSession; revokeAssistantConsent(); forward result.
- `dynamic = 'force-dynamic'`, `runtime = 'nodejs'`. Same error envelope + status mapping as
  the chat route (401/429/504/502). No body needed for POST/DELETE (identity from session).

### lib/types.ts - additions
- `AssistantConsentStatus { consented: boolean; expiresAt?: string }`.
- Extend `AssistantChatReply.type` usage to recognize `'consent_required'` (it is already a
  string; add a typed literal/handling).

### app/components/AssistantGate.tsx - fetch consent, pass down
Currently renders `<ChatWidget/>` when authenticated. Change: keep that, but the consent
state is owned by the ChatWidget (lazy: only fetch when the panel is first opened, to avoid
a consent call on every page load). DECISION: fetch consent lazily inside ChatWidget on first
open, not in AssistantGate, so closed-widget pages make no extra call. AssistantGate stays as-is.

### app/components/ChatWidget.tsx - consent gate + T&C step + revoke
State additions: `consent: 'unknown' | 'loading' | 'consented' | 'required' | 'error'`.
- On first panel open (or when `consent === 'unknown'`), call `GET /api/ai/consent`:
  - consented -> `consented` (normal chat).
  - not consented -> `required` (show T&C step).
  - failure -> `error` (retry control; chat gated).
- T&C step (shown when `consent === 'required'`): a card summarizing the six actions, the
  500/txn + 2000/day limits, 3-month expiry, revocable; an "I agree" button and a dismiss.
  - "I agree" -> POST /api/ai/consent -> on OK set `consented` and reveal input; on failure
    show an error and stay gated.
- Input + send are disabled unless `consent === 'consented'`.
- Revoke control in the panel header: DELETE /api/ai/consent -> set `required` (T&C returns).
- `consent_required` reply handling: if `applyReply` sees `type === 'consent_required'`, set
  `consent = 'required'` and show the T&C step (instead of an error bubble); keep the user's
  last message so they can retry after agreeing.
Accessibility: the T&C card is a labelled group; focus moves to it when shown; buttons are
labelled; mirrors existing ChatWidget patterns.

## Error handling
- All failures degrade to a gated chat with a friendly message + retry. Never allow chatting
  when consent is unknown/unavailable (fail closed in the UI). The backend/SAFR is the real
  enforcement; the UI gate is for UX.

## Testing strategy (vitest + testing-library, mirroring ChatWidget.test.tsx)
- Status loading -> T&C shown when not consented; input hidden until agree.
- "I agree" POSTs consent and reveals input on success; error path keeps gate.
- Revoke returns to T&C state.
- A `consent_required` chat reply shows the T&C step, not an error bubble.
- BFF route: 401 without session; relays GET/POST/DELETE; no token in responses.
- Keep existing ChatWidget tests green (consented path unchanged).