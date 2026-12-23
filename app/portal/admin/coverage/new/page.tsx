"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  readTrack, readCoverageHtml, thinTrack, splitOnGaps, segmentsKm, type TrackPoint,
} from "@/lib/portal/track";
import { smsHref, todayAu } from "@/lib/portal/text";

const input =
  "w-full rounded-xl border border-white/12 bg-white/[0.05] px-3.5 py-2.5 text-[15px] text-white outline-none transition focus:border-orchid/60";

type Route = {
  name: string; km: number | null; track: [number, number][][]; links: string[];
  /** An area delivered with no recording behind it, and why. */
  kind?: "walked" | "zone"; note?: string | null;
};

/**
 * A coverage page assembled by hand.
 *
 * Takes the files as they come — a coverage_map.html export with the walks
 * already named and measured, or raw GPX and TCX off a watch — reads them in
 * the browser, and hands back a link. The office pastes a Strava or
 * MapMyWalk address beside each walk and the client sees the same page a
 * job's own link produces.
 */
export default function NewCoveragePage() {
  // Read off the URL rather than through useSearchParams, which would drag a
  // Suspense boundary in with it for one number.
  const [editing, setEditing] = useState(0);

  const [title, setTitle] = useState("");
  const [client, setClient] = useState("");
  const [fliers, setFliers] = useState("");
  const [completeBy, setCompleteBy] = useState("");
  const [routes, setRoutes] = useState<Route[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
    setEditing(Number(new URLSearchParams(window.location.search).get("id")) || 0);
  }, []);

  useEffect(() => {
    if (!editing) { setCompleteBy((c) => c || todayAu()); return; }
    fetch(`/api/portal/admin/coverage?id=${editing}`)
      .then((r) => r.json())
      .then((v) => {
        if (!v.ok) { setMsg(v.error || "Couldn't load that page."); return; }
        setTitle(v.map.title || "");
        setClient(v.map.client_name || "");
        setFliers(v.map.fliers == null ? "" : String(v.map.fliers));
        setCompleteBy((v.map.complete_by || "").slice(0, 10));
        setRoutes(v.map.routes || []);
        setToken(v.map.token);
      })
      .catch(() => setMsg("Couldn't load that page."));
  }, [editing]);

  const link = token ? `${origin}/coverage/${token}` : "";

  /** Turn whatever was dropped in into routes, keeping any already added. */
  const take = async (files: FileList) => {
    setBusy(true);
    setMsg("");
    const found: Route[] = [];
    try {
      for (const file of Array.from(files)) {
        const text = await file.text();
        const fromHtml = /\.html?$/i.test(file.name) ? readCoverageHtml(text) : [];
        const walks = fromHtml.length
          ? fromHtml
          : [{ name: file.name.replace(/\.(gpx|tcx|html?)$/i, ""), km: null, points: readTrack(text) }];

        for (const w of walks) {
          const runs = splitOnGaps(thinTrack(w.points as TrackPoint[]));
          if (!runs.length) continue;
          found.push({
            name: w.name,
            km: Math.round(segmentsKm(runs) * 10) / 10,
            track: runs as [number, number][][],
            links: [],
          });
        }
      }
      if (!found.length) { setMsg("Nothing readable in that — expecting GPX, TCX or a coverage_map.html."); return; }
      setRoutes((prev) => [...prev, ...found]);
      setMsg(`${found.length} walk${found.length === 1 ? "" : "s"} read, ${found.reduce((t, r) => t + (r.km || 0), 0).toFixed(1)} km.`);
    } catch {
      setMsg("Couldn't read those files.");
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!title.trim()) { setMsg("Give the page a title — the client sees it at the top."); return; }
    setBusy(true);
    setMsg("");
    try {
      const r = await fetch("/api/portal/admin/coverage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: editing || undefined,
          title, clientName: client,
          fliers: fliers === "" ? null : Number(fliers),
          completeBy, routes,
        }),
      });
      const v = await r.json();
      if (!v.ok) { setMsg(v.error || "Couldn't save that."); return; }
      setToken(v.token);
      setMsg("Saved.");
    } catch {
      setMsg("Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); } catch { /* no clipboard */ }
    setTimeout(() => setCopied(false), 2600);
    try {
      const a = document.createElement("a");
      a.href = smsHref(`${title}\n${link}`);
      a.rel = "noopener";
      a.click();
    } catch {
      window.prompt("Copy this link", link);
    }
  };

  const setRoute = (i: number, patch: Partial<Route>) =>
    setRoutes((prev) => prev.map((r, n) => (n === i ? { ...r, ...patch } : r)));

  const totalKm = routes.reduce((t, r) => t + (r.km || 0), 0);

  return (
    <main className="min-h-screen bg-[#0b0713] py-8">
      <div className="mx-auto w-full max-w-3xl px-5">
        <Link href="/portal/admin" className="text-sm font-semibold text-white/45 hover:text-white">
          ← Back to dashboard
        </Link>

        <h1 className="mt-4 font-display text-[clamp(1.6rem,5vw,2.2rem)] font-extrabold text-white">
          {editing ? "Edit a coverage page" : "Build a coverage page"}
        </h1>
        <p className="mt-2 text-[14px] leading-relaxed text-white/50">
          For work that never went through a job. Drop in the GPX or TCX files, or a coverage_map.html
          export, paste the Strava links beside each walk and send the client a link.
        </p>

        <div className="mt-6 rounded-[26px] border border-white/10 bg-white/[0.04] p-5 sm:p-7">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-[13px] font-semibold text-white/50">Title</span>
              <input className={input} value={title} placeholder="Rosanna &amp; Heidelberg"
                onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-[13px] font-semibold text-white/50">Prepared for</span>
              <input className={input} value={client} placeholder="Nelson Alexander Kew"
                onChange={(e) => setClient(e.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] font-semibold text-white/50">Fliers complete</span>
              <input className={input} inputMode="numeric" value={fliers} placeholder="7500"
                onChange={(e) => setFliers(e.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] font-semibold text-white/50">Date completed by</span>
              <input type="date" className={input} value={completeBy}
                onChange={(e) => setCompleteBy(e.target.value)} />
            </label>
          </div>

          <div className="mt-5 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-[14px] font-bold text-white">The walks</p>
                <p className="text-[12px] text-white/40">
                  {routes.length
                    ? `${routes.length} walk${routes.length === 1 ? "" : "s"} · ${totalKm.toFixed(1)} km`
                    : "GPX, TCX, or a coverage_map.html export"}
                </p>
              </div>
              <label className="cursor-pointer rounded-xl border border-white/12 bg-white/[0.05] px-4 py-2.5 text-[13px] font-bold text-white/70 transition hover:bg-white/[0.1] hover:text-white">
                {busy ? "Reading…" : "Add files"}
                <input type="file" multiple accept=".gpx,.tcx,.html,.htm" className="hidden"
                  onChange={(e) => { if (e.target.files?.length) take(e.target.files); e.target.value = ""; }} />
              </label>
            </div>

            {routes.length > 0 && (
              <div className="mt-4 space-y-3">
                {routes.map((r, i) => (
                  <div key={i} className="rounded-xl border border-white/10 bg-white/[0.04] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input
                        value={r.name}
                        placeholder="What this walk covered"
                        onChange={(e) => setRoute(i, { name: e.target.value })}
                        className="min-w-0 flex-1 rounded-lg border border-white/10 bg-white/[0.05] px-3 py-1.5 text-[14px] font-semibold text-white outline-none focus:border-orchid/60"
                      />
                      <span className="text-[13px] font-bold text-white/55">
                        {r.kind === "zone" ? "Area \u2014 no recording" : `${r.km} km`}
                      </span>
                      <button onClick={() => setRoutes((p) => p.filter((_, n) => n !== i))}
                        className="text-[12px] font-semibold text-white/30 transition hover:text-rose-300">
                        Remove
                      </button>
                    </div>
                    {r.kind === "zone" ? (
                      <input
                        value={r.note || ""}
                        placeholder="What the client is told about this area"
                        onChange={(e) => setRoute(i, { note: e.target.value })}
                        className="mt-2 w-full rounded-lg border border-white/10 bg-white/[0.05] px-3 py-1.5 text-[13px] text-white outline-none focus:border-orchid/60"
                      />
                    ) : (
                      <input
                        value={r.links[0] || ""}
                        placeholder="https://www.strava.com/activities/… or mapmywalk.com/workout/…"
                        onChange={(e) => setRoute(i, { links: e.target.value.trim() ? [e.target.value.trim()] : [] })}
                        className="mt-2 w-full rounded-lg border border-white/10 bg-white/[0.05] px-3 py-1.5 text-[13px] text-white outline-none focus:border-orchid/60"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {msg && <p className="mt-4 text-[13px] font-semibold text-orchid">{msg}</p>}

          <button onClick={save} disabled={busy}
            className="mt-5 w-full rounded-2xl bg-gradient-to-r from-electric to-orchid px-6 py-4 font-display text-[15px] font-bold text-white">
            {busy ? "Saving…" : token ? "Save changes" : "Save & get the link"}
          </button>

          {token && (
            <div className="mt-5 rounded-2xl border border-emerald-400/30 bg-emerald-500/[0.08] p-4">
              <p className="break-all font-mono text-[12px] text-white/70">{link}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button onClick={send}
                  className="rounded-xl bg-gradient-to-r from-electric to-orchid px-5 py-2.5 font-display text-[13px] font-bold text-white">
                  {copied ? "Copied — opening messages" : "Send it"}
                </button>
                <a href={link} target="_blank" rel="noreferrer"
                  className="rounded-xl border border-white/15 bg-white/[0.06] px-5 py-2.5 font-display text-[13px] font-bold text-white/75 transition hover:text-white">
                  Open it
                </a>
              </div>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
