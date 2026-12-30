# Oracle Cloud Always Free VM deployment

This guide prepares a single Ubuntu VM deployment with Node.js, SQLite on a persistent OCI Block Volume, systemd, Nginx, and TLS. It does not create an OCI account or any cloud resources. Do not place customer data in the GitHub repository, demo seed, shell history, or support tickets.

> **Cloudflare Tunnel variant:** to expose the app through Cloudflare instead of public Nginx, reuse sections 1–5 and 7–8 of this guide but skip section 6, keep ports 80/443 closed, and follow [Cloudflare Tunnel deployment](cloudflare-tunnel.md) for the `cloudflared` connector, DNS and Cloudflare zone settings. The app keeps `RB_TRUST_PROXY_HOPS=1` because the single connector is one trusted proxy hop.

## Free-tier limits and account caveats

OCI's published Always Free offers are limited to the tenancy's home region. The current official limits include up to 2 total Ampere A1 OCPUs and 12 GB memory, plus 200 GB of combined boot- and block-volume storage and five combined boot/block volume backups. Default VM boot-volume sizes consume part of the 200 GB. Capacity can be unavailable in a home region, and an Always Free instance may be reclaimed after seven days if OCI's published CPU, network, and (for A1) memory utilization thresholds are all below 20%. These resources are not an SLA or a guarantee of uninterrupted free hosting.

Most sign-ups require a phone number and payment card for verification; Oracle says the card is not charged unless the account is upgraded. Check the live Console's Always Free eligibility labels and limits before creating anything. Do not upgrade or select paid resources as a workaround unless the owner explicitly approves billing.

