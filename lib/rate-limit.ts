import crypto from "crypto";
import { createDoc, updateDoc } from "./db";

// Anropsgränser för det som går att använda utan API-nyckel. Räknarna ligger i
// databasen, eftersom serveranropen på Vercel inte delar minne.

interface Counter {
  windowStart: number;
  count: number;
}

const COLLECTION = "rate_limits";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// Per besökare och timme, och för alla besökare tillsammans per dygn. Taket per
// dygn begränsar AI-kostnaden även om någon byter ip-adress.
const LIMITS = {
  analysis: { perHour: 5, perDay: 200 },
  questions: { perHour: 10, perDay: 400 },
  mediaplan: { perHour: 20, perDay: 400 },
  chat: { perHour: 30, perDay: 600 },
  event: { perHour: 300, perDay: 20_000 },
} as const;

export type LimitedAction = keyof typeof LIMITS;

// Räknar upp och returnerar true om det fanns utrymme kvar
export async function take(id: string, limit: number, windowMs: number, now = Date.now()): Promise<boolean> {
  await createDoc<Counter>(COLLECTION, id, { windowStart: now, count: 0 });
  const updated = await updateDoc<Counter>(COLLECTION, id, (c) => {
    if (now - c.windowStart >= windowMs) return { windowStart: now, count: 1 };
    return c.count >= limit ? null : { ...c, count: c.count + 1 };
  });
  return updated !== null;
}

// Ip-adressen sparas bara som en hash med hemlighet, eftersom den är en personuppgift
function visitorId(request: Request): string {
  const ip =
    request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "okand";
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.ANTHROPIC_API_KEY ?? "";
  return crypto.createHmac("sha256", `lagom-besokare:${secret}`).update(ip).digest("hex").slice(0, 32);
}

// Returnerar ett färdigt 429-svar när gränsen är nådd, annars null
export async function limited(request: Request, action: LimitedAction): Promise<Response | null> {
  const { perHour, perDay } = LIMITS[action];
  let allowed = false;
  try {
    allowed =
      (await take(`${action}-${visitorId(request)}`, perHour, HOUR)) && (await take(`${action}-alla`, perDay, DAY));
  } catch (err) {
    // Utan räknare finns inget skydd mot kostnader, så då släpps inget igenom
    console.error("Anropsgränsen kunde inte kontrolleras:", err);
  }
  if (allowed) return null;
  return Response.json(
    { error: "För många förfrågningar just nu. Försök igen om en stund." },
    { status: 429, headers: { "Retry-After": "3600" } }
  );
}
