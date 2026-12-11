import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/portal/auth";
import { listPageViews, dbConfigured } from "@/lib/portal/db";

export const dynamic = "force-dynamic";

/** Who has opened the pages that were sent out. */
export async function GET() {
  if (!isAdmin()) return NextResponse.json({ ok: false, error: "Admin access required." }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ ok: false, error: "The database isn't connected." }, { status: 503 });
  try {
    return NextResponse.json({ ok: true, views: await listPageViews(120) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "Query failed." }, { status: 500 });
  }
}
