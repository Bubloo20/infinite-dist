"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import BoundaryMap, { EMPTY_SPEC, PIECE_COLOURS, type MapPiece } from "@/components/portal/BoundaryMap";
import { formatHours } from "@/lib/portal/text";

type Shift = {
  started: string; ended: string; hours: number; verified: boolean;
  leaflets: number | null; strava: string[]; mapmy: string[];
};

type Area = {
  id: number; name: string; area: string | null; boundary: string | null;
  leaflets: number | null; startDate: string | null; dueDate: string | null;
  status: string; hours: number; shifts: Shift[]; lastWorked: string | null;
  track: [number, number][][] | null; km: number | null;
};

type Tracking = {
  ok: boolean; jobTitle: string; area: string | null; quantity: number | null;
  status: string; boundary: string | null; mapCenter: string | null;
  agency: string | null; areas: Area[];
};

const parseCentre = (s: string | null): [number, number, number] | null => {
  if (!s) return null;
  try { const v = JSON.parse(s); return Array.isArray(v) && v.length === 3 ? (v as [number, number, number]) : null; }
  catch { return null; }
};

const dayMonth = (d: string | null) =>
  d ? new Date(d).toLocaleDateString("en-AU", { day: "numeric", month: "short" }) : "—";

const clock = (d: string | null) =>
  d ? new Date(d).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", hour12: true }) : "";

/**
 * When a shift happened, in as much detail as the record supports.
 *
 * Some shifts were logged with a duration rather than a finishing time, and
 * their two timestamps are the same — printing "10:00 am to 10:00 am" reads
 * like a mistake we made. Where the clock says nothing, the day alone is the
 * honest answer, and the hours are shown beside it either way.
 */
function shiftWhen(started: string | null, ended: string | null): string {
  if (!started) return "Logged";
  const day = dayMonth(started);
  const from = clock(started);
  const to = clock(ended);
  const real = started && ended && new Date(ended).getTime() > new Date(started).getTime();
  return real ? `${day}, ${from} – ${to}` : day;
}

/** Where a piece has got to, in the words a client would use. */
function standing(a: Area): { label: string; tone: string } {
  if (a.status === "completed" || a.shifts.some((s) => s.verified)) {
    return { label: "Delivered", tone: "border-emerald-400/30 bg-emerald-500/10 text-emerald-300" };
  }
  if (a.hours > 0) return { label: "In progress", tone: "border-sky-400/30 bg-sky-500/10 text-sky-300" };
  if (a.status === "accepted") return { label: "Scheduled", tone: "border-orchid/30 bg-orchid/10 text-orchid" };
  return { label: "Not started", tone: "border-white/15 bg-white/[0.05] text-white/45" };
}

/**
 * The job as the agency paying for it sees it.
 *
 * The streets walked at the top and the areas beneath, tied together both
 * ways: tap a route on the map and its area is picked out below, tap an area
 * and the map answers. Read-only and open by link, carrying where the work
 * went, when it happened and how long it took — never what anybody was paid.
 */
