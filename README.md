# Bank Architecture Lab

A full-stack learning application: **React**, **ASP.NET Core 10**, **SQL Server**,
and a separate simulated payment-rail service. No real money moves. It is not
registered or certified for any payment scheme.

## Run locally

Requires Docker with Compose v2. SQL Server’s Linux image targets x86-64.
On Apple Silicon, the SQL container requests amd64 emulation; if your Docker
setup cannot run it, use an x86-64 machine.

```sh
docker compose up --build -d
docker compose logs -f bank
```

Open [http://localhost:8080](http://localhost:8080) after the containers start.
Create as many named test accounts as you need with distinct, generated numeric
account numbers and simulated opening balances. Select a sender and recipient,
then use the separate buttons for **normal**, **rejected**, **late settlement**,
**lost HTTP response + same-key retry**, **duplicate submission**, or **competing
transfers**. With competing transfers, two *different* IDs are submitted; choose
an amount exceeding half the available balance to see one rejected.
A settled transfer has a separate **Simulate return** button on its row.

```sh
# End-to-end test, requires Node 22+ and a fresh demo database:
node tests/smoke.mjs

# Stop and retain demo data:
docker compose down

# Reset only this lab's data, including all its transactions:
docker compose down -v
```

The seeded demo accounts are Alice (€500) and Bob (€200). Docker publishes only
the web container on loopback; nginx proxies API calls to the private backend.
The bank and rail use different SQL users scoped to their respective databases.
Only the bootstrap container uses the administrator login. See `.env.example`
for local defaults; configure overrides before creating the SQL volume.
These are lab credentials and trust settings, not production secret handling.

## Architecture and technology choice

```text
Browser (React) ── HTTP /api ─► ASP.NET Core bank app
                                   ├── payment endpoints
                                   ├── dispatch + reconciliation worker
                                   └── SQL Server / BankLab
                                       ├── accounts + reservations
                                       ├── transfers + outbox
                                       └── balanced journal entries
                                           
                  Worker ── HTTP /instructions ─► ASP.NET Core mock rail
                                                       └── SQL Server / RailLab
                                                           ├── bank liquidity
                                                           └── instruction status
```

**Why two deployable services, not a microservice per table?** The bank owns
funds checks, holds and postings, so it can enforce their invariants in one
transaction. The simulated rail owns liquidity and its settlement result. The
bank cannot include the rail in its SQL transaction, so it stores a durable
instruction, calls the rail after commit, and reconciles by reference.
The bank and mock rail use the same ASP.NET image with distinct roles. React
builds into its own nginx image. Browser requests stay same-origin because
nginx proxies `/api` to the internal bank service.
Both databases share one SQL instance for this lab. Test accounts on both bank sides are modeled in one application database; this is not two independently deployed core banks.

## Where the code lives

```text
frontend/src/          React shell, shared HTTP client, accounts/transfers/ledger views
backend/Program.cs     Host configuration, dependency wiring, route registration
backend/Banking/       Transfer endpoints, balances, journal, outbox, worker
backend/PaymentRail/    Mock rail endpoints, rail data, HTTP client and message contract
backend/Data/          Shared SQL connection and transaction mechanics
database/              SQL bootstrap, roles, schemas, seed records and invariants
tests/smoke.mjs         Behavior checks against the running Docker stack
```

Start at `backend/Banking/BankEndpoints.cs` and follow a transfer into
`BankStore.cs`. Then follow `PaymentWorker.cs` across the HTTP boundary to
`backend/PaymentRail/RailEndpoints.cs`. On the web side, `App.jsx` owns the
shared screen state; the account cards, transfer form/table and ledger render it.

Compose remains the single entry point; frontend and backend images build separately. Keep one backend project for
the lab, use concrete feature modules, and introduce interfaces and separate
assemblies only when a second implementation or independent build needs them.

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
- **Production gaps:** Identity and access management, provider authentication,
  fraud and sanctions controls, explicit notification, external bank accounts,
  managed secrets and physically separate SQL instances, full accounting/compliance controls,
  and cluster-scale job processing. The lab serializes writes per database to
  make correctness visible. A real bank would use narrower lock scopes and
  independent application identities.

## HTTP example

```sh
curl -i http://localhost:8080/api/transfers \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 073d5a28-4bfc-471a-9b22-5929b753f76d' \
  -d '{"amount":10000,"mode":"normal","fromAccount":100000000001,"toAccount":200000000001}'
```

Amounts are integer euro cents. A `202` response means the transfer was
queued locally, not that the rail settled it. Follow the `Location` header
or use the dashboard.
