import crypto from "crypto";
import { createDoc, getDoc, putDoc, updateDoc } from "./db";
import type { AnalysisRecord, EventName, LoggedEvent } from "./types";

export async function saveAnalysis(record: AnalysisRecord): Promise<void> {
  await putDoc("analyses", record.id, record);
}

export async function getAnalysis(id: string): Promise<AnalysisRecord | null> {
  return getDoc<AnalysisRecord>("analyses", id);
}

// Varje event är ett eget dokument. Då kan två samtidiga anrop aldrig
// skriva över varandra, vilket den gamla gemensamma loggfilen kunde.
export async function logEvent(
  name: EventName,
  analysisId: string | null,
  detail?: string
): Promise<void> {
  const event: LoggedEvent = {
    name,
    analysisId,
    timestamp: new Date().toISOString(),
  };
  if (detail) event.detail = detail;
  const id = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  try {
    await putDoc("events", id, event);
  } catch (err) {
    console.error("Kunde inte logga event:", err);
  }
}

// Hur många av de kostnadsfria chattfrågorna en analys har använt. Returnerar
// antalet efter den här frågan, eller null när de är slut.
export async function takeChatQuestion(analysisId: string, limit: number): Promise<number | null> {
  await createDoc("chat_usage", analysisId, { used: 0 });
  const updated = await updateDoc<{ used: number }>("chat_usage", analysisId, (c) =>
    c.used >= limit ? null : { used: c.used + 1 }
  );
  return updated?.used ?? null;
}

// En fråga som inte fick något svar ska inte räknas
export async function returnChatQuestion(analysisId: string): Promise<void> {
  await updateDoc<{ used: number }>("chat_usage", analysisId, (c) => (c.used > 0 ? { used: c.used - 1 } : null));
}
