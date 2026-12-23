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
  /** A recorded route, or an area delivered with no recording behind it. */
  kind?: "walked" | "zone";
  /** Why a zone has no recording. */
  note?: string | null;
};

/**
 * The colour of an area with no recording.
 *
 * Deliberately not one of the route colours: a shaded block on this map makes
 * a different claim from a line down a street — the work was done, but what
 * is being shown is where it was, not a trace of it happening — and the two
 * must never be mistaken for each other at a glance.
 */
export const ZONE_COLOUR = "#a855f7";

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
  const [saving, setSaving] = useState(false);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const sheet = useRef<HTMLDivElement>(null);

  /*
   * Colours are handed out among the recorded routes only, so adding an area
   * with no recording never shifts the colour of a walk that has already been
   * sent to somebody.
   */
  const walked = useMemo(() => {
    let n = 0;
    return routes
      .filter((r) => r.track && r.track.length)
      .map((r) => {
        const zone = r.kind === "zone";
        return {
          ...r,
          zone,
          colour: zone ? ZONE_COLOUR : PIECE_COLOURS[n++ % PIECE_COLOURS.length],
        };
      });
  }, [routes]);

  const hasZone = walked.some((r) => r.zone);

  const pieces: MapPiece[] = useMemo(() => walked.map((r) => ({
    /*
     * Nothing is labelled on the map itself. A pill is pinned to a shape's
     * first corner, which for an area traced round a suburb is wherever the
     * trace happened to start — often the edge of the map, where the label
     * runs off it. What the shading means is said under the map instead,
     * where there is room to say it properly.
     */
    name: "",
    colour: r.colour,
    spec: { mode: r.zone ? ("area" as const) : ("roads" as const), shapes: r.track },
  })), [walked]);

  const choose = (i: number | null) => {
    setPicked(i);
    if (i !== null) rowRefs.current[i]?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  /**
   * The page itself, as a file.
   *
   * Captured from what is on screen rather than drawn a second way, so the
   * agency's copy and the page they were sent are the same document — the
   * trap the invoice fell into once. Kept on the dark paper it is shown on
   * for the same reason: a version that looks different is a version that
   * invites the question of which one is right.
   */
  const savePdf = async () => {
    const el = sheet.current;
    if (!el) return;
    setSaving(true);
    try {
      const { elementToPdf } = await import("@/lib/invoicePdf");
      const blob = await elementToPdf(el, { width: 1100, background: "#0b0713" });
      const safe = (v: string) => v.replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim();
      // The date is written with slashes, which no file system will take —
      // it goes through the same sieve as the title, not around it.
      const bits = [safe(title), completeBy ? safe(auDate(completeBy).replace(/\//g, "-")) : "", "Coverage"]
        .filter(Boolean);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${bits.join(" - ")}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } finally {
      setSaving(false);
    }
  };

  const headline: [string, string][] = [
    ["Fliers complete", (fliers ?? 0).toLocaleString()],
    ["Date completed by", auDate(completeBy)],
  ];

  return (
    <main className="min-h-[100svh] bg-[#0b0713]">
      <div ref={sheet} className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-10">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-orchid">
              Infinite Distribution
            </p>
            <h1 className="mt-1.5 font-display text-[clamp(1.6rem,5vw,2.4rem)] font-extrabold leading-tight text-white">
              {title}
            </h1>
            {client && <p className="mt-1 text-[14px] text-white/45">Prepared for {client}</p>}
            <button
              onClick={savePdf}
              disabled={saving}
              className="print:hidden mt-3 inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 py-2 text-[13px] font-bold text-white/75 transition hover:bg-white/[0.12] hover:text-white disabled:opacity-50"
            >
              <svg viewBox="0 0 24 24" aria-hidden className="h-3.5 w-3.5" fill="none" stroke="currentColor"
                strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
              </svg>
              {saving ? "Preparing\u2026" : "Save as PDF"}
            </button>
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
                {hasZone && (
                  <>
                    {" "}
                    <span className="text-white/60">
                      The shaded area was delivered and tracked as well — that recording was lost to
                      a glitch in the tracking app, so the area it covered is shown instead.
                    </span>
                  </>
                )}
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
            const colour = r.colour;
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
                    <span className="block text-[13px] font-semibold text-white/55">
                      {r.zone
                        ? r.note || "Delivered — the recording was lost."
                        : `${r.km} km`}
                    </span>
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
                  ) : r.zone ? (
                    <span className="rounded-xl border border-white/12 bg-white/[0.05] px-3.5 py-2 text-[12px] font-bold text-white/45">
                      No recording
                    </span>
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
