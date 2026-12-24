# NEON REBORN
A mobile-first 3D arcade survival game for browsers.

## Run
`npm start`

## Deployment
Node service root: `neon-reborn`; build command can be empty; start command `npm start`; health check `/healthz`.

## Payments
Real-money top-ups are intentionally disabled until a verified merchant gateway, webhook verification, and durable player-wallet database are configured. Never trust a client-side success page or uploaded payment slip as proof of payment. Stripe lists PromptPay for Thailand; the merchant account must be onboarded and its secret keys configured server-side before enabling checkout.
