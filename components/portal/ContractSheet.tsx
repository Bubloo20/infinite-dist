"use client";

import { CONTRACT_TERMS, junkMailTerm } from "@/lib/portal/contractTerms";
import { tidyHours, clockLabel } from "@/lib/portal/text";

export type SheetDay = { start?: string; end?: string };

export type ContractSheetProps = {
  /** The work, as the agreement calls it. */
  title: string;
  contractor: string;
  area: string | null;
  leaflets: number | null;
  pay: string | null;
  minHours: string | null;
  startDate: string | null;
  dueDate: string | null;
  junkMailAllowed: boolean;
  scheduleOptional: boolean;
  schedule: Record<string, SheetDay>;
  signaturePng: string | null;
  signedDate: string | null;
  /** The office's countersignature. Null prints a signing line instead. */
  repSignature: string | null;
};

const dateAu = (d: string | null) =>
  d ? new Date(d).toLocaleDateString("en-AU", { day: "2-digit", month: "long", year: "numeric" }) : "—";

/** Schedule keys are ISO dates; show them as "Monday 11 August". */
const scheduleDay = (k: string) => {
  const d = new Date(`${k}T00:00:00`);
  return Number.isNaN(d.getTime())
    ? k
    : d.toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" });
};

/**
 * The agreement as a sheet of paper.
 *
 * What somebody downloads has to be the document, not a picture of the dark
 * page they signed on: white, A4-shaped, both signatures on it. The terms are
 * read from the same place the signing page reads them, so the copy they keep
 * cannot drift from the copy they agreed to.
 *
 * It is rendered off-screen and captured by html2canvas, so every colour here
 * is a plain one and nothing about the layout depends on the viewport. The
 * admin's printable copy at app/portal/admin/contract/[id] is the same
 * document for job-based work — keep the two saying the same things.
 */
export default function ContractSheet(p: ContractSheetProps) {
  const days = Object.entries(p.schedule || {})
    .filter(([, v]) => v?.start || v?.end)
    .sort(([a], [b]) => a.localeCompare(b));

  const span = p.startDate || p.dueDate ? `${dateAu(p.startDate)} to ${dateAu(p.dueDate)}` : "—";

  const facts: [string, string][] = [
    ["Contractor", p.contractor || "—"],
    ["Job area", p.area || "—"],
    ["Leaflet amount", p.leaflets != null ? p.leaflets.toLocaleString() : "—"],
    ["Allocated time", span],
    ["Payment amount", p.pay != null ? `$${Number(p.pay).toFixed(2)}` : "—"],
    ["Minimum hours of work", tidyHours(p.minHours) || "—"],
  ];

  return (
    <div className="w-[820px] bg-white px-12 py-12 text-ink">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/images/logo-dark.png" alt="Infinite Distribution" className="mb-8 h-14 w-auto" />
      <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">
        Independent Contractor Agreement
      </h1>
      <p className="mt-2 text-[15px] text-ink/70">
        Sarvesh Mohanrajh, operating under Infinite Distribution · ABN 66 177 274 211
      </p>
      {p.title && <p className="mt-1 text-[15px] font-semibold text-ink">{p.title}</p>}

      <div className="mt-7 grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-5">
        {facts.map(([k, v]) => (
          <div key={k}>
            <p className="text-[11px] font-bold uppercase tracking-wide text-ink/45">{k}</p>
            <p className="mt-0.5 font-semibold text-ink">{v}</p>
          </div>
        ))}
      </div>

      <h2 className="mt-8 font-display text-xl font-bold text-ink">Terms</h2>
      <ul className="mt-3 space-y-2">
        {/* This job's own rule first — it changes how the street is walked. */}
        <li className="font-semibold text-ink">{junkMailTerm(p.junkMailAllowed)}</li>
        {CONTRACT_TERMS.map((t) => (
          <li key={t} className="flex gap-3 text-[14px] leading-relaxed text-ink/80">
            <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-ink/50" />
            <span>{t}</span>
          </li>
        ))}
      </ul>

      {days.length === 0 && p.scheduleOptional && (
        <>
          <h2 className="mt-8 font-display text-xl font-bold text-ink">Agreed schedule</h2>
          <p className="mt-2 text-[15px] text-ink/70">
            No fixed schedule for this job — the drop is to be completed by the due date above.
          </p>
        </>
      )}

      {days.length > 0 && (
        <>
          <h2 className="mt-8 font-display text-xl font-bold text-ink">Agreed schedule</h2>
          <table className="mt-3 w-full border-collapse text-[14px]">
            <tbody>
              {days.map(([day, v]) => (
                <tr key={day}>
                  <td className="border border-slate-300 px-3 py-2 font-semibold">{scheduleDay(day)}</td>
                  <td className="border border-slate-300 px-3 py-2">Start: {clockLabel(v.start) || "—"}</td>
                  <td className="border border-slate-300 px-3 py-2">End: {clockLabel(v.end) || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <div className="mt-10 grid grid-cols-2 gap-8">
        <div>
          <p className="text-[13px] font-bold uppercase tracking-wide text-ink/50">Contractor signature</p>
          {p.signaturePng ? (
            /* Drawn in white on a dark pad, so it keeps its dark backing here. */
            /* eslint-disable-next-line @next/next/no-img-element */
            <img src={p.signaturePng} alt="Contractor signature"
              className="mt-2 h-24 w-full rounded border border-slate-300 bg-slate-900 object-contain p-2" />
          ) : (
            <div className="mt-2 flex h-24 items-end">
              <span className="w-full border-b border-slate-400 pb-1 text-[13px] text-ink/40">Signature</span>
            </div>
          )}
          <p className="mt-2 font-semibold text-ink">{p.contractor || "—"}</p>
          <p className="text-[14px] text-ink/70">Date: {dateAu(p.signedDate)}</p>
        </div>
        <div>
          <p className="text-[13px] font-bold uppercase tracking-wide text-ink/50">
            Infinite Distribution representative
          </p>
          {/*
            No stored countersignature prints a signing line rather than a
            blank gap, so a missing one is obvious instead of quietly handing
            somebody a contract nobody appears to have countersigned.
          */}
          {p.repSignature ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img src={p.repSignature} alt="Sarvesh Mohanrajh"
              className="mt-2 h-24 w-full object-contain object-left" />
          ) : (
            <div className="mt-2 flex h-24 items-end">
              <span className="w-full border-b border-slate-400 pb-1 text-[13px] text-ink/40">Signature</span>
            </div>
          )}
          <p className="mt-1 font-semibold text-ink">Sarvesh Mohanrajh</p>
          <p className="text-[14px] text-ink/70">Date: {dateAu(p.signedDate)}</p>
        </div>
      </div>

      <p className="mt-8 border-t border-slate-200 pt-5 text-[12px] leading-relaxed text-ink/50">
        Signed electronically through the Infinite Distribution team portal. By signing, the contractor
        confirmed they had read and agreed to these terms and that they are engaged as an independent
        subcontractor, not an employee.
      </p>
    </div>
  );
}
