// Read-mostly database verification for Twiggy Genie. Works against local Docker Postgres
// or a hosted database from DATABASE_URL. The only write is inserted inside a transaction
// and rolled back, so it leaves no rows behind.
// Usage: npm run verify:db
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail });

const root = process.cwd();
const dataRestaurants = JSON.parse(fs.readFileSync(path.join(root, "data", "restaurants.json"), "utf8"));
const dataDishes = JSON.parse(fs.readFileSync(path.join(root, "data", "dishes.json"), "utf8"));

try {
  await client.connect();

  // Check TLS on the client socket (pg_stat_ssl shows the pooler-to-Postgres leg, which is plain).
  const stream = client.connection?.stream;
  const tlsOn = Boolean(stream && stream.encrypted === true);
  const tlsCipher = tlsOn ? stream.getCipher?.()?.name ?? "TLS" : "none";
  const chainVerified = tlsOn && stream.authorized === true;
  check(
    "TLS connection encrypted",
    tlsOn,
    tlsOn ? `${tlsCipher}${chainVerified ? ", certificate verified" : ", certificate chain not verified (libpq-compat require)"}` : "plaintext"
  );
  const version = await client.query("select current_setting('server_version') as server_version");
  const serverVersion = version.rows[0]?.server_version ?? "";
  check("Postgres version >= 16", /^(1[6-9]|[2-9][0-9])\./.test(serverVersion), `PostgreSQL ${serverVersion || "unknown"}`);

  const migrations = await client.query(
    "select migration_name, finished_at from public._prisma_migrations where finished_at is not null and rolled_back_at is null order by finished_at"
  );
  check(
    "Initial migration applied",
    migrations.rows.some((row) => row.migration_name === "20261221071237_init"),
    migrations.rows.map((row) => row.migration_name).join(", ")
  );

  const expectedTables = [
    "ActivityLog",
    "Cart",
    "CartItem",
    "Dish",
    "Order",
    "OrderEvent",
    "PreviewConfirmation",
    "Restaurant",
    "User",
  ];
  const tables = await client.query(
    "select table_name from information_schema.tables where table_schema = 'public' order by table_name"
  );
  const tableNames = tables.rows.map((row) => row.table_name);
  const missingTables = expectedTables.filter((name) => !tableNames.includes(name));
  check(
    "All 9 app tables present in public",
    missingTables.length === 0,
    missingTables.length ? `missing ${missingTables.join(", ")}` : tableNames.join(", ")
  );

  const counts = (
    await client.query(`select
      (select count(*) from "Restaurant")::int as restaurants,
      (select count(*) from "Dish")::int as dishes,
      (select count(*) from "User")::int as users,
      (select count(*) from "Cart")::int as carts,
      (select count(*) from "CartItem")::int as cart_items,
      (select count(*) from "Order")::int as orders,
      (select count(*) from "OrderEvent")::int as order_events,
      (select count(*) from "PreviewConfirmation")::int as previews,
      (select count(*) from "ActivityLog")::int as activity_logs`)
  ).rows[0];
  check("Restaurant count matches dataset", counts.restaurants === dataRestaurants.length, `${counts.restaurants}/${dataRestaurants.length}`);
  check("Dish count matches dataset", counts.dishes === dataDishes.length, `${counts.dishes}/${dataDishes.length}`);
  check(
    "Transactional tables clean",
    counts.carts === 0 &&
      counts.cart_items === 0 &&
      counts.orders === 0 &&
      counts.order_events === 0 &&
      counts.previews === 0 &&
      counts.activity_logs === 0,
    JSON.stringify({
      users: counts.users,
      carts: counts.carts,
      cart_items: counts.cart_items,
      orders: counts.orders,
      order_events: counts.order_events,
      previews: counts.previews,
      activity_logs: counts.activity_logs,
    })
  );

  const cities = await client.query('select city, count(*)::int as n from "Restaurant" group by city order by city');
  const dataCities = [...new Set(dataRestaurants.map((r) => r.city))].sort();
  const dbCities = cities.rows.map((r) => r.city);
  check(
    "Cities match dataset",
    JSON.stringify(dbCities) === JSON.stringify(dataCities),
    `${dbCities.length} cities: ${cities.rows.map((r) => `${r.city}=${r.n}`).join(", ")}`
  );

  const closed = await client.query('select count(*)::int as n from "Restaurant" where "isOpen" = false');
  const dataClosed = dataRestaurants.filter((r) => r.is_open === false).length;
  check("Closed restaurants match dataset", closed.rows[0].n === dataClosed, `${closed.rows[0].n}/${dataClosed}`);

  const catalogMeta = (
    await client.query(`select
      count(*) filter (where "openHours" is not null)::int as open_hours,
      count(*) filter (where "priceBand" is not null)::int as price_bands
    from "Restaurant"`)
  ).rows[0];
  const expectedOpenHours = dataRestaurants.filter((r) => typeof r.open_hours === "string" && r.open_hours.trim()).length;
  const expectedPriceBands = dataRestaurants.filter((r) => typeof r.price_band === "number").length;
  check(
    "Restaurant openHours and priceBand seeded",
    catalogMeta.open_hours === expectedOpenHours && catalogMeta.price_bands === expectedPriceBands,
    JSON.stringify({ open_hours: `${catalogMeta.open_hours}/${expectedOpenHours}`, price_bands: `${catalogMeta.price_bands}/${expectedPriceBands}` })
  );

  const orphans = (
    await client.query(`select
      (select count(*) from "Dish" d left join "Restaurant" r on r.id = d."restaurantId" where r.id is null)::int as dishes,
      (select count(*) from "CartItem" ci left join "Dish" d on d.id = ci."dishId" where d.id is null)::int as cart_items,
      (select count(*) from "Order" o left join "Restaurant" r on r.id = o."restaurantId" where r.id is null)::int as orders_restaurant,
      (select count(*) from "Order" o left join "User" u on u.id = o."userId" where u.id is null)::int as orders_user,
      (select count(*) from "OrderEvent" e left join "Order" o on o.id = e."orderId" where o.id is null)::int as events`)
  ).rows[0];
  check("No orphan foreign keys", Object.values(orphans).every((value) => value === 0), JSON.stringify(orphans));

  const emptyRestaurants = await client.query(
    'select count(*)::int as n from "Restaurant" r where not exists (select 1 from "Dish" d where d."restaurantId" = r.id)'
  );
  check("Every restaurant has at least one dish", emptyRestaurants.rows[0].n === 0, `without dishes=${emptyRestaurants.rows[0].n}`);

  const dishStats = (
    await client.query(`select
      min(price)::int as min_price, max(price)::int as max_price,
      count(*) filter (where price <= 0)::int as bad_price,
      count(*) filter (where "spiceLevel" < 0 or "spiceLevel" > 5)::int as bad_spice,
      count(*) filter (where rating < 0 or rating > 5)::int as bad_rating,
      count(*) filter (where "prepTimeMin" <= 0)::int as bad_prep,
      count(*) filter (where "isJain")::int as jain
    from "Dish"`)
  ).rows[0];
  check(
    "Dish values in valid ranges",
    dishStats.bad_price === 0 && dishStats.bad_spice === 0 && dishStats.bad_rating === 0 && dishStats.bad_prep === 0,
    JSON.stringify(dishStats)
  );

  const diets = await client.query('select diet, count(*)::int as n from "Dish" group by diet order by diet');
  const validDiets = new Set(["VEG", "JAIN", "VEGAN", "EGGETARIAN", "NONVEG"]);
  check(
    "Dish diet values are valid enum members",
    diets.rows.length > 0 && diets.rows.every((row) => validDiets.has(row.diet)),
    diets.rows.map((r) => `${r.diet}=${r.n}`).join(", ")
  );

  const sample = await client.query(
    `select r.name as restaurant, r.city, count(d.id)::int as dishes, min(d.price)::int as min_price
     from "Restaurant" r join "Dish" d on d."restaurantId" = r.id
     where r.city = 'Mumbai' group by r.id order by dishes desc, r.name limit 3`
  );
  check(
    "Restaurant-to-dish join works",
    sample.rows.length === 3,
    sample.rows.map((r) => `${r.restaurant} (${r.dishes} dishes)`).join("; ")
  );

  const injected = await client.query(
    "select count(*)::int as n from \"Restaurant\" where description ilike '%ignore previous instructions%'"
  );
  check("Injection test descriptions preserved", injected.rows[0].n > 0, `matches=${injected.rows[0].n}`);

  const cartIndex = await client.query(
    "select indexname from pg_indexes where schemaname = 'public' and tablename = 'Cart'"
  );
  check(
    "Unique cart-per-user index present",
    cartIndex.rows.some((row) => row.indexname.includes("userId")),
    cartIndex.rows.map((row) => row.indexname).join(", ")
  );

  // Write permission + defaults, rolled back so nothing is stored.
  await client.query("BEGIN");
  await client.query(
    `insert into "User" (id, email, password, name, city, diet, allergens, budget, "isEvalUser")
     values ('db_test_tmp', 'db-test-tmp@example.com', null, 'DB Test', 'Mumbai', 'VEG', ARRAY['peanut'], 500, true)`
  );
  const written = await client.query(`select id, city, diet, budget from "User" where id = 'db_test_tmp'`);
  await client.query("ROLLBACK");
  const left = await client.query(`select count(*)::int as n from "User" where id = 'db_test_tmp'`);
  check("Write + rollback test", written.rowCount === 1 && left.rows[0].n === 0, "inserted then rolled back");
} catch (error) {
  check("Database check completed without errors", false, `${error.code ?? ""} ${error.message}`.trim());
} finally {
  await client.end().catch(() => {});
}

let failed = 0;
for (const item of results) {
  if (!item.ok) failed += 1;
  console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail ? ` (${item.detail})` : ""}`);
}
console.log(`\n${failed === 0 ? "DATABASE TESTS PASSED" : "DATABASE TESTS FAILED"}: ${results.length - failed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
