import type { Prisma } from "@prisma/client";

/**
 * Serialize cart/order mutations for one user by locking the user row inside an
 * interactive transaction. Call this before reading cart/confirmation state.
 */
export async function lockUserForUpdate(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
}
