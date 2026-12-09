import { NextResponse } from "next/server";
import { currentSession } from "@/lib/portal/auth";
import { sendSignedAgreement } from "@/lib/portal/contractNotice";
import { todayAu } from "@/lib/portal/text";
import {
  listOpenJobs, listJobsForWorkerAll, listInterest, addInterest, removeInterest,
  getContract, getContractForAssignment, saveContract, findUserById, dbConfigured, listAssignmentsForUser, renameUserTo, getClientJob,
  upsertAssignment, listWorkLogsForUser, syncJobOutCount, acceptAssignment, listContractsForUser,
} from "@/lib/portal/db";

export const dynamic = "force-dynamic";

/** Worker view: jobs open for interest, jobs assigned to me, my interest + contracts. */
export async function GET() {
  const s = currentSession();
  if (!s || !s.userId) return NextResponse.json({ ok: false, error: "Not signed in." }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ ok: true, open: [], mine: [], interest: [], contracts: [] });

  try {
    const [open, mine, allInterest, assignments, myLogs] = await Promise.all([
      listOpenJobs(), listJobsForWorkerAll(s.userId), listInterest(), listAssignmentsForUser(s.userId),
      listWorkLogsForUser(s.userId),
    ]);
    const interest = allInterest.filter((i) => i.user_id === s.userId).map((i) => i.job_id);
    const signed = await listContractsForUser(s.userId);
    // Only what the job card needs to show progress and payment state.
    const logs = myLogs.map((l) => ({
      id: l.id, jobId: l.client_job_id, jobNumber: l.job_number,
      startedAt: l.started_at, endedAt: l.ended_at, timeSpent: l.time_spent,
      assignmentId: l.assignment_id,
      leaflets: l.leaflet_count, amount: l.amount, paidOn: l.paid_on, paidAt: l.paid_at,
      verifiedAt: l.verified_at,
      areaWorked: l.area_worked, notes: l.notes,
      stravaUrls: l.strava_urls, mapmyUrls: l.mapmy_urls,
    }));
    return NextResponse.json({
      ok: true, open, mine, interest, assignments, logs,
      contracts: signed.map((c) => ({
        jobId: c.job_id, assignmentId: c.assignment_id, signedDate: c.signed_date,
        // What the pay was when they signed, so a change since is visible.
        agreedPay: c.agreed_pay,
      })),
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "Query failed." }, { status: 500 });
  }
}

