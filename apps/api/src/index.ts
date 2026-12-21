import { config } from "./env.js";
import { prisma } from "./db.js";
import { createApp } from "./app.js";
import { resumePendingOrders, shutdownSimulator } from "./simulator.js";

async function main(): Promise<void> {
  // Fail fast if the database is unreachable.
  await prisma.$queryRaw`SELECT 1`;

  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`[api] Twiggy Commerce API listening on http://localhost:${config.port}`);
    console.log(
      `[api] order simulator: ${config.orderSimulationEnabled ? `on (transitions every ${config.orderSimIntervalMs}ms)` : "off"}`
    );
    if (!config.evalTokenSecret) {
      console.log("[api] /api/eval/token is open (rate-limited). Set EVAL_TOKEN_SECRET to require x-eval-secret.");
    }
  });

  const resumed = await resumePendingOrders();
  if (resumed > 0) console.log(`[api] resumed simulation for ${resumed} in-flight order(s)`);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[api] ${signal} received, shutting down...`);
    shutdownSimulator();
    server.close(() => {
      void prisma.$disconnect().finally(() => process.exit(0));
    });
    // Force exit if connections refuse to close.
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[api] failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});
