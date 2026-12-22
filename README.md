# PriceLens · Catalog preview

Search recently checked US card offers and see the seller, printing, condition, check time and price history. This standalone public branch contains the serving application and a one-way publisher. The private collector and its database stay local.

[Walkthrough script](DEMO_SCRIPT.md) · [Deployment and synchronization](DEPLOY.md) · [Local evidence](VERIFICATION.md)

![Catalog preview captured December 22, 2026](demo/catalog.png)

## Quick checks

Use Node 22.12 or newer and PostgreSQL 18 command-line tools. No accounts are needed for these checks.

```sh
(cd backend && npm ci && npm run build)
(cd frontend && npm ci && npm run lint && npm test && VITE_BETA=true npm run build)
bash tools/demo-worker.sh
```

The last command runs synthetic data through a new socket-only PostgreSQL cluster. It stops that cluster on exit. Never supply production credentials to a test. For an offline visual tour, see [search](demo/search.png) and [offer detail](demo/offer.png). The screenshots are dated examples, not current offers.
