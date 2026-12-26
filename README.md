# ROYAL BEAUTY

Beauty Center Management System. The application uses Node.js built-in modules and SQLite; no package installation is required.

## Run locally

Requires Node.js 22.5 or later.

```sh
npm start
```

Open http://localhost:4000. The application creates its local database under `data/` and seeds demo records only when the database is empty. Keep that directory private: it contains operational customer and business data and is excluded from Git.

The optional `npm run seed` command force-resets the local database. Do not run it against a database containing business data.

## Demo access

New demo databases use the `owner` account with password `royal123`. This is a public demo credential; do not use it for a real deployment. Change or disable demo users before exposing the application to a network.

## Checks

```sh
node scripts/check-imports.mjs
node scripts/layout-test.mjs
```

The API smoke and flow tests mutate application data. Run them only against a disposable, isolated database, not a live business database.
