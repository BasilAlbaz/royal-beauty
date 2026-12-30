# ROYAL BEAUTY

Beauty Center Management System. The application uses Node.js built-in modules and SQLite; no package installation is required.

## Run locally

Requires Node.js 22.5 or later.

### Windows setup

If `node` or `npm` is not recognized, double-click **`install-node-windows.bat`** in the project folder. It installs the official Node.js LTS package (`OpenJS.NodeJS.LTS`) through Windows Package Manager (`winget`); Windows may show its normal UAC confirmation. This installs Node.js on the computer, not inside this project. If `winget` is unavailable or the install fails, the script opens the official download page at https://nodejs.org/en/download; choose the LTS installer there.

When installation finishes, close and reopen PowerShell so Windows can refresh `PATH`, then verify:

```powershell
node --version
npm --version
```

Open PowerShell in the project folder and start the application:

```powershell
npm start
```

The project uses Node.js built-in modules and SQLite and does not require installing npm dependencies. The installer does not start the application automatically.

```sh
npm start
```

Open http://localhost:4000. The application creates its local database under `data/` and does **not** create demo records automatically. On a clean database with no accounts, create the owner account once:

```powershell
$env:RB_ADMIN_USERNAME='owner'
$env:RB_ADMIN_NAME='مالكة المركز'
$env:RB_ADMIN_PASSWORD='<16+ characters with at least three character types>'
npm run setup
Remove-Item Env:RB_ADMIN_PASSWORD
```

Then sign in with that account. The login screen shows only the username and password form — no demo accounts or demo password. `npm run setup` refuses to run on a database that already has data. Keep the `data/` directory private: it contains operational customer and business data and is excluded from Git.

## Real operation vs. demo data

- **Clean database (default):** after `npm run setup` only the owner account exists. Customers, invoices, payments, appointments, employees, services, products, suppliers, resources and packages start empty and are added from the application; starting the server never seeds demo records.
- **Optional default service catalog:** the original menu (6 categories, 26 services and 5 packages) is setup data, not demo business records. Restore it idempotently from **الخدمات والقائمة → «الكتالوج الافتراضي»** (`POST /api/services/restore-catalog`, implemented in `server/catalog-data.js` + `server/logic/catalog-template.js`); existing names are skipped and no customers/invoices/employees are created. Restored services start without specialist links — assign the real team from each service's edit modal. Categories can also be created inline with the **+** button inside the service modal (`POST /api/service-categories`).
- **Optional local demo:** `npm run seed` force-resets the local database and loads demo records; never run it against a database containing business data. Demo databases use the `owner` account with password `royal123` and the same password for `manager`, `reception`, `accountant`, `inventory` and the specialists `mona`, `nour`, `rana`, `salma`, `yasmin`, `dina`. These accounts exist only in a demo database: production startup refuses demo-seeded databases and that password, and the login page never lists demo accounts.

## HR & Payroll (Royal HR)

The HR module lives at `#/hr` (sidebar: الحضور والرواتب) and is available in Arabic RTL on desktop, tablet and mobile.

