import { createMCPClient } from "@ai-sdk/mcp";

export async function getMcpTools(userToken: string) {
  return createMCPClient({
    transport: {
      type: "http",
      url: `${process.env.API_URL ?? "http://localhost:3001"}/mcp`,
      headers: {
        Authorization: `Bearer ${userToken}`,
      },
    },
  });
}
