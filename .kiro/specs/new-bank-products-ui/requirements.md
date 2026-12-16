# Requirements Document

## Introduction

This document defines the requirements for the **new bank products** client-side features of the customer-facing digital banking web application (the Banking_App). It is a third, sibling specification alongside the existing `customer-banking-app` spec (which built the v1 application) and the `banking-app-realism` spec (which added account management, saved payees, scheduled transfers, and the profile page). Both prior specs remain authoritative for everything they already cover; this spec extends that foundation and does not restate or modify their requirements except for the two explicit existing-code reconciliations stated below (Requirement 7).

The backend bank has begun exposing **four new bank products** through the Sandbox_Gateway: two deposit-account products (INVESTMENT and TREASURES) and two credit-card products (CARD_CASHBACK and CARD_MILES). The backend contract for these products is **live and confirmed**; it is not assumed. This spec is a **client/frontend specification only** (plus the small existing-code reconciliations in Requirement 7): it consumes the confirmed backend contract and presents it. The Banking_App remains a **pure HTTP client** of the Sandbox_Gateway — it implements no banking business logic, holds no ledger state, and performs no product eligibility or reward computation of its own. Every piece of product data originates from the Sandbox_Gateway and is only presented by this application.

The architectural contract from the prior specs is preserved without exception: the Browser_Client never possesses the Access_Token or the Sandbox_Key, and every outbound call to the Sandbox_Gateway is made from server-side Next.js route handlers (the BFF_Layer, via the shared server-side `sandboxClient` helper). Every new data need introduced by this spec MUST be served by a new or updated same-origin `/api/bff/*` route; the Browser_Client MUST NOT call the Sandbox_Gateway directly. The owner of every product action is always derived by the Sandbox_Gateway from the Access_Token and is never sent in a request body.

This spec also preserves the established client patterns for every new data-dependent view: the per-region loading/empty/error state machine with a retry action; routing to re-authentication once on HTTP 401; a rate-limit message with no automatic retry on HTTP 429; the shared `LoadingState`, `EmptyState`, and `ErrorState` components; and the shared `Currency_Formatter` for every displayed monetary amount.

### Confirmed backend contract

The following facts about the Sandbox_Gateway are confirmed and live. They are the basis for the requirements below and are recorded here for traceability only; the backend is out of scope for this client spec.

- All product paths are under the Sandbox_Gateway base URL (default `http://localhost:8081/api/v1`). Every call carries `Authorization: Bearer <token>` and `X-Sandbox-Key`, attached server-side. The owner is derived from the token and never sent in the body.
- `GET /catalogue` returns HTTP 200 with exactly four Product_Catalogue_Entry items, each `{ productCode, displayName, category, rewardType?, eligibilityThreshold? }`. `category` is one of `DEPOSIT_ACCOUNT` or `CREDIT_CARD`. `rewardType` is one of `CASHBACK` or `MILES` and is present only for card products. `eligibilityThreshold` is an SGD amount with two decimal places and is present only for the TREASURES product. The four products are INVESTMENT, TREASURES, CARD_CASHBACK, and CARD_MILES.
- `POST /accounts` with body `{ "accountType": "INVESTMENT" | "TREASURES" }` returns HTTP 201 with `{ accountNumber, accountType, currency, balance, status }`. Any customer or currency field in the body is ignored by the backend. Error outcomes: `UNKNOWN_PRODUCT` (400), `DUPLICATE_PRODUCT` (409), `NOT_ELIGIBLE` (422, Treasures below threshold), `MIRROR_UNAVAILABLE` (502), `NO_CUSTOMER_REF` (403).
- `POST /cards` with body `{ "productCode": "CARD_CASHBACK" | "CARD_MILES" }` returns HTTP 201 with `{ cardRef, productCode, rewardType, creditLimit, status }`. Error outcomes: `UNKNOWN_PRODUCT` (400), `DUPLICATE_PRODUCT` (409).
- `GET /cards` returns HTTP 200 with an array of the caller's cards (an empty array when the caller holds none). Each `cardRef` is already masked by the backend, with all but the last four characters replaced by `*`.
- `GET /cards/{cardRef}` returns HTTP 200 for a card the caller owns or `CARD_NOT_FOUND` (404) otherwise. A card the caller does not own is indistinguishable from one that does not exist.
- The standard Error_Body applies to every failure: `{ timestamp, status, error, message, path }`.