/** Register/withdraw interest, or sign the contract for an assigned job. */
export async function POST(req: Request) {
  const s = currentSession();
  if (!s || !s.userId) return NextResponse.json({ ok: false, error: "Not signed in." }, { status: 401 });

  let b: Record<string, unknown> & { action?: string };
  try {
    b = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Bad request." }, { status: 400 });
  }
  const jobId = Number(b.jobId);
  if (!jobId) return NextResponse.json({ ok: false, error: "Missing job." }, { status: 400 });

  try {
    if (b.action === "interest") {
      await addInterest(jobId, s.userId, (b.note as string) || null);
      return NextResponse.json({ ok: true });
    }
    if (b.action === "withdraw") {
      await removeInterest(jobId, s.userId);
      return NextResponse.json({ ok: true });
    }
    if (b.action === "accept") {
      // Only someone actually on the job can accept it.
      const mine = await listJobsForWorkerAll(s.userId);
      const job = mine.find((j) => j.id === jobId);
      if (!job) return NextResponse.json({ ok: false, error: "That job isn't assigned to you." }, { status: 403 });

      /*
       * Accepting is signing, and this route is not the signing one.
       *
       * It used to mark the work taken on its own, which meant a job could be
       * out for delivery with nobody having agreed to anything — and most
       * easily on a job with no schedule to fill in, where there was nothing
       * between the worker and the button. Work already signed for still
       * passes through, so re-accepting an agreement is harmless.
       */
      // Each sub-contract is accepted on its own — two on the same job are two
      // separate pieces of work.
      const held = (await listAssignmentsForUser(s.userId)).filter((a) => a.job_id === jobId);
      const target = b.assignmentId ? held.find((a) => a.id === Number(b.assignmentId)) : held[0];

      /*
       * Checked against this piece, not against the job.
       *
       * Asking whether this worker has signed anything on this job would let
       * a second sub-contract ride in on the first one's signature, which is
       * how a worker ends up holding work nobody agreed terms for.
       */
      const signedAlready = target
        ? await getContractForAssignment(target.id)
        : await getContract(jobId, s.userId);
      if (!signedAlready) {
        return NextResponse.json(
          { ok: false, error: "Read the agreement and sign it — that's what takes the job." },
          { status: 409 },
        );
      }
      if (target) {
        await acceptAssignment(target.id, s.userId);
      } else {
        await upsertAssignment({
          jobId, userId: s.userId, status: "accepted",
          pay: job.worker_pay != null ? Number(job.worker_pay) : null,
          minHours: job.min_hours ?? null,
          allocatedTime: job.allocated_time ?? null,
        });
      }
      await syncJobOutCount(jobId);
      return NextResponse.json({ ok: true });
    }

    if (b.action === "sign") {
      const signaturePng = String(b.signaturePng || "");
      const signedName = String(b.signedName || "").trim();
      const signedDate = String(b.signedDate || "").trim() || todayAu();
      if (!signedName) return NextResponse.json({ ok: false, error: "Type your full name." }, { status: 400 });
      if (!signaturePng.startsWith("data:image/")) {
        return NextResponse.json({ ok: false, error: "Please draw your signature." }, { status: 400 });
      }
      if (!b.agreed) return NextResponse.json({ ok: false, error: "You must tick the agreement box." }, { status: 400 });

      // Only a worker on the job may sign.
      const mine = await listJobsForWorkerAll(s.userId);
      if (!mine.some((j) => j.id === jobId)) {
        return NextResponse.json({ ok: false, error: "That job isn't assigned to you." }, { status: 403 });
      }
      const user = await findUserById(s.userId);
      // Signing is against one sub-contract, so each is agreed separately.
      const heldNow = (await listAssignmentsForUser(s.userId)).filter((a) => a.job_id === jobId);
      const signFor = b.assignmentId
        ? heldNow.find((a) => a.id === Number(b.assignmentId))
        : heldNow.length === 1 ? heldNow[0] : null;
      await saveContract({
        jobId, userId: s.userId, assignmentId: signFor?.id ?? null,
        signedName: signedName || user?.full_name || "",
        signaturePng, signedDate,
        // Left out when they're only agreeing to a new figure — the days they
        // already gave us are kept rather than wiped.
        schedule: (b.schedule as string) || null,
        agreedPay: signFor?.pay != null ? Number(signFor.pay) : null,
      });
      /*
       * Signing is the acceptance, same as on a job link: the agreement and
       * the job being taken are one act, so neither happens without the other.
       *
       * The older jobs were put on a worker without a sub-contract row of
       * their own, and signing one of those has to make the row — the accept
       * route used to do it, and it no longer runs on its own.
       */
      if (signFor) {
        await acceptAssignment(signFor.id, s.userId);
      } else {
        const j = await getClientJob(jobId);
        await upsertAssignment({
          jobId, userId: s.userId, status: "accepted",
          pay: j?.worker_pay != null ? Number(j.worker_pay) : null,
          minHours: j?.min_hours ?? null,
          allocatedTime: j?.allocated_time ?? null,
        });
      }
      await syncJobOutCount(jobId);

      // However they wrote their name on the agreement is how they're known
      // from here on — the register was only ever the office's best guess.
      const renamed = signedName ? await renameUserTo(s.userId, signedName) : false;

      // The office hears about this one the same as one signed on a link.
      const signedJob = await getClientJob(jobId);
      const sent = await sendSignedAgreement({
        job: signedJob ?? null,
        assignment: signFor ?? null,
        signedName: signedName || user?.full_name || "",
        signedDate,
        signaturePng,
        schedule: (b.schedule as string) || null,
      });

      return NextResponse.json({
        ok: true,
        renamedTo: renamed ? signedName.trim() : null,
        emailedOffice: sent.office,
        mailConfigured: sent.configured,
      });
    }
    return NextResponse.json({ ok: false, error: "Unknown action." }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "Action failed." }, { status: 500 });
  }
}
