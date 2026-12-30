# Cloudflare Tunnel deployment (Node + SQLite origin)

This guide puts the existing ROYAL BEAUTY Node.js service behind Cloudflare using an outbound-only Cloudflare Tunnel connector (`cloudflared`). The application code, SQLite database, backup tools and migration runner stay unchanged on a private origin host; Cloudflare provides TLS, DDoS protection, WAF and optional Access for staff-only paths.

It follows the same fail-closed production model as the [Oracle Cloud Always Free guide](oracle-cloud-always-free.md): loopback-only app, private data volume, one-time administrator bootstrap, verified backups and explicit migrations.

## Why not Cloudflare Workers or Containers

- **Workers** does not run this application as-is: `node:sqlite` is a non-functional stub in the Workers runtime, and the Workers `node:fs` is an in-memory virtual filesystem that is not persistent, so the SQLite database and backups cannot live there. Porting would mean rewriting the synchronous data access layer (hundreds of database call sites across server routes and logic) to D1 or Durable Objects with asynchronous handlers, replacing the static server with Workers Static Assets, moving the hold sweeper to Cron Triggers, and re-validating the accounting logic.
- **Container instances** require a Workers Paid plan and have **ephemeral disk** by default; persisting a financial SQLite database would need snapshots or a FUSE mount to R2. This is neither simpler nor safer than a small VM.
- **Cloudflare Tunnel** needs no code rewrite and works on the Cloudflare Free plan: the app keeps using local SQLite on a persistent disk, and the connector makes only outbound connections to Cloudflare.

## Architecture

```
Browser ── TLS ──▶ Cloudflare edge (DNS proxy, TLS, WAF, cache rules)
                         ▲
                         │ outbound-only tunnel (no inbound ports on the host)
                    cloudflared (same host as the app)
                         │ http://127.0.0.1:4000
                    Node.js app (RB_HOST=127.0.0.1) ── private SQLite file on the mounted volume
```

There is exactly **one** trusted proxy hop between the client and the app: Cloudflare edge / `cloudflared`. The app compares the browser `Origin` with the public `https://` origin derived from `Host` and `X-Forwarded-Proto`, and resolves the client IP from `CF-Connecting-IP` (or the right-hand side of `X-Forwarded-For`) for sessions, login throttling and online-booking IP limits.

## Prerequisites

- A Cloudflare account and a **domain whose DNS zone is active on Cloudflare** (nameservers changed to Cloudflare). The tunnel hostname must be in that zone.
- A Linux host (Ubuntu 22.04/24.04 recommended) with a persistent disk for the database and backups, Node.js satisfying `node >=22.5.0`, and systemd. An Oracle Cloud Always Free VM works: follow [the Oracle guide](oracle-cloud-always-free.md) sections 1–5 and 7–8, **but skip Nginx and do not open ports 80/443**. Only restricted SSH should be reachable inbound.
- Outbound HTTPS (443) and port `7844` allowed from the host for `cloudflared`.
- The owner has decided the backup retention/RPO/RTO and an encrypted off-instance backup destination.

## 1. Prepare the origin app host

Prepare the app exactly as in the [Oracle guide](oracle-cloud-always-free.md):

