# Bank Lab development workflow

1. Open a focused issue with the expected change, acceptance checks and risks. Keep the React/TypeScript frontend separate from the .NET and Rust APIs, SQL ledger and simulated rail.
2. Branch from `main`, keep the patch narrow, and verify it through the entry point a user uses. For hosted payment UI work, the page owns fetching and submission, the approval form renders controlled inputs, and presentation rules have isolated tests.
3. Run `npm --prefix frontend ci`, `npm --prefix frontend run typecheck`, `npm --prefix frontend test` and `npm --prefix frontend run build` with Node 24. For full-stack changes, use the Compose lab and relevant checks under `tests/`. These move synthetic balances only.
4. Open a PR linking the issue. Record the behavior preserved, checks actually run and known gaps. Have someone other than the author review the diff; address findings before merging.
5. Check the latest PR commit's CI, not a previous run. Merge only with review complete and the integration checks green. Merging code is not a deployment.

## React Bank screens

- `frontend/src/main.tsx` mounts React. The bank entry view renders the state emitted by the session controller; route parsing and OIDC payment-return storage are independently tested in `entry/`. The existing Keycloak client remains the only OAuth implementation.
- `banking/customer-controller.ts` owns dashboard polling, the unresolved-transfer state and explicit mutations; `customer-api.ts` types the dashboard/account calls, and `transfers/transferApi.ts` remains the transfer transport. The customer React page composes those views without fetching independently.
- The developer portal controller is the sole owner of profile, app mutation and confirmation state. The registration, review, credential and application views receive only the props they render; the one-time secret is not forwarded to unrelated views or stored outside memory.
- Use only the synthetic Docker setup for validation. No real bank/provider calls, billing action, credentials or deployment are part of these checks.
