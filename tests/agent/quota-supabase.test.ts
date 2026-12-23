import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

// En liten låtsas-PostgREST med en enda rad, så att kvoten även testas mot
// Supabase-vägen: en skrivning går bara igenom om versionen är oförändrad.
test("kvoten håller för samtidiga beställningar mot Supabase", async (t) => {
  const row = {
    data: { id: "a".repeat(64), name: "Molnbolaget", quota: 5, used: 0, createdAt: "", revokedAt: null },
    updated_at: "2026-01-01T00:00:00.123456+00:00",
  };
  let conflicts = 0;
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
      if (req.method !== "PATCH") return send([row]);
      const expected = new URL(req.url!, "http://x").searchParams.get("updated_at");
      if (expected !== `eq.${row.updated_at}`) {
        conflicts++;
        return send([]);
      }
      Object.assign(row, JSON.parse(body));
      send([{ id: row.data.id }]);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  process.env.SUPABASE_URL = `http://localhost:${(server.address() as AddressInfo).port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";

  const { consumeQuota } = await import("../../lib/agent/keys");
  const key = { ...row.data };
  const results = await Promise.all(Array.from({ length: 8 }, () => consumeQuota(key)));
  assert.equal(results.filter(Boolean).length, 5);
  assert.equal(row.data.used, 5);
  assert.ok(conflicts > 0, "testet ska ha provocerat fram krockar");
});
