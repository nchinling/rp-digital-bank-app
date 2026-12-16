# Implementation Plan: New Bank Products UI

## Overview

This plan implements the **new bank products** client layer on top of the existing v1 Banking_App (`customer-banking-app`) and the `banking-app-realism` layer: a Product_Catalogue_View over the four live products, a Deposit_Product_Open_View (INVESTMENT / TREASURES), a Card_Application_View (CARD_CASHBACK / CARD_MILES), a Card_List_View, and a Card_Details_View, plus the Requirement 7 reconciliation of the existing account-opening path with the **confirmed** `POST /accounts` contract.

The backend contract consumed here is **live and confirmed** (there are no ASSUMED paths): `GET /catalogue`, `POST /accounts` (reconciled), `POST /cards`, `GET /cards`, `GET /cards/{cardRef}`. The Banking_App stays a pure HTTP client — the Browser_Client never holds the Access_Token or Sandbox_Key, every new data need is served by a same-origin `/api/bff/*` route, and every outbound call flows through the single `lib/server/sandboxClient.ts` choke point and the shared `app/api/bff/_lib/respond.ts` helpers (`requireSession`, `respondFromResult`, `respondFromMutationResult`).

Work proceeds bottom-up and each step ends integrated: (1) the domain types are extended/reshaped first (`AccountType`, `OpenAccountRequest`, the new catalogue/card types) as the single source of truth; (2) the new `sandboxClient` wrappers with defensive wire↔domain mappers (`getCatalogue`, `createCard`, `listCards`, `getCard`) plus the reconciled `createAccount`; (3) the shared `PRODUCT_ERROR_COPY` per-error-code presentation layer over the existing total `mapMutationOutcome`; (4) the new and reconciled BFF routes with server-side validation; (5) the five client views following the `DashboardClient` / `AccountDetailsClient` / `OpenAccountForm` patterns, plus the reconciled `OpenAccountForm`; (6) the property-based tests for the ten correctness properties and the enumerated example/integration tests; and (7) navigation wiring so no new view is orphaned.

Tests are written alongside each unit. Property-based tests (Vitest + fast-check, ≥ 100 iterations, tagged `Feature: new-bank-products-ui, Property {N}: {property_text}`) cover the presentation-fidelity, validation, outcome-mapping, and security-critical paths (Properties 1–10); example/integration tests (Vitest + React Testing Library + MSW) cover per-view loading/empty/error states and status coverage. No test issues a request to the live Sandbox_Gateway, and the suite does not depend on the backend repository.

## Tasks

- [x] 1. Reconcile and extend the domain types in `lib/types.ts`
  - [x] 1.1 Reconcile `AccountType` and `OpenAccountRequest`
    - Extend the `AccountType` union to exactly `'SAVINGS' | 'CURRENT' | 'INVESTMENT' | 'TREASURES'` so `Account.type` and the existing `mapAccount` mapper accept all four values and no other value type-checks
    - Reshape `OpenAccountRequest` to exactly one field `{ accountType: AccountType }`, removing the obsolete `currency` field so no call site can send it
    - Keep the module server+client safe with no secrets
    - _Requirements: 7.1, 7.2_

  - [x] 1.2 Add the new product-catalogue and card domain types
    - Add `ProductCategory` (`'DEPOSIT_ACCOUNT' | 'CREDIT_CARD'`), `RewardType` (`'CASHBACK' | 'MILES'`), and `ProductCatalogueEntry` (`productCode`, `displayName`, `category`, optional `rewardType`, optional `eligibilityThreshold`)
    - Add `Card` (`cardRef`, `productCode`, `rewardType`, `creditLimit`, `status`), `CardProductCode` (`'CARD_CASHBACK' | 'CARD_MILES'`), and `CardApplicationRequest` (exactly `{ productCode: CardProductCode }`)
    - Document `cardRef` as pre-masked and `eligibilityThreshold` as SGD 2dp (TREASURES only); keep both optional catalogue fields optional
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 3.1, 3.2, 4.2, 4.3, 5.2_

  - [ ]* 1.3 Write type-check regression tests for the Requirement 7 reconciliation
    - Assert via type-level tests that `AccountType` is exactly the four values and `OpenAccountRequest` is exactly `{ accountType }` with no `currency` field (compile-time rejection of a fifth value and of a `currency` field)
    - _Requirements: 7.1, 7.2, 10.8_