Sources: [OCI Free Tier](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm), [Always Free resources and quotas](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm), [Block Volume overview](https://docs.oracle.com/en-us/iaas/Content/Block/Concepts/overview.htm).

## 1. Create the VM and restrict network access

The owner must create an Always Free-eligible VM in the home region and verify the selected shape, boot volume, and estimated cost in the Console before confirming. Free capacity is not guaranteed.

Use an SSH key and disable password-based SSH. In the VCN security list or, preferably, an NSG, allow inbound TCP 22 only from the administrator's fixed IP; allow TCP 80 and 443 for the public website (skip 80/443 when using the [Cloudflare Tunnel variant](cloudflare-tunnel.md), where the connector only makes outbound connections). Do **not** open port 4000. Keep outbound DNS, HTTPS, and operating-system update access available. Verify host firewall rules separately; OCI network rules and the VM firewall are distinct controls.

The app binds only to `127.0.0.1` in production. Nginx is its only intended public ingress (in the Cloudflare Tunnel variant, the single `cloudflared` connector on the same host replaces Nginx). The app does not enable CORS: the browser SPA is served from the same origin and authenticates with an `HttpOnly`, `SameSite=Strict` session cookie (`Secure` in production; the login response never contains the token). Mutating requests using that cookie are rejected when an `Origin` header is present and does not match the server origin. Nginx overwrites `Host`, `X-Real-IP`, `X-Forwarded-For` and `X-Forwarded-Proto`; the app ignores forwarded values unless `RB_TRUST_PROXY_HOPS` is set (use `RB_TRUST_PROXY_HOPS=1` for the bundled single-Nginx setup) so it can resolve the real client IP and the public `https://` origin for CSRF checks behind TLS termination.

Source: [OCI security rules](https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/securityrules.htm).

## 2. Attach and mount a persistent Block Volume

Create and attach an Always Free-eligible Block Volume in the home region, staying within the live combined storage quota. The app and its backups need room; backups are not automatically pruned.

Identify the newly attached device before formatting it:

```sh
lsblk -f
ls -l /dev/oracleoci/oraclevd*
```

**Never run `mkfs` on a device that might contain data.** Only for a newly created, independently verified empty volume, create a filesystem using the device name confirmed from the Console and `lsblk`. If it already has a filesystem, do not format it. Then obtain its UUID with `sudo blkid`.

Create the mount point and add an `/etc/fstab` entry using the confirmed UUID, filesystem type, and OCI's network-volume options. Example only:

```fstab
UUID=<confirmed-volume-uuid> /srv/royal-beauty/data ext4 defaults,_netdev,nofail 0 2
```

Test before rebooting:

```sh
sudo mkdir -p /srv/royal-beauty/data
sudo mount -a
findmnt /srv/royal-beauty/data
lsblk -f
```

Confirm that `findmnt` reports the intended Block Volume, then reboot once and verify it mounted again. The systemd unit has `AssertPathIsMountPoint` and refuses to run if this mount is absent; this avoids silently writing the operational database to the boot disk.

Source: [OCI fstab options for consistent device paths](https://docs.oracle.com/en-us/iaas/Content/Block/References/fstaboptionsconsistentdevicepaths.htm). If the instance does not expose OCI consistent device paths, follow the matching official legacy fstab instructions instead of guessing a device name.

## 3. Install the app and prepare private directories

Install a maintained Node.js release satisfying the repository's `node >=22.5.0` requirement. `node:sqlite` is still marked active development in Node 22; review Node's [SQLite API stability notes](https://nodejs.org/docs/latest-v22.x/api/sqlite.html) and retest before changing Node major versions.

Create a non-login service account and private volume directories:

```sh
sudo useradd --system --home /nonexistent --shell /usr/sbin/nologin royalbeauty
sudo chown royalbeauty:royalbeauty /srv/royal-beauty/data
sudo chmod 0700 /srv/royal-beauty/data
sudo install -d -o royalbeauty -g royalbeauty -m 0700 /srv/royal-beauty/data/backups
```

The block volume should be mounted before setting ownership. The database and backups are private files; systemd's `UMask=0077`, the app's restrictive umask, and `0600` database/backups permissions protect them from other local users.

This is a private GitHub repository. Create a **read-only** repository deploy key for the VM and store its private key outside the checkout with root-only permissions; never use a personal access token in a clone URL or commit a key. Clone a release into an immutable directory under `/opt/royal-beauty/releases/`, then point `/opt/royal-beauty/current` at that release. Keep the checkout readable but not writable by the app service account. Do not copy `data/` from a developer machine.

## 4. Create the production administrator once

Copy `deploy/royal-beauty.env.example` to `/etc/royal-beauty/app.env`, replace `RB_TIME_ZONE=REPLACE_WITH_CENTER_IANA_TIME_ZONE` with the center's confirmed IANA time-zone identifier, review its paths and `RB_TRUST_PROXY_HOPS=1`, and set permissions so only root can edit it. Do not infer the center's zone from currency or language: production refuses to start until the owner supplies a valid `RB_TIME_ZONE`, and the app uses that zone for all center-local date/time operations. `RB_DATA_DIR` must be the mounted path and an absolute path; production refuses an absent, non-private, or symlinked data directory. `RB_TRUST_PROXY_HOPS=1` matches the single Nginx proxy in front of the app: it makes the app honor Nginx's `X-Forwarded-Proto`/`X-Real-IP`/`X-Forwarded-For` for the CSRF origin check, session IP metadata and rate limiting. Keep it `0` (or unset) if clients reach the app directly; if you later add another proxy or load balancer, update this value and the proxy's trusted real-IP configuration together.

Create the first administrator **before** starting the service. Bootstrap refuses any database containing rows and refuses to overwrite an existing administrator. It reads the password from stdin so the password need not be in shell history or command-line arguments. On a trusted SSH session:

```sh
read -r -p "Admin username: " RB_BOOTSTRAP_ADMIN_USERNAME
read -r -p "Admin display name: " RB_BOOTSTRAP_ADMIN_NAME
read -r -s -p "Strong admin password (16+ characters): " RB_BOOTSTRAP_ADMIN_PASSWORD
printf '\n'
printf '%s\n' "$RB_BOOTSTRAP_ADMIN_PASSWORD" | sudo -u royalbeauty env \
  NODE_ENV=production \
  RB_TIME_ZONE=REPLACE_WITH_CONFIRMED_IANA_ZONE \
  RB_DATA_DIR=/srv/royal-beauty/data \
  RB_BOOTSTRAP_ADMIN_USERNAME="$RB_BOOTSTRAP_ADMIN_USERNAME" \
  RB_BOOTSTRAP_ADMIN_NAME="$RB_BOOTSTRAP_ADMIN_NAME" \
  /usr/bin/node /opt/royal-beauty/current/scripts/bootstrap-admin.mjs
unset RB_BOOTSTRAP_ADMIN_USERNAME RB_BOOTSTRAP_ADMIN_NAME RB_BOOTSTRAP_ADMIN_PASSWORD
```

The script requires at least 16 characters, at least three of uppercase/lowercase/digit/symbol, and rejects a password containing the username. Use a unique password from a password manager. The password is hashed with scrypt; it is not written to the database or output. Do not put bootstrap variables in the systemd environment file.

Production startup does not create schema or demo records. It requires the initialized schema and at least one administrator, rejects a database marked as demo-seeded, and rejects the known demo password. The force-seed command is disabled in production. Production staff account creation also requires passwords of 16+ characters, three character types, and no username substring.

## 5. Install and verify systemd

Install `deploy/systemd/royal-beauty.service` as `/etc/systemd/system/royal-beauty.service`. Confirm `/usr/bin/node`, the release path, environment file, and data mount match the host before enabling it:

```sh
sudo systemd-analyze verify /etc/systemd/system/royal-beauty.service
sudo systemctl daemon-reload
sudo systemctl enable --now royal-beauty
sudo systemctl status royal-beauty --no-pager
curl --fail http://127.0.0.1:4000/healthz
```

The service runs as `royalbeauty`, restarts on failure, drains requests and checkpoints SQLite on SIGTERM, writes logs to the system journal, has no Linux capabilities, and is filesystem-restricted except for the mounted data path. Never expose port 4000 through OCI network rules.

`GET /healthz` returns only `{"ok":true}` when the process and SQLite query are healthy, or `503 {"ok":false}` otherwise. It exposes no customer, account, or database-path information.

## 6. Configure Nginx and TLS

**Using Cloudflare Tunnel instead?** Skip this section, keep TCP 80/443 closed and do not install Nginx in front of the app: follow [Cloudflare Tunnel deployment](cloudflare-tunnel.md) instead. Running both Nginx and `cloudflared` would add a second proxy hop and requires a different `RB_TRUST_PROXY_HOPS` value.

Point the domain's DNS A record to the VM's public IP; add `www` only if it will also resolve there. First install `deploy/nginx/royal-beauty-acme.conf` as the site's HTTP-only ACME bootstrap config, create `/var/www/letsencrypt`, and validate/reload Nginx:

```sh
sudo nginx -t
sudo systemctl reload nginx
```

Obtain a certificate using the current [Certbot instructions](https://certbot.eff.org/instructions) for the actual Ubuntu release and Nginx setup. The provided ACME location supports a webroot challenge. Do not copy the TLS site config until the certificate files exist. Then:

1. Copy `deploy/nginx/royal-beauty-rate-limit.conf` to `/etc/nginx/conf.d/royal-beauty-rate-limit.conf` (the `limit_req_zone` directive must be in Nginx's `http` context).
2. Copy `deploy/nginx/royal-beauty.conf` into the enabled site, replace every `example.com` with the exact verified domain, and confirm the certificate paths.
3. Run `sudo nginx -t` and reload Nginx. Confirm HTTPS, certificate renewal, `https://<domain>/healthz`, login, and that external access to port 4000 is blocked.

The template sets security headers, forwards the original client address from Nginx, sets `X-Forwarded-Proto $scheme` and limits login requests by client IP. With `RB_TRUST_PROXY_HOPS=1` in `/etc/royal-beauty/app.env` the app trusts exactly this one proxy: CSRF `Origin` checks compare against the public `https://` origin, session IPs record the real client and online-booking IP throttling sees the real client address. Without the setting the app ignores forwarded headers and direct HTTPS browser checks behind TLS termination fail with `403 csrf_origin`. If a load balancer is later placed in front of Nginx, configure trusted proxy CIDRs and real-IP handling explicitly; do not accept arbitrary forwarded headers.

## 7. Backups and restore

Create a verified, consistent local SQLite backup with:

```sh
sudo -u royalbeauty env NODE_ENV=production RB_TIME_ZONE=REPLACE_WITH_CONFIRMED_IANA_ZONE \
  RB_DATA_DIR=/srv/royal-beauty/data \
  RB_BACKUP_DIR=/srv/royal-beauty/data/backups \
  /usr/bin/node /opt/royal-beauty/current/scripts/backup-db.mjs
```

The script uses SQLite `VACUUM INTO`, verifies integrity and foreign keys, creates a private uniquely named file, refuses to overwrite, and does not delete older backups. Confirm output, file permissions, and free space. The backup directory is on the same volume and is **not** disaster recovery. Before real customer data is entered, the owner must choose retention/RPO/RTO and an encrypted off-instance copy with access controls. No cloud backup destination or credentials are configured by this repository. Do not assume the five OCI volume backups are five database backups or use them as the only recovery plan.

To restore, schedule downtime and stop the service:

```sh
sudo systemctl stop royal-beauty
```

Preserve the current database and any WAL/SHM sidecars under a new private timestamped name on the mounted volume; do not delete them. The restore tool refuses to overwrite an existing database, validates the backup, and restores only into an empty target path:

```sh
sudo -u royalbeauty env NODE_ENV=production RB_TIME_ZONE=REPLACE_WITH_CONFIRMED_IANA_ZONE \
  RB_DATA_DIR=/srv/royal-beauty/data \
  /usr/bin/node /opt/royal-beauty/current/scripts/restore-db.mjs \
  /srv/royal-beauty/data/backups/<verified-backup>.db
sudo systemctl start royal-beauty
curl --fail http://127.0.0.1:4000/healthz
```

Verify administrator login and critical records before resuming operations. Keep the preserved pre-restore files and source backup until the owner confirms recovery. Practice the procedure against a disposable database before production.

## 8. Updates, rollback, and monitoring

Do not update the active checkout in place. Fetch a new immutable release, run `node scripts/check-imports.mjs`, `node scripts/layout-test.mjs`, and `npm run test:production` on a disposable test host/database, inspect the release diff, then atomically point `current` at it and restart systemd. If health or login fails, switch `current` back to the previous release and restart. Keep the previous release and a verified database backup.

Production startup does not automatically apply schema migrations. A fresh database bootstrapped with `scripts/bootstrap-admin.mjs` already contains every migration. To upgrade an existing production database, stop the service, take a verified backup with `scripts/backup-db.mjs`, then run the explicit migration runner with the production environment and inspect its output:

```sh
sudo systemctl stop royal-beauty
sudo -u royalbeauty env NODE_ENV=production RB_TIME_ZONE=REPLACE_WITH_CONFIRMED_IANA_ZONE \
  RB_DATA_DIR=/srv/royal-beauty/data RB_BACKUP_DIR=/srv/royal-beauty/data/backups \
  /usr/bin/node /opt/royal-beauty/current/scripts/migrate-db.mjs
sudo systemctl start royal-beauty
curl --fail http://127.0.0.1:4000/healthz
```

The runner refuses to initialise an empty or non-production database, applies only pending migrations from `schema_migrations` (each in its own transaction, preserving existing rows), and prints the applied migration IDs or `No pending migrations.` Always take the backup first; if the new release or a migration fails, restore the pre-upgrade backup and switch `current` back to the previous release.

Check `systemctl status royal-beauty`, `journalctl -u royal-beauty`, `df -h`, `df -i`, and `findmnt /srv/royal-beauty/data` regularly. Alert the operator before the finite volume fills; this guide does not configure a monitoring service or automatic backup pruning.

## Remaining launch gates

- Owner must create and verify OCI, confirm the selected region/shape/storage are Always Free eligible, set up DNS/domain, SSH access, and a read-only GitHub deploy key.
- A domain, backup retention/RPO/RTO, and encrypted off-instance backup destination are not chosen here.
- This single VM and SQLite deployment is a small single-instance setup, not high availability. OCI Always Free is not an SLA; quota, capacity, verification requirements, idle reclamation, or policy changes can interrupt availability or incur cost if paid resources are selected.
- Session tokens live only in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie (never in `localStorage` or login JSON), so page scripts cannot read them; a same-origin XSS could still act within the victim's session while it is open, so review any future template or dependency changes carefully. This preparation adds no Content Security Policy and is not a penetration test. Complete an independent security review and validate the final ingress (Nginx or Cloudflare Tunnel) and browser behavior before storing real customer or health data.
