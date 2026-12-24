import { CHAT_FREE_QUESTION_LIMIT, chatWithCmo } from "@/lib/claude";
import { friendlyError } from "@/lib/errors";
import { parseChat, readJson } from "@/lib/input";
import { limited } from "@/lib/rate-limit";
import { getAnalysis, logEvent, returnChatQuestion, takeChatQuestion } from "@/lib/store";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const record = await getAnalysis(id);
  if (!record || record.status !== "done") {
    return Response.json(
      { error: "Analysen är inte klar än" },
      { status: 404 }
    );
  }

  const messages = parseChat((await readJson(request)).messages);
  if (!messages) {
    return Response.json({ error: "Ingen giltig fråga skickades" }, { status: 400 });
  }
  const denied = await limited(request, "chat");
  if (denied) return denied;

  // Räknas på servern, eftersom historiken från webbläsaren går att ändra
  const used = await takeChatQuestion(id, CHAT_FREE_QUESTION_LIMIT);
  if (used === null) {
    return Response.json(
      {
        error: "free_limit_reached",
        message:
          "Du har använt dina 3 kostnadsfria frågor. Med Pro får du obegränsat bollplank med din AI-marknadschef.",
      },
      { status: 403 }
    );
  }

  try {
    const reply = await chatWithCmo(record, messages);
    await logEvent("chat_question_asked", id);
    return Response.json({ reply, questionsLeft: CHAT_FREE_QUESTION_LIMIT - used });
  } catch (err) {
    console.error(`Chatten för ${id} misslyckades:`, err);
    await returnChatQuestion(id);
    return Response.json({ error: friendlyError(err) }, { status: 500 });
  }
}