- [x] 2. New `sandboxClient` wrappers and defensive wire↔domain mappers
  - [x] 2.1 Add the `WireCatalogueEntry` / `WireCard` wire types and the `mapCatalogueEntry` / `mapCard` mappers
    - In `lib/server/sandboxClient.ts`, add `WireCatalogueEntry` and `WireCard` interfaces (every field optional) following the existing `WireAccount` pattern
    - Implement total, defensive `mapCatalogueEntry` (coerce `category`→`ProductCategory`, `rewardType`→`RewardType?`, keep `eligibilityThreshold` only when a finite number) and `mapCard` (coerce `rewardType`→`RewardType`, `creditLimit`→number defaulting 0, pass `cardRef` through verbatim — never unmask/alter); a null/non-object element yields an empty-stringed/zeroed value rather than throwing
    - _Requirements: 1.5, 4.3, 7.1_

  - [x] 2.2 Add `getCatalogue` and the reconciled `createAccount`
    - Implement `getCatalogue(deps?)` → `GET /catalogue` via `sandboxFetch`, mapping each element through `mapCatalogueEntry` and degrading a non-array OK payload to `[]` via the existing `mapResult` + `Array.isArray` guard
    - Reconcile `createAccount(body: OpenAccountRequest, deps?)` → `POST /accounts` to JSON-encode exactly `{ accountType }` (no `currency`, no customer-reference, no other field); map the OK payload through the existing `mapAccount`
    - Thread `deps` for testability
    - _Requirements: 1.1, 2.1, 2.3, 7.3_

  - [x] 2.3 Add `createCard`, `listCards`, and `getCard`
    - Implement `createCard(body: CardApplicationRequest, deps?)` → `POST /cards` encoding exactly `{ productCode }` and mapping the OK payload through `mapCard`
    - Implement `listCards(deps?)` → `GET /cards` mapping each element through `mapCard` and degrading a non-array OK payload to `[]`
    - Implement `getCard(cardRef, deps?)` → `GET /cards/{cardRef}`, `encodeURIComponent`-encoding the path segment (as `getAccount` does) and mapping the OK payload through `mapCard`; let an upstream 404 `CARD_NOT_FOUND` flow through unchanged
    - Thread `deps` for testability
    - _Requirements: 3.1, 4.1, 5.1_

  - [ ]* 2.4 Write unit tests for the wire↔domain mappers
    - Assert `mapCatalogueEntry` keeps `rewardType`/`eligibilityThreshold` only when present and coerces unknown `category`/`rewardType` to a safe default without throwing; assert `mapCard` leaves `cardRef` byte-for-byte and zeroes a missing `creditLimit`; assert both mappers tolerate a null/non-object input
    - _Requirements: 1.5, 4.3_

  - [ ]* 2.5 Write property test for outbound POST body shape
    - **Property 4: Outbound POST body shape**
    - **Validates: Requirements 2.1, 2.3, 3.1, 6.5, 7.3, 7.7**
    - Generate arbitrary accepted selections; assert the outbound `POST /accounts` body equals `{ accountType }` (no `currency`/customer/other field) and the outbound `POST /cards` body equals `{ productCode }` (no owner/identity field)
    - Tag: `Feature: new-bank-products-ui, Property 4: Outbound POST body shape`; ≥ 100 iterations
    - _Requirements: 2.1, 2.3, 3.1, 6.5, 7.3, 7.7 ; Properties: P4_

  - [ ]* 2.6 Write property test for credential confinement on the new sandboxClient paths
    - **Property 7: Credential confinement for the new BFF routes**
    - **Validates: Requirements 6.2, 6.3, 6.4, 6.7, 10.6**
    - Drive each new function with fake `deps` (token/config/fetch) over arbitrary upstream statuses and `Error_Body` payloads; assert no Access_Token/Sandbox_Key/raw-upstream-header ever appears in the result, only `status` + `error` are forwarded, and the missing-credential path issues no outbound call and returns a 401–403 code
    - Tag: `Feature: new-bank-products-ui, Property 7: Credential confinement for the new BFF routes`; ≥ 100 iterations
    - _Requirements: 6.2, 6.3, 6.4, 6.7, 10.6 ; Properties: P7_

  - [ ]* 2.7 Write property test for header injection and client-header ignore
    - **Property 8: Header injection and client-header ignore on the new routes**
    - **Validates: Requirements 6.1, 6.6**
    - Over each new route/method and arbitrary client-supplied `Authorization` / `X-Sandbox-Key` headers, assert the outbound (mocked) request carries the server-side credentials (and `Content-Type: application/json` for bodied requests), never the client-supplied values
    - Tag: `Feature: new-bank-products-ui, Property 8: Header injection and client-header ignore on the new routes`; ≥ 100 iterations
    - _Requirements: 6.1, 6.6 ; Properties: P8_

