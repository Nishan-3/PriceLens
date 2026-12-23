# Hosted beta: deployment plan

Status 2026-12-23: built and rehearsed locally with the premium catalog. **Nothing is deployed.**

## Decision
The full database (10 GB) does not fit a free host. The beta is a separate, reduced copy:

| Part | Host | Free limits (provider pages, 2026-12-22) |
|---|---|---|
| Frontend | Render static site | Shares the 5 GB/month outbound allowance |
| API | Render free web service | 0.1 CPU, 512 MB RAM, 750 h/month; sleeps after 15 idle minutes, about 1 minute to wake |
| PostgreSQL | Neon Free | 1 GB, 100 CU-hours/month, up to 2 CU, 5 GB/month transfer; sleeps after 5 minutes; no expiry |

If a free allowance runs out with no card on file, the service stops until the next month. It is not billed.

### Options rejected
| Option | Reason |
|---|---|
| Render PostgreSQL | Deleted after 30 days (plus 14 days' grace) |
| Koyeb | Requires a card |
| Fly.io | Without a card, a $1 credit that expires after 7 days |
| Vercel Hobby | Personal, non-commercial use only |
| Supabase | 500 MB; pauses after a week without use |
| Cloudflare Workers | 10 ms CPU per request; the Express API would need porting |

Fallbacks: Railway Free (no card, $5 of usage a month, 0.5 GB RAM) for the API, Aiven Free (no card, 1 GB) for PostgreSQL, Cloudflare Pages for the frontend. None of these is configured or tested.

## What the beta contains
A selection from the stores in `config/beta-retailers.json`, chosen by `config/beta-catalog-policy.json`. On 2026-12-23 that was 21 sealed products from 2 stores (10 in stock) in a 10.3 MB database. No product had two stores, so the site makes no comparison claim; the "Compare stores" section appears by itself when one does.

## Catalog policy
Edit `config/beta-catalog-policy.json`, preview it, then sync. No schema, API or website change is needed, and product and listing IDs stay the same.

```
npm run beta:plan                                          # what the file would publish; writes nothing
npm run beta:plan -- --mode BROAD_CATALOG --min-price 50   # try other values without editing the file
npm run beta:sync                                          # add -- --allow-shrink if offers fall by more than half
```

| Setting | Meaning |
|---|---|
| `mode` | `PREMIUM`: reference price at or above the minimum. `COMPARISON_FIRST`: also every card that several stores sell. `BROAD_CATALOG`: everything eligible |
| `minimumReferencePriceCents` | Threshold for a **card**, not an offer: a selected card keeps all its valid offers, cheaper ones too |
| `storage` | `maxBytes` (at most 800,000,000) is checked before commit; `preferredBytes` limits the selection and is checked before the first write, multiplied by `writeAmplification` |
| `games`, `categories` | `"ALL"` or a list such as `["POKEMON"]`; `SINGLE`, `SEALED` |
| `rarity` | Preferred rarities, matched against catalog metadata. Price is never treated as rarity |
| `priority` | Points that decide which cards stay if storage runs out |
| `comparison` | Stores needed for the same printing, condition and grade before a card counts as comparable |
| `quality` | Limits for ignoring inflated prices in the reference price |
| `history` | `NONE` keeps price history in the master database only |
| `images` | `NONE` publishes no store photos. `ELIGIBLE_RETAILERS` links to the listed stores' own photos; use it only with their permission |
| `retailers` | The reviewed store list, and stores to leave out |

**Reference price:** the median across stores (one vote each) for one printing, condition and grade. Inflated sold-out prices, and an ungraded single-store price over 5 times the card's other prices, do not count.

**Held back, and counted by `beta:plan`:** prices missing, not in USD or registered as placeholders; a price exactly 100 times off what two or more other stores ask; links outside the store's site; sealed, graded or card-number details that contradict the title; exact repeats. A low price alone is never a reason.

**Storage:** a local size test measured about 1.1 KB per offer, indexes included; the policy assumes 1.3 KB plus 1.5 KB per card. One sync handles at most 200,000 offers.

## Isolation
- Data goes one way: the source computer opens the connections; nothing connects back to it.
- The source is read in one `READ ONLY` transaction on a session that defaults to read-only.
- The publisher writes only to a database that `beta init` created, and refuses local, pooled or unverified-TLS targets.
- The hosted API uses `pricelens_api`, a role with `SELECT` only.
- Error notes, cooldowns, feed addresses and evidence text are blanked. The API role cannot read operating tables.
- A store put on hold in the source disappears from the beta at the next sync.

## Prices expire after 24 hours
The API ranks only prices checked in the last 24 hours. The stores are checked once a day, at about 11:05–11:20 Central, so **sync once a day after 11:30 Central**:

```
cd backend && npm run beta:sync
```

If a day is missed, cards stay visible but say "No current price"; old prices are never ranked. The command:

- copies when each price was checked and never sets it. Before committing it compares every price, stock value and check time in the beta with the source, and rolls back on any difference;
- is one transaction: a failure keeps the previous data. It can be repeated at any time;
- sends only rows that changed; an unchanged source sends none;
- keeps every valid offer of a selected card, whatever its price;
- stops before writing if the database could pass the size limit;
- refuses a source older than the published data, a drop of more than half the offers (`-- --allow-shrink` if the drop is right), and a second sync at the same time;
- removes the offers of a store that was put on hold, even if that empties the catalog;
- exits with 1 if no price is under 24 hours old. Syncing again does not help then: the store check has not run.

It is not scheduled. Run it by hand, or schedule it on the computer that holds the source database.

## Set up
Both accounts are free and need no card. If either asks for one, stop.

**Neon (database)**
1. Create a project: PostgreSQL 18 if offered, otherwise 17; region AWS us-east-1 (N. Virginia).
2. In "Connect", turn connection pooling **off** and copy the string. Its host must not contain `-pooler`.
3. Create `backend/.env.beta` (ignored by Git), then `chmod 600 backend/.env.beta`:
   ```
   BETA_ADMIN_DATABASE_URL=<Neon string, with sslmode=verify-full in place of sslmode=require>
   BETA_SOURCE_DATABASE_URL=<source database, only ever read>
   ```
4. In `backend`: `npm ci`, `npm run beta -- init`, `npm run beta:sync`. `init` writes the read-only role's connection string to `backend/.env.beta.api`.

**Render (API and website)**
1. Sign up with GitHub and give Render access to this repository only.
2. New > Blueprint > this repository > branch `deploy/hosted-beta`. It lists two free services, `pricelens-beta-api` and `pricelens-beta`. Turn the Blueprint's auto sync off.
3. For `DATABASE_URL`, paste the value from `backend/.env.beta.api` (role `pricelens_api`). Never paste the Neon owner string.
4. Apply. If Render gave a host another name, change `API_ALLOWED_ORIGINS`, `VITE_API_BASE_URL` and the Content-Security-Policy in `render.yaml`, push, and sync the Blueprint by hand.
5. Run `npm run beta:check -- <API URL> <website URL>`. All checks must pass before the link is shared.
   - "Rate limit ignores invented addresses" fails: lower `TRUST_PROXY_HOPS` to 0.
   - It passes, but two people on different networks use up the same allowance: raise it by 1 and run the check again.

Pushes do not deploy: both services set `autoDeployTrigger: off`. Deploy with "Manual Deploy".

## Roll back
- Take the site down: suspend both services in Render.
- Bad data: fix the cause and run `npm run beta:sync` again. A failed sync keeps the previous snapshot.
- Leaked API password: `npm run beta -- role`, then update `DATABASE_URL` in Render.

## Verified in the rehearsal
Render's build commands in a clean copy on Node 24.24; migrations 001–020; verified TLS and password login; all acceptance checks; browser runs on desktop and mobile with no console or CSP errors; fresh and expired data. `render.yaml` is valid against Render's published schema. The API used 108 MB of memory.

## Not verified until accounts exist
- Whether Render or Cloudflare asks for a card at signup. Render says no card is needed; older user reports say some accounts were asked.
- Render's proxy count (`beta:check` tests it), speed on 0.1 CPU, and real wake-up time.
- Neon counts recent changes toward storage as well as the database itself; watch its dashboard after the first syncs.
- Migrations on Neon, including `pg_trgm`, which Neon lists as supported.