- **Attendance** — daily board by employee (shift, check-in/out, lateness in minutes, status, notes), late detection from the employee's shift plus a configurable grace period, manual recording/correction by HR management, monthly summary with estimated absence deduction, and CSV export. Specialists clock in/out themselves with server time (`#/hr` → «حضوري وراتبي»).
- **Leaves** — requests (annual, sick, unpaid, other) counted only on the employee's scheduled working days; overlap and past-date rules for self-service; approve/reject with a review note; cancel rules (employees cannot cancel an approved leave that already started). Unpaid leave days are deducted in payroll.
- **Targets & bonuses** — a monthly service-revenue target and bonus rate per employee; revenue is derived from completed appointment service lines minus approved refund items in the month (net of refunds), while commissions follow the commission ledger (which already reverses on approved refunds). Hitting 100% of the target automatically adds `target × rate%` to the month's payroll as a bonus.
- **Adjustments** — bonuses, deductions and advances per month with a mandatory reason. Pending items are pulled into the month's draft run; they lock once the run is approved and are marked applied when it is paid.
- **Payroll runs** — one run per month with a strict lifecycle: **draft** (recalculated automatically from attendance, targets, commissions and adjustments) → **approved** (locks the month) → **paid** (records a «رواتب وأجور» expense in the cash register; cash payment requires an open register, other methods are recorded without touching the drawer). Drafts can be refreshed or deleted; approved runs can be reverted to draft before payment. Each employee has a printable payslip, and the whole run can be printed or exported to CSV.
- **Permissions** — owner and manager: full access including approval and payment. Accountant: view attendance/leaves/targets, manage adjustments and prepare/refresh/delete draft runs (no approval, payment or attendance edits). Specialist: self-service only (own clock, target, payslips, leave requests). Receptionist and inventory: no access.
- **Settings** — late grace minutes (0–120, default 10) and monthly work days used for absence deduction (20–31, default 30) are editable in Settings → الحضور والرواتب. Schema is managed by the versioned migration `002_hr_payroll`.
- **Demo data (demo seed only)** — attendance for the previous and current month, three leave requests, monthly targets, four pending adjustments for the current month, and one previous-month payroll run that is already paid (expense dated at the end of that month). The current month has no run yet, so you can create one, review it, approve it and pay it.

## Suppliers & Procurement (Royal Procurement)

The procurement workspace is available at `#/procurement` (sidebar: الموردون والمشتريات), RTL-first and responsive.

- **Suppliers** — directory, categories, contacts, payment terms, opening balances, active/inactive controls, statement ledger, and CSV export.
- **Purchase orders** — draft/edit, send, cancel with reason, partial or full receiving, supplier invoice creation, stock/cost/expiry updates, and printable PO.
- **Purchase invoices** — direct invoices or receipt-linked invoices, discounts/tax, due dates, supplier invoice references, returns with stock reversal, safe voiding, and printable invoices.
- **Payments & reports** — invoice-linked or on-account settlement. A supplier payment settles a liability (accounts payable), so it is **never** recorded as an operating expense: it reduces the supplier balance, and cash payments reduce the register's expected cash as a separate `supplier_cash_out` figure (the register shows operating cash-out and supplier settlements separately). Cash payments require an open register; transfer/card/wallet do not affect drawer cash. Inventory cost becomes COGS only when stock is sold or consumed. Includes overdue/open payables, aging, six-month trend, supplier/product breakdowns, statement, and CSV.
- **Permissions** — owner/manager: full access; accountant: view/manage procurement and supplier payments; inventory: suppliers, orders, receipts, invoices and returns without payment authority; reception/specialists: no access.
- **API** — `/api/suppliers`, `/api/procurement/overview`, `/api/procurement/orders`, `/api/procurement/invoices`, `/api/procurement/payments`, and `/api/procurement/report`. Schema is versioned by migration `003_suppliers_procurement`.

## Rooms, Equipment & Resources (Royal Resources)

The resources workspace lives at `#/resources` (sidebar: الغرف والموارد), RTL-first and responsive, and is the real capacity layer behind every booking.