- [x] 3. Shared per-error-code presentation layer
  - [x] 3.1 Add the `PRODUCT_ERROR_COPY` lookup over `mapMutationOutcome`
    - In `lib/transferPresentation.ts` (or a sibling module), add a pure `PRODUCT_ERROR_COPY` table keyed by the forwarded `error` code — `UNKNOWN_PRODUCT`, `DUPLICATE_PRODUCT`, `NOT_ELIGIBLE`, `MIRROR_UNAVAILABLE`, `NO_CUSTOMER_REF`, `CARD_NOT_FOUND` — each supplying a distinct title/message, with an unknown code falling back to the mapper's generic copy so the mapping stays total
    - Layer this copy selection on top of the existing total `mapMutationOutcome` so the behavioral flags (`isSuccess` / `requiresReauth` / `isRateLimit` / `canRetry`) remain sourced solely from the mapper while each code yields a distinct `data-outcome` discriminator + message
    - Reuse the existing `mapMutationOutcome` unchanged as the single source of truth for behavioral outcome
    - _Requirements: 2.5, 2.6, 2.7, 2.8, 2.9, 3.4, 3.5, 5.4_

  - [ ]* 3.2 Write property test for deposit-product outcome determinism and totality
    - **Property 5: Deposit-product outcome determinism and totality**
    - **Validates: Requirements 2.5, 2.6, 2.7, 2.8, 2.9, 2.12, 9.6, 10.3**
    - Generate arbitrary HTTP statuses and the enumerated `error` codes; assert the deposit outcome mapping yields exactly one state, the covered statuses (201, 400 `UNKNOWN_PRODUCT`, 409 `DUPLICATE_PRODUCT`, 422 `NOT_ELIGIBLE`, 502 `MIRROR_UNAVAILABLE`, 403 `NO_CUSTOMER_REF`, 401, 429) map mutually-exclusively to distinct states (401 → reauth, 429 → no auto-retry < 60 s), and every other status/timeout/connectivity failure → the generic retryable error distinct from the business states
    - Tag: `Feature: new-bank-products-ui, Property 5: Deposit-product outcome determinism and totality`; ≥ 100 iterations
    - _Requirements: 2.5, 2.6, 2.7, 2.8, 2.9, 2.12, 9.6, 10.3 ; Properties: P5_

  - [ ]* 3.3 Write property test for card-application outcome determinism and totality
    - **Property 6: Card-application outcome determinism and totality**
    - **Validates: Requirements 3.4, 3.5, 3.8, 10.4**
    - Generate arbitrary HTTP statuses and the enumerated `error` codes; assert the card outcome mapping yields exactly one state, the covered statuses (201, 400 `UNKNOWN_PRODUCT`, 409 `DUPLICATE_PRODUCT`, 401, 429) map mutually-exclusively to distinct states, and every other status/timeout/connectivity failure → the generic retryable error distinct from the covered states while retaining the selection
    - Tag: `Feature: new-bank-products-ui, Property 6: Card-application outcome determinism and totality`; ≥ 100 iterations
    - _Requirements: 3.4, 3.5, 3.8, 10.4 ; Properties: P6_

