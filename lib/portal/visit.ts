import { recordPageView } from "@/lib/portal/db";
import { sendMail, mailConfigured } from "@/lib/portal/mail";

/**
 * Who is at the other end of a request.
 *
 * Vercel works the location out at the edge and puts it on the headers, so
 * nothing here is sent to a third party to be looked up — the visitor's
 * address never leaves the site. City level is as fine as it gets, and that
 * is a suburb's worth of accuracy, not a street's.
 */
export function whoIsVisiting(req: Request) {
  const h = req.headers;
  const pick = (name: string) => {
    const v = h.get(name);
    if (!v) return null;
    // Vercel percent-encodes names with spaces or accents.
    try { return decodeURIComponent(v) || null; } catch { return v || null; }
  };
  return {
    // The first entry is the client; the rest are proxies along the way.
    ip: (h.get("x-forwarded-for") || "").split(",")[0].trim() || null,
    city: pick("x-vercel-ip-city"),
    region: pick("x-vercel-ip-country-region"),
    country: pick("x-vercel-ip-country"),
    agent: h.get("user-agent"),
  };
}

const where = (v: { city: string | null; region: string | null; country: string | null }) =>
  [v.city, v.region, v.country].filter(Boolean).join(", ") || "Location unknown";

/** A phone, a tablet or a computer — as much as a user agent honestly says. */
const device = (agent: string | null) => {
  const a = agent || "";
  if (/iPhone|Android.*Mobile/i.test(a)) return "Phone";
  if (/iPad|Tablet/i.test(a)) return "Tablet";
  if (!a) return "Unknown device";
  return "Computer";
};

/**
 * Record that a shared page was opened and tell the office, every time.
 *
 * Sent on the way to serving the page rather than after it, so it arrives
 * while the client still has the page open. That costs the page the length of
 * one send — the office would rather know than save the wait.
 *
 * Best effort from end to end: a client looking at their coverage must never
 * be shown an error because the office's notification failed.
 */
export async function noteVisit(
  req: Request,
  kind: "coverage" | "job",
  pageId: number,
  label: string,
): Promise<void> {
  try {
    const v = whoIsVisiting(req);
    await recordPageView({ kind, pageId, label, ...v });
    if (!mailConfigured()) return;

    await sendMail({
      subject: `Opened — ${label}`,
      html: `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f4f5f8;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#15131c">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:24px">
    <h1 style="margin:0 0 4px;font-size:19px">Somebody opened your page</h1>
    <p style="margin:0 0 18px;color:#666;font-size:14px">${esc(label)}</p>
    <table cellpadding="7" cellspacing="0" border="0" style="border-collapse:collapse;font-size:14px;width:100%">
      <tr><td style="border:1px solid #ddd;background:#fafafa"><strong>Where</strong></td>
          <td style="border:1px solid #ddd">${esc(where(v))}</td></tr>
      <tr><td style="border:1px solid #ddd;background:#fafafa"><strong>IP address</strong></td>
          <td style="border:1px solid #ddd">${esc(v.ip || "Not given")}</td></tr>
      <tr><td style="border:1px solid #ddd;background:#fafafa"><strong>Opened on</strong></td>
          <td style="border:1px solid #ddd">${esc(device(v.agent))}</td></tr>
      <tr><td style="border:1px solid #ddd;background:#fafafa"><strong>When</strong></td>
          <td style="border:1px solid #ddd">${esc(new Date().toLocaleString("en-AU", { timeZone: "Australia/Melbourne" }))}</td></tr>
    </table>
    <p style="margin:18px 0 0;color:#777;font-size:12px;line-height:1.6">
      One of these every time the page is opened. The location is worked out from the address at
      the edge of the network and is accurate to roughly a suburb.
    </p>
  </div>
</body></html>`,
    });
  } catch {
    /* telling the office is never a reason to fail serving the page */
  }
}

const esc = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