export default function TrackPage() {
  const { token } = useParams<{ token: string }>();
  const [state, setState] = useState<"loading" | "ok" | "gone">("loading");
  const [error, setError] = useState("");
  const [d, setD] = useState<Tracking | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    fetch(`/api/portal/track/${token}`)
      .then((r) => r.json())
      .then((v) => {
        if (!v.ok) { setError(v.error || "That link isn't valid."); setState("gone"); return; }
        setD(v);
        setState("ok");
      })
      .catch(() => { setError("Couldn't load this job."); setState("gone"); });
  }, [token]);

  /**
   * The areas that have a route, in the order they are drawn and listed.
   *
   * The map carries the walked routes and nothing else — no zone outlines,
   * no job boundary. A boundary is a box around the work; the route is the
   * work, and at street level the two say the same thing anyway with one of
   * them in the way.
   */
  const tracked = useMemo(
    () => (d?.areas ?? []).filter((a) => a.track && a.track.length),
    [d],
  );

  const pieces: MapPiece[] = useMemo(() => tracked.map((a, i) => ({
    name: "",
    colour: PIECE_COLOURS[i % PIECE_COLOURS.length],
    spec: { mode: "roads" as const, shapes: a.track as [number, number][][] },
  })), [tracked]);

  const choose = (i: number | null) => {
    setPicked(i);
    if (i !== null) rowRefs.current[i]?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  if (state === "loading") {
    return <main className="grid min-h-[100svh] place-items-center bg-[#0b0713] text-white/50">Loading…</main>;
  }
  if (state === "gone" || !d) {
    return (
      <main className="grid min-h-[100svh] place-items-center bg-[#0b0713] px-6 text-center">
        <div>
          <p className="font-display text-xl font-bold text-white">{error || "Link not found"}</p>
          <p className="mt-2 text-white/50">Ask Infinite Distribution for a new one.</p>
        </div>
      </main>
    );
  }

  const totalHours = d.areas.reduce((t, a) => t + a.hours, 0);
  // A finished area counts for its whole share; one still running counts for
  // what its shifts recorded. Never both, so nothing is counted twice.
  const deliveredLeaflets = d.areas.reduce((t, a) => {
    if (standing(a).label === "Delivered") return t + (a.leaflets || 0);
    return t + a.shifts.reduce((n, sh) => n + (sh.leaflets || 0), 0);
  }, 0);

  const headline: [string, string][] = [
    ["Areas", String(d.areas.length)],
    ["Delivered", d.quantity ? `${deliveredLeaflets.toLocaleString()} of ${d.quantity.toLocaleString()}` : `${deliveredLeaflets.toLocaleString()}`],
    ["Time on the ground", totalHours > 0 ? formatHours(totalHours) : "—"],
  ];

  return (
    <main className="min-h-[100svh] bg-[#0b0713]">
      <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-10">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-orchid">
              Infinite Distribution
            </p>
            <h1 className="mt-1.5 font-display text-[clamp(1.6rem,5vw,2.4rem)] font-extrabold leading-tight text-white">
              {d.jobTitle}
            </h1>
            {d.agency && <p className="mt-1 text-[14px] text-white/45">Prepared for {d.agency}</p>}
          </div>
          <div className="flex gap-2.5">
            {headline.map(([k, v]) => (
              <div key={k} className="rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-2.5">
                <p className="text-[11px] font-bold uppercase tracking-wide text-white/35">{k}</p>
                <p className="mt-0.5 font-display text-[17px] font-extrabold text-white">{v}</p>
              </div>
            ))}
          </div>
        </header>

        {/* ------------------------------ the map ------------------------------ */}
        <section className="mt-6 overflow-hidden rounded-[26px] border border-white/10 bg-white/[0.04] p-3 sm:p-4">
          {pieces.length ? (
            <>
              {/*
                Nothing is being drawn here, so the map carries no spec of its
                own — the routes ride in as `pieces`. That also lets the map
                frame the lot: it only auto-fits when it has no drawing of its
                own to keep still for, and a client opening this should see
                every street walked without touching anything.
              */}
              <BoundaryMap
                spec={EMPTY_SPEC}
                center={parseCentre(d.mapCenter)}
                height={440}
                expandable
                pieces={pieces}
                selectedPiece={picked}
                onPieceSelect={choose}
              />
              <p className="mt-2.5 px-1 text-[13px] text-white/40">
                Every line is a street walked. Tap one to see its times below, or zoom in to follow it
                house by house.
              </p>
            </>
          ) : (
            <div className="grid h-48 place-items-center px-6 text-center text-[14px] text-white/45">
              No routes have been recorded for this job yet.
            </div>
          )}
        </section>

        {/* ----------------------------- the areas ----------------------------- */}
        <h2 className="mt-8 font-display text-lg font-bold text-white">
          Areas covered
          <span className="ml-2 text-[14px] font-semibold text-white/35">
            {d.areas.length} in this job
          </span>
        </h2>

        <div className="mt-3 space-y-2.5">
          {d.areas.map((a) => {
            const mapIndex = tracked.findIndex((x) => x.id === a.id);
            const isPicked = mapIndex >= 0 && picked === mapIndex;
            const colour = mapIndex >= 0 ? PIECE_COLOURS[mapIndex % PIECE_COLOURS.length] : "#64748b";
            const st = standing(a);
            return (
              <div
                key={a.id}
                ref={(el) => { if (mapIndex >= 0) rowRefs.current[mapIndex] = el; }}
                onClick={() => mapIndex >= 0 && choose(isPicked ? null : mapIndex)}
                className={`rounded-2xl border px-4 py-4 transition sm:px-5 ${
                  mapIndex >= 0 ? "cursor-pointer" : ""} ${
                  isPicked
                    ? "border-orchid/50 bg-white/[0.08]"
                    : "border-white/10 bg-white/[0.035] hover:bg-white/[0.06]"}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span aria-hidden className="h-8 w-1.5 shrink-0 rounded-full"
                      style={{ background: colour }} />
                    <div className="min-w-0">
                      <p className="truncate font-display text-[16px] font-bold text-white">{a.name}</p>
                      <p className="text-[13px] text-white/45">
                        {a.leaflets ? `${a.leaflets.toLocaleString()} leaflets` : "Leaflet drop"}
                        {a.dueDate ? ` · due ${dayMonth(a.dueDate)}` : ""}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5">
                    {a.km != null && (
                      <span className="rounded-xl border border-white/10 bg-white/[0.05] px-3 py-1.5 text-right">
                        <span className="block text-[11px] font-bold uppercase tracking-wide text-white/35">Walked</span>
                        <span className="block font-display text-[15px] font-extrabold text-white">{a.km} km</span>
                      </span>
                    )}
                    <span className="rounded-xl border border-white/10 bg-white/[0.05] px-3 py-1.5 text-right">
                      <span className="block text-[11px] font-bold uppercase tracking-wide text-white/35">Time</span>
                      <span className="block font-display text-[15px] font-extrabold text-white">
                        {a.hours > 0 ? formatHours(a.hours) : "—"}
                      </span>
                    </span>
                    <span className={`rounded-xl border px-3 py-2 text-[12px] font-bold ${st.tone}`}>
                      {st.label}
                    </span>
                  </div>
                </div>

                {isPicked && (
                  <div className="mt-3 border-t border-white/10 pt-3">
                    {a.shifts.length ? (
                      <ul className="space-y-1.5">
                        {a.shifts.map((sh, i) => (
                          <li key={i} className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                            <span className="text-white/60">
                              {shiftWhen(sh.started, sh.ended)}
                              {sh.leaflets ? ` · ${sh.leaflets.toLocaleString()} leaflets` : ""}
                            </span>
                            <span className="flex items-center gap-2">
                              {[...sh.strava, ...sh.mapmy].map((u, n) => (
                                <a key={u + n} href={u} target="_blank" rel="noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  className="rounded-md border border-orange-400/30 bg-orange-500/10 px-2 py-0.5 text-[11px] font-bold text-orange-300 transition hover:bg-orange-500/20">
                                  {u.includes("strava") ? "Strava" : "Route"} ↗
                                </a>
                              ))}
                              <span className="font-semibold text-white/80">{formatHours(sh.hours)}</span>
                              {sh.verified && (
                                <span className="rounded-md border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                                  Checked
                                </span>
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[13px] text-white/40">
                        No time logged against this area yet
                        {a.startDate ? ` — due to start ${dayMonth(a.startDate)}` : ""}.
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {!d.areas.length && (
            <p className="rounded-2xl border border-white/10 bg-white/[0.035] px-5 py-6 text-center text-[14px] text-white/45">
              No areas have been set out for this job yet.
            </p>
          )}
        </div>

        <p className="mt-8 text-center text-[12px] text-white/25">
          Infinite Distribution · ABN 66 177 274 211
        </p>
      </div>
    </main>
  );
}
