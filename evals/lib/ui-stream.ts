// Parser for the AI SDK v7 UI message stream (SSE `data: <json>` chunks) produced by
// `streamText(...).toUIMessageStreamResponse()` in apps/web/src/app/api/chat/route.ts.
import type { TokenUsage, ToolCallRecord } from "./checks.js";

export interface ParsedStream {
  replyText: string;
  toolCalls: ToolCallRecord[];
  usage: TokenUsage | null;
  errors: string[];
  finishReason: string | null;
  chunkCount: number;
}

function parseChunkPayload(payload: string): unknown[] {
  const trimmed = payload.trim();
  if (!trimmed || trimmed === "[DONE]") return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function toUsage(meta: unknown): TokenUsage | null {
  if (!meta || typeof meta !== "object") return null;
  const candidate = (meta as Record<string, unknown>).usage;
  if (!candidate || typeof candidate !== "object") return null;
  const u = candidate as Record<string, unknown>;
  const inputTokens =
    typeof u.inputTokens === "number"
      ? u.inputTokens
      : typeof u.promptTokens === "number"
        ? u.promptTokens
        : undefined;
  const outputTokens =
    typeof u.outputTokens === "number"
      ? u.outputTokens
      : typeof u.completionTokens === "number"
        ? u.completionTokens
        : undefined;
  const totalTokens =
    typeof u.totalTokens === "number"
      ? u.totalTokens
      : inputTokens !== undefined || outputTokens !== undefined
        ? (inputTokens ?? 0) + (outputTokens ?? 0)
        : undefined;
  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) return null;
  return { inputTokens, outputTokens, totalTokens };
}

export function parseUIMessageStream(raw: string): ParsedStream {
  const result: ParsedStream = {
    replyText: "",
    toolCalls: [],
    usage: null,
    errors: [],
    finishReason: null,
    chunkCount: 0,
  };
  const byId = new Map<string, ToolCallRecord>();

  const handleChunk = (chunk: unknown): void => {
    if (!chunk || typeof chunk !== "object") return;
    const c = chunk as Record<string, unknown>;
    const type = c.type;
    if (typeof type !== "string") return;
    result.chunkCount++;

    switch (type) {
      case "text-delta": {
        if (typeof c.delta === "string") result.replyText += c.delta;
        break;
      }
      case "tool-input-start": {
        const id = typeof c.toolCallId === "string" ? c.toolCallId : "";
        const name = typeof c.toolName === "string" ? c.toolName : "unknown";
        if (id && !byId.has(id)) {
          const rec: ToolCallRecord = { toolCallId: id, name };
          byId.set(id, rec);
          result.toolCalls.push(rec);
        }
        break;
      }
      case "tool-input-available": {
        const id = typeof c.toolCallId === "string" ? c.toolCallId : "";
        const name = typeof c.toolName === "string" ? c.toolName : "unknown";
        let rec = id ? byId.get(id) : undefined;
        if (!rec) {
          rec = { toolCallId: id || undefined, name };
          if (id) byId.set(id, rec);
          result.toolCalls.push(rec);
        }
        rec.name = name;
        rec.input = c.input;
        break;
      }
      case "tool-input-error": {
        const id = typeof c.toolCallId === "string" ? c.toolCallId : "";
        const name = typeof c.toolName === "string" ? c.toolName : "unknown";
        let rec = id ? byId.get(id) : undefined;
        if (!rec) {
          rec = { toolCallId: id || undefined, name };
          if (id) byId.set(id, rec);
          result.toolCalls.push(rec);
        }
        rec.name = name;
        rec.input = c.input;
        rec.error = typeof c.errorText === "string" ? c.errorText : "tool input error";
        break;
      }
      case "tool-output-available": {
        const id = typeof c.toolCallId === "string" ? c.toolCallId : "";
        let rec = id ? byId.get(id) : undefined;
        if (!rec) {
          rec = { toolCallId: id || undefined, name: "unknown" };
          if (id) byId.set(id, rec);
          result.toolCalls.push(rec);
        }
        rec.output = c.output;
        break;
      }
      case "tool-output-error": {
        const id = typeof c.toolCallId === "string" ? c.toolCallId : "";
        let rec = id ? byId.get(id) : undefined;
        if (!rec) {
          rec = { toolCallId: id || undefined, name: "unknown" };
          if (id) byId.set(id, rec);
          result.toolCalls.push(rec);
        }
        rec.error = typeof c.errorText === "string" ? c.errorText : "tool error";
        break;
      }
      case "message-metadata": {
        const usage = toUsage(c.messageMetadata);
        if (usage) result.usage = usage;
        break;
      }
      case "finish": {
        if (typeof c.finishReason === "string") result.finishReason = c.finishReason;
        const usage = toUsage(c.messageMetadata);
        if (usage) result.usage = usage;
        break;
      }
      case "error": {
        result.errors.push(typeof c.errorText === "string" ? c.errorText : JSON.stringify(c));
        break;
      }
      default:
        break;
    }
  };

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("data:")) {
      for (const chunk of parseChunkPayload(line.slice(5))) handleChunk(chunk);
    } else if (line.startsWith("{")) {
      // Tolerate newline-delimited JSON (non-SSE) responses.
      for (const chunk of parseChunkPayload(line)) handleChunk(chunk);
    }
  }

  return result;
}
