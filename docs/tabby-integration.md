# Tabby (buy now, pay later) integration

Release 1: in-store (Quick Sale / Calendar) payments by Tabby QR, refunds, webhook, reconciliation.
Not included yet: online booking prepayment, public package/membership purchase, Tabby disputes.

Each salon connects **its own** Tabby merchant account (Add-ons > Tabby). Credentials are per salon and per
environment (TEST / LIVE) and are never shared between salons or between environments.

## How a payment flows

1. Cashier picks **Tabby** at checkout. The backend creates a `pos_payment_requests` row and a Tabby session
   (`POST /api/v2/checkout`, POS payload) and returns Tabby's QR image link.
2. The client scans the QR with the Tabby app. The screen checks every 5 seconds; **Check payment status** asks at once.
3. Tabby tells us the payment is `AUTHORIZED` (webhook, a screen check, or the scheduler). Whoever sees it first
   takes the **capture claim** (atomic `UPDATE`), captures the full amount with the fixed reference
   `capture-<tabby_payment_id>`, and the payment becomes `CLOSED`.
4. Only then is the bill saved: the outcome is fed to `posPaymentsService.applyProviderStatus`, the one path into
   `payments` / `sales`. It is unique per request, so duplicates cannot record twice.
5. Unfinished QR sessions are cancelled after **300 seconds** (never fewer than 180). Only a session Tabby still has
   as unfinished is cancelled; an authorized payment is never cancelled.

Statuses only move forward (`CREATED` → `AUTHORIZED` → `CLOSED`; `REJECTED` / `EXPIRED` are dead ends). Pending,
rejected or expired payments never reach `payments`, so they are never counted as sales.

## Endpoints

Settings (login required; `view_settings_payment_gateways` to read, `manage_payment_gateways` to change):

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/payment-gateways/tabby` | Settings for TEST and LIVE (secret key never returned, only last 4) |
| PUT | `/api/v1/payment-gateways/tabby` | Save settings; registers the Tabby webhook when it can |
| POST | `/api/v1/payment-gateways/tabby/test` | Test connection `{ environment }` |
| POST | `/api/v1/payment-gateways/tabby/active` | Turn on/off `{ environment, active }` (one environment on at a time) |
| GET | `/api/v1/payment-gateways/tabby/payments` | Tabby payments list (ids, amounts, captured, refunded, status) |
| GET | `/api/v1/payment-gateways/tabby/availability` | Flags only, for checkout screens |

Payments use the existing `POST /api/v1/pos-payments` with `provider: "tabby"` and payment method `Tabby`.
Refunds use the existing `POST /api/v1/refunds/appointment/:id` with a `{ method: "Tabby", amount }` leg.

Webhook (public, no login): `POST /api/v1/payments/tabby/webhook`
- Authenticated by the header `X-Auth-Key`, compared to the secret stored for the salon that owns the payment.
  The salon is found from our own payment record, never from the body.
- Unknown payment id → `404` (Tabby retries; the webhook can arrive before our own save).
- Events are stored once (`tabby_webhook_events.dedupe_key`), acknowledged with `200`, then processed. Processing
  always re-reads the payment from Tabby; the webhook body is never used for accounting.

## Refunds

- Checked first against Tabby's own captured/refunded totals (and refunds still pending): never more than was
  captured, only within 180 days, only a captured payment, one Tabby leg per refund.
- The refund is saved as `PENDING` inside the refund transaction, **then** Tabby is called with the fixed
  reference `refund-<refund_id>`, and it becomes `REFUNDED` only after Tabby answers.
- Tabby unreachable, busy or the payment disputed (409) → stays `PENDING`; the scheduler repeats the same call for up to
  2 days. A clear refusal (other 4xx) → `FAILED`; the cashier is told to pay the client back another way.

## Scheduler (every 60 seconds)

Re-runs unfinished webhook events, captures `AUTHORIZED` payments nobody captured, cancels unfinished POS sessions,
checks sessions still `CREATED` after 35 minutes, retries pending Tabby refunds.

## Deployment

Order matters. Per project policy the migrations are **not** run automatically; run each by hand, dev → QA → prod,
**before** deploying the backend:

1. `Migration/create_payment_gateway_configs.sql` (also adds the two permission keys; staff need a role that grants them)
2. `Migration/create_tabby_payments.sql`
3. `Migration/add_tabby_method_support.sql` (also re-sets `sales_payment_method_check` to the permissive form)

Server settings:
- `PUBLIC_BASE_URL` must be the public HTTPS address of this API, otherwise the webhook cannot be registered
  (saving still works; Settings says payment updates are not connected).
- `JWT_SECRET` (or `AI_CREDENTIALS_KEY`) encrypts the saved keys. Changing it makes saved Tabby keys unreadable;
  the salon must save them again.

Per salon:
1. Salon has a Tabby merchant account, test keys and a merchant (branch) code; Tabby has enabled POS for it.
2. Add-ons > Tabby: choose TEST, enter region, merchant code, secret key (`sk_test_…`), shop latitude/longitude,
   Save, **Test connection**, **Turn on**.
3. Run Tabby's test cases (below). Then Tabby QA. Then repeat with LIVE keys; the webhook is registered again with
   the live key (test-key webhooks only receive test payments).

A test key is refused in LIVE mode and a live key in TEST mode.

## Test checklist (Tabby test buyer: `otp.success@tabby.ai`, phone `+971500000001`, OTP `8888`)

1. Quick Sale with Tabby → scan QR → pays → bill paid once; Tabby shows the payment `CLOSED` with a capture.
2. Cancel before scanning → payment cancelled, bill unpaid.
3. Close the browser after paying → the webhook/scheduler still captures and saves the bill.
4. Duplicate webhook (resend from Tabby) → no second payment.
5. Full refund, partial refund, several partial refunds → total never above captured; repeat with same reference does nothing.
6. Pre-scoring reject buyer `+971500000002`, and `otp.rejected@tabby.ai` → no bill saved, message shown.
7. Wrong keys → Test connection says so. Two salons with different keys stay separate. Test vs live stay separate.
8. Leave a QR unscanned for 5 minutes → session cancelled, bill unpaid.

Automated tests: `npx jest src/modules/tabby src/modules/refunds/refunds.tabby.test.ts src/modules/transactions/payment-method.tabby.test.ts`
(frontend: `vitest run src/features/bookings/utils/posRouting.tabby.test.ts`, run from `C:\`).

## Known limitations / to confirm with Tabby

- Tabby must enable POS/QR for the merchant; the POS payload (terminal id in `description`, location in `attachment`)
  follows Tabby's POS page, and Tabby may need buyer fields we do not send.
- Whether POS payments are auto-captured by Tabby is unconfirmed; we capture ourselves with a stable reference, which
  is safe either way.
- Webhook registration assumes Tabby's "list webhooks" answer is an array; check with real keys.
- AED only. Disputes are not handled. Online booking prepayment is not built.
