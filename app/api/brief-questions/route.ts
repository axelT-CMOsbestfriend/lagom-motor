import { generateFollowUpQuestions } from "@/lib/claude";
import { friendlyError } from "@/lib/errors";
import { clip, MAX, readJson } from "@/lib/input";
import { limited } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const body = await readJson(request);
  const companyName = clip(body.companyName, MAX.name);
  const websiteUrl = clip(body.websiteUrl, MAX.url);
  const industry = clip(body.industry, MAX.name);
  const goal = clip(body.goal, MAX.goal);
  if (!companyName || !websiteUrl || !goal) {
    return Response.json(
      { error: "Företagsnamn, webbplats och mål krävs" },
      { status: 400 }
    );
  }
  const denied = await limited(request, "questions");
  if (denied) return denied;

  try {
    const questions = await generateFollowUpQuestions({
      companyName,
      websiteUrl,
      industry,
      goal,
    });
    return Response.json({ questions });
  } catch (err) {
    console.error("Följdfrågorna misslyckades:", err);
    return Response.json({ error: friendlyError(err) }, { status: 500 });
  }
}
