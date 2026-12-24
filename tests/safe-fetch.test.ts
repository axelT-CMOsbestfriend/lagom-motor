import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { assertPublicUrl, isPublicIp, publicLookup, safeFetch } from "../lib/safe-fetch";
import { crawlSite, normalizeUrl } from "../lib/crawler";

test("interna ip-adresser känns igen, även inbäddade i IPv6", () => {
  for (const ip of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1",
    "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1",
    "::ffff:7f00:1", "64:ff9b::7f00:1", "2002:7f00:1::", "inte-en-ip",
  ]) {
    assert.equal(isPublicIp(ip), false, ip);
  }
  for (const ip of ["93.184.215.14", "172.32.0.1", "8.8.8.8", "2606:4700:4700::1111"]) assert.equal(isPublicIp(ip), true, ip);
});

test("adresser som inte är publika avvisas direkt", () => {
  for (const url of [
    "http://localhost/", "http://127.0.0.1/", "http://2130706433/", "http://0x7f.1/", "http://[::1]/",
    "http://169.254.169.254/latest/meta-data/", "http://db.internal/", "http://intranet/", "http://localhost./",
    "http://user:pass@exempel.se/", "http://exempel.se:6379/", "file:///etc/passwd",
  ]) {
    assert.throws(() => assertPublicUrl(new URL(url)), /Ogiltig adress/, url);
  }
  assert.equal(normalizeUrl("exempel.se"), "https://exempel.se/");
  assert.throws(() => normalizeUrl("localhost"), /Ogiltig adress/);
});

test("omdirigering till en intern adress följs inte", async () => {
  const seen: string[] = [];
  const fetcher = async (url: string) => {
    seen.push(url);
    return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/" } });
  };
  await assert.rejects(safeFetch("https://exempel.se/", {}, fetcher), /Ogiltig adress/);
  assert.deepEqual(seen, ["https://exempel.se/"]);
});

test("omdirigeringar i en slinga stoppas", async () => {
  const fetcher = async () => new Response(null, { status: 302, headers: { location: "/igen" } });
  await assert.rejects(safeFetch("https://exempel.se/", {}, fetcher), /För många omdirigeringar/);
});

test("ett namn som pekar på en intern adress avvisas vid anslutningen", async () => {
  const lookup = publicLookup((_host, _options, cb) =>
    cb(null, [{ address: "93.184.215.14", family: 4 }, { address: "127.0.0.1", family: 4 }])
  );
  const err = await new Promise((resolve) => lookup("ombunden.se", {}, (e) => resolve(e)));
  assert.match(String(err), /inte publik/);
});

test("crawlern når inte en lokal server, men gör det när utveckling tillåter det", async () => {
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits++;
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><title>Hemligt</title><body>internt</body></html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  try {
    await assert.rejects(crawlSite(url), /Ogiltig adress/);
    assert.equal(hits, 0);
    process.env.ALLOW_PRIVATE_URLS = "1";
    assert.equal((await crawlSite(url)).pages[0].title, "Hemligt");
  } finally {
    delete process.env.ALLOW_PRIVATE_URLS;
    server.closeAllConnections();
    server.close();
  }
});
