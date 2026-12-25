// In-process order status simulator for local demos.
// Advances PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED on a timer.
//
// LIMITATION: timers live in this Node process. They pause if the process sleeps or
// restarts and do not coordinate across multiple instances. Fine for a single-instance
// local demo; use a durable job queue / scheduled worker in a scaled deployment.
// On startup, resumePendingOrders() re-attaches timers to in-flight orders.
import type { OrderStatus } from "@prisma/client";
import { prisma } from "./db.js";
import { config } from "./env.js";
import { logActivity } from "./services/activity.js";

export const ORDER_STAGES: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const TERMINAL_OR_CANCELLED: OrderStatus[] = ["DELIVERED", "CANCELLED"];

const timers = new Map<string, NodeJS.Timeout>();

const STATUS_LOG_LABELS: Record<OrderStatus, string> = {
  PLACED: "Order placed",
  ACCEPTED: "Order accepted",
  PREPARING: "Order preparing",
  OUT_FOR_DELIVERY: "Order out for delivery",
  DELIVERED: "Order delivered",
  CANCELLED: "Order cancelled",
};

async function advanceOrder(orderId: string): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { status: true, userId: true, total: true },
  });
  if (!order) return;
  if (TERMINAL_OR_CANCELLED.includes(order.status)) return;

  const currentIndex = ORDER_STAGES.indexOf(order.status);
  const nextStatus = ORDER_STAGES[currentIndex + 1];
  if (!nextStatus) return;

  // Conditional transition: only advance if the order is still in the status we observed.
  // This makes CANCELLED (or any concurrent transition) win atomically instead of being overwritten.
  const advanced = await prisma.$transaction(async (tx) => {
    const res = await tx.order.updateMany({
      where: { id: orderId, status: order.status },
      data: { status: nextStatus },
    });
    if (res.count !== 1) return false;
    await tx.orderEvent.create({ data: { orderId, status: nextStatus } });
    return true;
  });

  if (!advanced) {
    // Status changed underneath us (e.g. cancelled). Re-check and reschedule only if still active.
    const fresh = await prisma.order.findUnique({ where: { id: orderId }, select: { status: true } });
    if (fresh && !TERMINAL_OR_CANCELLED.includes(fresh.status)) scheduleSimulation(orderId);
    return;
  }

  // Simulator ticks are background system events, not actions from a user's request.
  await logActivity(order.userId, {
    action: "ORDER_STATUS_CHANGED",
    source: "SYSTEM",
    title: STATUS_LOG_LABELS[nextStatus],
    detail: `Order ${orderId.slice(-6)} · ₹${order.total}`,
    metadata: {
      orderId,
      previousStatus: order.status,
      status: nextStatus,
      total: order.total,
    },
  });

  if (nextStatus !== "DELIVERED") scheduleSimulation(orderId);
}

/** Schedule the next status transition for an order (no-op if already scheduled/disabled). */
export function scheduleSimulation(orderId: string): void {
  if (!config.orderSimulationEnabled) return;
  if (timers.has(orderId)) return;

  const timeout = setTimeout(() => {
    timers.delete(orderId);
    advanceOrder(orderId).catch((err) => {
      console.error(`[simulator] failed to advance order ${orderId}:`, err instanceof Error ? err.message : err);
    });
  }, config.orderSimIntervalMs);
  // Do not keep the process alive purely because of a demo timer.
  timeout.unref?.();
  timers.set(orderId, timeout);
}

/** Re-attach timers for orders that were in flight when the server last stopped. */
export async function resumePendingOrders(): Promise<number> {
  if (!config.orderSimulationEnabled) return 0;
  const pending = await prisma.order.findMany({
    where: { status: { in: ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"] } },
    select: { id: true },
  });
  for (const order of pending) scheduleSimulation(order.id);
  return pending.length;
}

export function shutdownSimulator(): void {
  for (const timeout of timers.values()) clearTimeout(timeout);
  timers.clear();
}

export function activeSimulationCount(): number {
  return timers.size;
}