- **Overview** — resource groups (rooms, devices, chairs, stations, other) with live status per resource (available / busy now / under maintenance / inactive), current booking or downtime details, today's bookings, monthly utilization bar and quick actions to add groups, resources or maintenance.
- **Service requirements** — each service can require one or more resource groups and an integer quantity (1–10) per group, e.g. a manicure needs a room + a nail station. Saving re-allocates concrete resources for every active booking of that service; if any booking cannot be covered the whole change is rolled back with `409`.
- **Allocation is capacity-based and enforced server-side** — slots (`GET /api/appointments/slots`) and booking creation / reschedule (`POST /api/appointments`, `/reschedule`) check that enough free active resources exist in every required group for the full `start_at → block_end` window (including buffer). Unavailable resources disappear from slots and direct booking attempts are rejected with `slot_conflict`. Busy statuses are `pending, confirmed, arrived, in_progress`; completed history keeps its recorded resource assignments.
- **Maintenance & downtime** — scheduled stoppage windows per resource (reason mandatory, cancel with reason). Active downtime blocks availability; overlapping downtime is rejected, and registering downtime over an existing active booking is refused until the booking is rescheduled.
- **Occupancy & utilization** — resource schedule for a date range (max 62 days) with bookings and downtime, plus a utilization report: available = opening hours on working days minus active downtime overlap; booked = resource booking blocks clipped to opening windows; `utilization_pct = booked / available`. Export to CSV.
- **Safety guards** — duplicate group names or resource codes are rejected; a resource with upcoming active bookings cannot be deactivated or moved to another group; a group with active resources or active services cannot be deactivated; a service requirement cannot exceed the group's active resource count.
- **Permissions** — owner/manager: view & manage (`resources.view`, `resources.manage`); receptionist and specialists: view-only (so reception can see real capacity while booking); accountant and inventory: no access.
- **API** — `/api/resources`, `/api/resources/groups`, `/api/resources/maintenance`, `/api/resources/schedule`, `/api/resources/utilization`, `/api/resources/requirements`, `/api/services/:id/resources`. Schema is versioned by migration `006_rooms_resources`.
- **Demo data (demo seed only)** — groups «غرف التجميل» (8 rooms), «محطات الأظافر» (4 stations) and «أجهزة الليزر» (2 devices). Every service requires a room, nail services also require a nail station, and «ليزر فراكشنال» requires a laser device. Seeded completed and active appointments carry concrete resource assignments.

## Online Booking (Royal Online)

- **Public page** — the standalone Arabic RTL booking wizard is at `/book`. It lists active services, preferred specialists, future working dates and real availability from rooms, devices, specialists and maintenance windows. It uses a 4-step flow (services → date/time → customer details → confirmation) and supports booking management with `/book#manage` using the booking code and Egyptian phone number.
- **Real availability** — public slots and public booking creation use the same resource-aware service-chain logic as reception appointments. Holding a pending online booking temporarily reserves its specialist, rooms/devices and full service chain; cancelling or expiring the hold releases it immediately.
- **Reception inbox** — owner, manager and receptionist can open `#/online` to review pending, confirmed and closed requests, confirm or reject with a reason, reschedule, view the appointment drawer, search/filter requests and copy or open the public booking URL.
- **Settings** — owner/manager can enable/disable public booking and configure hold minutes, minimum notice, advance window, customer cancel/reschedule cutoff, maximum services per request and the Arabic booking policy. Deposit percentage is display-only and never implies an online payment; customers pay in the center.
- **Safety** — Egyptian phone validation, consent and honeypot fields, signed short-lived form tokens, IP/phone throttling, pending-hold limits, duplicate-overlap blocking and server-side close-time/cutoff enforcement. `X-Forwarded-For` is ignored unless the server operator explicitly sets `RB_TRUST_PROXY_HOPS` to the number of trusted proxy hops (direct `x-real-ip` is only honored from a trusted proxy); otherwise the socket address is used for rate limiting.
- **API** — public endpoints are `/api/public/booking/*`; reception endpoints are `/api/online/*`. Schema is versioned by migration `007_online_booking`, and hold expiry is checked lazily plus by the server sweeper.

## Security & sessions

