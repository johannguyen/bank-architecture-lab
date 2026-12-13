# Bank Architecture Lab

A runnable **architecture workshop**, not a core banking platform or a TIPS integration.
No money moves. Python 3.10+ and SQLite only; no packages, credentials or network needed.

```sh
python3 lab.py
python3 -m unittest -v
```

## Run with Docker

From the repository root, using Docker with the Compose v2 plugin:

```sh
docker compose run --build --rm lab
docker compose run --build --rm tests
```

The lab and tests run as an unprivileged user without network access. The three
SQLite stores live in temporary space for each run. There is no live API or bank
connection. Compose runs the simulator to completion and exits.

Everything uses integer cents. Alice starts with €500 at Bank A and sends €100
to Bob, who has €200 at Bank B. The script runs twice: normal delivery, and
settlement with a lost confirmation and late reconciliation.

## The architecture decision

```text
        submit / read status
Customer ───────────────► Bank A payments module
                          │ A's SQL transaction
                          ▼
                Accounts + transfers + outbox + journal (A.db)
                          │ dispatch mapped instruction
                          ▼
                     Payment rail (Rail.db)
                      │             │
               A's status      B's confirmation
                      ▼             ▼
               Bank A books    Bank B books (B.db)
```

**Inside either bank:** Keep money invariants in one relational transaction
boundary at first. The reserve, pending payment and instruction are committed
together; a final posting and its balance update are also atomic. The ledger
entries are financial records; the balance is a transactional read model, and
the outbox is work to do, not evidence that the payment was sent. Splitting
balances and ledger into unrelated microservices would require cross-service
recovery for ordinary writes. If a bank already has a separate core ledger,
its posting API should own atomic posting and idempotency; the payments
orchestrator won't get a shared database transaction for free.

**Between banks:** Separate ownership implies separate stores. The sender
cannot write the recipient's account. Use a stable reference, independent
local transactions, duplicate protection, and reconciliation. The rail owns
its settlement records; each bank owns its own customer balances. A broker can
help with delivery and scale, not make all three commits atomic.

**Production shape:** Digital channels, authorization and risk checks,
payments orchestration, core ledger/balance service, scheme adapter, and
reconciliation/operations are useful component boundaries. Extract separate
deployments only for a clear ownership, isolation, or scale need. On .NET:
ASP.NET Core endpoints call the payment application module; a hosted worker
drains the outbox; another consumes reports; SQL Server owns local
transactions. SQLite deliberately serializes writers in this lab; the
design isn't evidence of SQL Server locking or throughput behavior.

## Read the code in this order

1. **bank.py: initiate** — verify the idempotency key and payload, reserve
   available funds with a conditional update, and commit transfer + outbox.
2. **lab.py: dispatch** — claim the outbox before calling the external rail;
   there is no bank SQL transaction open during the call.
3. **rail.py: send** — move liquidity between A and B on the rail's own
   ledger and deduplicate by network reference.
4. **bank.py: settle_outgoing and credit_incoming** — consume a normal hold
   and post balanced ledger entries separately on each side.
5. **lab.py: reconcile** — replay an authoritative settlement without
   posting twice. “Not found” is not treated as failure or permission to send.

## Read the output

- Normal: A available 50000 → 40000 → 40000; B posted 20000 → 30000.
- Lost confirmation: A available 50000 → 40000 → 50000 at the modeled
  deadline; B is credited once. If reconciliation confirms actual settlement,
  the simulator records A's cash movement against a review account instead of
  automatically re-debiting Alice. Real customer notification and follow-up
  accounting rules are outside this lab.
- The 10-second restoration branch uses simulated time and models one feature
  of the euro instant-payment rules. The rail simplifies validation and
  beneficiary acceptance; it does not implement TIPS messages or certification.

## What this intentionally does not implement

Actual authentication, fraud controls, operating limits, interest/fees/FX,
separate deployable processes, authenticated scheme messages, national
regulatory controls, live connectivity, production leases/retry policies, or
a complete return/dispute/accounting process. The claim is persisted; if a
worker dies after claiming but before sending, this lab conservatively does
not blindly resend an ambiguous attempt. A production adapter must resolve
that case by scheme-defined deduplication and recovery rules before resending.
