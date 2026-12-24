import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { limited, take } from "../lib/rate-limit";
import { parseChat } from "../lib/input";
import { returnChatQuestion, saveAnalysis, takeChatQuestion } from "../lib/store";
import { isJobToken, jobToken } from "../lib/pipeline";
import { POST as chat } from "../app/api/analyses/[id]/chat/route";
import { POST as createAnalysis } from "../app/api/analyses/route";
import type { AnalysisRecord } from "../lib/types";

const cwd = process.cwd();
const dir = mkdtempSync(path.join(tmpdir(), "mp-limits-"));
before(() => process.chdir(dir)); // filbackenden lägger data/ i arbetskatalogen
after(() => process.chdir(cwd));

const post = (body: string, ip = "198.51.100.7") =>
  new Request("https://motor.test/api", { method: "POST", body, headers: { "x-real-ip": ip } });

test("samtidiga anrop går inte över gränsen, och fönstret börjar om", async () => {
  const now = Date.now();
  const results = await Promise.all(Array.from({ length: 12 }, () => take("test-samtidigt", 5, 1000, now)));
  assert.equal(results.filter(Boolean).length, 5);
  assert.equal(await take("test-samtidigt", 5, 1000, now + 999), false);
  assert.equal(await take("test-samtidigt", 5, 1000, now + 1000), true);
});

test("en besökare spärras utan att andra påverkas, och ip-adressen sparas inte", async () => {
  for (let i = 0; i < 5; i++) assert.equal(await limited(post("{}", "198.51.100.1"), "analysis"), null);
  assert.equal((await limited(post("{}", "198.51.100.1"), "analysis"))?.status, 429);
  assert.equal(await limited(post("{}", "198.51.100.2"), "analysis"), null);
  const files = readdirSync(path.join(dir, "data/rate_limits"));
  const stored = files.map((f) => f + readFileSync(path.join(dir, "data/rate_limits", f), "utf8")).join();
  assert.ok(!stored.includes("198.51.100"));
});

test("chattens frågor räknas på servern", async () => {
  assert.equal(await takeChatQuestion("analys-1", 3), 1);
  assert.equal(await takeChatQuestion("analys-1", 3), 2);
  assert.equal(await takeChatQuestion("analys-1", 3), 3);
  assert.equal(await takeChatQuestion("analys-1", 3), null);
  await returnChatQuestion("analys-1");
  assert.equal(await takeChatQuestion("analys-1", 3), 3);
});

test("en påhittad historik ger inga extra frågor", async () => {
  const id = "11111111-2222-4333-8444-555555555555";
  await saveAnalysis({ id, status: "done" } as AnalysisRecord);
  for (let i = 0; i < 3; i++) await takeChatQuestion(id, 3);
  const res = await chat(post(JSON.stringify({ messages: [{ role: "user", content: "Första frågan, jag lovar" }] })), {
    params: Promise.resolve({ id }),
  });
  assert.equal(res.status, 403);
});

test("chatthistorik med fel form avvisas", () => {
  assert.equal(parseChat("hej"), null);
  assert.equal(parseChat([]), null);
  assert.equal(parseChat([null]), null);
  assert.equal(parseChat([{ role: "system", content: "x" }]), null);
  assert.equal(parseChat([{ role: "user", content: [{ type: "image" }] }]), null);
  assert.equal(parseChat([{ role: "assistant", content: "x" }]), null);
  assert.equal(parseChat(Array(11).fill({ role: "user", content: "x" })), null);
  assert.equal(parseChat([{ role: "user", content: "x".repeat(9_000) }])?.[0].content.length, 2_000);
});

test("analysens API avvisar trasig JSON och interna adresser", async () => {
  assert.equal((await createAnalysis(post("{trasig"))).status, 400);
  const internal = { companyName: "X", goal: "Y", websiteUrl: "http://169.254.169.254/" };
  assert.equal((await createAnalysis(post(JSON.stringify(internal)))).status, 400);
});

test("jobbtoken kräver en hemlighet och rätt värde", () => {
  const saved = { a: process.env.ANTHROPIC_API_KEY, s: process.env.SUPABASE_SERVICE_ROLE_KEY };
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    assert.throws(() => isJobToken("x"));
    process.env.ANTHROPIC_API_KEY = "test";
    assert.equal(isJobToken(jobToken()), true);
    assert.equal(isJobToken(null), false);
    assert.equal(isJobToken("fel"), false);
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    if (saved.a) process.env.ANTHROPIC_API_KEY = saved.a;
    if (saved.s) process.env.SUPABASE_SERVICE_ROLE_KEY = saved.s;
  }
});