1. Mount the persistent volume (`/srv/royal-beauty/data`), create the `royalbeauty` service account and private directories (section 2–3).
2. Copy `deploy/royal-beauty.env.example` to `/etc/royal-beauty/app.env` (owner root, group `royalbeauty`, mode `0640`). Set `RB_TIME_ZONE` to the confirmed center IANA zone (for example `Africa/Cairo` only if that is the center's zone), `RB_DATA_DIR` and `RB_BACKUP_DIR` to the mounted volume, and keep:
   - `RB_HOST=127.0.0.1` (production refuses anything else)
   - `RB_TRUST_PROXY_HOPS=1` (the single `cloudflared` connector; the app ignores forwarded headers when this is 0)
3. Bootstrap the first administrator with `scripts/bootstrap-admin.mjs` (section 4), install `deploy/systemd/royal-beauty.service`, enable and start it (section 5), and confirm `curl --fail http://127.0.0.1:4000/healthz`.

Do **not** install Nginx or open 80/443/4000. Do not put both Nginx and `cloudflared` in front of the app: that adds a second proxy hop and requires `RB_TRUST_PROXY_HOPS=2` plus matching forwarded-header handling.

## 2. Install cloudflared

Use Cloudflare's package repository for the host distribution (example for Debian/Ubuntu; see the [official downloads page](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) for other platforms):

```sh
sudo mkdir -p --mode=0755 /usr/share/keyrings
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt-get update && sudo apt-get install cloudflared
cloudflared --version
```

Package upgrades keep `cloudflared` current (`sudo apt-get update && sudo apt-get upgrade`).

## 3. Create the tunnel and its configuration

Run the login from the server as root. It prints a URL; open it in a browser on your own machine, sign in to Cloudflare and choose the domain's zone. The certificate is stored in `/root/.cloudflared/cert.pem` and is only needed to create and route the tunnel (not at runtime).

```sh
sudo cloudflared tunnel login
sudo cloudflared tunnel create royal-beauty
sudo cloudflared tunnel list        # note the tunnel UUID and credentials path
```

Install the credentials and configuration:

```sh
sudo install -d -m 0755 /etc/cloudflared
sudo install -m 0600 /root/.cloudflared/<TUNNEL-UUID>.json /etc/cloudflared/<TUNNEL-UUID>.json
sudo cp /opt/royal-beauty/current/deploy/cloudflared/config.yml.example /etc/cloudflared/config.yml
sudoedit /etc/cloudflared/config.yml
```

Replace `<TUNNEL-UUID>` and every `beauty.example.com` with the verified hostname. Keep `httpHostHeader` equal to the same public hostname: the app derives the expected CSRF origin from the `Host` header, so a different Host breaks cookie-authenticated mutations with `403 csrf_origin`. Use a single canonical hostname and redirect any alias (for example `www`) at the Cloudflare edge instead of adding ingress aliases.

Validate the ingress rules and create the proxied DNS record:

```sh
cloudflared --config /etc/cloudflared/config.yml tunnel ingress validate
cloudflared --config /etc/cloudflared/config.yml tunnel ingress rule https://beauty.example.com/healthz
sudo cloudflared tunnel route dns royal-beauty beauty.example.com
```

The DNS command creates a proxied `CNAME` pointing at `<TUNNEL-UUID>.cfargotunnel.com`.

## 4. Run the connector as a service

```sh
sudo cloudflared --config /etc/cloudflared/config.yml service install
sudo systemctl enable --now cloudflared
sudo systemctl status cloudflared --no-pager
```

The installer registers a `cloudflared` systemd unit that runs this locally-managed tunnel with the explicit config path. If you later edit `/etc/cloudflared/config.yml`, run `sudo systemctl restart cloudflared`.

The connector makes outbound connections only; nothing listens on a public interface. Verify on the host:

```sh
sudo ss -ltnp | grep -E ':(80|443|4000)\b'   # only 127.0.0.1:4000 for node
sudo journalctl -u cloudflared -n 50 --no-pager
```

## 5. Cloudflare zone settings

The application is a single-origin SPA with hash routes and its own authentication. Configure the zone with these points in mind:

- **Cache:** create a Cache Rule that bypasses cache for the application hostname (at minimum `/api/*`, `/healthz`, `/`, `/book`, and the non-fingerprinted `*.js`/`*.css` assets). The app sends `Cache-Control: no-store` for HTML/API and `no-cache` for assets; bypassing edge cache ensures a new release is visible immediately after deploy.
- **TLS:** enable **Always Use HTTPS**. The app sends HSTS in production (`Strict-Transport-Security: max-age=31536000`); security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) are now set by the Node app itself, so they are present even without Nginx. Do not enable a "Cache Everything" page rule.
- **Rate limiting / bot protection:** the app already enforces persistent per-client login throttling, session caps and public-booking rate limits. Optionally add a Cloudflare WAF rate-limiting rule for `/api/auth/login` and `/api/public/booking*`. Any challenge action (Managed Challenge, JS Challenge, CAPTCHA) must exclude `/api/*`: JSON clients and the SPA expect JSON, not an HTML challenge page. Bot Fight Mode usually leaves same-origin API `fetch` calls alone, but test login and public booking after enabling it.
- **Cloudflare Access:** do **not** put an Access application over the whole hostname. Customers must reach `/book`, `/api/public/*` and the staff login `/api/auth/login`; the staff screens are protected by the app's own cookie sessions. Hash-based SPA routes cannot be individually protected by path-scoped Access policies.
- **Request size:** the app rejects API bodies above 1.5 MB, well below Cloudflare's request body limits.

