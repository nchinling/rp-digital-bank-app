# Requirements: Chat Consent UI (rp-digital-bank-app)

## Introduction
Before the AI banking assistant may act for a signed-in user, the user must agree to the
assistant Terms & Conditions. Agreement records the user's consent in SAFR (a signed
mandate, brokered by the backend). This spec adds the consent experience to the existing
chat: a blocking T&C step shown to users who have not yet opted in, a same-origin BFF
route that relays consent to the backend, and a way to revoke. It also handles the
backend's "consent required" chat signal gracefully.

Existing pieces this builds on:
- `app/components/AssistantGate.tsx` - mounts the chat for authenticated users.
- `app/components/ChatWidget.tsx` - the floating chat panel.
- `app/api/ai/chat/route.ts` + `lib/server/sandboxClient.ts` - the BFF proxy pattern.

Product decisions (fixed):
- Shown to not-yet-opted-in users when they open the chat (covers existing users like
  Alice/Bob). A dedicated settings/registration opt-in is out of scope here (added later).
- Consent authorizes all six guarded actions; transfer limit 500/txn, 2000/day; mandate
  expires in 3 months; revocable. (These values are enforced by the backend/SAFR; the UI
  presents them in the T&C copy.)

## Requirements

### Requirement 1: Consent status on opening the chat
**User story:** As a signed-in user, when I open the assistant, it should know whether I've
already agreed.

#### Acceptance Criteria
1. WHEN the user opens the chat, THE App SHALL determine the user's consent status via a
   same-origin BFF call (`GET /api/ai/consent`) that relays to the backend.
2. WHILE the status is loading, THE App SHALL show a non-interactive loading state (no chat
   input yet).
3. IF the status call fails, THE App SHALL show a friendly error with a retry, and SHALL NOT
   allow chatting (fail closed in the UI).

### Requirement 2: Blocking T&C for users who have not opted in
**User story:** As a user who hasn't agreed, I must see and accept the T&C before chatting.

#### Acceptance Criteria
1. IF the user has NOT consented, THE App SHALL show a T&C panel (inside the chat) that
   summarizes what the assistant may do (the six actions) and the transfer limits
   (500/txn, 2000/day), expiry (3 months), and that it is revocable.
2. THE chat input SHALL be disabled/hidden until the user accepts.
3. WHEN the user clicks "I agree", THE App SHALL POST `/api/ai/consent` to record consent,
   then on success reveal the normal chat input.
4. IF the user declines/closes, THE App SHALL NOT record consent and SHALL keep the chat
   gated (they can agree later next time they open it).
5. THE App SHALL NEVER call SAFR or the backend admin API directly; only same-origin BFF.

### Requirement 3: Grant consent (opt-in) via BFF
#### Acceptance Criteria
1. `POST /api/ai/consent` SHALL require a valid session (401 otherwise, no backend call).
2. It SHALL relay to the backend consent endpoint, forwarding the session's access token
   server-side (never exposed to the browser), mirroring `app/api/ai/chat/route.ts`.
3. ON success THE App SHALL treat the user as consented and allow chatting.
4. ON failure THE App SHALL show a friendly error and keep the chat gated.

### Requirement 4: Revoke consent
**User story:** As a user, I want to stop allowing the assistant.

#### Acceptance Criteria
1. THE chat SHALL offer a "Revoke assistant access" control (e.g. in the panel header or a
   small menu).
2. WHEN clicked, THE App SHALL `DELETE /api/ai/consent` via the BFF.
3. ON success THE App SHALL return the chat to the gated (not-consented) state and show the
   T&C again on next use.

### Requirement 5: Handle the backend "consent required" chat signal
**User story:** Even if state drifts, a guarded action must degrade gracefully.

#### Acceptance Criteria
1. IF a chat reply has `type === "consent_required"`, THE ChatWidget SHALL show the T&C step
   (not a raw error) and prompt the user to agree, rather than attempting the action.
2. AFTER the user agrees from that prompt, THE App SHALL allow them to retry their message.

### Requirement 6: Security and non-regression
#### Acceptance Criteria
1. The browser SHALL hold no access token or sandbox key; all consent calls go through the
   same-origin BFF (Requirements mirror the existing chat route).
2. The existing chat behavior for consented users SHALL be unchanged.
3. Existing tests SHALL remain green; new UI SHALL be accessible (labelled controls, focus
   management) consistent with the existing ChatWidget.