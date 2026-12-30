# ROYAL BEAUTY — Cloudflare Worker deployment

This folder is the **Cloudflare Workers + Durable Object (SQLite)** deployment of ROYAL BEAUTY. It serves the same SPA and API as the self-hosted Node.js edition in the repository root, but runs entirely on Cloudflare:

```
Browser ── HTTPS ──▶ Worker (worker/index.js)
                       ├─ /api/* , /healthz ──▶ RoyalBeautyDBV2 Durable Object (SQLite)
                       └─ everything else  ──▶ ASSETS (the public/ folder)
```

- Live URL: **https://royal-beauty.royalbeauty.workers.dev**
- The Durable Object is a single SQLite-backed instance (`idFromName('main')`).
- The Node.js edition (`server/` + root `public/`) remains the canonical source for business logic; this folder contains the Worker entrypoint plus a small adapted copy of `server/` (the data layer uses the Durable Object SQL driver instead of `node:sqlite`).

## Clean production state

This deployment never seeds demo data. On first boot the Durable Object creates the schema only, and `ensureInitialOwner()` creates the first owner from bindings:

- `RB_OWNER_USERNAME` (var, default `owner`)
- `RB_OWNER_NAME` (var, default `مالكة المركز`)
- `RB_OWNER_PASSWORD` (**Worker secret**)

The active binding uses the **`RoyalBeautyDBV2`** class / migration tag `v2`, which is a fresh SQLite namespace. The older `RoyalBeautyDB` class (migration `v1`) holds the earlier demo database, is no longer bound, and its class export is retained only so Cloudflare keeps the old namespace valid. The old demo data is not reachable from the live URL.

## Deploy

Requires Node.js 22.5+ (Wrangler 3.x is used because Wrangler 4 currently requires Node ≥ 22.19).

```powershell
# from this cloudflare-worker folder
$env:CLOUDFLARE_API_TOKEN = '<Cloudflare OAuth/API token>'
$env:CLOUDFLARE_ACCOUNT_ID  = '3a32ec6605d1c84e7534183aa9c77a52'
npx wrangler@3 deploy
```

Set or rotate the owner password secret:

```powershell
# Wrangler (interactive):
npx wrangler@3 secret put RB_OWNER_PASSWORD
# or the Cloudflare API:
# PUT /accounts/{account_id}/workers/scripts/royal-beauty/secrets
# { "name": "RB_OWNER_PASSWORD", "text": "<strong password>", "type": "secret_text" }
```

`public/` is a deploy copy of the root `public/` SPA. After changing the frontend in the root, sync it before deploying:

```powershell
Remove-Item -Recurse -Force .\public
Copy-Item -Recurse ..\public .\public
```

`public/_headers` attaches the baseline security headers to static assets; API responses set the same headers in `src/worker/index.js`. Cookies are `HttpOnly; SameSite=Strict; Secure` on the HTTPS workers.dev origin, and cookie-authenticated mutations enforce the same-origin `Origin` check (`csrf_origin`).

The Workers runtime runs in UTC, so `src/server/util.js` converts the current instant to center-local wall time with `Intl.DateTimeFormat` using `RB_TIME_ZONE` (default `Africa/Cairo`). All stored business timestamps remain center-local `YYYY-MM-DDTHH:mm:ss` strings, matching the Node edition.

## Custom domain

The `*.workers.dev` URL works on the Cloudflare Free plan. To use the center's own domain, add the domain as a Cloudflare zone, then add a Worker Custom Domain (or route) in the Cloudflare dashboard / `wrangler` config. No tunnel or VM is needed for this Worker edition; the [Cloudflare Tunnel guide](../docs/deployment/cloudflare-tunnel.md) applies to the self-hosted Node + SQLite edition instead.
