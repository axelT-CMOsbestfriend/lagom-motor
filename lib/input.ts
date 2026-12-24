// Gränser för text som kommer utifrån. Texten hamnar i AI-anrop, så längden styr kostnaden.
export const MAX = { name: 200, url: 500, goal: 2_000, question: 500, answer: 2_000, reply: 10_000 } as const;

export function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

const MAX_MESSAGES = 10;

// Chatthistoriken kommer från webbläsaren och går inte att lita på. Returnerar
// null om den inte har rätt form eller inte slutar med en fråga.
export function parseChat(value: unknown): ChatMessage[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MESSAGES) return null;
  const messages: ChatMessage[] = [];
  for (const m of value as { role?: unknown; content?: unknown }[]) {
    if (m?.role !== "user" && m?.role !== "assistant") return null;
    const content = clip(m.content, m.role === "user" ? MAX.answer : MAX.reply);
    if (!content) return null;
    messages.push({ role: m.role, content });
  }
  return messages.at(-1)?.role === "user" ? messages : null;
}