- [x] 4. New and reconciled BFF route handlers
  - [x] 4.1 Reconcile the accounts `POST` route to the `{ accountType }`-only contract
    - In `app/api/bff/accounts/route.ts`, replace the body validation with a `validateOpenAccountBody` that accepts the body only when it is a JSON object whose `accountType` is one of the four `AccountType` values (no `currency` check), rejecting a non-object body or missing/invalid `accountType` with a 400 machine-readable code (`INVALID_BODY` / `INVALID_ACCOUNT_TYPE`) before any outbound call; remove the obsolete `INVALID_CURRENCY` branch
    - Delegate the accepted body to `createAccount` and forward via `respondFromMutationResult(result, { createdStatus: 201 })` so each per-error-code state (`UNKNOWN_PRODUCT`/400, `DUPLICATE_PRODUCT`/409, `NOT_ELIGIBLE`/422, `MIRROR_UNAVAILABLE`/502, `NO_CUSTOMER_REF`/403) forwards with its upstream `status` + `error`; keep the existing `GET` unchanged; `requireSession()` first; `dynamic = 'force-dynamic'`, `runtime = 'nodejs'`
    - _Requirements: 2.1, 7.4, 7.5, 6.1, 6.2, 6.4_

  - [x] 4.2 Implement the catalogue BFF route
    - Create `app/api/bff/catalogue/route.ts` `GET` that calls `requireSession()` first, delegates to `getCatalogue()`, and returns `respondFromResult`; a non-array/malformed upstream body surfaces as a retryable error result, 401 → `UNAUTHENTICATED`, 429 → `RATE_LIMITED`; `dynamic = 'force-dynamic'`, `runtime = 'nodejs'`
    - _Requirements: 1.1, 1.8, 1.10, 1.11, 6.1, 6.2, 6.4, 8.1_

  - [x] 4.3 Implement the cards collection BFF route (GET + POST)
    - Create `app/api/bff/cards/route.ts` `GET` (`listCards` → `respondFromResult`; empty upstream array forwards as `[]`) and `POST` (validate `{ productCode }` against `{ CARD_CASHBACK, CARD_MILES }` server-side, rejecting with 400 `INVALID_PRODUCT_CODE` before any outbound call, then `createCard` → `respondFromMutationResult(201)` forwarding `UNKNOWN_PRODUCT`/400 and `DUPLICATE_PRODUCT`/409 with their code)
    - `requireSession()` first; forward only `status` + `error`; `dynamic = 'force-dynamic'`, `runtime = 'nodejs'`
    - _Requirements: 3.1, 4.1, 4.5, 6.1, 6.2, 6.4, 6.5_

  - [x] 4.4 Implement the card-details BFF route
    - Create `app/api/bff/cards/[cardRef]/route.ts` `GET` that trims the `cardRef` segment and rejects an empty segment with 400 `INVALID_CARD_REF` (mirroring the `[payeeId]` guard) before any outbound call, then delegates to `getCard(cardRef)` and returns `respondFromResult` so an upstream 404 `CARD_NOT_FOUND` forwards its clamped status + code
    - `requireSession()` first; forward only `status` + `error`; `dynamic = 'force-dynamic'`, `runtime = 'nodejs'`
    - _Requirements: 5.1, 5.4, 6.1, 6.2, 6.4_

  - [ ]* 4.5 Write property test for validation soundness and client/server parity
    - **Property 3: Validation soundness and client/server parity**
    - **Validates: Requirements 2.2, 3.2, 7.4, 7.5**
    - Generate arbitrary `accountType` and `productCode` strings; assert invalid/missing/out-of-set → field error + no request, valid → request sent; assert the pure client open-account validator and the `POST /api/bff/accounts` route validator accept/reject identical `accountType` inputs, and the route rejects every non-object body or missing/invalid `accountType` without an outbound call, returning a machine-readable code
    - Tag: `Feature: new-bank-products-ui, Property 3: Validation soundness and client/server parity`; ≥ 100 iterations
    - _Requirements: 2.2, 3.2, 7.4, 7.5 ; Properties: P3_

  - [ ]* 4.6 Write integration tests for the new and reconciled BFF routes with mocked sandbox
    - Assert each route requires a session; assert the accounts `POST` forwards each of 201/400 `UNKNOWN_PRODUCT`/409 `DUPLICATE_PRODUCT`/422 `NOT_ELIGIBLE`/502 `MIRROR_UNAVAILABLE`/403 `NO_CUSTOMER_REF`/401/429 distinctly and rejects an invalid body with no outbound call; assert cards `POST` forwards 201/400/409 and rejects an invalid `productCode`; assert cards `GET` forwards `[]`; assert card-details `GET` forwards 404 `CARD_NOT_FOUND` and rejects an empty `cardRef`; assert no token/key appears in any response
    - _Requirements: 1.8, 2.5, 2.6, 2.7, 2.8, 2.9, 3.4, 3.5, 4.5, 5.4, 7.4, 7.5, 10.6_

