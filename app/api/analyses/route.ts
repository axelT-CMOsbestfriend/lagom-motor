import { after } from "next/server";
import crypto from "crypto";
import type { AnalysisRecord, Brief } from "@/lib/types";
import { logEvent, saveAnalysis } from "@/lib/store";
import { runPipeline } from "@/lib/pipeline";
import { normalizeUrl } from "@/lib/crawler";
import { clip, MAX, readJson } from "@/lib/input";
import { limited } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const body = await readJson(request);
  const followUps: { question?: unknown; answer?: unknown }[] = Array.isArray(body.followUps) ? body.followUps : [];
  const brief: Brief = {
    companyName: clip(body.companyName, MAX.name),
    websiteUrl: clip(body.websiteUrl, MAX.url),
    industry: clip(body.industry, MAX.name),
    goal: clip(body.goal, MAX.goal),
    followUps: followUps.slice(0, 4).map((f) => ({
      question: clip(f?.question, MAX.question),
      answer: clip(f?.answer, MAX.answer),
    })),
  };

  if (!brief.companyName || !brief.websiteUrl || !brief.goal) {
    return Response.json(
      { error: "Företagsnamn, webbplats och mål krävs" },
      { status: 400 }
    );
  }
  try {
    normalizeUrl(brief.websiteUrl);
  } catch {
    return Response.json(
      { error: "Webbplatsadressen ser inte giltig ut" },
      { status: 400 }
    );
  }

  const denied = await limited(request, "analysis");
  if (denied) return denied;

  const record: AnalysisRecord = {
    // Den som har id:t kan läsa analysen, så det måste vara omöjligt att gissa
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    status: "pending",
    statusMessage: "Startar analysen…",
    brief,
    crawl: null,
    healthCheck: null,
    error: null,
  };
  await saveAnalysis(record);
  await logEvent("brief_completed", record.id);

  after(() =>
    runPipeline(record.id).catch((err) =>
      console.error(`Pipeline ${record.id} kraschade:`, err)
    )
  );

  return Response.json({ id: record.id });
}
