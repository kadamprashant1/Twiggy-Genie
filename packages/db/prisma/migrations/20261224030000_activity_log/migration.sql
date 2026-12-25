-- Per-user activity log: cart/order audit trail, guardrail blocks and order status changes.
CREATE TYPE "ActivityAction" AS ENUM (
  'ACCOUNT_CREATED',
  'LOGIN',
  'CART_ITEM_ADDED',
  'CART_ITEM_UPDATED',
  'CART_ITEM_REMOVED',
  'CART_CLEARED',
  'ORDER_PLACED',
  'ORDER_STATUS_CHANGED',
  'ORDER_CANCELLED',
  'GUARDRAIL_BLOCKED'
);

CREATE TYPE "ActivitySource" AS ENUM ('REST', 'MCP', 'SYSTEM');

CREATE TABLE "ActivityLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "action" "ActivityAction" NOT NULL,
    "source" "ActivitySource" NOT NULL DEFAULT 'REST',
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivityLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ActivityLog_userId_createdAt_idx" ON "ActivityLog"("userId", "createdAt");
CREATE INDEX "ActivityLog_action_idx" ON "ActivityLog"("action");

ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