- [x] 5. Product_Catalogue_View
  - [x] 5.1 Implement the Product_Catalogue_View page and client
    - Create `app/products/page.tsx` + `ProductCatalogueClient.tsx` fetching `GET /api/bff/catalogue` on mount via a `bffGet`-style helper with a 10 s `AbortController` timeout, following the `DashboardClient` `RegionState` machine (`loading | ok | empty | error`)
    - On `ok` render each entry's `displayName` + `category`, the `rewardType` only when present, and the `eligibilityThreshold` only when present formatted by `formatCurrency(threshold, 'SGD')` as a two-decimal SGD amount, omitting absent optionals without error; zero entries → `EmptyState`; non-array/timeout/other non-401/429 → `ErrorState` + retry; 401 → re-auth once; 429 → rate-limit message with retry disabled; render `AppHeader`; link each DEPOSIT_ACCOUNT entry to the Deposit_Product_Open_View and each CREDIT_CARD entry to the Card_Application_View
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10, 1.11, 9.1, 9.8_

  - [ ]* 5.2 Write property test for catalogue presentation fidelity
    - **Property 1: Catalogue presentation fidelity**
    - **Validates: Requirements 1.2, 1.3, 1.4, 1.5**
    - Generate arbitrary catalogue responses (entries with/without `rewardType` and `eligibilityThreshold`); assert each entry's `displayName` + `category` render, the optionals render iff present (otherwise omitted without error), and a present threshold renders as `formatCurrency(threshold, 'SGD')` with two decimals
    - Tag: `Feature: new-bank-products-ui, Property 1: Catalogue presentation fidelity`; ≥ 100 iterations
    - _Requirements: 1.2, 1.3, 1.4, 1.5 ; Properties: P1_

  - [ ]* 5.3 Write integration tests for the Product_Catalogue_View states
    - Assert loading-from-first-paint, four-entry success render, empty-state (zero entries), malformed-body error+retry, timeout/other error+retry, 401 re-auth, and 429 rate-limit states using mocked BFF responses
    - _Requirements: 1.6, 1.7, 1.8, 1.9, 1.10, 1.11, 9.1, 10.2_

