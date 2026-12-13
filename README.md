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
Use **Normal settlement**, **Late confirmation**, or **Interbank rejection**.
The late case hides the rail's settlement report past the modeled deadline.
A settled transfer can also be returned from the transfer table.

```sh
# End-to-end test, requires Node 22+ and a fresh demo database:
node smoke.mjs

# Stop and retain demo data:
docker compose down

# Reset only this lab's data, including all its transactions:
docker compose down -v
```

The seeded demo accounts are Alice (€500) and Bob (€200). Docker publishes only
the bank app on loopback. The password in Compose is intentionally a public
local-demo default; use an empty local environment and never a real credential.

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
Both processes use the same ASP.NET image with different roles; the bank also
serves the React build, so the browser needs no CORS or separate web server.
Both databases share one SQL instance for this lab. Alice and Bob represent
customer postings on the two bank sides but are modeled in one application
database; this is not two independently deployed core banks.

| File | Start here for |
|---|---|
| `main.jsx` | Account balances, request retry, transfer statuses and ledger |
| `Program.cs` | The bank and rail HTTP contracts |
| `SqlStore.cs` | Transaction boundaries and idempotent postings |
| `PaymentWorker.cs` | Dispatch claims, status lookup, and reconciliation |
| `schema.sql` | Separate databases, seeded data and constraints |
| `smoke.mjs` | Real API/DB integration checks through Docker |

## Flow and failure cases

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
  separate credentials and SQL instances, full accounting/compliance controls,
  and cluster-scale job processing. The lab serializes writes per database to
  make correctness visible. A real bank would use narrower lock scopes and
  independent application identities.

## HTTP example

```sh
curl -i http://localhost:8080/api/transfers \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 073d5a28-4bfc-471a-9b22-5929b753f76d' \
  -d '{"amount":10000,"mode":"normal"}'
```

Amounts are integer euro cents. A `202` response means the transfer was
queued locally, not that the rail settled it. Follow the `Location` header
or use the dashboard.
