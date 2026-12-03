"use client";

import { useMemo, useRef, useState } from "react";
import BoundaryMap, { EMPTY_SPEC, PIECE_COLOURS, type MapPiece } from "@/components/portal/BoundaryMap";

/** One walk: where it went, how far, and where it can be seen. */
export type CoverageRoute = {
  name: string;
  km: number | null;
  /** One run per unbroken stretch of signal. */
  track: [number, number][][];
  links: string[];
};

export type CoverageViewProps = {
  title: string;
  /** "Prepared for …", when there is somebody to prepare it for. */
  client?: string | null;
  fliers?: number | null;
  completeBy?: string | null;
  routes: CoverageRoute[];
  centre?: [number, number, number] | null;
};

/** 30/11/26 — the way a date is written on a job sheet. */
export const auDate = (d: string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-AU", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "—";

/**
 * The job as the agency paying for it sees it.
 *
 * One map of every street walked, how many fliers it was for and the day it
 * is all done by. Shared by the page built from a job and the page built by
 * hand, because the client should not be able to tell which is which — and
 * because two copies of this would drift, and the one that drifts is always
 * the one nobody is looking at.
 */
export default function CoverageView({
  title, client, fliers, completeBy, routes, centre = null,
}: CoverageViewProps) {
  const [picked, setPicked] = useState<number | null>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);

  const walked = useMemo(
    () => routes.filter((r) => r.track && r.track.length),
    [routes],
  );

  const pieces: MapPiece[] = useMemo(() => walked.map((r, i) => ({
    name: "",
    colour: PIECE_COLOURS[i % PIECE_COLOURS.length],
    spec: { mode: "roads" as const, shapes: r.track },
  })), [walked]);

  const choose = (i: number | null) => {
    setPicked(i);
    if (i !== null) rowRefs.current[i]?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const headline: [string, string][] = [
    ["Fliers complete", (fliers ?? 0).toLocaleString()],
    ["Date completed by", auDate(completeBy)],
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
              {title}
            </h1>
            {client && <p className="mt-1 text-[14px] text-white/45">Prepared for {client}</p>}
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

        <section className="mt-6 overflow-hidden rounded-[26px] border border-white/10 bg-white/[0.04] p-3 sm:p-4">
          {pieces.length ? (
            <>
              {/*
                Nothing is being drawn here, so the map carries no spec of its
                own — the routes ride in as `pieces`. That also lets the map
                frame the lot: it only auto-fits when it has no drawing of its
                own to keep still for, and somebody opening this should see
                every street walked without touching anything.
              */}
              <BoundaryMap
                spec={EMPTY_SPEC}
                center={centre}
                height={440}
                expandable
                pieces={pieces}
                selectedPiece={picked}
                onPieceSelect={choose}
              />
              <p className="mt-2.5 px-1 text-[13px] text-white/40">
                Every line is a street walked. Tap one to pick out its recording below, or zoom in to
                follow it house by house.
              </p>
            </>
          ) : (
            <div className="grid h-48 place-items-center px-6 text-center text-[14px] text-white/45">
              No routes have been recorded for this job yet.
            </div>
          )}
        </section>

        <div className="mt-6 space-y-2">
          {walked.map((r, i) => {
            const colour = PIECE_COLOURS[i % PIECE_COLOURS.length];
            const isPicked = picked === i;
            return (
              <div
                key={`${r.name}-${i}`}
                ref={(el) => { rowRefs.current[i] = el; }}
                onClick={() => choose(isPicked ? null : i)}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 transition cursor-pointer sm:px-5 ${
                  isPicked
                    ? "border-orchid/50 bg-white/[0.08]"
                    : "border-white/10 bg-white/[0.035] hover:bg-white/[0.06]"}`}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <span aria-hidden className="h-6 w-6 shrink-0 rounded-md" style={{ background: colour }} />
                  <span className="min-w-0">
                    {r.name && (
                      <span className="block truncate text-[14px] font-bold text-white">{r.name}</span>
                    )}
                    <span className="block text-[13px] font-semibold text-white/55">{r.km} km</span>
                  </span>
                </span>

                <span className="flex flex-wrap items-center gap-2">
                  {r.links.length ? (
                    r.links.map((u, n) => (
                      <a key={u + n} href={u} target="_blank" rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className={`rounded-xl border px-4 py-2 text-[13px] font-bold transition ${
                          isPicked
                            ? "border-orange-400/60 bg-orange-500/20 text-orange-200"
                            : "border-orange-400/30 bg-orange-500/10 text-orange-300 hover:bg-orange-500/20"}`}>
                        {/mapmy/i.test(u) ? "MapMyWalk" : "Strava"} ↗
                      </a>
                    ))
                  ) : (
                    <span className="text-[13px] text-white/25">No link yet</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>

        <p className="mt-8 text-center text-[12px] text-white/25">
          Infinite Distribution · ABN 66 177 274 211
        </p>
      </div>
    </main>
  );
}
