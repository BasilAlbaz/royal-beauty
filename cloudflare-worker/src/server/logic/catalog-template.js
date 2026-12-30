// Idempotent application of the default service catalog (categories + services + packages).
// The database driver is injected so the same logic runs on Node (server/db.js) and the
// Cloudflare Worker Durable Object (db-core.js). No employees, products or transactions are
// created here; specialist/consumable links stay empty for the owner to configure.
import { CATALOG_CATEGORIES, CATALOG_SERVICES, CATALOG_PACKAGES } from '../catalog-data.js';

export function applyCatalogTemplate(db, nowIso) {
  const { run, get } = db;
  const now = nowIso || new Date().toISOString();

  const categoryIdByName = {};
  let categoriesAdded = 0;
  CATALOG_CATEGORIES.forEach((name, index) => {
    let row = get('SELECT id FROM service_categories WHERE name = ?', name);
    if (!row) {
      const inserted = run('INSERT INTO service_categories(name, sort) VALUES(?,?)', name, index);
      row = { id: inserted.id };
      categoriesAdded++;
    }
    categoryIdByName[name] = row.id;
  });

  const serviceIdByKey = {};
  let servicesAdded = 0;
  let servicesExisting = 0;
  for (const [key, categoryName, name, description, durationMin, bufferMin, price] of CATALOG_SERVICES) {
    const categoryId = categoryIdByName[categoryName];
    let row = get('SELECT id FROM services WHERE name = ? AND category_id = ?', name, categoryId);
    if (!row) {
      const inserted = run(
        `INSERT INTO services(category_id, name, description, duration_min, buffer_min, price, is_active, created_at)
         VALUES(?,?,?,?,?,?,1,?)`,
        categoryId, name, description, durationMin, bufferMin, price, now
      );
      row = { id: inserted.id };
      servicesAdded++;
    } else {
      servicesExisting++;
    }
    serviceIdByKey[key] = row.id;
  }

  let packagesAdded = 0;
  let packagesExisting = 0;
  for (const [name, description, price, validityDays, items] of CATALOG_PACKAGES) {
    let pkg = get('SELECT id FROM packages WHERE name = ?', name);
    if (pkg) { packagesExisting++; continue; }
    const inserted = run(
      'INSERT INTO packages(name, description, price, validity_days, is_active, created_at) VALUES(?,?,?,?,1,?)',
      name, description, price, validityDays, now
    );
    pkg = { id: inserted.id };
    packagesAdded++;
    for (const [serviceKey, sessions] of items) {
      const serviceId = serviceIdByKey[serviceKey];
      if (serviceId) run('INSERT INTO package_items(package_id, service_id, sessions) VALUES(?,?,?)', pkg.id, serviceId, sessions);
    }
  }

  return {
    categories_total: CATALOG_CATEGORIES.length,
    categories_added: categoriesAdded,
    services_total: CATALOG_SERVICES.length,
    services_added: servicesAdded,
    services_existing: servicesExisting,
    packages_total: CATALOG_PACKAGES.length,
    packages_added: packagesAdded,
    packages_existing: packagesExisting
  };
}
