/**
 * Server-side API base URL for the web app.
 *
 * Reads the server-only API_URL variable at request time; client components receive
 * the resolved value as a prop instead of relying on a NEXT_PUBLIC_* build-time variable.
 */
export function getServerApiUrl(): string {
  const configured = process.env.API_URL?.trim();
  return (configured || "http://localhost:3001").replace(/\/+$/, "");
}