## Glossary

This spec reuses the Glossary terms of `customer-banking-app` and `banking-app-realism` unchanged. The terms most relevant here are repeated for convenience, followed by the terms introduced by this spec.

### Reused from customer-banking-app and banking-app-realism

- **Banking_App**: The Next.js customer digital banking web application.
- **BFF_Layer**: The Backend-for-Frontend; Next.js server-side route handlers that proxy requests from the browser to the Sandbox_Gateway, attaching the Access_Token and Sandbox_Key server-side.
- **Browser_Client**: The client-side portion of the Banking_App running in the user's web browser.
- **Sandbox_Gateway**: The external banking sandbox API gateway, reachable at a configurable base URL (default `http://localhost:8081/api/v1`).
- **Access_Token**: The OIDC bearer token sent to the Sandbox_Gateway in the `Authorization: Bearer <token>` header; confined to server-side code.
- **Sandbox_Key**: The static API key sent to the Sandbox_Gateway in the `X-Sandbox-Key` header; confined to server-side code.
- **Customer**: An authenticated end user of the Banking_App (for example, test users `alice` or `bob`).
- **Account**: A bank account belonging to a Customer, identified by an account number, with a type, status, currency, and balance.
- **AccountType**: The discriminator for an Account's product kind, defined in `lib/types.ts`.
- **sandboxClient**: The single server-side module (`lib/server/sandboxClient.ts`) through which every outbound Sandbox_Gateway call is made, and the only place the Access_Token and Sandbox_Key are resolved and attached.
- **Error_Body**: The consistent JSON error payload returned by the Sandbox_Gateway on failures, containing `timestamp`, `status`, `error` (a machine-readable code), `message`, and `path`.
- **Environment_Config**: The set of environment variables that configure the Sandbox_Gateway base URL, Identity_Provider settings, Sandbox_Key, and session secrets.
- **Rate_Limit**: The Sandbox_Gateway per-API-key request limit (default 60 requests per minute); exceeding it yields HTTP 429.
- **LoadingState / EmptyState / ErrorState**: The shared Browser_Client components that render, respectively, the loading, empty, and error states for a data-dependent view region.
- **Currency_Formatter**: The shared Browser_Client utility that formats a numeric amount together with a currency code into a displayed currency value.
- **Dashboard**: The Banking_App view listing the signed-in Customer's accounts and balances.

### Introduced by this spec

- **Product_Catalogue_Entry**: One entry returned by the Sandbox_Gateway `GET /catalogue` endpoint, with fields `productCode`, `displayName`, `category`, an optional `rewardType` (card products only), and an optional `eligibilityThreshold` (the TREASURES product only).
- **Product_Catalogue_View**: The Banking_App view that lists the four available Product_Catalogue_Entry items.
- **Product_Category**: The `category` of a Product_Catalogue_Entry, one of `DEPOSIT_ACCOUNT` or `CREDIT_CARD`.
- **Reward_Type**: The `rewardType` of a card Product_Catalogue_Entry or of a Card, one of `CASHBACK` or `MILES`.
- **Eligibility_Threshold**: The `eligibilityThreshold` SGD amount (two decimal places) present only on the TREASURES Product_Catalogue_Entry.
- **Deposit_Product_Open_View**: The Banking_App view and submit flow that opens a new deposit-account product (INVESTMENT or TREASURES) via `POST /accounts` through the BFF_Layer.
- **Card_Application_View**: The Banking_App view and submit flow that applies for a card product (CARD_CASHBACK or CARD_MILES) via `POST /cards` through the BFF_Layer.
- **Card**: A credit-card product held by the Customer, as returned by `GET /cards` / `GET /cards/{cardRef}`, with fields `cardRef`, `productCode`, `rewardType`, `creditLimit`, and `status`.
- **Card_List_View**: The Banking_App view that lists the caller's Cards from `GET /cards` through the BFF_Layer.
- **Card_Details_View**: The Banking_App view that shows a single Card from `GET /cards/{cardRef}` through the BFF_Layer.
- **Masked_Card_Ref**: A Card's `cardRef` as returned by the Sandbox_Gateway, already masked so that all but the last four characters are replaced by `*`.

