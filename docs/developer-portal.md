# Bank Developer Portal

Open [Developers](http://localhost:8081/developers) after starting Bank Lab. This is the merchant control plane. It does not expose Bank SQL, Keycloak administration, or the payment rail to your application.

## Developer

1. Sign in as `developer-demo` with `BANK_DEVELOPER_PASSWORD` from **Bank Lab's** local `.env`.
2. Select **Register application**. Enter an app name, a unique client ID ending in `-checkout`, your receiving account, and the exact payment return URL. The seeded developer owns account `299999999784`. Use a valid callback in your app, such as `https://shop.example/payment-return`. An explicit loopback callback is supported only in the local sandbox.
3. Submit the application for review. A pending application cannot collect money or issue credentials.
4. After approval, open the application and select **Issue credentials**. The client secret is revealed in that response only. Copy it into your backend's secret store. It is not included in the app list, retained in browser storage, or available as plain text in Bank SQL.
5. Configure your app with the **client ID**, **client secret**, **Bank API address**, **token endpoint**, and its approved **return URL**. If your app runs in a local Docker container, use a reachable Bank address for server calls, not the container's own `localhost`. The customer uses the Bank's public hosted approval origin.

## Bank operator

Sign in separately as `merchant-operator` with `BANK_MERCHANT_OPERATOR_PASSWORD`. Open the **Review queue**, verify the applicant, receiving account and return URL, then approve or reject. The developer cannot review their own application. The operator cannot retrieve the applicant's secret. Ordinary enrollments get `intents:create`, `intents:read` and `intents:refund`, not payout permission.

## Call Bank from your app

Your backend exchanges its credentials for a short-lived access token at the issued token endpoint using OAuth 2.0 `client_credentials`. Send the token when creating a payment intent. Use an idempotency key and your order reference; do not send a recipient or payer account. Bank fixes the destination to the registered receiving account.

Send the customer to the Bank's approval page. Their Bank login and consent are separate from your backend credential. On return, look up the intent with the same merchant client. Confirm the order only after Bank reports settlement. Start other apps the same way: each has independent credentials and can access only its own intents.

## Rotate or revoke

Use **Rotate credential** to replace the secret, then update the merchant backend. Rotation replaces the previous secret; plan the cutover. Use **Revoke credential** to stop issuing access tokens and block new payment intents even if an old token has not expired. Existing payments remain separate records; revocation does not undo a settled payment.

The pre-approved `booking-checkout` integration includes payouts to designated hosts. For this existing sample or Bank-operated registrations, see [Register a merchant](register-a-merchant.md). The web portal does not grant marketplace payout permission.

This is a sandbox: identities and OAuth flows run for real, while balances, clearing, and payouts are simulated. A live deployment would also require verified business onboarding, approved account ownership, TLS, a dedicated secret store, monitoring and security review.
