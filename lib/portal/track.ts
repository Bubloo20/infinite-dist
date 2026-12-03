/**
 * Reading a route off a watch.
 *
 * Strava and MapMyWalk hand out GPX; Garmin and a few others hand out TCX.
 * Both are XML carrying the same thing — a long list of fixes — so both are
 * read with a pattern rather than a parser: these files run to megabytes and
 * thousands of points, and all that is wanted from them is latitude and
 * longitude in order.
 */

const GPX = /<trkpt[^>]*\blat="(-?\d+\.?\d*)"[^>]*\blon="(-?\d+\.?\d*)"/gi;
const TCX = /<LatitudeDegrees>\s*(-?\d+\.?\d*)\s*<\/LatitudeDegrees>\s*<LongitudeDegrees>\s*(-?\d+\.?\d*)\s*<\/LongitudeDegrees>/gi;

export type TrackPoint = [number, number];

/** Metres between two fixes. Good enough over the length of a street. */
export function metresBetween(a: TrackPoint, b: TrackPoint): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Thin a route down to something a map can draw.
 *
 * A thirty-thousand-point walk is the same walk at two thousand, and the
 * difference is a page that opens. Thinned by distance rather than by taking
 * every tenth fix, so a slow corner keeps its shape and a straight run down a
 * main road stops costing anything. The last fix is always kept, or the route
 * ends short of where the person actually stopped.
 */
export function thinTrack(points: TrackPoint[], metres = 8, cap = 2500): TrackPoint[] {
  if (points.length <= 2) return points;
  const out: TrackPoint[] = [points[0]];
  for (const p of points.slice(1, -1)) {
    if (metresBetween(out[out.length - 1], p) >= metres) out.push(p);
  }
  out.push(points[points.length - 1]);
  if (out.length <= cap) return out;
  // Still too many after thinning: take an even spread, keeping both ends.
  const step = out.length / cap;
  const spread: TrackPoint[] = [];
  for (let i = 0; i < cap; i++) spread.push(out[Math.floor(i * step)]);
  spread.push(out[out.length - 1]);
  return spread;
}

/** Every fix in a GPX or TCX file, in the order they were recorded. */
export function readTrack(xml: string): TrackPoint[] {
  const pts: TrackPoint[] = [];
  for (const m of xml.matchAll(GPX)) {
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng)) pts.push([lat, lng]);
  }
  if (pts.length) return pts;
  for (const m of xml.matchAll(TCX)) {
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng)) pts.push([lat, lng]);
  }
  return pts;
}

/** How far the route ran, in kilometres. */
export function trackKm(points: TrackPoint[]): number {
  let m = 0;
  for (let i = 1; i < points.length; i++) m += metresBetween(points[i - 1], points[i]);
  return m / 1000;
}

/**
 * Break a route wherever the watch lost the plot.
 *
 * A signal drops under trees or in a stairwell and picks up again streets
 * away, and drawn as one line that becomes a long diagonal across somebody's
 * suburb — a street nobody walked, shown to the client as if they had. Split
 * at the gap and each real stretch is drawn on its own.
 *
 * Segments too short to be a delivery are dropped: a handful of fixes in a
 * car park is noise, not coverage.
 */
export function splitOnGaps(points: TrackPoint[], gapMetres = 120, keepMetres = 60): TrackPoint[][] {
  if (points.length < 2) return points.length ? [points] : [];
  const runs: TrackPoint[][] = [];
  let run: TrackPoint[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    if (metresBetween(points[i - 1], points[i]) > gapMetres) {
      runs.push(run);
      run = [points[i]];
    } else {
      run.push(points[i]);
    }
  }
  runs.push(run);
  return runs.filter((r) => r.length >= 2 && trackKm(r) * 1000 >= keepMetres);
}

/** The whole route, however many stretches it came in. */
export function segmentsKm(segments: TrackPoint[][]): number {
  return segments.reduce((t, seg) => t + trackKm(seg), 0);
}

/** Read stored track JSON, which may be one run of points or several. */
export function readStoredTrack(raw: string | null): TrackPoint[][] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v) || !v.length) return [];
    // One flat run, as the first routes were stored.
    if (typeof v[0]?.[0] === "number") return [v as TrackPoint[]];
    return (v as TrackPoint[][]).filter((seg) => Array.isArray(seg) && seg.length >= 2);
  } catch {
    return [];
  }
}

/**
 * The routes inside a coverage_map.html export.
 *
 * Those files are a standalone Leaflet page with the walks already named,
 * measured and reduced to points — everything this needs, sitting in one
 * `const parts=[…]` near the bottom. Read straight out rather than asking
 * for the original GPX files back.
 */
export function readCoverageHtml(html: string): { name: string; km: number | null; points: TrackPoint[] }[] {
  const m = /const\s+parts\s*=\s*(\[[\s\S]*?\])\s*;/.exec(html);
  if (!m) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(m[1]);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((p) => {
      const row = p as { name?: string; part?: number; km?: number; pts?: [number, number][] };
      const pts = Array.isArray(row.pts) ? row.pts.filter((q) => Array.isArray(q) && q.length === 2) : [];
      return {
        name: String(row.name ?? (row.part ? `Part ${row.part}` : "")).trim(),
        km: typeof row.km === "number" ? row.km : null,
        points: pts as TrackPoint[],
      };
    })
    .filter((r) => r.points.length > 1);
}
