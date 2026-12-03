"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import CoverageView, { type CoverageRoute } from "@/components/portal/CoverageView";

type Area = {
  id: number; name: string;
  track: [number, number][][] | null; km: number | null; links: string[];
};

type Tracking = {
  ok: boolean; jobTitle: string; completeBy: string | null;
  quantity: number | null; mapCenter: string | null;
  agency: string | null; areas: Area[];
};

const parseCentre = (s: string | null): [number, number, number] | null => {
  if (!s) return null;
  try { const v = JSON.parse(s); return Array.isArray(v) && v.length === 3 ? (v as [number, number, number]) : null; }
  catch { return null; }
};

/**
 * A job's own coverage page.
 *
 * Reads the job and hands it to the same view the hand-built pages use, so an
 * agency cannot tell which of their jobs came from the portal and which was
 * put together from a folder of GPX files.
 */
export default function TrackPage() {
  const { token } = useParams<{ token: string }>();
  const [state, setState] = useState<"loading" | "ok" | "gone">("loading");
  const [error, setError] = useState("");
  const [d, setD] = useState<Tracking | null>(null);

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

  const routes: CoverageRoute[] = d.areas
    .filter((a) => a.track && a.track.length)
    .map((a) => ({ name: "", km: a.km, track: a.track as [number, number][][], links: a.links }));

  return (
    <CoverageView
      title={d.jobTitle}
      client={d.agency}
      fliers={d.quantity}
      completeBy={d.completeBy}
      routes={routes}
      centre={parseCentre(d.mapCenter)}
    />
  );
}
