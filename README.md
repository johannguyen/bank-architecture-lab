# Bank Architecture Lab

A full-stack learning application: **React**, **ASP.NET Core 10**, **Rust/Axum**, **SQL Server**,
and a separate simulated payment-rail service. No real money moves. It is not
registered or certified for any payment scheme.

## Run locally

Requires Docker with Compose v2. SQL Server’s Linux image targets x86-64.
On Apple Silicon, the SQL container requests amd64 emulation; if your Docker
setup cannot run it, use an x86-64 machine.

Run from the Bank repository root with Docker Compose:

```sh
docker compose up --build -d
docker compose logs -f bank keycloak
```

Bank starts its own Keycloak, SQL Server, simulated rail, both Bank APIs and
the web gateway. Booking and a shared Docker network are not required.
The checked-in `.env` contains public demo credentials. Use them only on localhost. No setup script is needed. To keep custom credentials, put them in the ignored `.env.local` and run `docker compose --env-file .env --env-file .env.local up --build -d`. Keep the credentials that initialized any existing SQL or Keycloak volume. To start fresh without deleting data, stop the old stack (without `-v`) and use `docker compose -p bank-fresh up --build -d`.

Open the same React UI in any of these modes:

| URL | Request routing |
| --- | --- |
| [localhost:8081](http://localhost:8081) | Either API with automatic failover |
| [localhost:8082](http://localhost:8082) | ASP.NET Core API only |
| [localhost:8083](http://localhost:8083) | Rust/Axum API only |

Choose **Sign in** as `bank-demo` with `BANK_DEMO_PASSWORD` from Bank's `.env` (or your private override). The existing Alice and Bob seed accounts belong to
that identity. Use `bank-other` with `BANK_OTHER_PASSWORD` to start with a
separate account list. Enter a known account number to send to another user;
the sender does not get access to that account's balance or unrelated transfers.
These are disposable demo credentials, not real bank identities.

All three views share the same accounts, transfer references and ledger.
The `X-Bank-Engine` response header identifies the API that handled the request.
The reverse proxy will not automatically replay a write it already forwarded;
retry an uncertain transfer using its original idempotency key.
Create as many named test accounts as you need with distinct, generated numeric
account numbers and simulated opening balances. Select a sender and recipient,
then use the separate buttons for **normal**, **rejected**, **late settlement**,
**lost HTTP response + same-key retry**, **duplicate submission**, or **competing
transfers**. With competing transfers, two *different* IDs are submitted; choose
an amount exceeding half the available balance to see one rejected.
A settled transfer has a separate **Simulate return** button on its row.

```sh
# End-to-end test, requires Node 22+, Chromium and a fresh demo database:
npm ci --prefix frontend
npx --prefix frontend playwright install chromium
node --env-file=.env tests/standalone-auth.mjs
node --env-file=.env tests/smoke.mjs
# Optional: stop/restart each bank API to verify nginx failover (interrupts the pinned ports):
node tests/failover.mjs

# Stop and retain demo data:
docker compose down

# Delete standalone Bank's transactions AND its local Keycloak identities:
docker compose down -v
```

The seeded demo accounts are Alice (€500) and Bob (€200). Docker publishes only
the web gateway and Keycloak on loopback; nginx proxies API calls to the private
backends. SQL and the rail have no published ports.
The bank and rail use different SQL users scoped to their respective databases.
Only the bootstrap container uses the administrator login. See `.env.example`
for local defaults; configure overrides before creating the SQL volume.
These are lab credentials and trust settings, not production secret handling.

## Identity and access

- Bank's Keycloak is available at [localhost:8191](http://localhost:8191).
  Both APIs validate the exact `http://localhost:8191/realms/banking-lab` issuer
  and fetch discovery/signing keys over the Bank-only identity network from
  `keycloak:8080`. Set `BANK_KEYCLOAK_PORT` before first start to change its
  local port. The browser reads the public origin at gateway startup.
- The public `bank-web` client uses Authorization Code + PKCE (S256). Access and
  refresh tokens stay in the adapter's memory; no token is written to browser storage.
- Both APIs validate the same issuer, RS256 signature, expiry, `bank-api` audience,
  and approved client. The APIs ignore request-supplied owner IDs and derive
  the owner from the verified subject or service client. Account listings and
  journal rows are scoped by owner; only a sender may return their transfer.
  Duplicate requests are scoped to the verified owner and work across both APIs.
- The separate confidential `bank-integration` client gets a token via
  `client_credentials` for service-owned sandbox accounts. The `bank-readonly`
  client can only list or read its own accounts. Neither service can read or
  spend from a human-owned wallet. The relay has no public port, cannot be
  reached on the web network, and is not a consumer of browser tokens.
- The local Bank realm seeds `user1`–`user3`, `host1`–`host3`, `bookingapp`
  and `webshopapp` for lab testing. In a fresh loopback-only Bank stack, sign in
  as **`user1` / `user1`**. The other accounts still use Bank's `LAB_DEMO_PASSWORD`.
  Booking has separate login credentials. To override `user1` on first launch,
  set `BANK_USER1_PASSWORD` (at least 20 characters) in the ignored `.env.local`.
  For a Bank realm you already started, the previous password stays in effect.
  To change only this login, open [Keycloak Admin](http://localhost:8191/admin/),
  sign in as `bank-lab-admin` with `BANK_KEYCLOAK_ADMIN_PASSWORD`, select
  **banking-lab → Users → user1 → Credentials → Reset password**, and turn
  **Temporary** off. Use the short password only on loopback. This preserves
  the user ID, SQL data, and existing merchant credentials.
- `booking-checkout` and `webshop-checkout` are separate confidential OAuth
  clients. Their client-credentials tokens target `bank-api` and only permit
  their allowed payment-intent operations. Configure only the assigned
  server-side client secret in each merchant application; never provide the
  Bank admin, SQL, demo user password or an unrelated client's secret.
- The demo uses loopback HTTP. For a network deployment, use HTTPS for the
  gateway and identity endpoints and exact allowed app origins. Configure
  `BANK_PUBLIC_IDENTITY_URL`, `BANK_IDENTITY_BACKCHANNEL_URL` (HTTPS discovery),
  and `BANK_WEB_ORIGINS`, and disable the lab opt-ins
  `BANK_ALLOW_INSECURE_METADATA` and `BANK_ENABLE_DEMO_PINS` with `false`.
  Use production Keycloak storage, proper user provisioning and a secret manager.
  Changing `BANK_BIND_ADDRESS` alone does not make this local demo production-ready.

### Legacy shared identity (optional)

Only for older versions of Booking that launched Keycloak as a shared hub:
start that hub separately, set its `LAB_KEYCLOAK_PORT` in the Bank checkout,
and opt in to the compatibility overlay:

```sh
docker compose -f compose.yaml -f compose.shared-identity.yaml up --build -d
```

This uses the older `architecture-identity` network and does not start Bank's
local Keycloak. Keep standalone and legacy stacks on distinct ports if both
are needed. The standalone default needs neither the old hub nor its network.

## Architecture and technology choice

```text
Browser (React) → nginx → .NET bank API ─┐
                        → Rust bank API ─┼→ BankLab (shared SQL Server)
                                         │
                       .NET worker(s) ──┘
                            └─ HTTP → simulated .NET rail → RailLab
```

Bank authorizations, holds, and ledger changes stay in a single SQL transaction. External calls run
outside the transaction and use stable references. The API, worker, and simulated rail use the same
image with different runtime roles; each role registers only its own routes. Workers can be scaled
independently, e.g. `docker compose up -d --scale worker=2`. CI checks the images
and Compose configuration. The full browser, SQL Server and failover suites run
against the shared identity hub with the local commands above.
The rail and the bank have separate databases and service credentials, on one local SQL Server instance.
The Rust API talks directly to SQL Server via Tiberius and directly to the simulator for returns.
It does not call the .NET bank API. Both APIs invoke the same stored procedures for guarded
transfer creation and ledger updates. The dedicated .NET worker processes the shared outbox
for either API; stopping the .NET **API** does not stop that worker or the simulated rail.
HTTP API failover is not SQL Server or rail high availability.

| Code | Responsibility |
| --- | --- |
| `backend/Banking/BankController.cs` | Bank API, validation and HTTP responses |
| `backend/Banking/BankStore.cs` | .NET SQL adapter |
| `backend-rust/src/` | Axum HTTP routes, pooled SQL Server adapter, simulated rail client |
| `database/schema.sql` | Shared atomic transfer and ledger write procedures |
| `backend/Banking/BankWorkQueue.cs` | Bounded SQL leases, deadlines and retry scheduling |
| `backend/Banking/PaymentWorker.cs` | Parallel dispatch and reconciliation |
| `backend/PaymentRail/RailController.cs` | Simulator API, isolated from bank routes |
| `backend/PaymentRail/RailStore.cs` | Idempotent rail instructions and liquidity |
| `backend/Hosting/` and `backend/Data/` | Health probes, error handling, role composition helpers and SQL primitives |
| `frontend/`, `database/`, `tests/` | React UI, schema migrations and Docker smoke tests |

The API provides `/health/live` and `/health/ready`; unexpected errors use Problem Details without
returning SQL exception details. Account list integrations can use `GET /api/accounts?after=0&limit=50`
with the returned `nextCursor`. The current learning UI still uses the aggregate dashboard endpoint.
The schema migration keeps existing demo data. Recreate the service containers when upgrading; do not
run the old and new implementations against one database simultaneously during the lock/lease transition.

### Concurrency and worker recovery

- **Bank:** lock by idempotency key before creating a transfer, by transfer ID for reconciliation,
  and by account ID (in stable order) before affecting balances. Unrelated accounts no longer
  contend on one database-wide application lock. The guarded debit and journal constraints remain
  the final correctness checks.
- **Rail:** lock by instruction reference for retries and in stable order for liquidity changes.
  The two simulated liquidity accounts are deliberately shared hot rows. Rail returns are rejected
  without changing accounting if the returning side has insufficient liquidity.
- **Worker:** a bounded SQL claim advances each due item's lease, allowing other replicas to skip it.
  Completion is conditional on the lease token. Work recovers after lease expiry; the provider
  reference and local transaction protect accounting even when a call is repeated.
  Deadline restoration is a separate loop so a slow rail call does not block it.
- **Limits:** no real bank connections, money, identity, regulatory controls, or production secrets.
  The dashboard is still a lab read model, and the rail is polled on a bounded schedule for returns
  to demonstrate reconciliation. A production integration would need durable provider events or
  reconciliation files, rate and capacity testing, monitoring, HA, and authenticated service boundaries.

## Flow and failure cases

Test customers are sandbox account records, not login identities. Opening
balances are demo seed values, not real deposits. Synthetic account numbers
are not IBANs and can never be sent outside the mock rail. A same-bank test
transfer still exercises the workflow without moving cash between rail accounts.


- **Submit:** A UUID identifies one customer request. In one SQL transaction
  the API reserves funds, creates the pending transfer, and writes the outbox.
  An identical retry returns the original ID. Changed payload under that UUID is rejected.
- **Dispatch:** The worker claims the outbox and sends outside the SQL
  transaction. The mock rail guarantees deduplication by reference, allowing
  a reclaimed job to use the same ID; don't assume that about other providers.
- **Settle:** The worker looks up the rail status. A normal settlement consumes
  the hold, posts a balanced journal and updates the balances in one transaction.
  A database uniqueness constraint also protects against repeated posting.
- **Reject:** Release the hold without a settlement posting.
- **Late confirmation:** Restore access to the funds after the modeled deadline.
  If confirmed afterwards, record the settlement in a review account rather
  than silently re-debiting Alice. A late refund reverses the review posting;
  ordinary simulated returns credit Alice and debit Bob.
  This is an instructional policy and a polling approximation, not an
  implementation of every legal or scheme requirement.
  fraud and sanctions controls, explicit notification, external bank accounts,
  managed secrets and physically separate SQL instances, full accounting/compliance controls,
  and cluster-scale job processing. The lab serializes writes per database to
  make correctness visible. A real bank would use narrower lock scopes and
  independent application identities.

## HTTP example

```sh
curl -i http://localhost:8081/api/transfers \
  -H "Authorization: Bearer $BANK_ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 073d5a28-4bfc-471a-9b22-5929b753f76d' \
  -d '{"amount":10000,"mode":"normal","fromAccount":100000000001,"toAccount":200000000001}'
```

Set `BANK_ACCESS_TOKEN` to an access token from the bank realm and use account
numbers belonging to that identity for the source. The preseeded account numbers in
this example belong to the human demo user. Do not copy real tokens into source control.

Amounts are integer euro cents. A `202` response means the transfer was
queued locally, not that the rail settled it. Follow the `Location` header
or use the dashboard.

## Bank-hosted checkout

An independently deployed merchant creates a payment intent with a scoped OAuth service credential. Bank validates the client, selects its registered receiving account, and fixes the approved return URL. The merchant cannot debit the payer or replace the recipient. Each merchant can read and refund only its own payments.

Open `http://localhost:8081/approve-payment?id=<intent-id>` to sign in directly to Bank's separate `banking-lab` realm. Bank displays the payee and amount for the payer to approve or decline. After approval, the merchant confirms settlement by reading the intent through its authenticated backend. The browser returning to the merchant is not proof of payment.

The pre-approved `booking-checkout` sample uses the **BookingApp** wallet and `http://localhost:8090/payment-return`. It can request a payout only to designated host accounts. `webshop-checkout` is a second test client with a separate wallet and callback, not a second application to install. It has no payout permission.

Run the standalone Bank checkout test against the Bank's own sandbox:

```sh
node --env-file=.env tests/hosted-checkout.mjs
```

## Sandbox balances, PINs, refunds and payouts

A fresh loopback-only Bank realm uses `user1` as the password for `user1` and `LAB_DEMO_PASSWORD` for the other demo guest and merchant-wallet identities. The separate PIN is only for hosted approval after OIDC
sign-in, not a way to log in. The default local Compose stack exposes its web
ports only on loopback. Native Bank APIs disable the demo PIN gate unless
explicitly enabled with a loopback HTTP issuer and insecure metadata opt-in;
PIN-required approvals fail closed when disabled. Do not use these fixed PINs
and dev-mode services on a public listener or for real money.

| Bank identity | Account | Opening simulated balance | Demo approval PIN |
|---|---:|---:|---|
| user1 | 299999999771 | €10,000 | 1111 |
| user2 | 299999999772 | €10,000 | 2222 |
| user3 | 299999999773 | €10,000 | 3333 |
| host1 | 299999999781 | €10,000 | 7777 |
| host2 | 299999999782 | €10,000 | 8888 |
| host3 | 299999999783 | €10,000 | 9999 |
| bookingapp | 299999999988 | €1,000,000 | 0000 |

Opening balances are set on first insert, never refreshed on restart. The
existing BookingApp wallet, if present, keeps its historical balance; start a
new *demo* Compose project if you want to inspect a completely fresh setup.
The `bookingapp` identity can inspect its wallet but cannot debit it via the
general transfer API.

A scoped merchant can request a hosted refund for its own settled intent. Only the payout-entitled Booking sample can request the seeded host payouts. The merchant sends a UUID `Idempotency-Key` to
`POST /api/payment-intents/{id}/refund` (empty JSON body) or
`POST /api/payment-intents/{id}/payout` (JSON `{"hostAccount":299999999781}`).
A settled original payment permits exactly one disposition: refund the
original payer in full, or pay exactly one eligible seeded host in full.
The bank verifies the original transfer, sets the amount itself, and records the
new transfer and disposition in one transaction. Booking polls
`GET /api/payment-intents/{id}/disposition`; the original payment status stays
separate. Replay the same key on a transport timeout. Accepted is not settled,
and a confirmed rejection is not permission to create the opposite operation.
A regular same-account bank transfer cannot substitute for or reverse one of
these hosted movements.

To verify PIN denial, idempotent refund, the mutually exclusive disposition,
and seeded account balances against local SQL and Keycloak:

```sh
node --env-file=.env tests/money-movement.mjs
```

## Connect a merchant application

Use the [Bank Developer Portal](docs/developer-portal.md) to submit an application for review and issue its client credentials.

[Register Booking or a new merchant](docs/register-a-merchant.md) explains how Bank issues private credentials, how the merchant configures its own service, and how to verify the receiving account.


### Simulation administration

The customer app is at `http://localhost:8081/`. Open `http://localhost:8081/admin/simulation` separately for the demo controls and raw journal. Bank’s local `bank-demo` login is assigned the `simulation-admin` role on the Bank API; ordinary demo customers (such as `user1`) and merchant credentials cannot read this page’s data. The journal is limited to the administrator’s own demo transfers. Standard payments and Booking payouts do not require this role.

## SDLC and manual release

See [the manual local release runbook](docs/manual-local-release.md) for CI, approval, and deployment. Nothing deploys automatically.
