// Streamable HTTP MCP endpoint: POST /mcp (stateless, one McpServer per request, scoped to
// the bearer token's userId). GET/DELETE return 405 because the server is stateless.
import { Router, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { extractBearerToken, verifyToken } from "../lib/auth.js";
import { createMcpServer } from "../mcp/server.js";
import { runWithActivitySource } from "../services/activity.js";

const router = Router();

/** Returns userId or writes a 401 response and returns null. Never logs the token. */
function authenticateMcp(req: Request, res: Response): string | null {
  const token = extractBearerToken(req);
  if (!token) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy-mcp"');
    res.status(401).json({ error: "missing_token", message: "Authorization: Bearer <token> header is required." });
    return null;
  }
  try {
    return verifyToken(token).userId;
  } catch {
    res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy-mcp", error="invalid_token"');
    res.status(401).json({ error: "invalid_token", message: "Token is invalid or expired." });
    return null;
  }
}

function methodNotAllowed(res: Response): void {
  res.setHeader("Allow", "POST");
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed. This is a stateless Streamable HTTP MCP endpoint: use POST /mcp." },
    id: null,
  });
}

router.post("/mcp", async (req, res) => {
  const userId = authenticateMcp(req, res);
  if (!userId) return;

  const server = createMcpServer(userId);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true, // plain JSON responses instead of per-request SSE streams
  });

  const cleanup = () => {
    void transport.close().catch(() => {});
    void server.close().catch(() => {});
  };
  res.on("close", cleanup);

  try {
    await server.connect(transport);
    // req.body was already parsed by express.json() at the app level. Run the whole MCP
    // request inside the MCP activity source so tool-driven cart/order logs say source=MCP.
    await runWithActivitySource("MCP", async () => {
      await transport.handleRequest(req, res, req.body);
    });
  } catch (err) {
    console.error("[mcp] request handling error:", err instanceof Error ? err.message : String(err));
    cleanup();
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
    }
  }
});

router.get("/mcp", (req, res) => {
  if (!authenticateMcp(req, res)) return;
  methodNotAllowed(res);
});

router.delete("/mcp", (req, res) => {
  if (!authenticateMcp(req, res)) return;
  methodNotAllowed(res);
});

export default router;
