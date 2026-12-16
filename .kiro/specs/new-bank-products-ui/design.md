# Design Document

## Overview

This spec adds the **new bank products** client layer to the Banking_App — a Product_Catalogue_View over the four live products, a Deposit_Product_Open_View for the INVESTMENT and TREASURES deposit accounts, a Card_Application_View for the CARD_CASHBACK and CARD_MILES cards, a Card_List_View, and a Card_Details_View — plus the small existing-code reconciliation that aligns the account-opening path with the **confirmed** `POST /accounts` contract. It is a third sibling specification alongside `customer-banking-app` (v1) and `banking-app-realism`; both remain authoritative for everything they already cover, and this spec extends that foundation without restating or changing it except for the two reconciliations in Requirement 7.

Unlike `banking-app-realism`, whose new endpoints were consumed *defensively* as ASSUMPTIONS, the backend contract this spec consumes is **live and confirmed**. The five new upstream paths (`GET /catalogue`, `POST /accounts`, `POST /cards`, `GET /cards`, `GET /cards/{cardRef}`) and their response shapes, error codes, and HTTP statuses are fixed facts, recorded in the requirements' "Confirmed backend contract" section and used verbatim here. There are therefore no ASSUMED paths in this spec.

The Banking_App stays a **pure HTTP client** of the Sandbox_Gateway. It implements no banking business logic and holds no ledger state: it computes no eligibility, no rewards, and no card limits of its own. Every piece of product data — a catalogue entry, an opened account, an issued card — originates from the Sandbox_Gateway and is only presented by this application.

### Security posture is preserved without exception (BFF)

The central architectural decision is unchanged: **the Browser_Client never possesses the Access_Token or the Sandbox_Key**. Both secrets are attached to every upstream call from server-side Next.js route handlers (the BFF_Layer), inside the single shared `lib/server/sandboxClient.ts` choke point. Every new data need this spec introduces is served by a new or updated same-origin `/api/bff/*` route backed by a `sandboxClient` function; the Browser_Client MUST NOT call the Sandbox_Gateway directly (Requirement 6, Requirement 9.8). This invariant continues to be guarded by the existing static source scan and is reaffirmed below as this spec's Property for no-direct-gateway calls.

Every new route reuses the existing BFF plumbing — `requireSession`, `errorResponse`, `respondFromResult`, and `respondFromMutationResult` from `app/api/bff/_lib/respond.ts` — so credential confinement, the "forward only `status` + `error`" rule, and the "require a session before any outbound call" guard are inherited rather than reimplemented (Requirement 6.1–6.7).

### The owner is always derived server-side

For every product action, the owner is derived by the Sandbox_Gateway from the Access_Token and is never sent in a request body. `POST /accounts` carries only `{ accountType }`; `POST /cards` carries only `{ productCode }`. The reconciliation in Requirement 7 removes the obsolete `currency` field from the open-account body so the client matches the confirmed contract exactly (the gateway ignores any `currency`/`customer` field, and this spec stops sending one).

### Scope

In scope: the Product_Catalogue_View; the Deposit_Product_Open_View; the Card_Application_View; the Card_List_View; the Card_Details_View; the new `sandboxClient` wrappers and wire↔domain mappers (`getCatalogue`, `createCard`, `listCards`, `getCard`) plus the reconciled `createAccount`; the new BFF routes (`/api/bff/catalogue`, `/api/bff/cards`, `/api/bff/cards/[cardRef]`) plus the reconciled `/api/bff/accounts` `POST`; the extension of `AccountType` and the reshaping of `OpenAccountRequest`; the reconciliation of `OpenAccountForm`; reuse of the shared `Currency_Formatter`, `LoadingState`/`EmptyState`/`ErrorState`, and `mapMutationOutcome`; and the test suite driven by mocked sandbox responses.

Out of scope: any banking business logic (eligibility decisions, reward computation, credit-limit assignment, ledger posting, ownership enforcement) — all owned by the sandbox; the backend product implementation; and anything the two prior specs already delivered.

## Architecture

### Layered request flow (unchanged)

The layered flow is identical to the prior specs; the new routes slot into the same pipeline and reuse the same choke point.

```
Browser (React Server + Client Components)
    │  (same-origin fetch to /api/bff/*, cookie-based session)
    ▼
Next.js Route Handlers  ── the BFF proxy layer (server-only)
    │  requireSession() → reads access token from session + X-Sandbox-Key from env
    │  injects Authorization + X-Sandbox-Key + Content-Type; applies 10s timeout
    ▼
lib/server/sandboxClient.ts  ── the single outbound choke point
    │  sandboxFetch<T>() : header injection, timeout, wire↔domain mapping, normalize
    ▼
Sandbox Gateway  http://localhost:8081/api/v1
    ▼
RP Digital Bank Sandbox (external, independent)  ← the four new products live here
```

```mermaid
flowchart LR
    subgraph Browser["Browser (localhost:3000)"]
        UI["New client views<br/>Product catalogue / Deposit open /<br/>Card application / Card list / Card details<br/>+ reconciled OpenAccountForm"]
    end
    subgraph Server["Next.js Server (BFF)"]
        BFF["New + updated BFF route handlers<br/>GET /api/bff/catalogue<br/>POST /api/bff/accounts (reconciled)<br/>GET/POST /api/bff/cards<br/>GET /api/bff/cards/[cardRef]"]
        SC["sandboxClient<br/>(header injection + 10s timeout + wire↔domain)"]
    end
    subgraph External["External Systems"]
        GW["Sandbox Gateway<br/>localhost:8081/api/v1"]
    end

    UI -->|"fetch /api/bff/*"| BFF
    BFF -->|requireSession| BFF
    BFF --> SC
    SC -->|"Authorization + X-Sandbox-Key (server-side only)"| GW
```

### Route table (browser route → upstream sandbox call → notes)

