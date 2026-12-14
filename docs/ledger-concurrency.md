# Ledger concurrency

Both API implementations call the same SQL Server procedures. The journal and the available-balance projection are kept consistent by SQL transactions. No customer-facing balance or checkout decision is served from a stale cache.

- **Admission:** Lock scope is the caller's idempotency key and the sender account only. The transaction verifies available funds, places a hold and writes the outbox entry. It does not update the recipient or call the rail.
- **Settlement / return:** Match the rail reference, amount and bank sides. Lock the two affected accounts in canonical order, post the journal entries and update the balance projection in one transaction. The transfer reference and unique journal keys prevent double posting.
- **Limit:** Many independent payers can approve payments to the same merchant concurrently, but their final credits still update a single merchant balance row. That is a measurable limit, not a distributed ledger. Sharding unrelated accounts alone would not fix a hot merchant row.

## Compare the two workloads

Run on a disposable lab after `docker compose up --build -d`. The test creates accounts, transfers and hosted payments and does not erase them afterward. Run one instance at a time; don't use the merchant or guest demo wallets concurrently.

```sh
npm --prefix frontend ci
(cd frontend && npx playwright install chromium)
node --env-file=.env tests/ledger-concurrency.mts
```

By default, the test submits 24 transfers per workload, with up to 8 API requests in flight. To increase it, set `LEDGER_TEST_TRANSFERS` and `LEDGER_TEST_CONCURRENCY`. The hosted workload uses three seeded payer accounts and measures authorization only; the independent workload measures transfer admission. The script waits for settlement separately and verifies each final balance. These are local timings, not a bank-scale throughput or latency claim.

CI also checks the actual SQL application-lock scope in a transaction that rolls back. The normal bank integration suite covers insufficient funds, idempotency, interruption, refunds and payouts.

## Storage alternatives

Keep SQL Server for this lab so the .NET and Rust services share one consistent ledger. CockroachDB is a distributed SQL candidate if independent writes outgrow one primary, but moving these T-SQL procedures and handling retryable transactions are explicit migration work. TigerBeetle is a purpose-built ledger candidate for a separate experiment, with conventional SQL retained for identity, merchant settings and payment workflow metadata. Neither is a drop-in replacement or a substitute for reconciliation.
