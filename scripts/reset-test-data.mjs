// Deletes transactional test data (carts, cart items, previews, orders, order events,
// activity logs and all users EXCEPT the hackathon demo account with email "test")
// while leaving the catalog (Restaurant, Dish) untouched. Use before submission/grading
// so `npm run verify:db` reports a clean state and the hackathon login still works.
//
// Usage: npm run db:reset-test-data -- --yes
import "dotenv/config";
import pg from "pg";

if (!process.argv.includes("--yes")) {
  console.error("This deletes transactional data and all users except the hackathon account (test). Re-run with: npm run db:reset-test-data -- --yes");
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
  for (const table of ["ActivityLog", "OrderEvent", "Order", "CartItem", "PreviewConfirmation", "Cart"]) {
    const res = await client.query(`DELETE FROM "${table}"`);
    deleted[table] = res.rowCount;
  }
  const users = await client.query(`DELETE FROM "User" WHERE email IS DISTINCT FROM 'test'`);
  deleted.User = users.rowCount;
  await client.query("COMMIT");
  console.log("Deleted transactional rows:", deleted);
  console.log("Catalog and hackathon user preserved. Run `npm run verify:db` to confirm 17/17.");
} catch (err) {
  await client.query("ROLLBACK");
  throw err;
} finally {
  await client.end();
}
