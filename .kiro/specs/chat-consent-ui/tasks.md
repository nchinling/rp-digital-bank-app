# Tasks: Chat Consent UI (rp-digital-bank-app)

- [ ] 1. Add consent types to lib/types.ts (AssistantConsentStatus; recognize 'consent_required')
  - _Requirements: 1, 5_

- [ ] 2. Add consent relays to lib/server/sandboxClient.ts (get/grant/revoke), server-side token+key
  - _Requirements: 3, 6_
  - [ ]* 2.1 Unit tests mirroring sandboxClient.test.ts (headers injected; token never exposed)

- [ ] 3. Add app/api/ai/consent/route.ts BFF (GET/POST/DELETE; requireSession; standard error envelope)
  - _Requirements: 1, 3, 4, 6_
  - [ ]* 3.1 Route tests: 401 without session; relays each verb; no secrets in response

- [ ] 4. ChatWidget: consent state machine + lazy status fetch on first open
  - _Requirements: 1_

- [ ] 5. ChatWidget: blocking T&C step (copy: six actions, 500/2000 limits, 3-month expiry, revocable) + "I agree" -> POST consent
  - _Requirements: 2, 3_

- [ ] 6. ChatWidget: revoke control -> DELETE consent -> return to T&C state
  - _Requirements: 4_

- [ ] 7. ChatWidget: handle `consent_required` reply -> show T&C step, preserve last message for retry
  - _Requirements: 5_

- [ ] 8. Gate input/send unless consented; loading + error states fail closed
  - _Requirements: 1, 2_

- [ ]* 9. Component tests (loading->T&C->agree->chat; revoke; consent_required reply) + keep existing ChatWidget tests green
  - _Requirements: 1, 2, 4, 5, 6_

- [ ] 10. Accessibility + non-regression pass (labels, focus, consented path unchanged)
  - _Requirements: 6_