- [x] 6. Deposit_Product_Open_View and the reconciled OpenAccountForm
  - [x] 6.1 Reconcile `OpenAccountForm` and its page to the `accountType`-only contract
    - Update `app/accounts/open/OpenAccountForm.tsx` + `app/accounts/open/page.tsx` to present a single account-type control offering exactly the four `AccountType` values, removing the currency input and all currency state/validation; on a valid selection `POST { accountType }` to `/api/bff/accounts`
    - Keep the existing `SubmitGuard`, `mapMutationOutcome` rendering, and re-auth-once behavior unchanged so the existing open-account tests stay green
    - _Requirements: 7.6, 7.7, 7.8_

  - [x] 6.2 Implement the Deposit_Product_Open_View page and form
    - Create `app/products/accounts/open/page.tsx` + `DepositProductOpenForm.tsx` as a focused sibling of the reconciled `OpenAccountForm` restricted to `{ INVESTMENT, TREASURES }`: a single account-type control over the deposit subset, client validation rejecting a missing/out-of-set `accountType` with a field-level error and sending nothing, and a `POST /api/bff/accounts` with body `{ accountType }` only
    - Use the in-flight `SubmitGuard` to disable the submit control so a second open cannot be issued before the first resolves; feed the response to `mapMutationOutcome` + `PRODUCT_ERROR_COPY` so `UNKNOWN_PRODUCT`/400, `DUPLICATE_PRODUCT`/409, `NOT_ELIGIBLE`/422, `MIRROR_UNAVAILABLE`/502, `NO_CUSTOMER_REF`/403 each render a distinct outcome state; 201 → success showing returned `accountNumber`, `accountType`, `status`, and `balance` formatted with the returned `currency`; 401 → re-auth; 429 → rate-limit; timeout/network/other → generic retryable error; render `AppHeader`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 2.13, 9.1, 9.8_

  - [ ]* 6.3 Write property test for the open/apply submit single-flight guard
    - **Property 10: Open/apply submit single-flight guard**
    - **Validates: Requirements 2.13**
    - Drive the deposit-open and card-application submit guards through arbitrary rapid activation sequences; assert at most one outbound request is issued per completed submit cycle (the synchronous `SubmitGuard`, immune to React batching)
    - Tag: `Feature: new-bank-products-ui, Property 10: Open/apply submit single-flight guard`; ≥ 100 iterations
    - _Requirements: 2.13 ; Properties: P10_

  - [ ]* 6.4 Write integration tests for the Deposit_Product_Open_View and the reconciled form
    - Assert the deposit status-coverage matrix (201, 400 `UNKNOWN_PRODUCT`, 409 `DUPLICATE_PRODUCT`, 422 `NOT_ELIGIBLE`, 502 `MIRROR_UNAVAILABLE`, 403 `NO_CUSTOMER_REF`, 401, 429) each yields a distinct observable outcome; assert 201 shows `accountNumber`/`accountType`/`status`/`balance` via `formatCurrency`; assert field-error → no request; assert the reconciled `OpenAccountForm` renders exactly four account-type options and no currency input; re-run the existing open-account suite and confirm it stays green
    - _Requirements: 2.2, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 7.6, 7.8, 10.3_

- [x] 7. Card_Application_View
  - [x] 7.1 Implement the Card_Application_View page and form
    - Create `app/products/cards/apply/page.tsx` + `CardApplicationForm.tsx` mirroring the deposit form: a single product-code control offering exactly `{ CARD_CASHBACK, CARD_MILES }`, client validation rejecting a missing/empty/out-of-set `productCode` with a field-level error and sending nothing, and a `POST /api/bff/cards` with body `{ productCode }` only and no owner/identity field
    - Use the `SubmitGuard` to prevent a double apply; on 201 render a success state showing the returned `cardRef`, `productCode`, `rewardType`, `status`, and `creditLimit` via `formatCurrency`; `UNKNOWN_PRODUCT`/400 and `DUPLICATE_PRODUCT`/409 render distinct states that retain the product selection; 401 → re-auth; 429 → rate-limit; timeout/network/other → generic retryable error retaining the selection; render `AppHeader`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 9.1, 9.8_

  - [ ]* 7.2 Write integration tests for the Card_Application_View
    - Assert the card-application status-coverage matrix (201, 400 `UNKNOWN_PRODUCT`, 409 `DUPLICATE_PRODUCT`, 401, 429) each yields a distinct observable outcome and the selection is retained on non-success; assert 201 shows `cardRef`/`productCode`/`rewardType`/`status`/`creditLimit` via `formatCurrency`; assert field-error → no request
    - _Requirements: 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 10.4_