## Requirements

### Requirement 1: Product Catalogue View

**User Story:** As a Customer, I want to see the bank products available to me, so that I can decide which account or card to open.

#### Acceptance Criteria

1. WHEN an authenticated Customer opens the Product_Catalogue_View, THE Banking_App SHALL request the product catalogue from the Sandbox_Gateway endpoint `GET /catalogue` through a new `/api/bff/*` route in the BFF_Layer.
2. WHEN the catalogue request completes successfully within 10 seconds with its confirmed set of exactly four Product_Catalogue_Entry items, THE Product_Catalogue_View SHALL display, for each of the four entries, that entry's `displayName` and Product_Category.
3. WHERE a returned Product_Catalogue_Entry has a Reward_Type, THE Product_Catalogue_View SHALL display that Reward_Type for the entry.
4. WHERE a returned Product_Catalogue_Entry has an Eligibility_Threshold, THE Product_Catalogue_View SHALL display that Eligibility_Threshold formatted by the Currency_Formatter as an SGD amount with exactly two decimal places.
5. WHERE a returned Product_Catalogue_Entry has no Reward_Type, THE Product_Catalogue_View SHALL omit the Reward_Type for that entry without displaying an error; and WHERE a returned Product_Catalogue_Entry has no Eligibility_Threshold, THE Product_Catalogue_View SHALL omit the Eligibility_Threshold for that entry without displaying an error.
6. WHILE the catalogue request is in progress, THE Product_Catalogue_View SHALL display a loading state for the affected region within 300 milliseconds of initiating the request.
7. IF the catalogue request completes within 10 seconds with zero Product_Catalogue_Entry items, THEN THE Product_Catalogue_View SHALL display an empty state indicating no products are available.
8. IF the catalogue request completes within 10 seconds with a response body that is not a JSON array of Product_Catalogue_Entry items, THEN THE Product_Catalogue_View SHALL display an error state with a retry action that re-initiates the request and SHALL continue running while displaying that error indication to the Customer.
9. IF the Sandbox_Gateway does not respond within 10 seconds or returns an error status not covered by criteria 10 or 11 for the catalogue request, THEN THE Product_Catalogue_View SHALL display an error state with a retry action that re-initiates the request and SHALL continue running while displaying that error indication to the Customer.
10. IF the Sandbox_Gateway responds with HTTP 401 for the catalogue request, THEN THE Banking_App SHALL treat the Customer as unauthenticated and route the Customer to re-authentication.
11. IF the Sandbox_Gateway responds with HTTP 429 for the catalogue request, THEN THE Product_Catalogue_View SHALL display a rate-limit message and SHALL NOT retry automatically before a delay of at least 60 seconds.

### Requirement 2: Open a New Deposit-Account Product

**User Story:** As a Customer, I want to open an INVESTMENT or TREASURES account, so that I can start using the new deposit products.

#### Acceptance Criteria

