# Register Booking or another merchant

For a new developer-owned application, start with the [Developer Portal](developer-portal.md). This guide covers the pre-approved Booking example and the Bank operator’s command-line workflow.

**Bank is deployed once.** Booking, a webshop, and any later merchant each use the same Bank API with their own confidential OAuth client. They don't share a Docker network, a database, their customer logins, or their secrets.

Bank first approves the application ID, recipient account, exact return URL, and whether the client can request payouts. It then issues the connection details to that application's operator. The API derives the receiving account from the verified client identity. A browser or merchant request cannot replace it.

## Register Booking in the sandbox

In the **Bank** repo, start the bank once:

```bash
node scripts/setup-auth.mjs
docker compose up --build -d
```

When Bank is up, the bank operator runs:

```bash
node --env-file=.env scripts/register-merchant.mts \
  booking-checkout 299999999988 http://localhost:8090/payment-return \
  --allow-loopback-http --allow-payout
```

`299999999988` is the seeded `bookingapp` account. The registrar checks the ledger binding, the independent Bank Keycloak client, the service-account permissions, and the token audience. It creates or reuses credentials without silently rotating a working secret or changing the receiving account. It saves the issued configuration in `.merchant-credentials/booking-checkout.env` (ignored by Git, file mode 0600).

The built-in Booking and Webshop registrations start with isolated development credentials. Running the command issues the relevant connection sheet and verifies the registration. Booking does not read Bank's `.env` or activate its checkout automatically.

## Use the issued details in Booking

Copy the issued values into **Booking's own** local `.env` (do not overwrite its Booking user/identity settings), or pass that credential file explicitly as an additional Compose `--env-file`. Only the Booking backend uses the secret.

| Setting | Meaning |
| --- | --- |
| `BANK_API_URL` | Bank API address reachable by the Booking server |
| `BANK_TOKEN_ENDPOINT` | Bank issuer's OAuth token endpoint, reachable by the Booking server |
| `BANK_APPROVAL_ORIGIN` | Bank checkout origin reachable by the customer's browser |
| `BANK_MERCHANT_CLIENT_ID` / `BANK_MERCHANT_CLIENT_SECRET` | Booking's confidential OAuth credentials |
| `BOOKING_BANK_RETURN_URL` | Exact Booking callback approved by Bank |
| `BANK_ALLOW_INSECURE_HTTP` | Local lab only. Leave disabled for deployment over HTTPS. |

On Docker Desktop the file uses `host.docker.internal` for the two server calls and `localhost` for the customer's browser. If a Linux Docker container cannot reach a host port bound only to loopback, use an explicit private development bind address with a host firewall, or deploy the Bank behind a reachable HTTPS endpoint. Don't publish the local demo bank or dev Keycloak to the internet.

## Register a webshop or another app

The seeded `webshop-checkout` uses account `299999999989`, return URL `http://localhost:8095/payment-return`, and no payout permission:

```bash
node --env-file=.env scripts/register-merchant.mts \
  webshop-checkout 299999999989 http://localhost:8095/payment-return \
  --allow-loopback-http
```

For another app, provision an approved receiving account in Bank, choose a new client ID ending in `-checkout`, and use the exact callback that app serves. The app operator configures only their own issued credential file. A registered payment-only merchant does not need a Bank restart. A useful production equivalent is an internal merchant registry backed by your identity service and reviewed by the Bank's operations team. The local registrar uses developer-only Bank admin credentials; don't expose it as a public or production onboarding API.

The merchant uses the credentials to obtain a short-lived access token for `bank-api` and sends it in the `Authorization: Bearer …` header:

1. `POST /api/payment-intents` with integer cents, currency, the merchant's order reference (the lab field is named `bookingReference`), its approved `returnUrl`, and an `Idempotency-Key`. Don't send a recipient or payer account.
2. Open the Bank's hosted approval page for the returned intent ID. The customer signs in at Bank and chooses their funding account. This is separate from the merchant's service token.
3. Reconcile `GET /api/payment-intents/{id}` server to server. A browser return is not proof of settlement. The API limits status and refunds to the merchant that created the intent. Bank pays approved hosts only when an entitled merchant separately requests a payout.

All money and settlement here are simulated. The API authentication, merchant separation, ownership, and retries run for real.
