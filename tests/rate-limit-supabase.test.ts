import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

// Låtsas-PostgREST: POST med ignore-duplicates får inte nollställa en räknare som finns
test("gränsen håller för samtidiga anrop mot Supabase", async (t) => {
  let row: { data: { windowStart: number; count: number }; updated_at: string } | null = null;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const send = (value: unknown) => {
        const json = JSON.stringify(value);
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(json);
        }, 3);
      };
      if (req.method === "POST") {
        if (!row || !String(req.headers.prefer).includes("resolution=ignore-duplicates")) row = JSON.parse(body);
        return send([]);
      }
      if (req.method !== "PATCH") return send(row ? [row] : []);
      const expected = new URL(req.url!, "http://x").searchParams.get("updated_at");
      if (!row || expected !== `eq.${row.updated_at}`) return send([]);
      Object.assign(row, JSON.parse(body));
      send([{ id: "x" }]);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  process.env.SUPABASE_URL = `http://localhost:${(server.address() as AddressInfo).port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";

  const { take } = await import("../lib/rate-limit");
  const results = await Promise.all(Array.from({ length: 8 }, () => take("test-moln", 5, 60_000)));
  assert.equal(results.filter(Boolean).length, 5);
  assert.equal(await take("test-moln", 5, 60_000), false);
});
