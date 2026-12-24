import { promises as fs } from "fs";
import path from "path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// All lagring går genom getDoc, putDoc och updateDoc. Med SUPABASE_URL och
// SUPABASE_SERVICE_ROLE_KEY hamnar dokumenten i tabellen `documents`
// (se supabase/documents.sql). Utan dem sparas de som JSON-filer under
// data/<samling>/, så att lokal utveckling och testerna fungerar utan databas.

const TABLE = "documents";

function isValidId(id: string): boolean {
  return /^[a-z0-9_-]{4,80}$/i.test(id);
}

let client: SupabaseClient | null | undefined;

function supabase(): SupabaseClient | null {
  if (client !== undefined) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  client = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
  return client;
}

function filePath(collection: string, id: string): string {
  return path.join(process.cwd(), "data", collection, `${id}.json`);
}

export async function putDoc<T>(collection: string, id: string, data: T): Promise<void> {
  if (!isValidId(id)) throw new Error(`Ogiltigt id: ${id}`);
  const db = supabase();
  if (db) {
    const { error } = await db
      .from(TABLE)
      .upsert({ collection, id, data, updated_at: new Date().toISOString() });
    if (error) throw new Error(`Kunde inte spara ${collection}/${id}: ${error.message}`);
    return;
  }
  const file = filePath(collection, id);
  await fs.mkdir(path.dirname(file), { recursive: true });
  // Skriv till en temporär fil och byt namn, så att ingen läser en halvskriven fil
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
  await fs.rename(tmp, file);
}

// Sparar dokumentet bara om det inte redan finns, även vid samtidiga anrop
export async function createDoc<T>(collection: string, id: string, data: T): Promise<void> {
  if (!isValidId(id)) throw new Error(`Ogiltigt id: ${id}`);
  const db = supabase();
  if (db) {
    const { error } = await db
      .from(TABLE)
      .upsert(
        { collection, id, data, updated_at: new Date().toISOString() },
        { onConflict: "collection,id", ignoreDuplicates: true }
      );
    if (error) throw new Error(`Kunde inte spara ${collection}/${id}: ${error.message}`);
    return;
  }
  await inFileQueue(filePath(collection, id), async () => {
    if ((await getDoc(collection, id)) === null) await putDoc(collection, id, data);
  });
}

export async function getDoc<T>(collection: string, id: string): Promise<T | null> {
  if (!isValidId(id)) return null;
  const db = supabase();
  if (db) {
    const { data, error } = await db
      .from(TABLE)
      .select("data")
      .eq("collection", collection)
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(`Kunde inte läsa ${collection}/${id}: ${error.message}`);
    return (data?.data as T) ?? null;
  }
  try {
    return JSON.parse(await fs.readFile(filePath(collection, id), "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

const MAX_ATTEMPTS = 20;
const fileLocks = new Map<string, Promise<unknown>>();

// Läser, ändrar och sparar ett dokument utan att en samtidig ändring går
// förlorad. `change` får den senaste versionen och returnerar den nya, eller null
// för att avstå. Den kan köras flera gånger. Returnerar det som sparades, eller null.
export async function updateDoc<T>(
  collection: string,
  id: string,
  change: (current: T) => T | null
): Promise<T | null> {
  if (!isValidId(id)) return null;
  const db = supabase();
  if (!db) return updateFile(collection, id, change);

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const read = await db
      .from(TABLE)
      .select("data, updated_at")
      .eq("collection", collection)
      .eq("id", id)
      .maybeSingle();
    if (read.error) throw new Error(`Kunde inte läsa ${collection}/${id}: ${read.error.message}`);
    if (!read.data) return null;
    const next = change(read.data.data as T);
    if (next === null) return null;
    // Tidsstämpeln är versionsnummer och måste därför alltid öka
    const version = new Date(Math.max(Date.now(), Date.parse(read.data.updated_at) + 1)).toISOString();
    const write = await db
      .from(TABLE)
      .update({ data: next, updated_at: version })
      .eq("collection", collection)
      .eq("id", id)
      .eq("updated_at", read.data.updated_at)
      .select("id");
    if (write.error) throw new Error(`Kunde inte spara ${collection}/${id}: ${write.error.message}`);
    if (write.data.length > 0) return next;
    // Någon annan hann före: vänta en kort slumpad stund och läs om
    await new Promise((r) => setTimeout(r, Math.random() * 25 * (attempt + 1)));
  }
  throw new Error(`Kunde inte spara ${collection}/${id}: för många samtidiga ändringar`);
}

// Lokalt finns bara en serverprocess, så det räcker att ställa ändringarna i kö
async function updateFile<T>(collection: string, id: string, change: (current: T) => T | null): Promise<T | null> {
  return inFileQueue(filePath(collection, id), async () => {
    const current = await getDoc<T>(collection, id);
    const next = current === null ? null : change(current);
    if (next !== null) await putDoc(collection, id, next);
    return next;
  });
}

async function inFileQueue<R>(file: string, job: () => Promise<R>): Promise<R> {
  const run = (fileLocks.get(file) ?? Promise.resolve()).then(job);
  const settled = run.catch(() => undefined);
  fileLocks.set(file, settled);
  try {
    return await run;
  } finally {
    if (fileLocks.get(file) === settled) fileLocks.delete(file);
  }
}