## 6. Verify the deployment

```sh
curl -fsS https://beauty.example.com/healthz
# {"ok":true}

curl -sI https://beauty.example.com/ | grep -iE 'strict-transport-security|x-content-type-options|x-frame-options|referrer-policy|cf-ray'
cloudflared tunnel info royal-beauty
```

Then verify in a browser:

1. `https://beauty.example.com/` loads the login page over a valid certificate. Log in with the bootstrap administrator; **reload the page** — the dashboard must restore from the cookie without showing the login form.
2. In **Settings → user sessions**, the current session shows a device label, the real client IP (not `127.0.0.1`), and "this session".
3. Create a small test record (for example a customer) — a `403 csrf_origin` here means `httpHostHeader` does not match the public hostname or `RB_TRUST_PROXY_HOPS` is not `1`.
4. Open `https://beauty.example.com/book` in a private window; it should load without staff login (enable online booking in settings first if disabled).
5. Confirm a foreign `Origin` is rejected: a cookie-authenticated `POST` with `Origin: https://evil.example` returns `403` with code `csrf_origin`.

## 7. Backups, updates, and migrations

The data plane is unchanged from the [Oracle guide](oracle-cloud-always-free.md):

- **Backups (section 7):** run `scripts/backup-db.mjs` with the production environment. The backup directory is on the same volume and is not disaster recovery; copy verified backups, encrypted client-side, to an off-instance destination chosen by the owner. No backup destination is configured by this repository.
- **Restore (section 7):** stop `royal-beauty`, preserve the current database files, restore into an empty target with `scripts/restore-db.mjs`, start the service and verify via the tunnel.
- **Updates and migrations (section 8):** deploy immutable releases, stop the app before `scripts/migrate-db.mjs`, take a verified backup first, and keep the previous release and backup for rollback. The tunnel connector does not need to change for app releases.
- **Tunnel operations:** `cloudflared` holds no business data. If the connector is down, Cloudflare returns an error page while the app and database remain untouched on the host. Rotate credentials with `cloudflared tunnel create` / `token` workflows if a credentials file is exposed, and review `journalctl -u cloudflared`.

## 8. Temporary preview only (not production)

For a quick demo from a development machine you can use a Quick Tunnel (random `*.trycloudflare.com` URL, no SLA, no custom hostname):

```sh
RB_TRUST_PROXY_HOPS=1 node --disable-warning=ExperimentalWarning server/index.js
cloudflared tunnel --url http://127.0.0.1:4000
```

Set `RB_TRUST_PROXY_HOPS=1` in the app process so the HTTPS origin and forwarded client IP resolve. A Quick Tunnel exposes the process on the public internet: use only the demo database, never real customer data, and stop both processes when finished. Development mode does not set `Secure` on the session cookie and seeds demo accounts; complete the production steps above before real use.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `502 Bad Gateway` / Cloudflare error 1033 | `systemctl status royal-beauty`, `curl http://127.0.0.1:4000/healthz`, `systemctl status cloudflared`; the tunnel UUID and credentials path in `/etc/cloudflared/config.yml` must match `cloudflared tunnel list`. |
| `403 csrf_origin` on login-adjacent writes | `httpHostHeader` in `/etc/cloudflared/config.yml` must equal the public hostname exactly; `RB_TRUST_PROXY_HOPS=1` must be in the app environment and the app restarted. |
| Clients all share one throttle/session IP | `RB_TRUST_PROXY_HOPS` is 0, or the connector config strips forwarded headers; confirm with `/api/users/:id/sessions` showing real client IPs. |
| Old JS/CSS after deploy | The zone cached static assets; add the bypass Cache Rule from section 5. |
| Login or booking API returns HTML challenge | A WAF/Bot challenge is matching `/api/*`; exclude API paths or switch to block/log actions. |
| DNS record missing | Re-run `sudo cloudflared tunnel route dns royal-beauty beauty.example.com`; confirm the zone's nameservers point to Cloudflare. |