New BFF routes map 1:1 to the confirmed sandbox endpoints and are thin wrappers that call one `sandboxClient` function and shape the response via the shared `respond.ts` helpers. The existing read routes are reused unchanged by the new views (e.g. the Dashboard's `GET /api/bff/accounts` list surfaces a newly opened deposit account on its next read).

| BFF route (browser calls this) | Upstream sandbox call | Requirement | Notes |
|--------------------------------|-----------------------|-------------|-------|
| `GET /api/bff/catalogue` | `GET /catalogue` | 1.1–1.11 | List exactly four Product_Catalogue_Entry items |
| `POST /api/bff/accounts` *(reconciled)* | `POST /accounts` | 2.1–2.13, 7.3–7.7 | Open deposit product; body `{ accountType }` only; 201 → available on next `GET /accounts` |
| `GET /api/bff/accounts` | `GET /accounts` | — | **Reused** by the Dashboard; surfaces the newly opened account |
| `POST /api/bff/cards` | `POST /cards` | 3.1–3.8 | Apply for a card; body `{ productCode }` only; 201 → available on next `GET /cards` |
| `GET /api/bff/cards` | `GET /cards` | 4.1–4.8 | List the caller's cards (empty array when none); `cardRef` pre-masked |
| `GET /api/bff/cards/[cardRef]` | `GET /cards/{cardRef}` | 5.1–5.8 | One card; 404 `CARD_NOT_FOUND` for missing-or-not-owned |

> **No ASSUMED paths.** Every upstream path above is confirmed and live. The base URL (`http://localhost:8081/api/v1` by default) and the two credentials resolve from `getConfig()` via the shared `sandboxClient` exactly as the prior specs do; no new environment variable is introduced (Requirement 8).

### Credential confinement on the new routes (Requirement 6)

Every new route is subject to the same posture as the prior specs, inherited verbatim from `sandboxClient` + `respond.ts`:

- `sandboxFetch` attaches `Authorization: Bearer <token>` and `X-Sandbox-Key: <key>` server-side via the pure `buildHeaders` helper (Requirement 6.1). `buildHeaders` applies caller headers first and then force-sets the two credentials and the origin, so a **client-supplied** `Authorization` or `X-Sandbox-Key` on the inbound browser request can never override the server-side values — the BFF never reads request headers for credentials (Requirement 6.6).
- If either credential is missing server-side, `sandboxFetch` returns `UNAUTHENTICATED` **without** issuing the outbound request, and `requireSession` independently returns a 401 before any sandbox call (Requirement 6.3). The resulting browser-facing status falls in the 401–403 range with a machine-readable code and no credential value.
- Only `status` + the machine-readable `error` code are forwarded to the browser; the raw upstream headers, token, and key never reach it (Requirements 6.2, 6.4, 6.7). `normalizeResponse` drops `message`/`path`/`timestamp` from the Error_Body for reads, forwarding only `status` + `error`.
- No outbound body for the catalogue, deposit-product opening, or card application carries an owner or customer-reference field; the gateway derives the owner from the token (Requirement 6.5).

### Configuration (Requirement 8)

The new routes resolve the Sandbox_Gateway base URL and Sandbox_Key from `getConfig()` exactly as the prior specs do; no literal gateway/issuer URLs or key values appear in any source this spec adds or modifies (Requirements 8.1, 8.2). This spec adds **no new required environment variable** — every new route targets the same gateway base URL under additional paths (Requirement 8.5). If a future need introduced a new required value, it would be documented in the environment example file with a non-secret placeholder and covered by the existing fail-fast startup validation that aborts and names any missing/empty value (Requirements 8.3, 8.4).

### Requirement 7 reconciliation of the existing account-opening code

This spec reconciles the already-built open-account path (from `banking-app-realism`) with the confirmed `POST /accounts` contract. The change is deliberately small and localized, and the existing open-account flow keeps working end-to-end (Requirement 7.8):

1. **`AccountType` extension (7.1).** The union in `lib/types.ts` becomes exactly `'SAVINGS' | 'CURRENT' | 'INVESTMENT' | 'TREASURES'`. Because `Account.type` and `mapAccount` already reference `AccountType`, all four values type-check and flow through the existing mapper with no mapper change (`mapAccount` already coerces the wire `accountType`/`type` string onto `Account['type']`). No value outside the four type-checks.
2. **`OpenAccountRequest` reshape (7.2).** The type becomes `{ accountType: AccountType }` with exactly one field — the `currency` field is removed. This is the single source of truth for the request body; dropping `currency` here makes every call site that builds the body stop sending it.
3. **`createAccount` wrapper (7.3).** `createAccount(body: OpenAccountRequest)` JSON-encodes exactly `{ accountType }` and sends it to `POST /accounts`. The body contains no `currency`, no customer-reference, and no other field. The OK payload maps onto the domain `Account` via the existing `mapAccount`.
4. **Accounts BFF route (7.4, 7.5).** The `POST` handler in `app/api/bff/accounts/route.ts` accepts the body only when it is a JSON object whose `accountType` is one of the four `AccountType` values; it no longer requires a `currency` field, and forwards a body consistent with step 3. A non-object body, or a missing/invalid `accountType`, is rejected with a 400 carrying a machine-readable code (`INVALID_BODY` / `INVALID_ACCOUNT_TYPE`) **before** any outbound call. The obsolete `INVALID_CURRENCY` branch and the `currency` validation are removed.
5. **`OpenAccountForm` reconciliation (7.6, 7.7).** The form presents a single account-type control offering exactly the four `AccountType` values and renders **no** currency input and collects **no** currency value. On a valid selection it `POST`s `{ accountType }` to `/api/bff/accounts`. Its validation, in-flight `SubmitGuard`, `mapMutationOutcome` rendering, and re-auth-once behavior are otherwise unchanged.

Because the change is confined to one type, one wrapper, one route validator, and one form, every other acceptance criterion of the two prior specs is behaviorally unchanged apart from the account-opening request body contract (Requirement 7.8). The Deposit_Product_Open_View (Requirement 2) builds on this reconciled path: it is the same `POST /api/bff/accounts` contract, restricted at the view level to the `{ INVESTMENT, TREASURES }` subset of the catalogue.

## Components and Interfaces

All new pages render the shared **AppHeader** while authenticated, reuse the shared `LoadingState` / `EmptyState` / `ErrorState` components, and follow the canonical per-region `RegionState` machine from `DashboardClient` / `AccountDetailsClient`: each data region is `loading | ok | empty | error`; the loading state renders from first paint (the fetch begins synchronously on mount, satisfying the 300 ms bound with no artificial delay); a 401 routes to re-authentication **once** per mount via a shared guard; and a 429 surfaces a rate-limit message with the retry control disabled and no auto-retry before at least 60 seconds. Every displayed monetary amount goes through the shared **Currency_Formatter** (`formatCurrency` from `lib/currency.ts`). The two mutating views (deposit open, card application) reuse the pure, total `mapMutationOutcome` mapper and the synchronous `SubmitGuard`, exactly as the reconciled `OpenAccountForm` does.

### New `sandboxClient` functions

New outbound functions live alongside the existing ones in `lib/server/sandboxClient.ts`, each routed through `sandboxFetch` with a defensive wire↔domain mapper, mirroring the v1 signatures and the `deps` injection seam used for testing. Path segments interpolated from a caller-supplied value are `encodeURIComponent`-encoded (as `getAccount` / `closeAccount` already do).

```typescript
// --- New products: catalogue (Requirement 1) ---
export async function getCatalogue(
  deps?: SandboxDeps,
): Promise<SandboxResult<ProductCatalogueEntry[]>>;   // GET /catalogue

// --- Deposit products: reconciled open-account (Requirement 2, 7) ---
export async function createAccount(
  body: OpenAccountRequest, deps?: SandboxDeps,
): Promise<SandboxResult<Account>>;                    // POST /accounts  — body { accountType } only

// --- Cards (Requirements 3, 4, 5) ---
export async function createCard(
  body: CardApplicationRequest, deps?: SandboxDeps,
): Promise<SandboxResult<Card>>;                       // POST /cards     — body { productCode } only
export async function listCards(
  deps?: SandboxDeps,
): Promise<SandboxResult<Card[]>>;                     // GET /cards      — empty array when none
export async function getCard(
  cardRef: string, deps?: SandboxDeps,
): Promise<SandboxResult<Card>>;                       // GET /cards/{cardRef} — 404 CARD_NOT_FOUND
```

Each wrapper threads `deps` through for testability and maps the wire shape to the domain type via a defensive mapper (`mapCatalogueEntry`, `mapCard`) that tolerates missing/renamed fields and never throws, exactly like the existing `mapAccount` / `mapTransaction`. `getCatalogue` and `listCards` degrade a non-array payload to an empty list via the existing `mapResult` + `Array.isArray` guard.

#### Wire types and mappers

The wire shapes and the mappers follow the established `WireAccount` / `mapAccount` pattern — a `Wire*` interface with every field optional, an `isRecord` guard, and total coercion of enum-like fields onto the domain union (as `coerceRecurrence` / `coerceScheduledTransferStatus` already do for scheduled transfers).

```typescript
/** Raw element from GET /catalogue. */
interface WireCatalogueEntry {
  productCode?: string;
  displayName?: string;
  category?: string;       // DEPOSIT_ACCOUNT | CREDIT_CARD
  rewardType?: string;     // CASHBACK | MILES  (card products only)
  eligibilityThreshold?: number; // SGD 2dp     (TREASURES only)
}

/** Raw element from GET /cards, POST /cards, GET /cards/{cardRef}. */
interface WireCard {
  cardRef?: string;        // already masked by the backend
  productCode?: string;
  rewardType?: string;     // CASHBACK | MILES
  creditLimit?: number;
  status?: string;
}

function mapCatalogueEntry(w: WireCatalogueEntry | null | undefined): ProductCatalogueEntry;
function mapCard(w: WireCard | null | undefined): Card;
```

`mapCatalogueEntry` coerces `category` onto `ProductCategory` and `rewardType` onto the optional `RewardType`, preserving `rewardType` / `eligibilityThreshold` only when present (so a deposit entry has no reward type and only TREASURES carries a threshold, per Requirement 1.5). `mapCard` coerces `rewardType` onto `RewardType` and leaves `cardRef` **exactly as returned** — the backend pre-masks it and the client never unmasks, reconstructs, or alters it (Requirement 4.3).

### New and updated BFF route handlers

Each handler mirrors the existing `accounts` / `payees` routes: `export const dynamic = 'force-dynamic'`, `runtime = 'nodejs'`, `requireSession()` first, server-side body validation for mutations (defence-in-depth), then delegate to one `sandboxClient` function and shape the response via `respondFromResult` (reads) or `respondFromMutationResult` (mutations, 201 success).

```typescript
// app/api/bff/catalogue/route.ts  (new)
export async function GET(): Promise<NextResponse>;              // getCatalogue → respondFromResult

// app/api/bff/accounts/route.ts   (reconciled — POST body { accountType } only)
export async function GET(): Promise<NextResponse>;              // unchanged (listAccounts)
export async function POST(req: Request): Promise<NextResponse>; // validate { accountType } → createAccount → respondFromMutationResult(201)

// app/api/bff/cards/route.ts  (new)
export async function GET(): Promise<NextResponse>;              // listCards → respondFromResult
export async function POST(req: Request): Promise<NextResponse>; // validate { productCode } → createCard → respondFromMutationResult(201)

// app/api/bff/cards/[cardRef]/route.ts  (new, dynamic segment)
export async function GET(
  req: Request, ctx: { params: { cardRef: string } },
): Promise<NextResponse>;                                        // getCard → respondFromResult (404 forwarded as CARD_NOT_FOUND)
```

- **Catalogue GET** requires a session, then delegates to `getCatalogue()` and returns `respondFromResult`. A non-JSON-array or malformed upstream body is normalized to an error result by `sandboxFetch`/`normalizeResponse` and surfaces as a retryable error state in the view (Requirement 1.8); a `401` and `429` map to the standard `UNAUTHENTICATED` / `RATE_LIMITED` responses (Requirements 1.10, 1.11).
- **Accounts POST (reconciled)** re-applies the account-type validation server-side via a small `validateOpenAccountBody` that accepts the body only when `accountType` is one of the four `AccountType` values (no `currency` check), rejecting an invalid body with 400 and a machine-readable code before any outbound call (Requirement 7.4, 7.5). On success it forwards the upstream outcome through `respondFromMutationResult(result, { createdStatus: 201 })`, so the distinct per-error-code states (`UNKNOWN_PRODUCT`/400, `DUPLICATE_PRODUCT`/409, `NOT_ELIGIBLE`/422, `MIRROR_UNAVAILABLE`/502, `NO_CUSTOMER_REF`/403) are forwarded with their upstream `status` + `error` code for the view to key on.
- **Cards POST** validates `{ productCode }` against `{ CARD_CASHBACK, CARD_MILES }` server-side (`INVALID_PRODUCT_CODE` on violation) before any outbound call, then delegates to `createCard` and forwards the outcome via `respondFromMutationResult(201)`; `UNKNOWN_PRODUCT`/400 and `DUPLICATE_PRODUCT`/409 forward with their upstream code.
- **Cards GET** delegates to `listCards`; an empty upstream array forwards as `[]` so the view renders its empty state (Requirement 4.5).
- **Card details GET** trims the `cardRef` route segment and rejects an empty segment with 400 `INVALID_CARD_REF` (mirroring the `[payeeId]` guard) before any outbound call; otherwise it delegates to `getCard(cardRef)`. An upstream 404 `CARD_NOT_FOUND` flows through `respondFromResult`'s `HTTP` branch, which forwards the clamped 404 status and the `CARD_NOT_FOUND` code so the view renders its distinct "not found or not owned" state (Requirement 5.4).

No new respond helper is needed — `respondFromResult` and `respondFromMutationResult` already cover every branch (200/201 success, 401, 429, clamped-HTTP with forwarded `error` code for 400/403/404/409/422/502, 504 timeout, 502 network/unexpected).

### New pages and client components

- **Product_Catalogue_View** — `app/products/page.tsx` + `ProductCatalogueClient.tsx`. On mount, fetches `GET /api/bff/catalogue` via a `bffGet`-style helper with a 10 s `AbortController` timeout. Renders a single `catalogue` region through the `RegionState` machine. On `ok` it lists each of the four entries showing `displayName` and `category` (Requirement 1.2); a `rewardType` is shown only when present (1.3), an `eligibilityThreshold` only when present and formatted by `formatCurrency(threshold, 'SGD')` as a two-decimal SGD amount (1.4), and a missing reward type / threshold is simply omitted with no error (1.5). Zero entries render the `EmptyState` (1.7); a non-array body, timeout, or other non-401/429 status renders the `ErrorState` with a retry that re-initiates the request (1.8, 1.9); a 401 routes to re-auth once (1.10); a 429 shows a rate-limit message with retry disabled (1.11). The view may link each DEPOSIT_ACCOUNT entry to the Deposit_Product_Open_View and each CREDIT_CARD entry to the Card_Application_View.

- **Deposit_Product_Open_View** — `app/products/accounts/open/page.tsx` + `DepositProductOpenForm.tsx`. A focused sibling of the reconciled `OpenAccountForm` restricted to the deposit subset: a single account-type control offering exactly `{ INVESTMENT, TREASURES }`, full client validation that rejects a missing or out-of-set `accountType` with a field-level error and sends nothing (Requirement 2.2), and a `POST /api/bff/accounts` with a body of `{ accountType }` only — no customer reference, no currency (2.1, 2.3). The in-flight `SubmitGuard` disables the submit control so a second open cannot be issued before the first resolves (2.13). The response is fed to `mapMutationOutcome`, extended with deposit-specific conflict copy (see Data Models / Error Handling) so each of `UNKNOWN_PRODUCT`/400, `DUPLICATE_PRODUCT`/409, `NOT_ELIGIBLE`/422, `MIRROR_UNAVAILABLE`/502, `NO_CUSTOMER_REF`/403 renders a **distinct** outcome state (2.5–2.9), a 201 renders a success state showing the returned `accountNumber`, `accountType`, `status`, and `balance` formatted with the returned `currency` (2.4), a 401 routes to re-auth (2.10), a 429 shows the rate-limit message (2.11), and timeout/network/any other status renders the generic retryable error (2.12). A newly opened account becomes visible to the Dashboard on its next `GET /api/bff/accounts` (2.4).

- **Card_Application_View** — `app/products/cards/apply/page.tsx` + `CardApplicationForm.tsx`. Mirrors the deposit form: a single product-code control offering exactly `{ CARD_CASHBACK, CARD_MILES }`, client validation rejecting a missing/empty/out-of-set `productCode` (Requirement 3.2), and a `POST /api/bff/cards` with body `{ productCode }` only and no owner/identity field (3.1). The `SubmitGuard` prevents a double apply. On 201 the success state shows the returned `cardRef`, `productCode`, `rewardType`, `status`, and `creditLimit` formatted by `formatCurrency` (3.3); `UNKNOWN_PRODUCT`/400 and `DUPLICATE_PRODUCT`/409 render distinct states that **retain** the product selection (3.4, 3.5); 401 routes to re-auth (3.6); 429 shows the rate-limit message (3.7); timeout/network/any other status renders the generic retryable error and retains the selection (3.8). A newly created card is visible to the Card_List_View on its next read (3.3).

- **Card_List_View** — `app/products/cards/page.tsx` + `CardListClient.tsx`. On mount, fetches `GET /api/bff/cards`. On `ok` with one or more cards it lists, per card, the `cardRef` (the pre-masked value, rendered verbatim — never unmasked or altered, Requirement 4.3), the `productCode`, the `rewardType` (CASHBACK or MILES), the `creditLimit` via `formatCurrency`, and the `status` (4.2). A loading state shows from first paint (4.4); an empty array renders the `EmptyState` "no cards" (4.5); a non-401/429 error or timeout renders the `ErrorState` with retry (4.6); a 401 routes to re-auth (4.7); a 429 shows the rate-limit message (4.8). Each row may link to the Card_Details_View keyed by the masked `cardRef`.

- **Card_Details_View** — `app/products/cards/[cardRef]/page.tsx` + `CardDetailsClient.tsx`. Mirrors `AccountDetailsClient`. On mount, fetches `GET /api/bff/cards/[cardRef]` through the same `bffGet` normalization. On `ok` it renders exactly the `cardRef` (masked, verbatim), `productCode`, `rewardType`, `creditLimit` via `formatCurrency`, and `status`, and no other identifier (Requirement 5.2), **read-only** with no create/update/delete control (5.8). A 404 `CARD_NOT_FOUND` renders a distinct "card not found or not owned" state showing no card field values and presenting that not-owned is indistinguishable from missing (5.4). A loading state shows from first paint (5.3); a timeout or other non-404/401/429 status renders the `ErrorState` with a retry that re-issues the same `GET /cards/{cardRef}` and preserves navigation context (5.5); a 401 routes to re-auth within 2 seconds and shows no card fields (5.6); a 429 shows the rate-limit message (5.7).

- **OpenAccountForm (reconciled)** — `app/accounts/open/OpenAccountForm.tsx`. As described in the Requirement 7 reconciliation: the currency input and its validation/state are removed; the account-type control offers all four `AccountType` values; the submitted body is `{ accountType }`. Everything else (the `SubmitGuard`, `mapMutationOutcome` rendering, re-auth-once) is unchanged.

### Client fetch + outcome helpers (reused patterns)

The read views reuse the `bffGet<T>` normalization pattern from `AccountDetailsClient` (a same-origin `fetch` with `credentials: 'same-origin'`, `Accept: application/json`, a 10 s `AbortController` timeout, and a normalized result union `ok | unauthenticated | rate-limited | not-found | error`). The two mutating views reuse the `postOpenAccount`-style helper that returns the `{ status, error?, message? }` shape consumed by `mapMutationOutcome`, mapping a thrown `fetch` to 504 `TIMEOUT` / 502 `NETWORK`. No new client plumbing is introduced beyond view-specific wiring.

## Data Models

New and extended domain types live in `lib/types.ts` (safe for server + client, no secrets), beside the existing `Account` / `AccountType` / `OpenAccountRequest`. The reconciliation edits are applied in place.

```typescript
// --- Reconciliation of the existing account model (Requirement 7.1, 7.2) ---

/**
 * Extended to the four confirmed product kinds. `Account.type` and the
 * `mapAccount` mapper already reference this union, so all four values
 * type-check and flow through unchanged; no other value type-checks (7.1).
 */
export type AccountType = 'SAVINGS' | 'CURRENT' | 'INVESTMENT' | 'TREASURES';

/**
 * Reshaped to exactly one field (7.2). The obsolete `currency` field is
 * removed so no call site can send it; the gateway derives the owner from the
 * token and ignores any currency/customer field.
 */
export interface OpenAccountRequest {
  accountType: AccountType;
}

// --- Product catalogue (Requirement 1) ---

/** The product kind grouping (Requirement 1 glossary: Product_Category). */
export type ProductCategory = 'DEPOSIT_ACCOUNT' | 'CREDIT_CARD';

/** Reward kind for a card product or card (Requirement 1 / 4 glossary). */
export type RewardType = 'CASHBACK' | 'MILES';

/**
 * One entry from GET /catalogue (Requirement 1.2–1.5). `rewardType` is present
 * only for card products; `eligibilityThreshold` (SGD, 2dp) only for TREASURES.
 * Both are optional so a deposit/non-TREASURES entry simply omits them (1.5).
 */
export interface ProductCatalogueEntry {
  productCode: string;              // INVESTMENT | TREASURES | CARD_CASHBACK | CARD_MILES
  displayName: string;
  category: ProductCategory;
  rewardType?: RewardType;          // card products only
  eligibilityThreshold?: number;    // TREASURES only (SGD, 2 decimal places)
}

// --- Cards (Requirements 3, 4, 5) ---

/**
 * A credit-card product held by the customer. `cardRef` arrives PRE-MASKED
 * from the backend (all but the last four characters replaced by `*`) and is
 * rendered verbatim — never unmasked, reconstructed, or altered (4.3).
 */
export interface Card {
  cardRef: string;                  // masked by the backend
  productCode: string;              // CARD_CASHBACK | CARD_MILES
  rewardType: RewardType;           // CASHBACK | MILES
  creditLimit: number;
  status: string;
}

/** The applied card product set (Requirement 3.2). */
export type CardProductCode = 'CARD_CASHBACK' | 'CARD_MILES';

/**
 * Body for POST /api/bff/cards → POST /cards (Requirement 3.1). Exactly one
 * field; the owner is derived server-side from the token and never sent.
 */
export interface CardApplicationRequest {
  productCode: CardProductCode;
}
```

The view and the BFF both validate `productCode` against the `CardProductCode` set before any outbound call.

### Wire → domain mapping (confirmed contract)

The confirmed sandbox wire shapes map onto the domain types at the BFF boundary via defensive mappers, mirroring `mapAccount` / `mapTransaction`:

| Domain type | Wire source | Mapper | Notes |
|-------------|-------------|--------|-------|
| `ProductCatalogueEntry` | `GET /catalogue` element | `mapCatalogueEntry` | Coerce `category`→`ProductCategory`, `rewardType`→`RewardType?`; keep `eligibilityThreshold` only when a finite number |
| `Account` | `POST /accounts` 201 body | `mapAccount` *(reused)* | Already coerces `accountType`/`type` onto the extended `AccountType` |
| `Card` | `POST /cards` 201, `GET /cards` element, `GET /cards/{cardRef}` | `mapCard` | `cardRef` passed through verbatim; `rewardType`→`RewardType`; `creditLimit`→number (0 when absent) |

Each mapper is **total**: a null/non-object element yields an empty-stringed / zeroed domain value rather than throwing (as the existing mappers do), and an unrecognized `category` / `rewardType` coerces to a safe default rather than producing an out-of-union value. `getCatalogue` / `listCards` map a non-array OK payload to `[]`.

### Outcome presentation reuse

The two mutating views consume the existing, pure, total `mapMutationOutcome` (`lib/transferPresentation.ts`), which already maps `201/202/403/409/401/429/504/502/other` to distinct `MutationPresentation` states with `isSuccess` / `requiresReauth` / `isRateLimit` / `canRetry` flags and a 60-second rate-limit retry window. Two gaps are filled so every product error code maps to a **distinct** observable state as Requirement 2 and 3 demand:

- The deposit view needs distinct states for the **400 `UNKNOWN_PRODUCT`**, **422 `NOT_ELIGIBLE`**, **502 `MIRROR_UNAVAILABLE`**, and **403 `NO_CUSTOMER_REF`** codes (409 `DUPLICATE_PRODUCT` already has a distinct conflict state). Because `mapMutationOutcome` currently funnels 400 and 403 by status alone, the product views layer a thin, product-specific message selection keyed on the forwarded `error` code on top of the mapper's `kind`/`severity`/flags — i.e. the mapper decides the *behavioral* outcome (success / reauth / rate-limit / retryable), and a small `PRODUCT_ERROR_COPY` lookup (keyed by `error` code) supplies the distinct human-readable title/message per code. This keeps the single source of truth for the behavioral flags while satisfying "distinct outcome state per code" at the presentation layer.
- The `error`-code→copy table covers `UNKNOWN_PRODUCT`, `DUPLICATE_PRODUCT`, `NOT_ELIGIBLE`, `MIRROR_UNAVAILABLE`, `NO_CUSTOMER_REF` (deposit) and `UNKNOWN_PRODUCT`, `DUPLICATE_PRODUCT` (card), plus `CARD_NOT_FOUND` for the card-details read. An unknown code falls back to the mapper's generic copy so the mapping stays total.

Because each code yields a different `data-outcome` discriminator + message while the behavioral flags come from the total mapper, the "distinct state per error code" and "mapper is total" guarantees hold together.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

These properties target the presentation-fidelity, validation, outcome-mapping, and security-critical logic this spec adds, following the prior specs' posture: each is implemented as a single property-based test configured for a minimum of 100 iterations and tagged **Feature: new-bank-products-ui, Property {number}: {property_text}**. Pure per-view UI-state, timing, navigation, and single-status rendering behaviors are covered by example/integration tests in the Testing Strategy instead. The prework classified every acceptance criterion; the properties below consolidate the testable ones after redundancy elimination.

### Property 1: Catalogue presentation fidelity

*For any* successful `GET /catalogue` response, the Product_Catalogue_View SHALL render, for each returned Product_Catalogue_Entry, that entry's `displayName` and its `category`; SHALL render the entry's `rewardType` if and only if the entry has one (and otherwise omit it without error); and SHALL render the entry's `eligibilityThreshold` if and only if the entry has one, formatted by the Currency_Formatter as an SGD amount with exactly two decimal places (and otherwise omit it without error).

**Validates: Requirements 1.2, 1.3, 1.4, 1.5**

### Property 2: Card presentation fidelity and masked-ref invariant

*For any* Card returned by `GET /cards` or `GET /cards/{cardRef}`, the Card_List_View and the Card_Details_View SHALL render exactly that card's `cardRef`, `productCode`, `rewardType`, `creditLimit` (formatted by the Currency_Formatter), and `status` — and no card identifier other than `cardRef` — and the rendered `cardRef` SHALL equal the backend-returned value character-for-character, never unmasked, reconstructed, or otherwise altered.

**Validates: Requirements 4.2, 4.3, 5.2**

### Property 3: Validation soundness and client/server parity

*For any* deposit-product `accountType` input and *for any* card-application `productCode` input: *if* the input is missing, empty, or outside its accepted set (`{ INVESTMENT, TREASURES }` for an account type, `{ CARD_CASHBACK, CARD_MILES }` for a product code), *then* the Banking_App SHALL surface a field-level error and SHALL NOT send the request; and *if* the input is within its accepted set, the request SHALL be sent. Moreover, the pure client-side validation verdict for the open-account body SHALL equal the verdict enforced by the `POST /api/bff/accounts` route (accept and reject the identical `accountType` inputs), and the route SHALL reject every non-object body or body with a missing/invalid `accountType` without issuing any outbound call, returning a machine-readable error code.

**Validates: Requirements 2.2, 3.2, 7.4, 7.5**

### Property 4: Outbound POST body shape

*For any* accepted deposit-product selection, the body of the outbound `POST /accounts` request SHALL contain exactly the field `accountType` (equal to the selection) and SHALL NOT contain a `currency` field, a customer-reference field, or any other field; and *for any* accepted card selection, the body of the outbound `POST /cards` request SHALL contain exactly the field `productCode` (equal to the selection) and SHALL NOT contain an owner or identity field.

**Validates: Requirements 2.1, 2.3, 3.1, 6.5, 7.3, 7.7**

### Property 5: Deposit-product outcome determinism and totality

*For any* HTTP status the Sandbox_Gateway returns for an open-deposit-product request, the Deposit_Product_Open_View outcome mapping SHALL produce exactly one outcome state; the covered outcomes — 201 success, 400 `UNKNOWN_PRODUCT`, 409 `DUPLICATE_PRODUCT`, 422 `NOT_ELIGIBLE`, 502 `MIRROR_UNAVAILABLE`, 403 `NO_CUSTOMER_REF`, 401, and 429 — SHALL map mutually-exclusively to distinct, observable states (the 401 state routing to re-authentication, the 429 state suppressing automatic retry before at least 60 seconds); and *every* other status, timeout, or connectivity failure SHALL map to the generic retryable error state distinct from the enumerated business states — so the mapping is total and never leaves an outcome unhandled.

**Validates: Requirements 2.5, 2.6, 2.7, 2.8, 2.9, 2.12, 9.6, 10.3**

### Property 6: Card-application outcome determinism and totality

*For any* HTTP status the Sandbox_Gateway returns for a card application, the Card_Application_View outcome mapping SHALL produce exactly one outcome state; the covered outcomes — 201 success, 400 `UNKNOWN_PRODUCT`, 409 `DUPLICATE_PRODUCT`, 401, and 429 — SHALL map mutually-exclusively to distinct, observable states (the 401 state routing to re-authentication, the 429 state suppressing automatic retry before at least 60 seconds); and *every* other status, timeout, or connectivity failure SHALL map to the generic retryable error state distinct from the enumerated states, retaining the customer's product selection — so the mapping is total and never leaves an outcome unhandled.

**Validates: Requirements 3.4, 3.5, 3.8, 10.4**

### Property 7: Credential confinement for the new BFF routes

*For any* new or updated `/api/bff/*` route introduced by this spec (catalogue, accounts `POST`, cards, card details) and *for any* upstream outcome (success, any error status, or a normalized `Error_Body`), the response the route returns to the Browser_Client — across its status line, headers, body, and cookies — SHALL NOT contain the Access_Token value or the Sandbox_Key value, forwarding only the required data plus the numeric `status` and the string `error` code; and when either credential is absent server-side the route SHALL return an unauthenticated-range (401–403) response with a machine-readable code and without issuing the outbound request.

**Validates: Requirements 6.2, 6.3, 6.4, 6.7, 10.6**

### Property 8: Header injection and client-header ignore on the new routes

*For any* new or updated `/api/bff/*` route and method introduced by this spec, the outbound request issued to the Sandbox_Gateway SHALL carry the server-side `Authorization: Bearer <access_token>` header and the server-side `X-Sandbox-Key` header (and `Content-Type: application/json` for requests with a body); and *for any* client-supplied `Authorization` or `X-Sandbox-Key` header on the inbound browser request, the outbound request SHALL carry the server-side credential values rather than the client-supplied ones.

**Validates: Requirements 6.1, 6.6**

### Property 9: No direct browser-to-gateway calls for the new views

*For any* data need in a client view introduced by this spec, the request target SHALL be a same-origin `/api/bff/*` endpoint and SHALL NEVER be the Sandbox_Gateway or Identity_Provider origin directly, and no gateway/issuer host literal SHALL appear in any client-reachable source added or modified by this spec.

**Validates: Requirements 8.2, 9.8, 10.7**

### Property 10: Open/apply submit single-flight guard

*For any* sequence of submit activations issued while an open-deposit-product or card-application request is already in flight, the Banking_App SHALL keep the submit control disabled such that at most one outbound request is issued per completed submit cycle (the synchronous `SubmitGuard`, immune to React batching).

**Validates: Requirements 2.13**

## Error Handling

### Reused read-view status → region-state mapping

The three read views (Product_Catalogue_View, Card_List_View, Card_Details_View) reuse the `RegionState` machine and the `bffGet` normalization from `AccountDetailsClient`:

- **Loading** from first paint (the fetch begins synchronously on mount, no artificial delay), satisfying the 300 ms bound (Requirements 1.6, 4.4, 5.3, 9.2).
- **Empty** on a successful zero-item response (Requirements 1.7, 4.5, 9.7).
- **Timeout** via `AbortController` at the 10 s view cap; cancels the request and shows a timeout message + retry (Requirements 1.9, 4.6, 5.5, 9.4).
- **Network / connectivity** → connectivity message + retry that re-initiates the request (Requirements 1.9, 4.6, 5.5, 9.3).
- **Malformed body** (catalogue non-array) → error state + retry (Requirement 1.8).
- **401** → treat as unauthenticated and route to re-authentication **once** per mount via the shared guard; the card-details view shows no field values and routes within 2 s (Requirements 1.10, 4.7, 5.6).
- **429** → rate-limit message with the retry control disabled, no auto-retry before ≥ 60 s (Requirements 1.11, 4.8, 5.7, 9.6).
- **404 `CARD_NOT_FOUND`** (card details only) → a distinct "card not found or not owned" state showing no card field values, presenting not-owned as indistinguishable from missing (Requirement 5.4).
- **Other error status** → observable error reflecting the forwarded `error` code, prior data retained, navigation preserved (Requirement 9.5).

### Mutating-view outcome mapping (deposit open, card application)

Both mutating views feed the BFF `{ status, error?, message? }` response to the pure, total `mapMutationOutcome` for the behavioral outcome (success / reauth / rate-limit / retryable + the 60 s retry window), and layer a `PRODUCT_ERROR_COPY` lookup keyed on the forwarded `error` code for the distinct per-code title/message:

| Upstream outcome | Behavioral state (mapMutationOutcome) | Distinct copy key | Requirement |
|------------------|---------------------------------------|-------------------|-------------|
| `201` | Success (created); available on next read | — (success copy) | 2.4, 3.3 |
| `400 UNKNOWN_PRODUCT` | Retryable/error | `UNKNOWN_PRODUCT` | 2.5, 3.4 |
| `409 DUPLICATE_PRODUCT` | Conflict | `DUPLICATE_PRODUCT` | 2.6, 3.5 |
| `422 NOT_ELIGIBLE` | Error (deposit only) | `NOT_ELIGIBLE` | 2.7 |
| `502 MIRROR_UNAVAILABLE` | Generic retryable (with retry) | `MIRROR_UNAVAILABLE` | 2.8 |
| `403 NO_CUSTOMER_REF` | Forbidden (deposit only) | `NO_CUSTOMER_REF` | 2.9 |
| `401` | Re-authentication | — (routes to signIn) | 2.10, 3.6 |
| `429` | Rate limit; no auto-retry < 60 s | — (rate-limit copy) | 2.11, 3.7 |
| timeout(504) / network(502) / any other | Generic retryable error, selection retained | — (generic copy) | 2.12, 3.8 |

Because the behavioral flags come from the total `mapMutationOutcome` while each `error` code yields a distinct `data-outcome` discriminator + message, the "distinct state per error code" (Requirements 2.5–2.9, 3.4, 3.5) and "mapper is total" (Requirements 2.12, 3.8) guarantees hold together (Properties 5 and 6). The card-application view additionally retains the product selection on every non-success outcome so the customer can retry or re-choose (Requirements 3.4, 3.5, 3.8).

### BFF normalization and secret confinement (inherited)

All new routes inherit the confinement posture: `requireSession` returns 401 without an outbound call when unauthenticated; `sandboxFetch` returns `UNAUTHENTICATED` without an outbound call when a credential is missing server-side; `normalizeResponse` forwards only `status` + `error` (dropping `message`/`path`/`timestamp`); and `respondFromResult` / `respondFromMutationResult` clamp the HTTP status and forward the upstream `error` code (so a 400/403/404/409/422/502 reaches the view with its code). The Access_Token and Sandbox_Key never appear in any response header, body, cookie, or status line, and client-supplied credential headers are ignored in favor of the server-side values (Requirement 6, Properties 7 and 8).

## Testing Strategy

Tests use **Vitest + React Testing Library + MSW (Mock Service Worker) + fast-check**, with all Sandbox_Gateway interactions **mocked** (MSW for route/integration tests, `fetch`/`deps` fakes for unit-level helpers). No test issues a network request to the live Sandbox_Gateway, and the suite does not depend on the backend repository (Requirement 10.1). Tests are colocated with the code they cover, matching the existing layout. This continues the prior specs' example/integration-first approach for UI behavior, complemented by property-based tests for the presentation-fidelity, validation, outcome-mapping, and security-critical paths.

### Property-based tests

Each correctness property is implemented by a **single** fast-check property test at **≥ 100 iterations**, tagged **Feature: new-bank-products-ui, Property {number}: {property_text}**, using the existing fast-check library (not a hand-rolled one):

- **Property 1** — generate arbitrary catalogue responses (entries with/without `rewardType` and `eligibilityThreshold`); assert each entry's `displayName` + `category` render, the optional fields render iff present, and a present threshold renders as `formatCurrency(threshold, 'SGD')` with two decimals.
- **Property 2** — generate arbitrary card lists/single cards (with arbitrary pre-masked `cardRef` strings); assert exactly the five fields render, `creditLimit` via `formatCurrency`, and the rendered `cardRef` equals the input byte-for-byte with no other identifier shown.
- **Property 3** — generate arbitrary `accountType` and `productCode` strings; assert invalid → field error + no request, valid → request sent; and assert the client open-account validator and the `POST /api/bff/accounts` route validator accept/reject the identical inputs, with the route issuing no outbound call on rejection.
- **Property 4** — generate arbitrary accepted selections; assert the outbound `POST /accounts` body equals `{ accountType }` (no `currency`/customer/other field) and the outbound `POST /cards` body equals `{ productCode }` (no owner/identity field).
- **Property 5 / 6** — generate arbitrary HTTP statuses (and the enumerated `error` codes); assert the deposit and card outcome mappings each yield exactly one state, the covered statuses map to mutually-exclusive distinct states, and every uncovered status/transport failure maps to the generic retryable error (with the card view retaining the selection).
- **Property 7** — drive each new route with fake `deps` (token/config/fetch) over arbitrary upstream statuses and `Error_Body` payloads; assert no secret appears anywhere in the response and the missing-credential path issues no outbound call and returns a 401–403 code.
- **Property 8** — drive each new route/method with arbitrary client-supplied credential headers; assert the outbound request always carries the server-side `Authorization` + `X-Sandbox-Key` (and `Content-Type` for bodied requests), never the client-supplied values.
- **Property 9** — extend the existing static no-direct-gateway scan so the new client views appear in the discovered set and every fetch target is a `/api/bff/*` path with no gateway/issuer host literal.
- **Property 10** — drive the open/apply submit guard through arbitrary rapid activation sequences; assert at most one outbound request per completed cycle.

### Unit and integration (example) tests

- **Per-view states** — for each of the five views, assert the loading, empty, and error states (error states carry an observable indication and a working retry) using mocked responses (Requirements 9.1, 10.2).
- **Deposit status coverage** — one test per status among 201, 400 `UNKNOWN_PRODUCT`, 409 `DUPLICATE_PRODUCT`, 422 `NOT_ELIGIBLE`, 502 `MIRROR_UNAVAILABLE`, 403 `NO_CUSTOMER_REF`, 401, 429, each asserting a distinct observable outcome (complements Property 5, Requirement 10.3).
- **Card-application status coverage** — one test per status among 201, 400 `UNKNOWN_PRODUCT`, 409 `DUPLICATE_PRODUCT`, 401, 429, each asserting a distinct observable outcome and that the selection is retained on non-success (complements Property 6, Requirement 10.4).
- **Card-details 404** — mock a 404 `CARD_NOT_FOUND`; assert the distinct "not found or not owned" state with no card field values, distinct from every other card-details outcome (Requirements 5.4, 10.5).
- **Success renders** — deposit 201 shows `accountNumber`/`accountType`/`status`/`balance` (via `formatCurrency`); card 201 shows `cardRef`/`productCode`/`rewardType`/`status`/`creditLimit` (via `formatCurrency`) (Requirements 2.4, 3.3).
- **Re-auth / rate-limit / read-only** — 401 routes to `signIn` once (catalogue, deposit, card application, card list, card details; card details within 2 s with no fields); 429 shows the rate-limit message with retry disabled; card-details renders no mutating control (Requirements 1.10, 2.10, 3.6, 4.7, 5.6, 5.8).
- **Requirement 7 reconciliation** — type-check confirms `AccountType` is exactly the four values and `OpenAccountRequest` is exactly `{ accountType }` (7.1, 7.2); a mapper example maps each of the four wire `accountType` values through `mapAccount` (7.1); the reconciled `OpenAccountForm` renders exactly four account-type options and no currency input (7.6); and the **existing open-account test suite is re-run and stays green** after the reconciliation (7.8).
- **Credential confinement example** — assert the Access_Token and Sandbox_Key never appear in any browser-facing response from any new route, for both successful and error responses (Requirement 10.6, complementing Property 7).
- **Currency_Formatter usage** — assert the views render amounts through the shared `formatCurrency` rather than an inline `Intl` call.

### Continuous Integration

The new tests run inside the existing GitHub Actions pipeline (install → lint → type-check → build, with tests), using only this repository's sources and mocked sandbox responses; no step depends on the sandbox or backend repositories (Requirement 10.1).