1. WHEN an authenticated Customer submits a request to open a deposit-account product whose `accountType` is within the set `{ INVESTMENT, TREASURES }` defined in criterion 2, THE Banking_App SHALL send the request to the Sandbox_Gateway endpoint `POST /accounts` through a new or updated `/api/bff/*` route in the BFF_Layer with a body of `{ "accountType": <selected product> }` only.
2. IF the open-deposit-product request is submitted with a missing `accountType` or an `accountType` outside the set `{ INVESTMENT, TREASURES }`, THEN THE Banking_App SHALL display a field-level validation error identifying the invalid field and SHALL NOT send the request.
3. THE Banking_App SHALL NOT include a customer reference or a currency value in the `POST /accounts` request body.
4. WHEN the Sandbox_Gateway returns HTTP 201 to the open-deposit-product request within 10 seconds, THE Deposit_Product_Open_View SHALL display a success outcome state showing the returned `accountNumber`, `accountType`, `status`, and the returned `balance` formatted by the Currency_Formatter with the returned `currency`, and SHALL make the newly opened Account available to the Dashboard on its next data request.
5. IF the Sandbox_Gateway responds with HTTP 400 and the `UNKNOWN_PRODUCT` error code for the open-deposit-product request, THEN THE Deposit_Product_Open_View SHALL display an error state, distinct from the error states in criteria 6 through 9 and criterion 12, indicating the selected product is not recognized.
6. IF the Sandbox_Gateway responds with HTTP 409 and the `DUPLICATE_PRODUCT` error code for the open-deposit-product request, THEN THE Deposit_Product_Open_View SHALL display an error state, distinct from the error states in criteria 5, 7, 8, 9, and 12, indicating the Customer already holds the selected product.
7. IF the Sandbox_Gateway responds with HTTP 422 and the `NOT_ELIGIBLE` error code for the open-deposit-product request, THEN THE Deposit_Product_Open_View SHALL display an error state, distinct from the error states in criteria 5, 6, 8, 9, and 12, indicating the Customer does not meet the Eligibility_Threshold for the TREASURES product.
8. IF the Sandbox_Gateway responds with HTTP 502 and the `MIRROR_UNAVAILABLE` error code for the open-deposit-product request, THEN THE Deposit_Product_Open_View SHALL display an error state, distinct from the error states in criteria 5, 6, 7, 9, and 12, indicating the product could not be opened because an upstream dependency was unavailable, with a retry action.
9. IF the Sandbox_Gateway responds with HTTP 403 and the `NO_CUSTOMER_REF` error code for the open-deposit-product request, THEN THE Deposit_Product_Open_View SHALL display an error state, distinct from the error states in criteria 5, 6, 7, 8, and 12, indicating the Customer is not authorized to open the product.
10. IF the Sandbox_Gateway responds with HTTP 401 for the open-deposit-product request, THEN THE Banking_App SHALL treat the Customer as unauthenticated and route the Customer to re-authentication.
11. IF the Sandbox_Gateway responds with HTTP 429 for the open-deposit-product request, THEN THE Deposit_Product_Open_View SHALL display a rate-limit message and SHALL NOT retry automatically before a delay of at least 60 seconds.
12. IF the Sandbox_Gateway is unreachable, does not respond within 10 seconds, or returns any status not covered by criteria 4 through 11 for the open-deposit-product request, THEN THE Deposit_Product_Open_View SHALL display a generic error state, distinct from the error states in criteria 5 through 9, with a retry action and SHALL continue running without crashing.
13. WHILE an open-deposit-product request is in flight, THE Deposit_Product_Open_View SHALL disable the submit control so that the Customer cannot submit a second open-deposit-product request before the in-flight request resolves.

### Requirement 3: Apply for a Card Product

**User Story:** As a Customer, I want to apply for a cashback or miles card, so that I can obtain a new card product.

#### Acceptance Criteria

1. WHEN an authenticated Customer submits a card application whose product selection passes the criterion 2 validation rules, THE Banking_App SHALL send the request to the Sandbox_Gateway endpoint `POST /cards` through a same-origin `/api/bff/*` route in the BFF_Layer with a request body containing exactly the field `{ "productCode": <selected product> }` and no owner or identity field, where the owner is derived server-side from the authentication token.
2. IF the card application is submitted with a missing `productCode`, an empty `productCode`, or a `productCode` outside the set `{ CARD_CASHBACK, CARD_MILES }`, THEN THE Banking_App SHALL display a field-level validation error identifying the `productCode` field as invalid and SHALL NOT send the request to the Sandbox_Gateway.
3. WHEN the Sandbox_Gateway returns HTTP 201 to the card application within 10 seconds, THE Card_Application_View SHALL display a success outcome state showing the returned `cardRef`, `productCode`, `rewardType`, `status`, and the returned `creditLimit` formatted by the Currency_Formatter, and SHALL make the newly created Card available to the Card_List_View on its next data request.
4. IF the Sandbox_Gateway responds with HTTP 400 and the `UNKNOWN_PRODUCT` error code for the card application, THEN THE Card_Application_View SHALL display an error state, distinct from all other error states in criteria 5 through 8, indicating the selected product is not recognized, and SHALL retain the Customer's product selection.
5. IF the Sandbox_Gateway responds with HTTP 409 and the `DUPLICATE_PRODUCT` error code for the card application, THEN THE Card_Application_View SHALL display an error state, distinct from all other error states in criteria 4 and 6 through 8, indicating the Customer already holds the selected card product, and SHALL retain the Customer's product selection.
6. IF the Sandbox_Gateway responds with HTTP 401 for the card application, THEN THE Banking_App SHALL treat the Customer as unauthenticated and route the Customer to re-authentication.
7. IF the Sandbox_Gateway responds with HTTP 429 for the card application, THEN THE Card_Application_View SHALL display a rate-limit message and SHALL NOT retry automatically before a delay of at least 60 seconds.
8. IF the Sandbox_Gateway is unreachable, does not respond within 10 seconds, or returns any status not covered by criteria 3 through 7 for the card application, THEN THE Card_Application_View SHALL display a generic error state, distinct from the error states in criteria 4 and 5, with a retry action, SHALL retain the Customer's product selection, and SHALL continue running without crashing.

