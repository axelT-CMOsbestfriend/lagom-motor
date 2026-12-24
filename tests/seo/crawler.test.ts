import { test } from "node:test";
import assert from "node:assert/strict";
import { crawlSite, urlsFromSitemap } from "../../lib/crawler";

function fakeFetch(routes: Record<string, { body?: string; type?: string; redirect?: string }>) {
  return async (url: string) => {
    const r = routes[url];
    if (!r) return new Response("saknas", { status: 404, headers: { "content-type": "text/html" } });
    if (r.redirect) return new Response(null, { status: 301, headers: { location: r.redirect } });
    return new Response(r.body, { status: 200, headers: { "content-type": r.type ?? "text/html" } });
  };
}

test("sitemap-index från robots.txt läses (WordPress/Yoast)", async () => {
  const fetcher = fakeFetch({
    "https://exempel.se/robots.txt": { body: "User-agent: *\nSitemap: https://exempel.se/sitemap_index.xml", type: "text/plain" },
    "https://exempel.se/sitemap_index.xml": { body: "<sitemapindex><sitemap><loc>https://exempel.se/page-sitemap.xml</loc></sitemap></sitemapindex>", type: "application/xml" },
    "https://exempel.se/page-sitemap.xml": { body: "<urlset><url><loc>https://exempel.se/tjanster</loc></url></urlset>", type: "application/xml" },
  });
  assert.deepEqual(await urlsFromSitemap(new URL("https://exempel.se/"), fetcher), ["https://exempel.se/tjanster"]);
});

test("crawlen utgår från adressen efter omdirigering", async () => {
  const fetcher = fakeFetch({
    "https://gammal.se/": { redirect: "https://www.ny.se/" },
    "https://www.ny.se/": { body: "<html><body><a href='/om'>Om</a></body></html>" },
    "https://www.ny.se/om": { body: "<html><title>Om</title><body>om oss</body></html>" },
  });
  const crawl = await crawlSite("gammal.se", fetcher);
  assert.equal(crawl.baseUrl, "https://www.ny.se/");
  assert.ok(crawl.pages.some((p) => p.url === "https://www.ny.se/om"));
});
