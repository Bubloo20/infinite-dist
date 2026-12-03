"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import CoverageView, { type CoverageRoute } from "@/components/portal/CoverageView";

type Payload = {
  ok: boolean; title: string; client: string | null;
  fliers: number | null; completeBy: string | null; routes: CoverageRoute[];
};

/** A coverage page put together by hand, shown the same way a job's is. */
export default function CoveragePage() {
  const { token } = useParams<{ token: string }>();
  const [state, setState] = useState<"loading" | "ok" | "gone">("loading");
  const [error, setError] = useState("");
  const [d, setD] = useState<Payload | null>(null);

  useEffect(() => {
    fetch(`/api/portal/coverage/${token}`)
      .then((r) => r.json())
      .then((v) => {
        if (!v.ok) { setError(v.error || "That link isn't valid."); setState("gone"); return; }
        setD(v);
        setState("ok");
      })
      .catch(() => { setError("Couldn't load this page."); setState("gone"); });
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

  return (
    <CoverageView
      title={d.title}
      client={d.client}
      fliers={d.fliers}
      completeBy={d.completeBy}
      routes={d.routes}
    />
  );
}
