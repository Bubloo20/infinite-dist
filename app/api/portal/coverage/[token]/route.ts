import { NextResponse } from "next/server";
import { readCoverageToken, getCoverageMap, coverageRoutes, dbConfigured } from "@/lib/portal/db";
import { noteVisit } from "@/lib/portal/visit";

export const dynamic = "force-dynamic";

/**
 * A hand-built coverage page.
 *
 * Open, like the other share links — the link is the credential. Read-only,
 * and carries only what was put on it: where the work went, how far, and
 * where each walk can be seen.
 */
export async function GET(req: Request, { params }: { params: { token: string } }) {
  const id = await readCoverageToken(params.token);
  if (!id) return NextResponse.json({ ok: false, error: "That link isn't valid." }, { status: 404 });
  if (!dbConfigured()) {
    return NextResponse.json({ ok: false, error: "The database isn't connected." }, { status: 503 });
  }
  try {
    const m = await getCoverageMap(id);
    if (!m) return NextResponse.json({ ok: false, error: "That page is no longer there." }, { status: 404 });

    // Noted beside serving it, never in front of it.
    await noteVisit(req, "coverage", id, m.title?.trim() || `Coverage page #${id}`);

    return NextResponse.json({
      ok: true,
      title: m.title?.trim() || "Leaflet distribution",
      client: m.client_name,
      fliers: m.fliers,
      completeBy: m.complete_by,
      routes: coverageRoutes(m.routes),
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "Couldn't load that." },
      { status: 500 },
    );
  }
}