### Requirement 4: List the Customer's Cards

**User Story:** As a Customer, I want to see the cards I hold, so that I can review each card's product, rewards, limit, and status.

#### Acceptance Criteria

1. WHEN an authenticated Customer opens the Card_List_View, THE Banking_App SHALL request the Customer's cards by calling the same-origin `/api/bff/*` route in the BFF_Layer that proxies to the Sandbox_Gateway endpoint `GET /cards`, without exposing any token or key to the Browser_Client.
2. WHEN the cards request completes successfully within 10 seconds with an array of one or more Cards, THE Card_List_View SHALL display, for each returned Card, the Masked_Card_Ref, the `productCode`, the Reward_Type where Reward_Type is one of CASHBACK or MILES, the `creditLimit` formatted by the Currency_Formatter, and the `status`.
3. THE Card_List_View SHALL display the `cardRef` exactly as returned by the Sandbox_Gateway, which arrives pre-masked with all characters except the last 4 replaced by the `*` character, and SHALL NOT unmask, reconstruct, or otherwise alter the Masked_Card_Ref.
4. WHILE the cards request is in progress, THE Card_List_View SHALL display a loading state for the affected region within 300 milliseconds of initiating the request.
5. IF the cards request completes within 10 seconds with an empty array, THEN THE Card_List_View SHALL display an empty state indicating the Customer holds no cards.
6. IF the Sandbox_Gateway does not respond within 10 seconds, or responds with an error status other than HTTP 401 or HTTP 429, for the cards request, THEN THE Card_List_View SHALL display an error state with a retry action that re-initiates the request and SHALL remain running without terminating unexpectedly.
7. IF the Sandbox_Gateway responds with HTTP 401 for the cards request, THEN THE Banking_App SHALL treat the Customer as unauthenticated and route the Customer to re-authentication.
8. IF the Sandbox_Gateway responds with HTTP 429 for the cards request, THEN THE Card_List_View SHALL display a rate-limit message and SHALL NOT retry automatically before a delay of at least 60 seconds.

### Requirement 5: View Card Details

**User Story:** As a Customer, I want to open a single card's details, so that I can review that card on its own.

#### Acceptance Criteria

1. WHEN an authenticated Customer opens the Card_Details_View for a Masked_Card_Ref, THE Banking_App SHALL request the Card from the Sandbox_Gateway endpoint `GET /cards/{cardRef}` through a same-origin `/api/bff/*` route in the BFF_Layer, and THE Browser_Client SHALL NOT call the Sandbox_Gateway directly.
2. WHEN the Card is returned successfully within 10 seconds, THE Card_Details_View SHALL display exactly the Masked_Card_Ref, the `productCode`, the Reward_Type, the `creditLimit` formatted by the Currency_Formatter, and the `status` from the returned Card only, and SHALL NOT display any card identifier other than the Masked_Card_Ref.
3. WHILE the Card details request is in progress, THE Card_Details_View SHALL display a loading state for the affected region within 300 milliseconds of initiating the request.
4. IF the Sandbox_Gateway responds with HTTP 404 and the `CARD_NOT_FOUND` error code for the Card details request, THEN THE Card_Details_View SHALL display a distinct "card not found or not owned" state, SHALL NOT display any Card field values, and SHALL present that a card the Customer does not own is indistinguishable from a card that does not exist.
5. IF the Sandbox_Gateway does not respond within 10 seconds or returns an error status not covered by criteria 4, 6, or 7 for the Card details request, THEN THE Card_Details_View SHALL display an error state with a retry action that re-initiates the same `GET /cards/{cardRef}` request and SHALL continue running without terminating the Card_Details_View or discarding navigation context.
6. IF the Sandbox_Gateway responds with HTTP 401 for the Card details request, THEN THE Banking_App SHALL treat the Customer as unauthenticated, SHALL NOT display any Card field values, and SHALL route the Customer to re-authentication within 2 seconds of receiving the response.
7. IF the Sandbox_Gateway responds with HTTP 429 for the Card details request, THEN THE Card_Details_View SHALL display a rate-limit message and SHALL NOT retry automatically before a delay of at least 60 seconds.
8. THE Card_Details_View SHALL render the Card as read-only and SHALL NOT provide any control that creates, updates, or deletes the Card within this view.

