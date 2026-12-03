import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/portal/auth";
import {
  createCoverageMap, updateCoverageMap, listCoverageMaps, getCoverageMap,
  deleteCoverageMap, coverageRoutes, dbConfigured, type CoverageRouteRow,
} from "@/lib/portal/db";

export const dynamic = "force-dynamic";

const guard = () => {
  if (!isAdmin()) return NextResponse.json({ ok: false, error: "Admin access required." }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ ok: false, error: "The database isn't connected." }, { status: 503 });
  return null;
};

/** Every hand-built coverage page, with the link that opens each. */
export async function GET(req: Request) {
  const no = guard();
  if (no) return no;
  const id = Number(new URL(req.url).searchParams.get("id")) || 0;
  try {
    if (id) {
      const m = await getCoverageMap(id);
      if (!m) return NextResponse.json({ ok: false, error: "Not found." }, { status: 404 });
      return NextResponse.json({
        ok: true,
        map: { ...m, token: `${m.id}-${m.share_key}`, share_key: undefined, routes: coverageRoutes(m.routes) },
      });
    }
    const rows = await listCoverageMaps();
    return NextResponse.json({
      ok: true,
      maps: rows.map((m) => ({ ...m, token: `${m.id}-${m.share_key}`, share_key: undefined })),
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "Query failed." }, { status: 500 });
  }
}

/** Write one out, or save over it. */
export async function POST(req: Request) {
  const no = guard();
  if (no) return no;

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return NextResponse.json({ ok: false, error: "Bad request." }, { status: 400 }); }

  const routes = Array.isArray(b.routes) ? (b.routes as CoverageRouteRow[]) : [];
  const points = routes.reduce((n, r) => n + (r.track?.reduce((m, seg) => m + seg.length, 0) ?? 0), 0);
  if (points > 60_000) {
    return NextResponse.json({ ok: false, error: "That is too much route data for one page." }, { status: 400 });
  }

  const input = {
    title: (b.title as string)?.trim() || null,
    clientName: (b.clientName as string)?.trim() || null,
    fliers: b.fliers === "" || b.fliers == null ? null : Number(b.fliers),
    completeBy: (b.completeBy as string) || null,
    routes,
  };

  try {
    const id = Number(b.id) || 0;
    if (id) {
      await updateCoverageMap(id, input);
      const m = await getCoverageMap(id);
      return NextResponse.json({ ok: true, id, token: m ? `${m.id}-${m.share_key}` : null });
    }
    const made = await createCoverageMap(input);
    return NextResponse.json({ ok: true, ...made });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "Couldn't save that." }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const no = guard();
  if (no) return no;
  const id = Number(new URL(req.url).searchParams.get("id")) || 0;
  if (!id) return NextResponse.json({ ok: false, error: "Missing page." }, { status: 400 });
  await deleteCoverageMap(id);
  return NextResponse.json({ ok: true });
}
