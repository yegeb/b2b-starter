# Locust load tests

This directory holds the versioned Locust tasks of CMPE 48A task P1 ([issue 68](https://github.com/yegeb/b2b-starter/issues/68)).
The [evaluation brief](../docs/project/implementation-plan/09-evaluation.md) defines the experiment.
The tasks model a visitor, buyers, a company approver and merchants with separate credentials.
They send the same HTTPS requests that the storefront server and the browser send.

| File | Purpose |
| --- | --- |
| `requirements.in`, `requirements.txt` | The pinned Locust version, and all dependencies with hashes |
| `seed_fixtures.py` | Creates one synthetic fixture batch through the Admin and Store APIs |
| `locustfile.py` | The virtual user, the journey mix, the staged load profile and the run records |
| `b2b_load/` | Journeys, request helpers and run parameters |
| `run_load.py` | Runs one calibration or measurement and records its parameters |
| `check_outcomes.py` | Compares the journeys of a run with the records in the backend |
| `local/path-routing.nginx.conf` | A local stand-in for the one-hostname HTTPS entry point |
| `results/` | The calibrated smoke results |
| `tests/` | Unit tests of the run parameters, the request helpers and the journey assertions |

## Install

Use Python 3.11 or later.
Locust is pinned to 2.47.0.
The P5 generator VM installs the same file.

```sh
python3 -m venv ~/locust-venv
~/locust-venv/bin/python -m pip install --require-hashes -r loadtest/requirements.txt
```

The seed and check scripts use only the standard library.
Run the unit tests with `python3 -m unittest discover -s loadtest/tests`.
The pull request checks run them too.
Lint with ruff 0.14: `ruff check loadtest` and `ruff format --check loadtest` read `loadtest/ruff.toml`.

## Target

The deployment uses one HTTPS hostname with path routing.
The shop serves `/` and Medusa serves `/store`, `/admin`, `/auth`, `/app`, `/static` and `/health`.
Give that URL to `--host`.
If Medusa has its own hostname, also give `--api-url` with the Medusa URL.
Keep the generator location and the entry point the same in all compared runs.

## Fixtures

The tasks need the catalog that the migration seed creates:

- a region that contains Denmark (`dk`) and a published variant `WEBCAM-BLACK` that does not manage inventory;
- a product whose title contains `webcam`, for the search step;
- a shipping option for the region and the system payment provider `pp_system_default`;
- an Admin user that the seed script signs in as.

The seed script creates one fixture batch.
Each slot of the batch has a company without approvals with one buyer, and a company that requires company-admin approval with one buyer and one approver.
The batch also has merchant Admin users, created through Admin invites.
The script generates every password at run time and writes the batch to the output file with mode 0600.
Keep that file outside the repository and delete it after the evaluation.
The script reads the Admin credentials from the environment and never writes or prints them.

```sh
LOAD_ADMIN_EMAIL=<admin email> LOAD_ADMIN_PASSWORD=<admin password> \
python3 loadtest/seed_fixtures.py --api-url https://<host> \
  --slots 100 --merchants 4 --batch b20261205a --output ~/load/fixtures-b20261205a.json
```

Seed at least as many slots as the peak user count.
Seed a new batch for each measured run, before the run starts.
The approver's list of pending approvals reads every cart of the company, so a company that collects carts over several runs makes later runs slower.
A new batch also keeps the outcome check exact.
In the local stack, seeding 60 slots took about 10 seconds.

## Journeys and expected outcomes

Each virtual user claims one slot when it starts, and no other user receives that slot.
It signs in the two buyers, the approver and one merchant of its slot.
Every journey acts on the records of its own slot and on the records that it creates.
The approver selects the request of its own cart from its company list, and the merchant opens the quote by the ID that the buyer received.
So concurrent approvers and merchants never act on the records of another user.

A journey succeeds only when its last business assertion passes.
A page that returns HTTP 200 with the Next.js error boundary is a failure.
A cart completion that returns HTTP 200 with type `cart` and an error is a failure.

| Journey | Actor and steps | Expected outcome |
| --- | --- | --- |
| `browse` | Visitor. Opens the home page and the product listing, runs the listing search `POST /store/search` for `webcam`, opens the server-rendered search results and opens a random product page. | Each page renders without the error boundary. The search hits include the webcam product. The search page links to it. The product page shows the product title. |
| `cart` | Buyer of the company without approvals. Creates a cart for the company, adds 1 to 3 webcams, opens the cart page with the buyer's cookies, selects the first shipping option, creates the payment session and completes the cart. | The cart holds one line with the chosen quantity. The cart page shows the product. The completion returns an order with that quantity and the cart total. |
| `approval` | Buyer and approver of the company that requires approval. The buyer fills a cart and requests approval. The approver lists the pending approvals of the company, finds the request of that cart and approves it. The buyer then completes the checkout. | The approver's pending list contains the request. The approval becomes `approved`. The completion returns an order as in `cart`. |
| `quote` | Buyer of the company without approvals and a merchant. The buyer fills a cart and requests a quote. The merchant opens the quote preview, sets the unit price to 80% of the list price, reads the new edit version and sends the quote. The buyer reads the quote and its preview and accepts it. | The quote moves from `pending_merchant` to `pending_customer` to `accepted`. The buyer's preview shows the merchant's price. The draft order becomes an order. |

`check_outcomes.py` checks these outcomes again in the backend after the run.
It also counts the orders of every buyer of the batch and compares the count with the orders in the journey journal.
So a duplicate order, or an order of a journey that failed after the completion, also fails the check.

## Mix, seed and timing

The default mix of journeys is browse 50%, cart 25%, approval 15% and quote 10%, as the brief proposes.
Each user picks its journeys with a generator seeded with `--seed` (default 48) and its slot number.
The same seed, batch size and user count repeat the same sequence of journeys for each user.
Each user waits a think time of 1 to 3 seconds between journeys.
Request counts differ from journey counts, because each journey sends a different number of requests.
`summary.json` records the actual mix of each run.

A measured run ramps at `--spawn-rate` users per second (default 2), warms up for `--warmup` seconds (default 120) and measures for `--measure` seconds (default 300).
It then stops all users and keeps sampling for `--cooldown` seconds (default 120), so the deployment can return to its baseline.
A calibration run starts one user per journey and runs `--iterations` journeys for each user.

## Run

```sh
# Calibration: one user for each journey.
python loadtest/run_load.py calibration --host https://<host> \
  --fixtures ~/load/fixtures-b20261205a.json --revision <deployed commit> --out-dir ~/load/runs

# Measured run of the fixed or HPA configuration.
python loadtest/run_load.py hpa --users 25 --repeat 1 --host https://<host> \
  --fixtures ~/load/fixtures-b20261205b.json --revision <deployed commit> --out-dir ~/load/runs

# Outcome check after each run.
python3 loadtest/check_outcomes.py --run-dir ~/load/runs/<run id> \
  --fixtures ~/load/fixtures-b20261205b.json
```

Use the Python of the Locust virtual environment for `run_load.py`.
The run ID contains the application revision, the fixture batch, the mode, the user count and the repeat number, for example `3a14382-b20261205b-hpa-u25-r1`.
The modes are `calibration`, `smoke`, `fixed` and `hpa`.
The script refuses an existing run directory.

Each run directory holds these files:

| File | Content |
| --- | --- |
| `manifest.json` | Run ID, application and load test revisions, batch, host, users, phases, seed, mix, think time, Locust and Python versions, start and end times in UTC and the Locust exit code |
| `locust_stats.csv`, `locust_failures.csv`, `locust_exceptions.csv` | Totals for each request and journey |
| `locust_stats_history.csv` | Rows every second for each request name and journey, with the Unix timestamp and the user count |
| `requests.csv` | Every request and journey sample: Unix timestamp, type, name, response time in ms and result |
| `journeys.jsonl` | One line for each journey: start time in UTC, duration, slot, result, failed step and record IDs |
| `summary.json` | Journey counts, the actual mix, failures by step, the phase boundaries in UTC, the latency of each request name and journey in the measurement phase and the generator CPU |
| `generator_cpu.csv` | CPU use of the Locust process and of the generator host, every 5 seconds |
| `report.html` | The Locust HTML report |
| `outcomes.json` | The result of `check_outcomes.py` |

Locust names each request by its route template, for example `/store/carts/{cart}/line-items`.
It also records each journey as a request of type `JOURNEY`, so the CSV files give completed journeys per second and journey latency.
To compare runs, use only the samples of the `measure` phase.
`summary.json` holds `measure_stats`: the count, failures, median, p95, p99 and maximum of each request name and journey over exactly that phase.
`requests.csv` holds every request and journey sample with its Unix timestamp, so other windows can be computed again.
Do not compute phase percentiles from `locust_stats_history.csv`: its totals are cumulative from the start, and its percentile columns cover a sliding window of about ten seconds.
Use the history for time series, such as requests per second and the user count, aligned with the P6 telemetry.
Read the generator CPU before the results: a Locust process near 100% of one core no longer keeps the request rate.

## Local calibration

The local calibration uses the [local container preview](../docs/local-container-preview.md) with the API and the storefront behind `local/path-routing.nginx.conf`.
Give the backend container the network alias `api` and the storefront container the alias `storefront`.
Set the storefront's public backend URL and base URL to the gateway URL.
Then publish the gateway's port 8080 and use the gateway URL as `--host`.

```sh
docker run -d --name <prefix>-gateway --network <network> -p 127.0.0.1:26500:8080 \
  -v "$PWD/loadtest/local/path-routing.nginx.conf:/etc/nginx/nginx.conf:ro" nginx:1.27.4-alpine
```

## Calibrated smoke result

See [results/README.md](results/README.md).

## Limits

- Locust sends the HTML and API requests of each step. It does not run JavaScript and does not load images, scripts or style sheets.
- The browse journey sends the listing search request that the browser sends, with the term as the query. It does not send the facet requests of the listing.
- The sign-ins of each user happen when the user starts, so they fall in the ramp phase.
- One Locust process runs all users. In the local runs, 50 users needed less than one core.
