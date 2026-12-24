import dns from "node:dns";
import net from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

// Hämtar adresser som någon utanför har angett: kundens sajt, dess sitemap
// och konkurrenternas sajter. Bara publika adresser släpps igenom, annars
// kunde motorn användas för att läsa interna tjänster. Kontrollen görs på varje
// omdirigering och på den ip-adress som anslutningen faktiskt går till.

const MAX_REDIRECTS = 5;

// Lokal utveckling och e2e-testet kör sajter på localhost. Gäller aldrig i produktion.
function privateAllowed(): boolean {
  return process.env.ALLOW_PRIVATE_URLS === "1" && process.env.NODE_ENV !== "production";
}

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  blocked.addSubnet(address, prefix, "ipv4");
}
// Tunnlar som kan bära en intern IPv4-adress, och dokumentationsadresser
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
] as const) {
  blocked.addSubnet(address, prefix, "ipv6");
}
const globalV6 = new net.BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export function isPublicIp(ip: string): boolean {
  if (net.isIPv4(ip)) return !blocked.check(ip, "ipv4");
  if (net.isIPv6(ip)) return globalV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
  return false;
}

// Kontrollerar det som syns i själva adressen. Vad namnet pekar på kontrolleras vid anslutningen.
export function assertPublicUrl(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Ogiltig adress: bara http och https stöds");
  if (privateAllowed()) return;
  if (url.username || url.password) throw new Error("Ogiltig adress: inloggningsuppgifter stöds inte");
  if (url.port) throw new Error("Ogiltig adress: ange den utan portnummer");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  const ok = net.isIP(host) ? isPublicIp(host) : host.includes(".") && !/\.(local|localhost|internal)$/.test(host);
  if (!ok) throw new Error("Ogiltig adress: den är inte publik");
}

type Lookup = (
  hostname: string,
  options: dns.LookupAllOptions,
  callback: (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void
) => void;

// Anslutningen använder svaret härifrån, så namnet kan inte peka om mellan kontroll och anrop
export function publicLookup(resolve: Lookup = dns.lookup): net.LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 0);
      if (addresses.length === 0 || (!privateAllowed() && !addresses.every((a) => isPublicIp(a.address)))) {
        return callback(new Error("Ogiltig adress: den är inte publik"), "", 0);
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

const agent = new Agent({ connect: { lookup: publicLookup() } });

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const pinnedFetch: Fetcher = (url, init) =>
  undiciFetch(url, { ...(init as object), dispatcher: agent }) as unknown as Promise<Response>;

// Följer omdirigeringar själv, så att varje steg kontrolleras
export async function safeFetch(
  input: string,
  init: RequestInit = {},
  fetcher: Fetcher = pinnedFetch
): Promise<{ res: Response; finalUrl: string }> {
  let url = new URL(input);
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    assertPublicUrl(url);
    const res = await fetcher(url.toString(), { ...init, redirect: "manual" });
    const location = res.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(res.status) || !location) return { res, finalUrl: url.toString() };
    await res.body?.cancel();
    url = new URL(location, url);
  }
  throw new Error("För många omdirigeringar");
}