### Requirement 6: Server-Side Credential Handling for the New Product Routes

**User Story:** As a security-conscious Customer, I want the new catalogue, account-opening, and card features to keep my credentials off the browser, so that adding these products does not weaken the app's security posture.

#### Acceptance Criteria

1. WHEN the Browser_Client requests data through any new or updated `/api/bff/*` route introduced by this spec for the catalogue, deposit-product opening, card application, card listing, or card details, THE BFF_Layer SHALL attach the `Authorization: Bearer <access_token>` header and the `X-Sandbox-Key` header to the outbound Sandbox_Gateway request server-side via the shared `sandboxClient`.
2. THE BFF_Layer SHALL keep the Access_Token and the Sandbox_Key within server-side code for every route introduced by this spec, and SHALL NOT include the value of either in any response status line, response header, response body, cookie, or other payload returned to the Browser_Client, nor in any server log entry observable outside server-side code, for both successful and error responses.
3. IF the Access_Token or the Sandbox_Key is not available server-side when a route introduced by this spec requires a Sandbox_Gateway request, THEN THE BFF_Layer SHALL NOT send the outbound Sandbox_Gateway request and SHALL return a response with an HTTP status in the range 401 through 403 carrying a machine-readable error code identifying the missing server-side credentials, without including the value of the Access_Token or the Sandbox_Key.
4. WHEN the Sandbox_Gateway returns an Error_Body to a route introduced by this spec, THE BFF_Layer SHALL forward the numeric `status` and the string `error` code to the Browser_Client so the UI can select a message keyed to that `error` code, and SHALL NOT include the value of the Access_Token or the Sandbox_Key in the forwarded response.
5. THE BFF_Layer SHALL rely on the Sandbox_Gateway to derive the product owner from the Access_Token for every route introduced by this spec, and SHALL NOT include an owner or customer-reference field in any outbound request body for the catalogue, deposit-product opening, or card application.
6. IF a Browser_Client request to a route introduced by this spec includes a client-supplied `Authorization` header or `X-Sandbox-Key` header, THEN THE BFF_Layer SHALL discard the client-supplied values and SHALL attach the server-side Access_Token and Sandbox_Key to the outbound Sandbox_Gateway request instead.
7. WHEN a route introduced by this spec returns any response to the Browser_Client, THE BFF_Layer SHALL return only the data required by the requesting view and the forwarded `status` and `error` code, and SHALL NOT return the `Authorization` header or the `X-Sandbox-Key` header from the outbound Sandbox_Gateway request.

### Requirement 7: Reconciliation of Existing Account-Opening Code with the Confirmed Contract

**User Story:** As a developer, I want the existing account types and the open-account code reconciled with the confirmed `POST /accounts` contract, so that the new deposit products work and the existing open-account form keeps working.

#### Acceptance Criteria

