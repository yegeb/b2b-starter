# PostgreSQL evidence, 40 % plateau arm at 960 users

Run `d7896c1-fsp40b-hpa-plateau-u960-r1`, measured window; `pg_stat_statements` reset at 15:21:49Z and read at 15:28:43Z (414 s).
Release: main fd807a0 with d7896c1 (event bus concurrency), trial-max, 22 API pods, PostgreSQL c2d-standard-4.

- 474 distinct statements, 4,446,369 calls (about 10,740 a second), 189.7 s of execution time (about 0.46 cores).
- 3,978,404 commits in the window (about 9,600 a second): nearly every statement is its own transaction.
- pg_stat_activity, 19 snapshots: on average 105 idle connections waiting for the client, 4 active, no lock waits.
- Buffer hits 37.5 million against 65,243 reads; no temporary files.

## Top 25 by total time

| Calls | Total ms | Mean ms | Rows per call | Statement (first 140 characters) |
| ---: | ---: | ---: | ---: | --- |
| 7,490 | 30,341.6 | 4.051 | 1.0 | `update "workflow_execution" set "execution" = $1, "context" = $2, "state" = $3, "updated_at" = $4 where "workflow_id" = $5 and "transaction_` |
| 4,741 | 6,292.8 | 1.327 | 10.5 | `select "o0"."created_at", "o0"."customer_id", "o0"."id", "c1"."id" as "c1__id", "c1"."version" as "c1__version", "c1"."reference" as "c1__re` |
| 17,234 | 5,605.5 | 0.325 | 1.0 | `select "o0"."email", "o0"."id", "o0"."version", "c1"."id" as "c1__id", "c1"."version" as "c1__version", "c1"."reference" as "c1__reference",` |
| 326,325 | 5,440.8 | 0.017 | 0.0 | `select "w0"."workflow_id", "w0"."transaction_id", "w0"."run_id", "w0"."execution", "w0"."context" from "workflow_execution" as "w0" where "w` |
| 9,408 | 5,259.7 | 0.559 | 1.0 | `select "o0".*, "o0".shipping_address_id as "shipping_address_id", "o0".billing_address_id as "billing_address_id", "b1"."id" as "b1__id", "b` |
| 7,492 | 5,064.4 | 0.676 | 1.0 | `insert into "workflow_execution" ("workflow_id", "transaction_id", "run_id", "id", "execution", "context", "state", "retention_time", "creat` |
| 7,490 | 4,679.9 | 0.625 | 1.0 | `select "o0"."created_at", "o0"."currency_code", "o0"."custom_display_id", "o0"."display_id", "o0"."email", "o0"."id", "o0"."region_id", "o0"` |
| 152,925 | 4,676.8 | 0.031 | 0.8 | `select "l0".*, "l0"."cart_id" as "cart_id" from "cart_line_item" as "l0" where "l0"."deleted_at" is null and "l0"."cart_id" in ($1)` |
| 152,928 | 2,864.4 | 0.019 | 0.3 | `select "s0".*, "s0"."cart_id" as "cart_id" from "cart_shipping_method" as "s0" where "s0"."deleted_at" is null and "s0"."cart_id" in ($1)` |
| 14,982 | 2,706.6 | 0.181 | 0.5 | `select "w0".* from "workflow_execution" as "w0" where "w0"."deleted_at" is null and "w0"."workflow_id" = $1 and "w0"."transaction_id" = $2 a` |
| 9,571 | 2,284.1 | 0.239 | 1.0 | `select "o0"."created_at", "o0"."currency_code", "o0"."display_id", "o0"."id", "o0"."region_id", "o0"."status", "o0"."updated_at", "o0"."vers` |
| 7,529 | 2,182.4 | 0.290 | 1.0 | `select "o0"."created_at", "o0"."currency_code", "o0"."customer_id", "o0"."display_id", "o0"."email", "o0"."id", "o0"."is_draft_order", "o0".` |
| 73,133 | 2,065.1 | 0.028 | 1.0 | `select "p0"."product_category_id", "p0"."product_id", "p1"."id" as "p1__id" from "product_category_product" as "p0" inner join "product_cate` |
| 80,132 | 2,026.8 | 0.025 | 1.0 | `select "c0".* from "customer" as "c0" where "c0"."deleted_at" is null and "c0"."id" in ($1) order by "c0"."id" asc` |
| 7,662 | 2,018.9 | 0.263 | 1.0 | `select "o0"."canceled_at", "o0"."currency_code", "o0"."customer_id", "o0"."email", "o0"."id", "o0"."region_id", "o0"."sales_channel_id", "o0` |
| 50,667 | 1,992.7 | 0.039 | 1.0 | `select "c0"."id", "c0"."email", "c0"."currency_code", "c0"."locale", "c0"."region_id", "c0"."metadata", "c0"."completed_at", "c0"."sales_cha` |
| 9,539 | 1,891.2 | 0.198 | 1.0 | `SELECT "id", "document", "indexed", ts_rank_cd("search_vector", plainto_tsquery($1, $2)) AS score FROM "search_pg_product_v1" WHERE "search_` |
| 7,492 | 1,800.0 | 0.240 | 1.0 | `insert into "order" ("id", "region_id", "customer_id", "sales_channel_id", "status", "email", "currency_code", "locale", "no_notification", ` |
| 9,399 | 1,721.2 | 0.183 | 1.0 | `insert into "cart" ("id", "region_id", "customer_id", "sales_channel_id", "email", "currency_code", "metadata", "shipping_address_id", "bill` |
| 10,233 | 1,706.5 | 0.167 | 1.0 | `INSERT INTO "publication_intent" ("id", "event_id", "business_event_id", "topic", "kind", "envelope", "status", "last_error", "failed_at") V` |
| 56,244 | 1,697.9 | 0.030 | 1.0 | `select "p0"."id", "p0"."weight", "p0"."length", "p0"."height", "p0"."width", "p0"."material", "p0"."product_id", "p0"."product_id" as "produ` |
| 12,232 | 1,682.0 | 0.138 | 2.0 | `select "s0"."id", "s0"."name", "s0"."price_type", "s0"."service_zone_id", "s0"."shipping_profile_id", "s0"."provider_id", "s0"."data", "s0".` |
| 31,030 | 1,649.7 | 0.053 | 1.0 | `select "c0"."id", "c0"."currency_code", "c0"."email", "c0"."locale", "c0"."region_id", "c0"."created_at", "c0"."updated_at", "c0"."completed` |
| 14,977 | 1,532.7 | 0.102 | 1.0 | `select "s0"."id", "s0"."name", "s0"."price_type", "s0"."service_zone_id", "s0"."shipping_profile_id", "s0"."provider_id", "s0"."data", "s0".` |
| 10,225 | 1,532.1 | 0.150 | 1.0 | `UPDATE "publication_intent" SET "status" = $1, "published_at" = now(), "message_id" = $2, "claimed_by" = $3, "claim_expires_at" = $4, "next_` |

