# Local container preview

This demo runs a seeded Medusa store on one machine.
It uses a dedicated PostgreSQL container and does not connect to Google Cloud.
The commands build the release images from the repository `Dockerfile` for the platform of your machine.
The backend runs as one process with in-memory coordination, so this demo is for local inspection, not a production deployment.
To build the release images for the cluster, see [Release images](project/implementation-plan/08-gke.md#k1-release-images).
A Cloud Storage emulator holds the files that you upload in the Admin and the product imports and exports.
The seeded catalog images load from their external URLs.

Run these commands from the repository root with Docker Desktop or another Docker engine running.
The commands use ports 18000, 19000 and 19443 and create containers, a network and images with the `b2b-preview-` prefix.
Use different names and ports if those are already in use.
The database is stored in the PostgreSQL container, so preserve that container while you need its data.

1. Create the isolated network and database.

```sh
docker network create b2b-preview-net
docker run -d --name b2b-preview-db --network b2b-preview-net \
  -e POSTGRES_USER=demo -e POSTGRES_PASSWORD=demo-local-only \
  -e POSTGRES_DB=medusa_demo postgres:16-alpine
docker exec b2b-preview-db pg_isready -U demo -d medusa_demo
```

If the readiness check fails while PostgreSQL starts, repeat it before the next step.
The password and other sample secrets below are for this isolated demo only.

2. Build the backend and initialize the demo database.

```sh
docker build --target backend -t b2b-preview-backend .
docker run --rm --network b2b-preview-net \
  -e 'DATABASE_URL=postgres://demo:demo-local-only@b2b-preview-db:5432/medusa_demo?sslmode=disable' \
  -e JWT_SECRET=local-demo-only-jwt -e COOKIE_SECRET=local-demo-only-cookie \
  b2b-preview-backend medusa db:migrate
docker run --rm --network b2b-preview-net \
  -e 'DATABASE_URL=postgres://demo:demo-local-only@b2b-preview-db:5432/medusa_demo?sslmode=disable' \
  -e JWT_SECRET=local-demo-only-jwt -e COOKIE_SECRET=local-demo-only-cookie \
  b2b-preview-backend medusa user -e admin@demo.local -p demo-admin-2026
```

The migration runs the initial seed, which creates eight products and a European region.
Run these commands only against the new demo database.
The `sslmode=disable` option applies to this local database, which does not support TLS.

3. Start the backend, its local proxy and its storage emulator.

```sh
docker run -d --name b2b-preview-api --network b2b-preview-net \
  -p 127.0.0.1:19000:9080 -p 127.0.0.1:19443:19443 \
  -e 'DATABASE_URL=postgres://demo:demo-local-only@b2b-preview-db:5432/medusa_demo?sslmode=disable' \
  -e JWT_SECRET=local-demo-only-jwt -e COOKIE_SECRET=local-demo-only-cookie \
  -e STORE_CORS=http://localhost:18000 -e ADMIN_CORS=http://localhost:19000 \
  -e AUTH_CORS=http://localhost:18000,http://localhost:19000 \
  -e CLOUD_STORAGE_EMULATOR_HOST=127.0.0.1:19443 \
  -e CLOUD_STORAGE_CATALOG_BUCKET=b2b-preview-catalog \
  -e CLOUD_STORAGE_FILES_BUCKET=b2b-preview-files \
  b2b-preview-backend
docker run -d --name b2b-preview-proxy --network container:b2b-preview-api \
  -v "$PWD/docs/local-container-preview.nginx.conf:/etc/nginx/nginx.conf:ro" \
  nginx:1.27.4-alpine
docker run -d --name b2b-preview-storage --network container:b2b-preview-api \
  fsouza/fake-gcs-server:1.56.1 \
  -scheme http -port 19443 -external-url http://127.0.0.1:19443 -public-host 127.0.0.1
for bucket in b2b-preview-catalog b2b-preview-files; do
  curl --silent --show-error --fail --retry 30 --retry-all-errors --retry-delay 1 \
    -X POST -H 'content-type: application/json' -d "{\"name\":\"$bucket\"}" \
    http://127.0.0.1:19443/storage/v1/b > /dev/null
done
```

The backend runs in production mode, as in the cluster.
In production mode, Medusa marks the Admin session cookie `Secure`, and the API sets the cookie only for a request that arrives over HTTPS.
In the cluster, the Gateway terminates TLS and sends `X-Forwarded-Proto: https` to the API.
The `b2b-preview-proxy` container does the same for the local HTTP URL, with the configuration in [`local-container-preview.nginx.conf`](local-container-preview.nginx.conf).
The proxy shares the network of the backend container and forwards port 19000 to the API, so every request to `http://localhost:19000` passes through it.
The API port 9000 is not published.

The proxy tells the API that a plain HTTP request is secure.
This is safe only because Docker publishes port 19000 on host loopback.
Do not publish it on another address.
Chrome treats `http://localhost` as a secure context and accepts the `Secure` cookie from it.
Some other browsers refuse a `Secure` cookie over HTTP, also on `localhost`.
If the Admin does not keep the session after the login, use Chrome.

The emulator also shares the network of the backend container, so the backend and your browser both reach it at `http://127.0.0.1:19443`.
The Admin uploads product images to the public catalog bucket and keeps product imports and exports in the private files bucket.
The emulator keeps the files in its container, so preserve `b2b-preview-storage` while you need them.

Check `http://localhost:19000/health` before building the storefront.
The storefront build does not read the API: the storefront renders product pages on their first request.

4. Read the generated publishable key and build the storefront.

For Docker Desktop, select the host gateway for the build.

```sh
preview_build_network=default
preview_build_backend=http://host.docker.internal:19000
```

For a local Linux Docker engine, select the host network instead.
This lets the build reach the API on host loopback without exposing the API externally.

```sh
preview_build_network=host
preview_build_backend=http://127.0.0.1:19000
```

The `Linux container build networking check` job in the pull request checks runs steps 1 to 6 with the host network on a Linux engine, except the storage emulator in step 3.
It also signs in to the Admin API through the proxy and checks that the session cookie alone reads the admin user.
To run it on your own Linux engine, use `node scripts/check-linux-container-build.mjs`.
It uses new names and free ports, and removes the containers, network, and images that it creates.

Then build the storefront.

```sh
preview_key=$(docker exec b2b-preview-db psql -U demo -d medusa_demo -t -A \
  -c "SELECT token FROM api_key WHERE type = 'publishable' AND revoked_at IS NULL AND deleted_at IS NULL LIMIT 1")
test -n "$preview_key"
docker build --target storefront --network "$preview_build_network" \
  --build-arg MEDUSA_BACKEND_URL="$preview_build_backend" \
  --build-arg NEXT_PUBLIC_MEDUSA_BACKEND_URL=http://localhost:19000 \
  --build-arg NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY="$preview_key" \
  --build-arg NEXT_PUBLIC_DEFAULT_REGION=gb \
  --build-arg NEXT_PUBLIC_BASE_URL=http://localhost:18000 \
  -t b2b-preview-storefront .
```

Next.js embeds `NEXT_PUBLIC_*` values in the image during the build.
The publishable key is intended for browser use, but do not put private keys or secrets in build arguments.
Rebuild the image if the public backend URL, publishable key, or region changes.
The server-only `MEDUSA_BACKEND_URL` lets the container reach the API while the browser uses the public URL.

5. Start the storefront and inspect it.

```sh
docker run -d --name b2b-preview-storefront --network b2b-preview-net \
  -p 127.0.0.1:18000:8000 \
  -e MEDUSA_BACKEND_URL=http://b2b-preview-api:9000 \
  -e REVALIDATE_SECRET=local-demo-revalidation b2b-preview-storefront
```

Open `http://localhost:18000` for the store and `http://localhost:19000/app` for admin.
The demo admin login is `admin@demo.local` with password `demo-admin-2026`.
The backend and database are local demo instances with sample data.

6. Check the catalog in a browser.

Install the repository dependencies with Node 22.23.4 or later and pnpm 9.15.0.
Then install the Playwright browser once and run the check:

```sh
pnpm install --frozen-lockfile
pnpm --filter @b2b-starter/e2e exec playwright install chromium
node scripts/verify-local-preview.mjs
```

The check runs the catalog test from `apps/e2e/tests/catalog.spec.ts` against `http://localhost:18000`.
The test checks that the store lists the eight seeded products.
It then applies the Laptops filter and checks that only the laptop remains.
The check fails if the storefront is unavailable or the catalog does not load.
Set `PREVIEW_URL` if the storefront uses a different host or port.
The pull request checks run the same test against the browser test storefront, as described in `apps/e2e/README.md`.

7. Remove the preview.

Remove the containers, network and images when you no longer need the demo.
Removing `b2b-preview-db` permanently deletes the demo database, and removing `b2b-preview-storage` deletes the uploaded files.

```sh
docker rm -f b2b-preview-storefront b2b-preview-storage b2b-preview-proxy \
  b2b-preview-api b2b-preview-db
docker network rm b2b-preview-net
docker rmi b2b-preview-storefront b2b-preview-backend
```

The migration and admin user commands use `--rm`, so Docker removes those containers when they stop.
These commands keep the `postgres:16-alpine`, `nginx:1.27.4-alpine` and `fsouza/fake-gcs-server:1.56.1` images and the Docker build cache, because other projects can use them.
To remove the images too, run `docker rmi postgres:16-alpine nginx:1.27.4-alpine fsouza/fake-gcs-server:1.56.1` when no other container uses them.
