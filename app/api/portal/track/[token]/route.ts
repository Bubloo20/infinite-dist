import { NextResponse } from "next/server";
import { readJobTrackToken, getJobTracking, dbConfigured } from "@/lib/portal/db";
import { noteVisit } from "@/lib/portal/visit";

export const dynamic = "force-dynamic";

/**
 * How an agency's job is going.
 *
 * Open, like the other share links — the link is the credential, so the
 * person paying for the work can look without an account. Read-only, and
 * built to carry no pay, no contact details and nothing about other jobs.
 */
export async function GET(req: Request, { params }: { params: { token: string } }) {
  const id = await readJobTrackToken(params.token);
  if (!id) return NextResponse.json({ ok: false, error: "That link isn't valid." }, { status: 404 });
  if (!dbConfigured()) {
    return NextResponse.json({ ok: false, error: "The database isn't connected." }, { status: 503 });
  }
  try {
    const t = await getJobTracking(id);
    if (!t) return NextResponse.json({ ok: false, error: "That job is no longer there." }, { status: 404 });

    // Noted beside serving it, never in front of it.
    await noteVisit(req, "job", id, t.jobTitle);

    return NextResponse.json({ ok: true, ...t });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "Couldn't load that." },
      { status: 500 },
    );
  }
}
