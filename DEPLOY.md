# Zero-cost catalog preview

This is a deployment configuration. No accounts, paid resources or public endpoints were created. Keep the free plan without a payment method. Stop if a provider requests a card, a paid upgrade or billable overages. Verify [Neon pricing](https://neon.com/pricing), [Render Free](https://render.com/docs/free) and [Blueprint settings](https://render.com/docs/blueprint-spec) before provisioning. Sleep, slow starts and suspension at usage limits are possible.

## Trust boundary

The private host initiates both connections. The collector never accepts inbound requests from the public app. Never put the source URL, admin URL, backups, local shell files or raw job logs on Render or in Git. Use a dedicated new Neon Free project with PostgreSQL 18 and pg_trgm support. Use its direct endpoint with sslmode=verify-full. Do not use a shared cluster because roles are cluster-wide. No pooled admin endpoint.

On the private machine install backend dependencies and build. In backend/.env.beta, mode 0600, store BETA_SOURCE_DATABASE_URL for a local SELECT-only account and BETA_ADMIN_DATABASE_URL for the empty serving project. Keep BETA_ALLOW_LOCAL_TARGET unset. Never enable shell tracing. The public application receives only the generated DATABASE_URL for pricelens_api.

## Before first publication

1. Confirm the current public-use review for each HTTPS origin in backend/config/beta-retailers.json. A collection decision alone does not grant permission to republish photographs or descriptions. Only approved public product facts are intended here. Drop any uncertain origin. Keep private pages, unverified stores, unresolved identities, and media out. Recheck policy changes before synchronization.
2. Use a fresh master snapshot after observation has completed. The archived demonstration dump is private and will expire. Never upload or directly serve it. The reviewed public API list deliberately excludes the collection-only partial source. No minimum price is applied. A known packaging mismatch remains held until its identity is corrected.
3. From backend run the first command once on an empty project, then publish and inspect totals. The role command rotates its password if needed. Keep .env.beta.api private.

```sh
npm run beta -- init
npm run beta -- publish
npm run beta -- status
```

4. Create a Render Blueprint from feature/public-beta using render.yaml. Leave auto-deployment off. Select only the free API and static frontend. Enter the API role secret in the dashboard. Match the actual frontend origin to API_ALLOWED_ORIGINS and the actual API origin to VITE_API_BASE_URL and the frontend connect-src directive. Verify the proxy hop count before launch. Build with VITE_BETA=true and mocks off.
5. Check /health, /ready, /api/cards/stats, search, one detail and its offers and price-history routes. Compare checked times, stock, condition and price with the private publisher totals. Confirm restricted origins are absent. Check the browser console, mobile layout, direct card URL reload and wake-up behavior. Keep the catalog preview label until real compatible sellers overlap.

## Incremental synchronization

Run tools/sync.sh on the private host after a successful approved refresh and immediately after any suspension. A local scheduler can call it by absolute path with Node on PATH. No scheduler is installed by this branch. Avoid repeatedly waking the free database. The publisher serializes runs with a row lock, reads one consistent read-only snapshot, and compares keyed fingerprints. It scans the eligible set and destination fingerprints each time. Only changed row bodies and removed IDs cross to the serving database. Upserts run parent first. Deletions run child first, including removal of the last seller. A failed transaction preserves the previous publish. History is limited to eligible, completed observations. Original timestamps survive the transfer.

Recheck the access list after any schema or policy change. Missing stores or changed origins are withdrawn. A successful empty sync clears old offers and status then exits nonzero. Do not bypass this guard. If a withdrawal fails, take the preview offline until a successful sync. Old checks stop qualifying at the API after 24 hours even if the next sync fails. A page left open refreshes periodically. Stale history is never a ranked offer.

Use decimal bytes. The publisher checks projected growth against 750 MB and checks database size before committing. The 800 MB ceiling also requires provider monitoring because rollback, WAL, temporary files and storage allocation can consume space outside a transaction. Suspend publishing before the target is approached, inspect bloat and rebuild a fresh compact project if necessary. Keep all legitimate prices. Never trim by price automatically.

To roll back, disable public traffic and return to a verified application revision compatible with the schema. Rebuild an empty serving project from currently eligible rows if necessary. Recheck exclusions before restoring traffic. Never restore an old public snapshot as current inventory.