1. THE Banking_App SHALL define the `AccountType` union in `lib/types.ts` as exactly the four values `'SAVINGS'`, `'CURRENT'`, `'INVESTMENT'`, and `'TREASURES'`, so that the `Account.type` field and the `mapAccount` mapping in `sandboxClient` accept all four values and no other value type-checks.
2. THE Banking_App SHALL define the `OpenAccountRequest` type in `lib/types.ts` with exactly one field, `accountType` of type `AccountType`, and SHALL NOT declare a `currency` field or any other field on `OpenAccountRequest`.
3. WHEN `createAccount` in `lib/server/sandboxClient.ts` issues its request to `POST /accounts`, THE Banking_App SHALL send a JSON request body containing exactly one field, `accountType`, and SHALL NOT include a `currency` field, a customer-reference field, or any other field in that body.
4. WHEN the `app/api/bff/accounts/route.ts` `POST` handler validates a request body, THE Banking_App SHALL accept the body only if it contains an `accountType` whose value is one of the four `AccountType` values, SHALL NOT require a `currency` field, and SHALL forward a body consistent with criterion 3 to `createAccount`.
5. IF the `POST` handler in `app/api/bff/accounts/route.ts` receives a body that is not a JSON object or whose `accountType` is missing or not one of the four `AccountType` values, THEN THE Banking_App SHALL reject the request without issuing any outbound call to the Sandbox_Gateway and SHALL return an error response whose body carries a machine-readable code identifying the invalid field.
6. THE Banking_App SHALL present in the open-account form (`app/accounts/open/OpenAccountForm.tsx` and `app/accounts/open/page.tsx`) a single account-type control offering exactly the four `AccountType` values as selectable options, and SHALL NOT render a currency input or collect a `currency` value.
7. WHEN the reconciled open-account form submits a request after a valid account-type selection, THE Banking_App SHALL send a `POST /api/bff/accounts` request whose body contains an `accountType` equal to the selected value and no `currency` field.
8. THE Banking_App SHALL keep all existing and updated automated tests for the open-account flow passing after the reconciliation, and SHALL leave every other acceptance criterion of the `customer-banking-app` and `banking-app-realism` specs behaviorally unchanged apart from the account-opening request body contract.

### Requirement 8: Environment-Driven Configuration for the New Product Routes

**User Story:** As an operator, I want the new product routes to use the same environment-driven configuration as the existing app, so that the same build targets a local or hosted sandbox without code changes.

#### Acceptance Criteria

1. WHEN any catalogue, accounts, or cards route introduced by this spec issues a Sandbox_Gateway request, THE BFF_Layer SHALL resolve the Sandbox_Gateway base URL and the Sandbox_Key from Environment_Config via the shared `sandboxClient` without reading those values from any other source.
2. THE Banking_App SHALL NOT contain literal Sandbox_Gateway URLs, Identity_Provider URLs, or Sandbox_Key values in any source file added or modified by this spec.
3. WHERE this spec adds a new required Environment_Config value, THE Banking_App SHALL document that value in the environment example file as a key with a non-secret placeholder value and SHALL NOT include its real value.
4. WHERE this spec adds a new required Environment_Config value, IF that value is missing, an empty string, or contains only whitespace characters when the Banking_App starts, THEN THE Banking_App SHALL abort startup before accepting any request and SHALL emit a configuration error that names the missing value.
5. WHERE this spec adds no new required Environment_Config value, THE Banking_App SHALL start using only the existing Sandbox_Gateway base URL and Sandbox_Key resolved via the shared `sandboxClient`.

### Requirement 9: Resilience and Graceful Degradation for the New Product Views

**User Story:** As a Customer, I want the new product screens to stay usable when the sandbox is slow or unavailable, so that I am never left with a broken screen.

#### Acceptance Criteria

