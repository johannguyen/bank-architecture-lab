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
Browser (React) ── HTTP /api ─► ASP.NET Core bank API ───► BankLab
                                                         ▲
                                 ASP.NET Core worker(s) ─┘
                                           │
                                           └─ HTTP ─► ASP.NET Core rail API ─► RailLab
```

Bank authorizations, holds, and ledger changes stay in a single SQL transaction. External calls run
outside the transaction and use stable references. The API, worker, and simulated rail use the same
image with different runtime roles; each role registers only its own routes. Workers can be scaled
independently, e.g. `docker compose up -d --scale worker=2`. CI runs the Docker test with two workers.
The rail and the bank have separate databases and service credentials, on one local SQL Server instance.

| Code | Responsibility |
| --- | --- |
| `backend/Banking/BankController.cs` | Bank API, validation and HTTP responses |
| `backend/Banking/BankStore.cs` | Transactional holds, transfer state, journal |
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
curl -i http://localhost:8080/api/transfers \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 073d5a28-4bfc-471a-9b22-5929b753f76d' \
  -d '{"amount":10000,"mode":"normal","fromAccount":100000000001,"toAccount":200000000001}'
```

Amounts are integer euro cents. A `202` response means the transfer was
queued locally, not that the rail settled it. Follow the `Location` header
or use the dashboard.