## Top 25 by calls

| Calls | Total ms | Mean ms | Rows per call | Statement (first 140 characters) |
| ---: | ---: | ---: | ---: | --- |
| 331,911 | 5,530.8 | 0.017 | 0.0 | `select "w0"."workflow_id", "w0"."transaction_id", "w0"."run_id", "w0"."execution", "w0"."context" from "workflow_execution" as "w0" where "w` |
| 155,495 | 2,923.4 | 0.019 | 0.3 | `select "s0".*, "s0"."cart_id" as "cart_id" from "cart_shipping_method" as "s0" where "s0"."deleted_at" is null and "s0"."cart_id" in ($1)` |
| 155,493 | 4,749.6 | 0.031 | 0.8 | `select "l0".*, "l0"."cart_id" as "cart_id" from "cart_line_item" as "l0" where "l0"."deleted_at" is null and "l0"."cart_id" in ($1)` |
| 153,540 | 834.8 | 0.005 | 0.0 | `select "c0".*, "c0"."cart_id" as "cart_id" from "credit_line" as "c0" where "c0"."deleted_at" is null and "c0"."cart_id" in ($1)` |
| 124,847 | 805.9 | 0.006 | 0.0 | `select "l0".*, "l0"."item_id" as "item_id" from "cart_line_item_tax_line" as "l0" where "l0"."deleted_at" is null and "l0"."item_id" in ($1)` |
| 124,845 | 865.5 | 0.007 | 0.0 | `select "l0".*, "l0"."item_id" as "item_id" from "cart_line_item_adjustment" as "l0" where "l0"."deleted_at" is null and "l0"."item_id" in ($` |
| 119,392 | 558.9 | 0.005 | 0.0 | `select "l0"."cart_id", "l0"."promotion_id" from "cart_promotion" as "l0" where "l0"."deleted_at" is null and "l0"."cart_id" in ($1)` |
| 113,514 | 1,560.0 | 0.014 | 0.1 | `select "l0"."cart_id", "l0"."payment_collection_id" from "cart_payment_collection" as "l0" where "l0"."deleted_at" is null and "l0"."cart_id` |
| 81,510 | 2,061.7 | 0.025 | 1.0 | `select "c0".* from "customer" as "c0" where "c0"."deleted_at" is null and "c0"."id" in ($1) order by "c0"."id" asc` |
| 75,674 | 743.2 | 0.010 | 0.0 | `select "c0"."id", "c0"."customer_group_id" as "customer_group_id", "c0"."customer_id" as "customer_id", "c1"."id" as "c1__id", "c1"."name" a` |
| 74,367 | 357.1 | 0.005 | 0.0 | `select "p0"."product_tag_id", "p0"."product_id", "p1"."id" as "p1__id" from "product_tags" as "p0" inner join "product_tag" as "p1" on "p0".` |
| 74,366 | 2,107.2 | 0.028 | 1.0 | `select "p0"."product_category_id", "p0"."product_id", "p1"."id" as "p1__id" from "product_category_product" as "p0" inner join "product_cate` |
| 72,413 | 846.6 | 0.012 | 0.0 | `select "l0"."product_id", "l0"."shipping_profile_id" from "product_shipping_profile" as "l0" where "l0"."deleted_at" is null and "l0"."produ` |
| 65,764 | 503.3 | 0.008 | 0.0 | `select "o0".*, "o0"."item_id" as "item_id" from "order_line_item_adjustment" as "o0" where "o0"."deleted_at" is null and "o0"."item_id" = $1` |
| 63,962 | 1,484.2 | 0.023 | 1.0 | `select "r0".* from "region" as "r0" where "r0"."deleted_at" is null and "r0"."id" in ($1) order by "r0"."id" asc` |
| 62,196 | 583.7 | 0.009 | 0.0 | `select "c0"."id", "c0"."customer_group_id" as "customer_group_id", "c0"."customer_id" as "customer_id", "c1"."id" as "c1__id" from "customer` |
| 57,196 | 1,728.7 | 0.030 | 1.0 | `select "p0"."id", "p0"."weight", "p0"."length", "p0"."height", "p0"."width", "p0"."material", "p0"."product_id", "p0"."product_id" as "produ` |
| 53,265 | 327.4 | 0.006 | 0.0 | `select "s0".*, "s0"."shipping_method_id" as "shipping_method_id" from "cart_shipping_method_adjustment" as "s0" where "s0"."deleted_at" is n` |
| 53,264 | 351.4 | 0.007 | 0.0 | `select "s0".*, "s0"."shipping_method_id" as "shipping_method_id" from "cart_shipping_method_tax_line" as "s0" where "s0"."deleted_at" is nul` |
| 51,541 | 2,021.2 | 0.039 | 1.0 | `select "c0"."id", "c0"."email", "c0"."currency_code", "c0"."locale", "c0"."region_id", "c0"."metadata", "c0"."completed_at", "c0"."sales_cha` |
| 51,447 | 988.4 | 0.019 | 1.0 | `select "c0"."id" from "customer" as "c0" where "c0"."deleted_at" is null and "c0"."id" in ($1) order by "c0"."id" asc` |
| 41,973 | 683.1 | 0.016 | 1.0 | `select "p0"."id", "p0"."is_giftcard", "p0"."collection_id", "p0"."type_id", "p0"."weight" from "product" as "p0" where "p0"."deleted_at" is ` |
| 38,168 | 805.7 | 0.021 | 1.0 | `select "l0"."customer_id", "l0"."employee_id" from "company_employee_customer_customer" as "l0" where "l0"."deleted_at" is null and "l0"."cu` |
| 37,229 | 1,070.6 | 0.029 | 2.0 | `select "p0".* from "price_preference" as "p0" where "p0"."deleted_at" is null and (("p0"."attribute" = $1 and "p0"."value" = $2) or ("p0"."a` |
| 33,433 | 689.8 | 0.021 | 1.0 | `select "c0"."id", "c0"."email" from "customer" as "c0" where "c0"."deleted_at" is null and "c0"."id" in ($1) order by "c0"."id" asc` |

