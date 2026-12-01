"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import BoundaryMap, { EMPTY_SPEC, PIECE_COLOURS, type MapPiece } from "@/components/portal/BoundaryMap";

type Shift = {
  started: string; ended: string; hours: number; verified: boolean;
  leaflets: number | null; strava: string[]; mapmy: string[];
};

type Area = {
  id: number; name: string; area: string | null; boundary: string | null;
  leaflets: number | null; startDate: string | null; dueDate: string | null;
  status: string; hours: number; shifts: Shift[]; lastWorked: string | null;
  track: [number, number][][] | null; km: number | null; links: string[];
};

type Tracking = {
  ok: boolean; jobTitle: string; completeBy: string | null;
  area: string | null; quantity: number | null;
  status: string; boundary: string | null; mapCenter: string | null;
  agency: string | null; areas: Area[];
};

const parseCentre = (s: string | null): [number, number, number] | null => {
  if (!s) return null;
  try { const v = JSON.parse(s); return Array.isArray(v) && v.length === 3 ? (v as [number, number, number]) : null; }
  catch { return null; }
};

/** 30/11/26 — the way a date is written on a job sheet. */
const auDate = (d: string | null) =>
  d ? new Date(d).toLocaleDateString("en-AU", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "—";

/**
 * The job as the agency paying for it sees it.
 *
 * The streets walked at the top and the recordings beneath, tied together
 * both ways: tap a route on the map and its row is picked out below, tap a
 * row and the map answers. Read-only and open by link, carrying where the
 * work went and where it was recorded — never what anybody was paid.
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

  const headline: [string, string][] = [
    ["Fliers complete", (d.quantity ?? 0).toLocaleString()],
    ["Date completed by", d.completeBy ? auDate(d.completeBy) : "—"],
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
                Every line is a street walked. Tap one to find it in the list below, or zoom in to
                follow it house by house.
              </p>
            </>
          ) : (
            <div className="grid h-48 place-items-center px-6 text-center text-[14px] text-white/45">
              No routes have been recorded for this job yet.
            </div>
          )}
        </section>

        {/* ---------------------------- the recordings --------------------------- */}
        <h2 className="mt-8 font-display text-lg font-bold text-white">
          Recorded walks
          <span className="ml-2 text-[14px] font-semibold text-white/35">
            {tracked.length} {tracked.length === 1 ? "walk" : "walks"}
          </span>
        </h2>

        <div className="mt-3 space-y-2">
          {tracked.map((a, i) => {
            const colour = PIECE_COLOURS[i % PIECE_COLOURS.length];
            const isPicked = picked === i;
            return (
              <div
                key={a.id}
                ref={(el) => { rowRefs.current[i] = el; }}
                onClick={() => choose(isPicked ? null : i)}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3.5 transition cursor-pointer sm:px-5 ${
                  isPicked
                    ? "border-orchid/50 bg-white/[0.08]"
                    : "border-white/10 bg-white/[0.035] hover:bg-white/[0.06]"}`}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span aria-hidden className="h-7 w-1.5 shrink-0 rounded-full" style={{ background: colour }} />
                  <div className="min-w-0">
                    <p className="truncate font-display text-[15px] font-bold text-white">{a.name}</p>
                    <p className="text-[13px] text-white/45">
                      {a.km} km walked
                      {a.leaflets ? ` · ${a.leaflets.toLocaleString()} leaflets` : ""}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {a.links.length ? (
                    a.links.map((u, n) => (
                      <a key={u + n} href={u} target="_blank" rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="rounded-xl border border-orange-400/35 bg-orange-500/10 px-3.5 py-2 text-[13px] font-bold text-orange-300 transition hover:bg-orange-500/20 hover:text-orange-200">
                        {/strava/i.test(u) ? "Strava" : /mapmy/i.test(u) ? "MapMyWalk" : "Recording"} ↗
                      </a>
                    ))
                  ) : (
                    <span className="text-[13px] text-white/25">No link</span>
                  )}
                </div>
              </div>
            );
          })}
          {!tracked.length && (
            <p className="rounded-2xl border border-white/10 bg-white/[0.035] px-5 py-6 text-center text-[14px] text-white/45">
              No walks have been recorded for this job yet.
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
