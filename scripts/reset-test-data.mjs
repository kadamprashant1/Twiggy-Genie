// Deletes all transactional test data (users, carts, cart items, previews, orders, order events)
// while leaving the catalog (Restaurant, Dish) untouched. Use before submission/grading so
// `npm run verify:db` reports a clean seeded state.
//
// Usage: npm run db:reset-test-data -- --yes
import "dotenv/config";
import pg from "pg";

if (!process.argv.includes("--yes")) {
  console.error("This deletes ALL users, carts, previews, orders and order events. Re-run with: npm run db:reset-test-data -- --yes");
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Create .env from .env.example first.");
  process.exit(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN");
  const deleted = {};
  for (const table of ["OrderEvent", "Order", "CartItem", "PreviewConfirmation", "Cart", "User"]) {
    const res = await client.query(`DELETE FROM "${table}"`);
    deleted[table] = res.rowCount;
  }
  await client.query("COMMIT");
  console.log("Deleted transactional rows:", deleted);
  console.log("Catalog preserved. Run `npm run verify:db` to confirm 17/17.");
} catch (err) {
  await client.query("ROLLBACK");
  throw err;
} finally {
  await client.end();
}