1. THE Banking_App SHALL provide a distinct loading state, empty state, and error state, built from the shared LoadingState, EmptyState, and ErrorState components, for each of the five views introduced by this spec that depend on Sandbox_Gateway data — the Product_Catalogue_View, the Deposit_Product_Open_View, the Card_Application_View, the Card_List_View, and the Card_Details_View.
2. WHILE a Sandbox_Gateway request for a view introduced by this spec is in progress, THE Banking_App SHALL display a loading state for the affected region within 300 milliseconds of initiating the request, and SHALL NOT display the empty state or the error state for that region while the loading state is shown.
3. IF a Sandbox_Gateway request for a view introduced by this spec fails due to a network or connectivity error, THEN THE Banking_App SHALL display a connectivity error message and a retry action that re-initiates the failed request.
4. IF a Sandbox_Gateway request for a view introduced by this spec does not complete within 10 seconds of initiating the request, THEN THE Banking_App SHALL cancel the request, display a timeout error message, and display a retry action that re-initiates the request.
5. IF a Sandbox_Gateway request for a view introduced by this spec returns an error status other than HTTP 429, THEN THE Banking_App SHALL display an observable error indication visible to the Customer that reflects the `error` code from the Error_Body, SHALL retain any previously loaded data for that view, and SHALL keep navigation to all other views available.
6. IF the Sandbox_Gateway responds with HTTP 429 for any view introduced by this spec, THEN THE Banking_App SHALL display an observable rate-limit message visible to the Customer, SHALL NOT retry automatically within 60 seconds of receiving the response, and SHALL provide a Customer-invokable retry action that becomes available after that delay.
7. WHEN a Sandbox_Gateway request for a view introduced by this spec returns a successful response containing zero items for the affected view, THE Banking_App SHALL display that view's empty state and SHALL NOT display its loading or error state.
8. WHEN the Browser_Client requires Sandbox_Gateway data for any view introduced by this spec, THE Browser_Client SHALL request that data from a same-origin `/api/bff/*` route and SHALL NOT call the Sandbox_Gateway directly.

### Requirement 10: Testability with Mocked Sandbox Responses

**User Story:** As a developer, I want the new product features covered by tests backed by mocked sandbox responses, so that each outcome and failure mode is verifiable without the live sandbox.

#### Acceptance Criteria

1. THE Banking_App SHALL support unit and integration tests for each capability introduced by this spec — the Product_Catalogue_View, the Deposit_Product_Open_View, the Card_Application_View, the Card_List_View, and the Card_Details_View — that execute to a pass or fail result using mocked Sandbox_Gateway responses and without issuing any network request to the live Sandbox_Gateway origin.
2. WHEN a Sandbox_Gateway request for a view introduced by this spec is pending, THE Banking_App SHALL provide a test asserting the view renders a loading indicator with no result content; WHEN such a request resolves with an empty result set, THE Banking_App SHALL provide a test asserting the view renders an empty-state indication with zero items; and WHEN such a request resolves as a failure or does not complete within its 10-second timeout, THE Banking_App SHALL provide a test asserting the view renders an error-state indication visible to the Customer with no loading indicator.
3. WHERE the Deposit_Product_Open_View maps a Sandbox_Gateway status to a UI outcome state, THE Banking_App SHALL provide a test that supplies the corresponding mocked response for each of 201 success, 400 `UNKNOWN_PRODUCT`, 409 `DUPLICATE_PRODUCT`, 422 `NOT_ELIGIBLE`, 502 `MIRROR_UNAVAILABLE`, 403 `NO_CUSTOMER_REF`, 401, and 429, and asserts an outcome state for that response that is distinct from the outcome state of every other response in this enumeration.
4. WHERE the Card_Application_View maps a Sandbox_Gateway status to a UI outcome state, THE Banking_App SHALL provide a test that supplies the corresponding mocked response for each of 201 success, 400 `UNKNOWN_PRODUCT`, 409 `DUPLICATE_PRODUCT`, 401, and 429, and asserts an outcome state for that response that is distinct from the outcome state of every other response in this enumeration.
5. WHERE the Card_Details_View maps a Sandbox_Gateway status to a UI outcome state, THE Banking_App SHALL provide a test that supplies a mocked 404 `CARD_NOT_FOUND` response and asserts the "card not found or not owned" state, distinct from the outcome state of every other mocked response exercised for the Card_Details_View.
6. THE Banking_App SHALL provide a test asserting that the Access_Token and the Sandbox_Key never appear as a field value, a header value, or a body value in any Browser_Client-facing response from any BFF route introduced by this spec, for both successful and error responses.
7. THE Banking_App SHALL provide a test asserting that every Browser_Client data request introduced by this spec targets a URL whose path begins with `/api/bff/` and that no such request targets the Sandbox_Gateway origin directly.
8. THE Banking_App SHALL provide a test asserting that the outbound `POST /accounts` and `POST /cards` request bodies contain no customer-reference field; and WHERE the outbound request targets `POST /accounts`, THE Banking_App SHALL provide a test asserting that body contains an `accountType` and no `currency` field, consistent with the Requirement 7 reconciliation.