- [x] 8. Card_List_View and Card_Details_View
  - [x] 8.1 Implement the Card_List_View page and client
    - Create `app/products/cards/page.tsx` + `CardListClient.tsx` fetching `GET /api/bff/cards` on mount via the `bffGet` helper with a 10 s timeout, following the `RegionState` machine
    - On `ok` with one or more cards, list per card the pre-masked `cardRef` rendered verbatim (never unmasked/reconstructed/altered), the `productCode`, the `rewardType` (CASHBACK or MILES), the `creditLimit` via `formatCurrency`, and the `status`; loading from first paint; empty array → `EmptyState` "no cards"; non-401/429 error/timeout → `ErrorState` + retry; 401 → re-auth; 429 → rate-limit; link each row to the Card_Details_View keyed by the masked `cardRef`; render `AppHeader`
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 9.1, 9.8_

  - [x] 8.2 Implement the Card_Details_View page and client
    - Create `app/products/cards/[cardRef]/page.tsx` + `CardDetailsClient.tsx` mirroring `AccountDetailsClient`, fetching `GET /api/bff/cards/[cardRef]` via `bffGet`
    - On `ok` render exactly the masked `cardRef` (verbatim), `productCode`, `rewardType`, `creditLimit` via `formatCurrency`, and `status` and no other identifier, read-only with no create/update/delete control; 404 `CARD_NOT_FOUND` → a distinct "card not found or not owned" state showing no card field values; loading from first paint; timeout/other non-404/401/429 → `ErrorState` + retry re-issuing the same request and preserving navigation context; 401 → re-auth within 2 s with no card fields; 429 → rate-limit; render `AppHeader`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 9.1, 9.8_

  - [ ]* 8.3 Write property test for card presentation fidelity and the masked-ref invariant
    - **Property 2: Card presentation fidelity and masked-ref invariant**
    - **Validates: Requirements 4.2, 4.3, 5.2**
    - Generate arbitrary card lists/single cards with arbitrary pre-masked `cardRef` strings; assert exactly the five fields render, `creditLimit` via `formatCurrency`, the rendered `cardRef` equals the input character-for-character, and no identifier other than `cardRef` is shown
    - Tag: `Feature: new-bank-products-ui, Property 2: Card presentation fidelity and masked-ref invariant`; ≥ 100 iterations
    - _Requirements: 4.2, 4.3, 5.2 ; Properties: P2_

  - [ ]* 8.4 Write integration tests for the Card_List_View and Card_Details_View states
    - Assert list loading/empty/error+retry/401/429 states and verbatim masked-ref rendering; assert details success render, 404 `CARD_NOT_FOUND` distinct "not found or not owned" state with no field values, timeout/error+retry preserving navigation, 401 re-auth within 2 s with no fields, 429 rate-limit, and read-only (no mutating control)
    - _Requirements: 4.4, 4.5, 4.6, 4.7, 4.8, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 10.2, 10.5_

