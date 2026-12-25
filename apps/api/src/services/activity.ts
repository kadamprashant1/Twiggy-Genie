// Per-user activity log service.
//
// Every log row is scoped to one userId and written server-side (never accepted from a
// client body). The request source (REST vs MCP) is propagated through AsyncLocalStorage so
// the shared cart/order services can tag entries without threading a source argument through
// every signature; background simulator timers explicitly log with source "SYSTEM".
import { AsyncLocalStorage } from "node:async_hooks";
import type { ActivityAction, ActivitySource, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { HttpError } from "../lib/http-error.js";

const sourceStorage = new AsyncLocalStorage<ActivitySource>();

export function runWithActivitySource<T>(source: ActivitySource, fn: () => T): T {
  return sourceStorage.run(source, fn);
}

export function getCurrentActivitySource(): ActivitySource {
  return sourceStorage.getStore() ?? "SYSTEM";
}

export interface ActivityLogView {
  id: string;
  action: ActivityAction;
  source: ActivitySource;
  title: string;
  detail: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface LogActivityInput {
  action: ActivityAction;
  title: string;
  detail?: string;
  metadata?: Record<string, unknown>;
  /** Explicit source override (e.g. "SYSTEM" for simulator timers). */
  source?: ActivitySource;
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function toView(row: {
  id: string;
  action: ActivityAction;
  source: ActivitySource;
  title: string;
  detail: string | null;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
}): ActivityLogView {
  const metadata =
    row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : null;
  return {
    id: row.id,
    action: row.action,
    source: row.source,
    title: row.title,
    detail: row.detail,
    metadata,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Append one per-user activity entry. Logging must never break the business action, so
 * failures are caught and reported to stderr without failing the request. Never include
 * tokens or password material in title/detail/metadata.
 */
export async function logActivity(userId: string, input: LogActivityInput): Promise<void> {
  try {
    await prisma.activityLog.create({
      data: {
        userId,
        action: input.action,
        source: input.source ?? getCurrentActivitySource(),
        title: clip(input.title, 160),
        detail: input.detail ? clip(input.detail, 500) : null,
        ...(input.metadata !== undefined
          ? { metadata: input.metadata as Prisma.InputJsonValue }
          : {}),
      },
    });
  } catch (err) {
    console.error("[activity] failed to write log entry:", err instanceof Error ? err.message : String(err));
  }
}

export interface ListActivityInput {
  limit?: number;
  before?: string;
}

export interface ListActivityResult {
  logs: ActivityLogView[];
  nextCursor: string | null;
}

/** Newest-first per-user activity, cursor-paginated. Never returns another user's rows. */
export async function listActivity(userId: string, input: ListActivityInput = {}): Promise<ListActivityResult> {
  const limit = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 20)));

  if (input.before) {
    const cursor = await prisma.activityLog.findFirst({
      where: { id: input.before, userId },
      select: { id: true },
    });
    if (!cursor) {
      throw new HttpError(400, "invalid_cursor", "The before cursor is not a valid activity entry for this user.");
    }
  }

  const rows = await prisma.activityLog.findMany({
    where: { userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(input.before ? { cursor: { id: input.before }, skip: 1 } : {}),
  });

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    logs: page.map(toView),
    nextCursor: hasMore && page.length > 0 ? page[page.length - 1]!.id : null,
  };
}
