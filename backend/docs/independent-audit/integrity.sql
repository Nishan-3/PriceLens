\timing on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
select now(), count(*) retailers,count(*) filter(where country_code='US' and is_active) active_us from retailers;
select count(*) listings,count(*) filter(where l.is_active and r.is_active and r.country_code='US' and latest_currency='USD') us,
count(*) filter(where l.is_active and r.is_active and r.country_code='US' and latest_currency='USD' and last_checked_at between now()-interval '24 hours' and now()) fresh_now,
count(*) filter(where l.is_active and r.is_active and r.country_code='US' and latest_currency='USD' and last_checked_at between timestamptz '2026-12-17 17:34Z' and timestamptz '2026-12-18 17:34Z') fresh_fixed,
count(*) filter(where l.is_active and coalesce(latest_price_cents,0)<=0) invalid_active,
count(*) filter(where l.is_active and not r.is_active) inactive_store,
count(*) filter(where latest_currency is null or latest_currency !~ '^[A-Z]{3}$') unknown_currency,
count(*) filter(where latest_in_stock and available_quantity=0) stock_conflict,
count(*) filter(where url !~* '^https?://[^/[:space:]]+/[^[:space:]]+' or url is null) bad_url
from listings l join retailers r on r.id=l.retailer_id;
select count(*) history from price_history;
select count(*) expired from scrape_jobs where status='RUNNING' and lease_expires_at<now();
select count(*) dup_hosts from (select regexp_replace(lower(base_url),'^https?://(www\.)?([^/]+).*$', '\2') from retailers where base_url is not null group by 1 having count(*)>1)s;
select count(*) dup_offer_key from(select retailer_id,offer_key from listings group by 1,2 having count(*)>1)s;
select count(*) dup_variant_shopify from(select retailer_id,split_part(offer_key,':',3) from listings where offer_key like 'shopify:%:%' group by 1,2 having count(*)>1)s;
select count(*) dup_snapshot from(select listing_id,observed_at,price_cents,shipping_cents,currency,in_stock from price_history group by 1,2,3,4,5,6 having count(*)>1)s;
select count(*) duplicate_urls from(select retailer_id,url from listings group by 1,2 having count(*)>1)s;
select conname,convalidated from pg_constraint where contype='f' and connamespace='public'::regnamespace order by 1;
select relname,pg_total_relation_size(oid) bytes from pg_class where relnamespace='public'::regnamespace and relkind='r' order by bytes desc;
\copy (select r.slug,r.platform,l.game,l.match_status,l.is_active,l.latest_in_stock,count(*) n from listings l join retailers r on r.id=l.retailer_id group by 1,2,3,4,5,6 order by 1,2,3,4,5,6) to 'reconcile.csv' csv header
COMMIT;
