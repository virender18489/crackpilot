import type { IncomingMessage, ServerResponse } from "http";
import { runLivePipelineSmokeDiagnostics } from "../server/diagnosticsRunner.ts";
import { applySecurityHeaders } from "../server/securityOps.ts";

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  applySecurityHeaders(req, res);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== "GET") {
    res.statusCode = 405;
    res.end(JSON.stringify({ ok: false, error: "Method not allowed." }));
    return;
  }

  const report = await runLivePipelineSmokeDiagnostics();
  res.statusCode = 200;
  res.end(JSON.stringify(report));
}