- **Cookie-only sessions** — login sets an `HttpOnly`, `SameSite=Strict`, `Path=/` session cookie with a 12-hour lifetime (`Secure` in production) and returns only `{ user }` in JSON — the token is never exposed to page scripts or stored in `localStorage`. A page refresh restores the session by calling `GET /api/auth/me` with the cookie; API calls use `credentials: 'same-origin'`.
- **CSRF protection** — mutating requests authenticated by the cookie are rejected with `403 csrf_origin` when an `Origin` header is present and differs from the server origin. Login and public booking endpoints are unauthenticated and use their own rate limits and signed form tokens. Behind the bundled Nginx TLS proxy or a single Cloudflare Tunnel connector, set `RB_TRUST_PROXY_HOPS=1` so the app derives the public `https://` origin from `X-Forwarded-Proto` and the real client IP from `X-Real-IP`, `CF-Connecting-IP` (set by Cloudflare's edge) or the right-hand side of `X-Forwarded-For`; with no trusted hops those headers are ignored and the socket protocol/address are used. Baseline security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, and HSTS in production) are sent by the app itself, so they apply without Nginx.
- **Throttling, metadata & revocation** — failed logins are throttled in a persistent `login_attempts` table (survives restarts, migration `008_session_hardening`). Each user may hold at most **5 active sessions**; a new login evicts expired sessions and the oldest active one. Each session stores the client IP, user agent and `last_seen_at` (touched at most once per minute; migration `009_session_metadata`). Changing a password or deactivating a user revokes all of that user's sessions.
- **Session management UI** — user management (`#/settings` → المستخدمون) lists a user's active sessions with device label, IP, creation time, last activity and expiry, marks the current session, and lets an administrator terminate one session or all sessions of that user. Endpoints: `GET /api/users/:id/sessions`, `DELETE /api/users/:id/sessions/:sessionId`, `POST /api/users/:id/sessions/revoke-all` (all require `users.manage`).

## Financial approvals & period locks

- Expenses above **1,000 EGP** are saved as pending requests and excluded from the P&L and register cash-out until a different owner/manager approves them. The threshold is editable in Settings; `0` means every manual expense requires approval. Auto-posted payroll and supplier-payment expenses remain linked to their approved settlement transaction.
- Refunds are requests first. Until a different accountant/manager/owner approves, there is no cash payment, stock return, commission reversal, customer-balance change or revenue/tax reversal. A cash refund needs an open register when approved; pending refunds block additional collections/refund requests on that invoice.
- The owner alone can lock or reopen a financial month. An open-period guard is enforced server-side on financial posting; the system refuses to close a month with pending expense/refund requests. Reopening requires a reason and every decision is audited.
- **Approvals center** — `#/finance?tab=approvals` has pending and history tabs, wait-time labels calculated against server time, an overdue marker once a request has waited **≥ 48 hours from `created_at`** (the same server-time cutoff is used by the summary and list endpoints and returned as per-item `overdue`), a self-approval block note, and the rejection reason / decider in history. While the approvals tab is open it refreshes silently every 30 seconds without resetting the selected pending/history view or interrupting an open reject dialog, and shows the last sync time plus any refresh error. The home overview shows a permission-filtered alert card with pending expense and refund counts that refreshes every 30 seconds while the tab is visible by repainting only the approvals card (no full dashboard reload, keeping the selected range and scroll position); it shows the last sync time and keeps the last known counts if a refresh fails, links straight to the pending lists, and never dismisses itself on view. Summary endpoint: `GET /api/finance/approvals/summary` (includes `overdue`, `expenses_overdue`, `refunds_overdue`, `overdue_hours: 48`, `overdue_cutoff`, `server_now`).
- Migration `005_financial_controls` adds approval state and period-lock history. Booking-linked invoices retain the service price quoted on the booking; line-level tax and inventory cost snapshots preserve historical reconciliation.
- Private `capital` / owner drawings and supplier settlements are kept out of operating expenses so profit (P&L) and cash flow stay distinct: P&L = net sales − COGS − commissions − operating expenses, while cash flow tracks collections, refunds, operating cash-out and supplier settlements separately.

## Responsive overview pages & lists

- `public/pages5.css` loads after the older page styles and owns the overview layouts for the dashboard, finance, procurement, resources and reports pages (KPI grids, cards, toolbars, tables, drawers and responsive breakpoints).
- Dense tables stay complete on desktop (`1440`, `1366` and `1280` px are checked for horizontal overflow). The procurement overview and report tables switch to one column below `1360` px and use compact cells so no column is clipped by its card.
- On phones and narrow tablets (≤ 820 px) wide lists reflow into card rows instead of squeezing or scrolling sideways: report tables and dashboard invoices are annotated explicitly, while procurement and resource list tabs mark their tables `.table-reflow-auto` and `decorateReflowTables()` in `public/js/ui.js` copies the header labels into `data-label` attributes after every render. Each card shows a primary line, labelled fields and a full-width action button.

## Checks

```sh
node scripts/check-imports.mjs
node scripts/layout-test.mjs
npm run test:production
npm run test:isolated
```

`test:production` and `test:isolated` use temporary databases. The isolated runner covers smoke, accounting/booking regression (dues, booking price/service matching, tax/refund math, cost snapshots, quantities and buffers), financial approvals/period locks plus 48-hour overdue consistency and concurrent-approver races (only one approval succeeds, the other gets `409`, with a single audit entry and no double refund), cookie/CSRF/session security (cookie-only login JSON, refresh restore via `/api/auth/me`, trusted-proxy HTTPS Origin handling, session cap, metadata, last-seen updates, single and bulk session termination, logout), security review and session hardening, HR/payroll (178 checks), procurement & COGS separation (271 checks), rooms/resources & capacity allocation (125 checks), and online booking (167 checks). `node scripts/layout-test.mjs` also asserts the overview/table-reflow responsive rules, approvals sync slots, cookie boot restoration and page cleanup hooks. Run standalone mutating API scripts only against disposable test data, never a live business database.

## Production deployment

The repository includes a fail-closed production mode, one-time administrator bootstrap, health endpoint, SQLite backup/restore tools, an explicit production migration runner (`npm run migrate` → `scripts/migrate-db.mjs`), and systemd/Nginx/Cloudflare Tunnel templates.

- **Cloudflare Workers + Durable Object (hosted edition):** an adapted Worker port lives in [`cloudflare-worker/`](cloudflare-worker/README.md) and is currently published at **https://royal-beauty.royalbeauty.workers.dev** (Cloudflare Free plan, no server to maintain). Its SQLite data lives in a Durable Object; it never seeds demo data and creates the first owner from the `RB_OWNER_PASSWORD` Worker secret. The root Node app still cannot run on Workers unchanged (`node:sqlite` is a stub and `node:fs` is not persistent there); the `cloudflare-worker/` port swaps the data layer for Durable Object SQL.
- **Nginx + TLS on an Oracle Cloud Always Free VM (self-hosted Node):** follow [the Oracle Cloud Always Free VM deployment guide](docs/deployment/oracle-cloud-always-free.md).
- **Cloudflare Tunnel in front of the Node host (no inbound ports, Cloudflare Free plan):** follow [the Cloudflare Tunnel deployment guide](docs/deployment/cloudflare-tunnel.md) and use `deploy/cloudflared/config.yml.example`. Cloudflare Containers require a paid plan and have ephemeral disk, so they are not used.

In the self-hosted topologies the app binds to `127.0.0.1`, sets baseline security headers itself, resolves the real client IP and HTTPS origin only when `RB_TRUST_PROXY_HOPS` matches the single fronting proxy, and relies on the same backup and migration procedure. This is deployment preparation, not a guarantee of free capacity, an SLA, or a completed production launch. Do not expose a self-hosted service until a domain, verified backup/retention plan, and production security review are in place.

Neither edition auto-seeds demo users. A clean local database gets its owner from `npm run setup` (`scripts/setup-owner.mjs`); the optional `owner / royal123` demo accounts exist only after explicitly running `npm run seed` against a disposable local database. Production startup rejects demo-seeded databases and the demo password. Production startup also does not apply schema changes by itself: after backing up, stop the service and run the migration runner with the production environment file loaded (`scripts/migrate-db.mjs`), then start the service again. Fresh databases created by the bootstrap script already include all migrations.