- [x] 9. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 10. Navigation wiring and cross-cutting security/currency verification
  - [x] 10.1 Wire the new views into `AppHeader` and relevant pages
    - Extend `app/components/AppHeader.tsx` with navigation links (and `AppHeaderActive` keys) to the Product_Catalogue_View (`/products`) and the Card_List_View (`/products/cards`), so the Deposit_Product_Open_View, Card_Application_View, and Card_Details_View are reachable from the catalogue and card-list surfaces consistent with how `banking-app-realism` wired its views; link the catalogue's DEPOSIT_ACCOUNT/CREDIT_CARD entries and card-list rows to their respective views so nothing is orphaned
    - _Requirements: 8.1, 9.1, 9.8_

  - [ ]* 10.2 Extend the no-direct-gateway static guard to the new views
    - **Property 9: No direct browser-to-gateway calls for the new views**
    - **Validates: Requirements 8.2, 9.8, 10.7**
    - Extend the existing static no-direct-gateway scan so the five new client views appear in the discovered set and every fetch target is a `/api/bff/*` path with no gateway/issuer host literal
    - Tag: `Feature: new-bank-products-ui, Property 9: No direct browser-to-gateway calls for the new views`; ≥ 100 iterations
    - _Requirements: 8.2, 9.8, 10.7 ; Properties: P9_

  - [ ]* 10.3 Write cross-cutting credential-confinement and Currency_Formatter example tests
    - Assert the Access_Token and Sandbox_Key never appear as a field, header, or body value in any browser-facing response from any new route, for both successful and error responses; assert every new view renders amounts through the shared `formatCurrency` rather than an inline `Intl` call
    - _Requirements: 10.6, 8.2_

- [x] 11. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional test sub-tasks and can be skipped for a faster MVP; core implementation tasks are never optional. The implementer MUST implement non-`*` sub-tasks and MUST NOT implement `*` sub-tasks unless asked.
- Each leaf task references specific requirement sub-clauses for traceability; presentation-fidelity, validation, outcome-mapping, and security-critical tasks also reference the design's correctness properties (P1–P10).
- Test approach: Vitest + React Testing Library with all sandbox interactions mocked via MSW (and `fetch`/`deps` fakes for server-side helpers). Property-based tests use fast-check at a minimum of 100 iterations and are tagged `Feature: new-bank-products-ui, Property {number}: {property_text}`. No test issues a request to the live Sandbox_Gateway (Requirement 10.1).
- Sequencing rationale: the reconciled/extended domain types come first as the single source of truth; the new `sandboxClient` wrappers + mappers precede the BFF routes; the `PRODUCT_ERROR_COPY` layer over the existing total `mapMutationOutcome` precedes the mutating views so they reuse it; the five views follow (catalogue → deposit open + reconciled form → card application → card list/details); navigation wiring and the cross-cutting guards come last.
- Security posture is inherited, not reimplemented: every new route calls `requireSession()` first, flows through `sandboxClient`/`sandboxFetch` for server-side `Authorization` + `X-Sandbox-Key` injection, and forwards only `status` + `error` via the `respond.ts` helpers. The browser never holds the Access_Token or Sandbox_Key. No new environment variable is introduced (Requirement 8.5).
- No ASSUMED upstream paths: `GET /catalogue`, `POST /accounts` (reconciled), `POST /cards`, `GET /cards`, and `GET /cards/{cardRef}` are all confirmed and live.
- Requirement 7 reconciliation is confined to one type (`AccountType`), one request type (`OpenAccountRequest`), one wrapper (`createAccount`), one route validator (`accounts` `POST`), and one form (`OpenAccountForm`), leaving every other prior-spec acceptance criterion behaviorally unchanged apart from the account-opening request body contract (Requirement 7.8).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "2.1", "3.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "3.2", "3.3"] },
    { "id": 3, "tasks": ["2.4", "2.5", "2.6", "2.7", "4.1", "4.2", "4.3", "4.4"] },
    { "id": 4, "tasks": ["4.5", "4.6", "5.1", "6.1", "7.1", "8.1", "8.2"] },
    { "id": 5, "tasks": ["5.2", "5.3", "6.2", "8.3", "8.4"] },
    { "id": 6, "tasks": ["6.3", "6.4", "7.2"] },
    { "id": 7, "tasks": ["10.1"] },
    { "id": 8, "tasks": ["10.2", "10.3"] }
  ]
}
```
