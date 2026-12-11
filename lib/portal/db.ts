import crypto from "crypto";
import { sql } from "@vercel/postgres";
import { types, neonConfig } from "@neondatabase/serverless";
import { isTestName, unpackLinks, todayAu, parseHours } from "./text";
import { readStoredTrack, segmentsKm } from "./track";

export { isTestName, unpackLinks };

/**
 * Return DATE columns as plain "YYYY-MM-DD" strings.
 *
 * By default the driver hands back a JS Date at local midnight; serialising
 * that to JSON converts it to UTC, which rolls the day backwards in Melbourne
 * (UTC+10). A job completed on the 14th came back as the 13th. Dates here are
 * calendar days with no time component, so keeping them as text is both
 * correct and stable regardless of server timezone.
 */
types.setTypeParser(1082, (v: string) => v);

/**
 * Never serve a query from a cache.
 *
 * The driver talks to Neon over HTTP, and Next caches fetches by request body
 * — so the same SQL text came back with whatever it returned the first time,
 * for the life of the cache. Proved in one request: read a column, write it,
 * read it again with the same text, and the write was invisible; the same
 * query worded differently returned the truth. A row read as empty once stayed
 * empty, which for a share link means a working link that never opens again.
 *
 * Set here rather than per route because it has to hold for every query in the
 * app, and a route that forgets is a stale read nobody notices until a number
 * is wrong on a page.
 */
neonConfig.fetchFunction = (input: RequestInfo | URL, init?: RequestInit) =>
  fetch(input, { ...init, cache: "no-store" });

export type PortalUser = {
  id: number;
  full_name: string;
  name_key: string;
  bank_name: string | null;
  bank_bsb: string | null;
  bank_account: string | null;
  payid: string | null;
  password_set: boolean;
  area: string | null;
  notes: string | null;
  created_at: string;
};

export type WorkLog = {
  id: number;
  user_id: number | null;
  worker_name: string;
  job_number: string;
  started_at: string;
  ended_at: string;
  time_spent: string | null;
  leaflet_count: number | null;
  area_worked: string | null;
  amount: string | null;
  paid_on: string | null;
  paid_at: string | null;
  verified_at: string | null;
  assignment_id: number | null;
  photos: string | null;
  client_job_id: number | null;
  strava_urls: string | null;
  mapmy_urls: string | null;
  strava_status: string | null;
  strava_verified: boolean | null;
  notes: string | null;
  created_at: string;
};

export type Payment = {
  id: number;
  user_id: number;
  amount: string;
  paid_on: string | null;
  method: string | null;
  note: string | null;
  created_at: string;
};

export function dbConfigured(): boolean {
  return Boolean(process.env.POSTGRES_URL || process.env.DATABASE_URL);
}

/** Links are stored as a JSON array in a text column. */
export const packLinks = (urls: string[]) => JSON.stringify(urls.filter(Boolean));


let schemaReady: Promise<void> | null = null;

/**
 * Bump this whenever migrateSchema() changes — a new table, column or index.
 *
 * The number is what tells a fresh server that the database is already up to
 * date. Forget to raise it and your new column never gets added in production,
 * because the migration will be skipped.
 */
const SCHEMA_VERSION = 14;

/**
 * Bring the schema up to date, once per process.
 *
 * The promise is cached rather than a "done" flag: a page load fires several
 * queries at once, and with a flag that only flips at the end they each saw
 * "not ready" and re-ran all the statements in parallel. Sharing the promise
 * means the first caller migrates and the rest simply wait for it.
 */
export function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = upToDate().catch((e) => {
      schemaReady = null; // a failed migration shouldn't poison every later call
      throw e;
    });
  }
  return schemaReady;
}

/**
 * The migration is ~150 statements run one after another, and every cold server
 * used to run the lot before it would answer anything — seconds of waiting on a
 * database that was already correct, most visibly on the sign-in screen. A
 * version written down at the end turns that into a single question on all but
 * the first start after a deploy.
 */
async function upToDate(): Promise<void> {
  try {
    const r = await sql<{ value: number }>`SELECT value FROM portal_schema WHERE id = 1;`;
    if (Number(r.rows[0]?.value) >= SCHEMA_VERSION) return;
  } catch {
    // No marker table yet — this database has never been migrated.
  }

  await migrateSchema();

  // Recorded only once everything above has actually succeeded.
  await sql`CREATE TABLE IF NOT EXISTS portal_schema (id INT PRIMARY KEY, value INT NOT NULL);`;
  await sql`
    INSERT INTO portal_schema (id, value) VALUES (1, ${SCHEMA_VERSION})
    ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value;`;
}

async function migrateSchema(): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS portal_users (
      id SERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      name_key TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      bank_name TEXT,
      bank_bsb TEXT,
      bank_account TEXT,
      payid TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS work_logs (
      id SERIAL PRIMARY KEY,
      worker_name TEXT NOT NULL,
      job_number TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      time_spent TEXT,
      strava_url TEXT,
      strava_status TEXT,
      strava_verified BOOLEAN DEFAULT FALSE,
      mapmy_url TEXT,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;

  // Areas each worker covers (from the ledger's workforce list).
  await sql`ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS area TEXT;`;
  await sql`ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS notes TEXT;`;
  // False until they choose their own password, which is what keeps the
  // name-based starting password working for people who haven't yet.
  await sql`ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS password_set BOOLEAN NOT NULL DEFAULT FALSE;`;

  // Odds and ends the office sets once and every contract reads — the
  // countersignature above all. Kept in the database rather than as a file in
  // the repo so it can be changed without a deploy.
  await sql`
    CREATE TABLE IF NOT EXISTS portal_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;

  // Incremental upgrades — all safe to re-run.
  await sql`ALTER TABLE work_logs ALTER COLUMN strava_url DROP NOT NULL;`;
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS user_id INTEGER;`;
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS leaflet_count INTEGER;`;
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS area_worked TEXT;`;
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS amount NUMERIC(10,2);`;
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS paid_on DATE;`;
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;`;
  // Marked done by the worker, then checked off by the office before it's owed.
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;`;
  // Each sub-contract is its own piece of work: signed on its own, marked done
  // on its own, even when one worker holds several on the same job.
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS assignment_id INTEGER;`;
  // Optional photos on a shift, stored as a JSON array of small data URLs.
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS photos TEXT;`;
  await sql`ALTER TABLE job_contracts ADD COLUMN IF NOT EXISTS assignment_id INTEGER;`;
  // What the pay was when they put their name to it. If the sub-contract's pay
  // moves away from this, they agreed to a different number and have to say so.
  await sql`ALTER TABLE job_contracts ADD COLUMN IF NOT EXISTS agreed_pay NUMERIC(10,2);`;
  // Where their copy was sent. Someone signing by link may have no account and
  // so no address on file.
  await sql`ALTER TABLE job_contracts ADD COLUMN IF NOT EXISTS signed_email TEXT;`;
  // Agreements signed before this was recorded agreed to whatever the pay is
  // now — nothing has changed under them.
  await sql`
    UPDATE job_contracts c SET agreed_pay = a.pay
      FROM job_assignments a
     WHERE c.assignment_id = a.id AND c.agreed_pay IS NULL AND a.pay IS NOT NULL;`;

  // A tracked walk: one row per session, its trail in session_points.
  await sql`
    CREATE TABLE IF NOT EXISTS work_sessions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      job_id INTEGER,
      assignment_id INTEGER,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      ended_at TIMESTAMPTZ,
      status TEXT NOT NULL DEFAULT 'running',
      distance_m INTEGER NOT NULL DEFAULT 0,
      moving_ms BIGINT NOT NULL DEFAULT 0,
      inside_count INTEGER NOT NULL DEFAULT 0,
      outside_count INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS session_points (
      id BIGSERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL,
      lat DOUBLE PRECISION NOT NULL,
      lng DOUBLE PRECISION NOT NULL,
      accuracy REAL,
      speed REAL,
      at TIMESTAMPTZ NOT NULL,
      -- True when the phone went quiet before this point: the line is broken
      -- here rather than drawn straight across the gap.
      gap BOOLEAN NOT NULL DEFAULT FALSE
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS session_points_session ON session_points (session_id, at);`;
  await sql`ALTER TABLE job_contracts DROP CONSTRAINT IF EXISTS job_contracts_job_id_user_id_key;`;
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS job_contracts_assignment_key
      ON job_contracts (assignment_id) WHERE assignment_id IS NOT NULL;`;
  // Agreements signed before sub-contracts were separated point at the job, not
  // the piece of work. Where the worker holds exactly one on that job it's
  // unambiguous, so attach it — otherwise a fresh sub-contract would inherit a
  // signature that wasn't given for it.
  // Shifts submitted before marking-done booked the pay have no amount, so they
  // read as "still to be priced" and never reach what the worker is owed. Fill
  // them from their sub-contract; anything already priced is left alone.
  await sql`
    UPDATE work_logs w
       SET amount = a.pay
      FROM job_assignments a
     WHERE w.amount IS NULL
       AND w.paid_on IS NULL
       AND a.pay IS NOT NULL
       AND (
         w.assignment_id = a.id
         OR (w.assignment_id IS NULL
             AND w.client_job_id = a.job_id
             AND w.user_id = a.user_id
             AND (SELECT COUNT(*) FROM job_assignments x
                   WHERE x.job_id = a.job_id AND x.user_id = a.user_id) = 1)
       );`;

  // It belongs to the sub-contract that existed when it was signed — the
  // earliest one — so later additions still need signing of their own.
  await sql`
    UPDATE job_contracts c
       SET assignment_id = a.id
      FROM (
        SELECT DISTINCT ON (job_id, user_id) id, job_id, user_id
          FROM job_assignments ORDER BY job_id, user_id, id
      ) a
     WHERE c.assignment_id IS NULL
       AND a.job_id = c.job_id
       AND a.user_id = c.user_id
       AND NOT EXISTS (
         SELECT 1 FROM job_contracts d WHERE d.assignment_id = a.id
       );`;
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS strava_urls TEXT;`;
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS mapmy_urls TEXT;`;
  // Ties a worker's earnings to the agency job they were paid for.
  await sql`ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS client_job_id INTEGER;`;

  await sql`
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      amount NUMERIC(10,2) NOT NULL,
      paid_on DATE,
      method TEXT,
      note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;

  // Clients (real estate agencies etc.) and the agents inside them.
  await sql`
    CREATE TABLE IF NOT EXISTS agencies (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      price_per_leaflet NUMERIC(6,3),
      email TEXT,
      phone TEXT,
      address TEXT,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS agents (
      id SERIAL PRIMARY KEY,
      agency_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;

  /**
   * A job we do for an agency.
   *   status:  to_send (red) | out_for_delivery (orange) | completed (green)
   *   invoice: not_sent | sent | received
   */
  await sql`
    CREATE TABLE IF NOT EXISTS client_jobs (
      id SERIAL PRIMARY KEY,
      agency_id INTEGER,
      agent_id INTEGER,
      title TEXT,
      area TEXT,
      leaflet_type TEXT,
      quantity INTEGER,
      rate_per_leaflet NUMERIC(6,3),
      amount NUMERIC(10,2),
      status TEXT NOT NULL DEFAULT 'to_send',
      invoice_status TEXT NOT NULL DEFAULT 'not_sent',
      invoice_no TEXT,
      invoice_date DATE,
      picked_on DATE,
      completed_on DATE,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;

  // Marketplace + assignment fields on a job.
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS published BOOLEAN DEFAULT FALSE;`;
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS assigned_user_id INTEGER;`;
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS worker_pay NUMERIC(10,2);`;
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS allocated_time TEXT;`;
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS min_hours TEXT;`;
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS boundary TEXT;`;
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS map_center TEXT;`;
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS map_image TEXT;`;
  // Reference the office uses, and how many of the quantity are actually out.
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS job_number TEXT;`;
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS delivered_count INTEGER;`;
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS out_count INTEGER;`;
  // Typed in by hand to override what the worker statuses say. NULL = automatic.
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS out_override INTEGER;`;
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS delivered_override INTEGER;`;
  // The period an invoice bills for. Left empty it follows the last worker's
  // due date; set, it wins. Kept apart from completed_on, which tracks when the
  // job itself was finished and is used elsewhere.
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS invoice_period_on DATE;`;
  // Each agency runs its own invoice sequence, and some invoices go out with no
  // number at all.
  await sql`ALTER TABLE agencies ADD COLUMN IF NOT EXISTS invoice_seq INTEGER;`;
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS invoice_no_hidden BOOLEAN DEFAULT FALSE;`;
  // A sub-contract can carry its own traced area, separate from the whole job's.
  // A worker can hold several sub-contracts on one job — different streets,
  // different weeks — so the one-per-worker constraint had to go.
  await sql`ALTER TABLE job_assignments DROP CONSTRAINT IF EXISTS job_assignments_job_id_user_id_key;`;
  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS boundary TEXT;`;
  // The worker's own name for their piece. The job's own title is internal.
  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS title TEXT;`;
  // Whether this drop may go into letterboxes marked "No Junk Mail". It changes
  // how the run is walked, so it's set per sub-contract and told to the worker.
  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS junk_mail_allowed BOOLEAN NOT NULL DEFAULT FALSE;`;
  // Some work doesn't need the worker to commit to days in advance — a small
  // drop they'll fit in when they can. Set, the hours step is skipped and the
  // agreement doesn't ask for a schedule.
  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS schedule_optional BOOLEAN NOT NULL DEFAULT FALSE;`;
  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS map_center TEXT;`;
  /*
   * The two share links, kept as stored keys rather than signatures.
   *
   * Signed links were only ever as permanent as PORTAL_SECRET: changing the
   * secret — which you must be able to do, it is how a leak is closed — killed
   * every link that had ever been sent. A key that lives on the row outlives
   * the secret, the deploy and anything else, so a link sent to a worker keeps
   * working until the sub-contract itself is deleted.
   *
   * One each, because the two links say different things: a map link shows a
   * shape, an invite link can put somebody's name to an agreement. Sharing one
   * key would let the holder of the first derive the second.
   */
  /*
   * An agreement that belongs to no job.
   *
   * Work that never came through an agency — a one-off, a favour, someone
   * helping for a day — still wants the same terms signed. Kept in its own
   * table rather than bent into job_contracts, which hangs off a job and a
   * sub-contract that in this case do not exist.
   */
  await sql`
    CREATE TABLE IF NOT EXISTS adhoc_contracts (
      id SERIAL PRIMARY KEY,
      share_key TEXT NOT NULL,
      worker_name TEXT,
      title TEXT,
      area TEXT,
      leaflets INTEGER,
      pay NUMERIC(10,2),
      min_hours TEXT,
      start_date DATE,
      due_date DATE,
      junk_mail_allowed BOOLEAN NOT NULL DEFAULT FALSE,
      schedule_optional BOOLEAN NOT NULL DEFAULT FALSE,
      signed_name TEXT,
      signature_png TEXT,
      signed_date DATE,
      schedule TEXT,
      signed_email TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );`;

  /*
   * Who opened a page that was sent out.
   *
   * The office sends a client a link and then wonders whether it was looked
   * at. Only the pages that go to clients are recorded, never the portal or
   * anything a worker opens.
   */
  await sql`
    CREATE TABLE IF NOT EXISTS page_views (
      id SERIAL PRIMARY KEY,
      kind TEXT NOT NULL,
      page_id INTEGER NOT NULL,
      label TEXT,
      ip TEXT,
      city TEXT,
      region TEXT,
      country TEXT,
      agent TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );`;
  await sql`CREATE INDEX IF NOT EXISTS page_views_recent ON page_views (created_at DESC);`;

  /*
   * A coverage page put together by hand.
   *
   * Not every job came through the portal — plenty are a folder of GPX files
   * and an agency who wants to see where their fliers went. This holds the
   * same thing a job's page shows, assembled directly, and reaches the client
   * through the same view so they cannot tell the two apart.
   */
  await sql`
    CREATE TABLE IF NOT EXISTS coverage_maps (
      id SERIAL PRIMARY KEY,
      share_key TEXT NOT NULL,
      title TEXT,
      client_name TEXT,
      fliers INTEGER,
      complete_by DATE,
      routes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );`;

  // The whole job, shown to the agency paying for it. Its own key, so handing
  // a client the progress page never hands them a worker's signing link.
  await sql`ALTER TABLE client_jobs ADD COLUMN IF NOT EXISTS track_key TEXT;`;

  /*
   * The streets actually walked, against the area they were walked for.
   *
   * Kept on the sub-contract rather than on a shift: the office is handed a
   * route for somebody's area, and whether a shift was logged against it is a
   * separate question. The Strava link stays where it already lives, on the
   * shift, so there is still only one place to look for it.
   */
  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS gpx_track TEXT;`;
  // The recording this route came from, kept beside it. A worker logging a
  // shift still puts their link on the shift; this is the one the office is
  // handed with the file, for work that never had a shift logged against it.
  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS strava_url TEXT;`;

  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS map_key TEXT;`;
  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS invite_key TEXT;`;

  /**
   * A job split across several workers. Each sub-contract carries its own pay,
   * leaflet share and dates, so one job can run with three people on different
   * schedules. The older single-worker `assigned_user_id` still works.
   */
  await sql`
    CREATE TABLE IF NOT EXISTS job_assignments (
      id SERIAL PRIMARY KEY,
      job_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      pay NUMERIC(10,2),
      leaflet_share INTEGER,
      area_note TEXT,
      start_date DATE,
      due_date DATE,
      status TEXT NOT NULL DEFAULT 'assigned',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (job_id, user_id)
    );
  `;

  // Per-sub-contract hours, timeframe and an optional area diagram.
  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS min_hours TEXT;`;
  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS allocated_time TEXT;`;
  await sql`ALTER TABLE job_assignments ADD COLUMN IF NOT EXISTS map_image TEXT;`;

  // Workers registering interest in a published job.
  await sql`
    CREATE TABLE IF NOT EXISTS job_interest (
      id SERIAL PRIMARY KEY,
      job_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (job_id, user_id)
    );
  `;

  // A signed contractor agreement for one job.
  await sql`
    CREATE TABLE IF NOT EXISTS job_contracts (
      id SERIAL PRIMARY KEY,
      job_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      signed_name TEXT NOT NULL,
      signature_png TEXT NOT NULL,
      signed_date DATE NOT NULL,
      schedule TEXT,
      agreed BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (job_id, user_id)
    );
  `;

  // Money an agency has paid us.
  await sql`
    CREATE TABLE IF NOT EXISTS agency_payments (
      id SERIAL PRIMARY KEY,
      agency_id INTEGER NOT NULL,
      amount NUMERIC(10,2) NOT NULL,
      paid_on DATE,
      method TEXT,
      note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;

  // Revenue and non-labour expenses, so profit can be reported.
  await sql`
    CREATE TABLE IF NOT EXISTS finance_entries (
      id SERIAL PRIMARY KEY,
      kind TEXT NOT NULL,
      amount NUMERIC(12,2) NOT NULL,
      category TEXT,
      description TEXT,
      entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;

}

/* -------------------------- agencies, agents, jobs ------------------------- */

export type Agency = {
  id: number; name: string; price_per_leaflet: string | null; invoice_seq: number | null;
  email: string | null; phone: string | null; address: string | null;
  notes: string | null; created_at: string;
};
export type Agent = {
  id: number; agency_id: number; name: string;
  email: string | null; phone: string | null; notes: string | null; created_at: string;
};
export type JobStatus = "to_send" | "out_for_delivery" | "completed";
export type InvoiceStatus = "not_sent" | "sent" | "received";
export type ClientJob = {
  id: number; agency_id: number | null; agent_id: number | null;
  title: string | null; area: string | null; leaflet_type: string | null;
  quantity: number | null; rate_per_leaflet: string | null; amount: string | null;
  status: JobStatus; invoice_status: InvoiceStatus;
  invoice_no: string | null; invoice_date: string | null; invoice_no_hidden: boolean | null;
  picked_on: string | null; completed_on: string | null;
  notes: string | null; created_at: string;
  // marketplace / assignment
  published: boolean | null;
  assigned_user_id: number | null;
  worker_pay: string | null;
  allocated_time: string | null;
  min_hours: string | null;
  boundary: string | null;
  map_center: string | null;
  map_image: string | null;
  job_number: string | null;
  delivered_count: number | null;
  out_count: number | null;
  out_override: number | null;
  delivered_override: number | null;
  invoice_period_on: string | null;
  /** The key behind the client's progress link. */
  track_key: string | null;
  /** Added by the API, not stored: the link itself. */
  track_token?: string;
};
export type JobAssignment = {
  id: number; job_id: number; user_id: number;
  title: string | null;
  junk_mail_allowed: boolean;
  schedule_optional: boolean;
  /** The route walked for this piece, thinned, as [lat, lng] pairs. */
  gpx_track: string | null;
  /** Where that route can be seen — Strava, MapMyWalk or similar. */
  strava_url: string | null;
  /** The permanent keys behind the two share links. */
  map_key: string | null;
  invite_key: string | null;
  /** Added by the API, not stored: the links themselves. */
  share_token?: string;
  invite_token?: string;
  pay: string | null; leaflet_share: number | null; area_note: string | null;
  start_date: string | null; due_date: string | null;
  min_hours: string | null; allocated_time: string | null; map_image: string | null;
  boundary: string | null; map_center: string | null;
  status: string; created_at: string;
};

export type JobInterest = {
  id: number; job_id: number; user_id: number; note: string | null; created_at: string;
};
export type JobContract = {
  id: number; job_id: number; user_id: number; assignment_id: number | null; signed_name: string;
  signature_png: string; signed_date: string; schedule: string | null;
  agreed_pay: string | null;
  signed_email: string | null;
  agreed: boolean; created_at: string;
};

export type AgencyPayment = {
  id: number; agency_id: number; amount: string;
  paid_on: string | null; method: string | null; note: string | null; created_at: string;
};

export async function listAgencies(): Promise<Agency[]> {
  await ensureSchema();
  return (await sql<Agency>`SELECT * FROM agencies ORDER BY name ASC;`).rows;
}
export async function upsertAgency(a: {
  id?: number | null; name: string; pricePerLeaflet?: number | null;
  email?: string | null; phone?: string | null; address?: string | null; notes?: string | null;
  invoiceSeq?: number | null;
}) {
  await ensureSchema();
  if (a.id) {
    await sql`
      UPDATE agencies SET name=${a.name}, price_per_leaflet=${a.pricePerLeaflet ?? null},
        email=${a.email ?? null}, phone=${a.phone ?? null}, address=${a.address ?? null}, notes=${a.notes ?? null},
        invoice_seq=${a.invoiceSeq ?? null}
      WHERE id=${a.id};`;
    return a.id;
  }
  const r = await sql<{ id: number }>`
    INSERT INTO agencies (name, price_per_leaflet, email, phone, address, notes, invoice_seq)
    VALUES (${a.name}, ${a.pricePerLeaflet ?? null}, ${a.email ?? null}, ${a.phone ?? null},
            ${a.address ?? null}, ${a.notes ?? null}, ${a.invoiceSeq ?? null})
    RETURNING id;`;
  return r.rows[0].id;
}
export async function deleteAgency(id: number) {
  await ensureSchema();
  await sql`DELETE FROM agents WHERE agency_id=${id};`;
  await sql`DELETE FROM agency_payments WHERE agency_id=${id};`;
  await sql`UPDATE client_jobs SET agency_id=NULL WHERE agency_id=${id};`;
  await sql`DELETE FROM agencies WHERE id=${id};`;
}

export async function listAgents(): Promise<Agent[]> {
  await ensureSchema();
  return (await sql<Agent>`SELECT * FROM agents ORDER BY name ASC;`).rows;
}
export async function upsertAgent(a: {
  id?: number | null; agencyId: number; name: string;
  email?: string | null; phone?: string | null; notes?: string | null;
}) {
  await ensureSchema();
  if (a.id) {
    await sql`UPDATE agents SET name=${a.name}, email=${a.email ?? null}, phone=${a.phone ?? null}, notes=${a.notes ?? null} WHERE id=${a.id};`;
    return a.id;
  }
  const r = await sql<{ id: number }>`
    INSERT INTO agents (agency_id, name, email, phone, notes)
    VALUES (${a.agencyId}, ${a.name}, ${a.email ?? null}, ${a.phone ?? null}, ${a.notes ?? null})
    RETURNING id;`;
  return r.rows[0].id;
}
export async function deleteAgent(id: number) {
  await ensureSchema();
  await sql`UPDATE client_jobs SET agent_id=NULL WHERE agent_id=${id};`;
  await sql`DELETE FROM agents WHERE id=${id};`;
}

export async function listClientJobs(limit = 500): Promise<ClientJob[]> {
  await ensureSchema();
  return (await sql<ClientJob>`SELECT * FROM client_jobs ORDER BY COALESCE(completed_on, picked_on, created_at::date) DESC, id DESC LIMIT ${limit};`).rows;
}
export async function getClientJob(id: number): Promise<ClientJob | null> {
  await ensureSchema();
  return (await sql<ClientJob>`SELECT * FROM client_jobs WHERE id=${id} LIMIT 1;`).rows[0] || null;
}
export async function upsertClientJob(j: {
  id?: number | null; agencyId?: number | null; agentId?: number | null;
  title?: string | null; area?: string | null; leafletType?: string | null;
  quantity?: number | null; ratePerLeaflet?: number | null; amount?: number | null;
  status?: JobStatus; invoiceStatus?: InvoiceStatus; invoiceNo?: string | null; invoiceNoHidden?: boolean;
  invoiceDate?: string | null; pickedOn?: string | null; completedOn?: string | null; notes?: string | null;
  invoicePeriodOn?: string | null;
}) {
  await ensureSchema();
  if (j.id) {
    await sql`
      UPDATE client_jobs SET
        agency_id=${j.agencyId ?? null}, agent_id=${j.agentId ?? null}, title=${j.title ?? null},
        area=${j.area ?? null}, leaflet_type=${j.leafletType ?? null}, quantity=${j.quantity ?? null},
        rate_per_leaflet=${j.ratePerLeaflet ?? null}, amount=${j.amount ?? null},
        status=${j.status ?? "to_send"}, invoice_status=${j.invoiceStatus ?? "not_sent"},
        invoice_no=${j.invoiceNo ?? null}, invoice_date=${j.invoiceDate ?? null},
        invoice_no_hidden=${j.invoiceNoHidden ?? false},
        picked_on=${j.pickedOn ?? null}, completed_on=${j.completedOn ?? null}, notes=${j.notes ?? null},
        invoice_period_on=${j.invoicePeriodOn ?? null}
      WHERE id=${j.id};`;
    return j.id;
  }
  const r = await sql<{ id: number }>`
    INSERT INTO client_jobs
      (agency_id, agent_id, title, area, leaflet_type, quantity, rate_per_leaflet, amount,
       status, invoice_status, invoice_no, invoice_date, picked_on, completed_on, notes)
    VALUES
      (${j.agencyId ?? null}, ${j.agentId ?? null}, ${j.title ?? null}, ${j.area ?? null},
       ${j.leafletType ?? null}, ${j.quantity ?? null}, ${j.ratePerLeaflet ?? null}, ${j.amount ?? null},
       ${j.status ?? "to_send"}, ${j.invoiceStatus ?? "not_sent"}, ${j.invoiceNo ?? null},
       ${j.invoiceDate ?? null}, ${j.pickedOn ?? null}, ${j.completedOn ?? null}, ${j.notes ?? null})
    RETURNING id;`;
  return r.rows[0].id;
}
export async function deleteClientJob(id: number) {
  await ensureSchema();
  // Everything hanging off the job goes too, or it lingers on the worker's
  // dashboard and in their contracts with nothing behind it.
  await sql`DELETE FROM job_assignments WHERE job_id=${id};`;
  await sql`DELETE FROM job_interest WHERE job_id=${id};`;
  await sql`DELETE FROM job_contracts WHERE job_id=${id};`;
  await sql`UPDATE work_logs SET client_job_id = NULL WHERE client_job_id=${id};`;
  await sql`DELETE FROM client_jobs WHERE id=${id};`;
}

/* ------------------------ marketplace: interest & contracts ---------------- */

/** Published jobs with nobody assigned yet — what workers can put their hand up for. */
export async function listOpenJobs(): Promise<ClientJob[]> {
  await ensureSchema();
  return (await sql<ClientJob>`
    SELECT * FROM client_jobs
    WHERE published = TRUE AND assigned_user_id IS NULL
    ORDER BY created_at DESC LIMIT 100;`).rows;
}

export async function listJobsForWorker(userId: number): Promise<ClientJob[]> {
  await ensureSchema();
  return (await sql<ClientJob>`
    SELECT * FROM client_jobs WHERE assigned_user_id = ${userId}
    ORDER BY created_at DESC LIMIT 100;`).rows;
}

export async function listAssignments(): Promise<JobAssignment[]> {
  await ensureSchema();
  return (await sql<JobAssignment>`SELECT * FROM job_assignments ORDER BY job_id DESC, id ASC LIMIT 1000;`).rows;
}

export async function listAssignmentsForUser(userId: number): Promise<JobAssignment[]> {
  await ensureSchema();
  return (await sql<JobAssignment>`
    SELECT * FROM job_assignments WHERE user_id = ${userId} ORDER BY id DESC LIMIT 200;`).rows;
}

export async function upsertAssignment(a: {
  id?: number | null; jobId: number; userId: number; pay?: number | null;
  title?: string | null; junkMailAllowed?: boolean; scheduleOptional?: boolean;
  leafletShare?: number | null; areaNote?: string | null;
  startDate?: string | null; dueDate?: string | null; status?: string | null;
  minHours?: string | null; allocatedTime?: string | null; mapImage?: string | null;
  boundary?: string | null; mapCenter?: string | null;
}) {
  await ensureSchema();

  // With an id we're editing that exact row; without one it's a new
  // sub-contract, even if this worker already has one on the job.
  if (a.id) {
    // Handing the work to somebody else is not an edit like the others: the
    // new person hasn't agreed to anything, so whatever the last one signed
    // stops applying and it goes back to being an offer they have to accept.
    const cur = await sql<{ user_id: number }>`
      SELECT user_id FROM job_assignments WHERE id = ${a.id};`;
    const movedOn = Boolean(cur.rows[0]) && cur.rows[0].user_id !== a.userId;
    if (movedOn) {
      // Work already done can't be handed over — it's theirs, and it's the
      // record that pays them.
      const done = await sql`SELECT 1 FROM work_logs WHERE assignment_id = ${a.id} LIMIT 1;`;
      if (done.rows.length) {
        throw new Error(
          "That worker has already logged a shift on this one. Delete the shift first, or add a separate sub-contract for the new worker.",
        );
      }
    }

    const u = await sql<{ id: number }>`
      UPDATE job_assignments SET
        user_id = ${a.userId},
        status = ${movedOn ? "assigned" : (a.status || "assigned")},
        title = ${a.title ?? null}, junk_mail_allowed = ${a.junkMailAllowed ?? false},
        schedule_optional = ${a.scheduleOptional ?? false},
        pay = ${a.pay ?? null}, leaflet_share = ${a.leafletShare ?? null},
        area_note = ${a.areaNote ?? null}, start_date = ${a.startDate || null},
        due_date = ${a.dueDate || null},
        min_hours = ${a.minHours ?? null}, allocated_time = ${a.allocatedTime ?? null},
        map_image = COALESCE(${a.mapImage ?? null}, map_image),
        boundary = COALESCE(${a.boundary ?? null}, boundary),
        map_center = COALESCE(${a.mapCenter ?? null}, map_center)
      WHERE id = ${a.id}
      RETURNING id;`;
    if (u.rows[0]) {
      // The previous worker's agreement was for them, not for whoever has it now.
      if (movedOn) await sql`DELETE FROM job_contracts WHERE assignment_id = ${a.id};`;
      return u.rows[0].id;
    }
  }

  const r = await sql<{ id: number }>`
    INSERT INTO job_assignments
      (job_id, user_id, title, junk_mail_allowed, schedule_optional, pay, leaflet_share, area_note, start_date, due_date, status,
       min_hours, allocated_time, map_image, boundary, map_center)
    VALUES
      (${a.jobId}, ${a.userId}, ${a.title ?? null}, ${a.junkMailAllowed ?? false}, ${a.scheduleOptional ?? false}, ${a.pay ?? null}, ${a.leafletShare ?? null}, ${a.areaNote ?? null},
       ${a.startDate || null}, ${a.dueDate || null}, ${a.status || 'assigned'},
       ${a.minHours ?? null}, ${a.allocatedTime ?? null}, ${a.mapImage ?? null},
       ${a.boundary ?? null}, ${a.mapCenter ?? null})
    RETURNING id;`;
  return r.rows[0].id;
}

/** Accept one sub-contract. Each is taken on its own. */
export async function acceptAssignment(id: number, userId: number) {
  await ensureSchema();
  const r = await sql<{ job_id: number }>`
    UPDATE job_assignments SET status = 'accepted'
     WHERE id = ${id} AND user_id = ${userId}
    RETURNING job_id;`;
  // Accepting is what puts those leaflets out for delivery.
  if (r.rows[0]) await syncJobOutCount(r.rows[0].job_id);
}

export type AdhocContract = {
  id: number; share_key: string;
  worker_name: string | null; title: string | null; area: string | null;
  leaflets: number | null; pay: string | null; min_hours: string | null;
  start_date: string | null; due_date: string | null;
  junk_mail_allowed: boolean; schedule_optional: boolean;
  signed_name: string | null; signature_png: string | null; signed_date: string | null;
  schedule: string | null; signed_email: string | null; created_at: string;
};

export type AdhocTerms = {
  workerName?: string | null; title?: string | null; area?: string | null;
  leaflets?: number | null; pay?: number | null; minHours?: string | null;
  startDate?: string | null; dueDate?: string | null;
  junkMailAllowed?: boolean; scheduleOptional?: boolean;
};

/** A one-off agreement, and the link that opens it. Permanent, like the rest. */
export async function createAdhocContract(t: AdhocTerms): Promise<{ id: number; token: string }> {
  await ensureSchema();
  const key = crypto.randomBytes(12).toString("hex");
  const r = await sql<{ id: number }>`
    INSERT INTO adhoc_contracts
      (share_key, worker_name, title, area, leaflets, pay, min_hours,
       start_date, due_date, junk_mail_allowed, schedule_optional)
    VALUES (${key}, ${t.workerName ?? null}, ${t.title ?? null}, ${t.area ?? null},
            ${t.leaflets ?? null}, ${t.pay ?? null}, ${t.minHours ?? null},
            ${t.startDate || null}, ${t.dueDate || null},
            ${t.junkMailAllowed ?? false}, ${t.scheduleOptional ?? false})
    RETURNING id;`;
  return { id: r.rows[0].id, token: `${r.rows[0].id}-${key}` };
}

/** Which one-off agreement a link opens, compared in constant time. */
export async function readAdhocToken(token: string): Promise<number | null> {
  const [idPart, key] = String(token || "").split("-");
  const id = Number(idPart);
  if (!Number.isInteger(id) || id <= 0 || !key) return null;
  await ensureSchema();
  const r = await sql<{ k: string | null }>`
    SELECT share_key AS k FROM adhoc_contracts WHERE id = ${id};`;
  const stored = r.rows[0]?.k;
  if (!stored) return null;
  const a = Buffer.from(stored);
  const b = Buffer.from(key);
  if (a.length !== b.length) return null;
  return crypto.timingSafeEqual(a, b) ? id : null;
}

export async function getAdhocContract(id: number): Promise<AdhocContract | null> {
  await ensureSchema();
  const r = await sql<AdhocContract>`SELECT * FROM adhoc_contracts WHERE id = ${id};`;
  return r.rows[0] ?? null;
}

export async function listAdhocContracts(): Promise<AdhocContract[]> {
  await ensureSchema();
  return (await sql<AdhocContract>`
    SELECT * FROM adhoc_contracts ORDER BY id DESC LIMIT 200;`).rows;
}

/** Sign it. Refused once signed, so a link cannot be signed twice over. */
export async function signAdhocContract(id: number, v: {
  signedName: string; signaturePng: string; signedDate: string;
  schedule?: string | null; email?: string | null;
}): Promise<boolean> {
  await ensureSchema();
  const r = await sql`
    UPDATE adhoc_contracts
       SET signed_name = ${v.signedName}, signature_png = ${v.signaturePng},
           signed_date = ${v.signedDate}, schedule = ${v.schedule ?? null},
           signed_email = ${v.email ?? null}
     WHERE id = ${id} AND signed_name IS NULL;`;
  return (r.rowCount ?? 0) > 0;
}

/**
 * The link that shows an agency how their job is going.
 *
 * Minted once and kept, like the others, so a link sent to a client keeps
 * working. Separate from the sub-contract keys on purpose: this one opens a
 * read-only view of the whole job, and nothing it carries can be used to sign
 * anything or to see what anyone is paid.
 */
export async function jobTrackToken(jobId: number): Promise<string> {
  await ensureSchema();
  const r = await sql<{ track_key: string | null }>`
    SELECT track_key FROM client_jobs WHERE id = ${jobId};`;
  if (!r.rows[0]) return "";
  let key = r.rows[0].track_key;
  if (!key) {
    key = crypto.randomBytes(12).toString("hex");
    await sql`UPDATE client_jobs SET track_key = ${key} WHERE id = ${jobId} AND track_key IS NULL;`;
    const again = await sql<{ track_key: string }>`SELECT track_key FROM client_jobs WHERE id = ${jobId};`;
    key = again.rows[0]?.track_key || key;
  }
  return `${jobId}-${key}`;
}

export async function readJobTrackToken(token: string): Promise<number | null> {
  const [idPart, key] = String(token || "").split("-");
  const id = Number(idPart);
  if (!Number.isInteger(id) || id <= 0 || !key) return null;
  await ensureSchema();
  const r = await sql<{ k: string | null }>`SELECT track_key AS k FROM client_jobs WHERE id = ${id};`;
  const stored = r.rows[0]?.k;
  if (!stored) return null;
  const a = Buffer.from(stored);
  const b = Buffer.from(key);
  if (a.length !== b.length) return null;
  return crypto.timingSafeEqual(a, b) ? id : null;
}

export type TrackedArea = {
  id: number;
  name: string;
  area: string | null;
  boundary: string | null;
  leaflets: number | null;
  startDate: string | null;
  dueDate: string | null;
  status: string;
  /** Hours actually worked, from the shifts logged against this piece. */
  hours: number;
  shifts: {
    started: string; ended: string; hours: number; verified: boolean;
    leaflets: number | null;
    /** Where the walk was recorded, as the worker sent it. */
    strava: string[];
    mapmy: string[];
  }[];
  lastWorked: string | null;
  /** Every recording of this area's walk — the office's and the worker's. */
  links: string[];
  /** The streets walked — one run per unbroken stretch of signal. */
  track: [number, number][][] | null;
  /** How far that route ran. */
  km: number | null;
};

export type JobTracking = {
  jobTitle: string;
  /** The day the whole job was to be finished by. */
  completeBy: string | null;
  area: string | null;
  quantity: number | null;
  status: JobStatus;
  boundary: string | null;
  mapCenter: string | null;
  agency: string | null;
  areas: TrackedArea[];
};

const hoursBetween = (a: string | null, b: string | null) => {
  if (!a || !b) return 0;
  const ms = new Date(b).getTime() - new Date(a).getTime();
  return ms > 0 ? ms / 3_600_000 : 0;
};

/**
 * Everything an agency may see about their job, and nothing else.
 *
 * Built field by field rather than by handing back rows: the assignment row
 * carries what each worker is paid, and that is the office's business, not
 * the client's. What goes out is where the work is, when it was done and how
 * long it took.
 */
export async function getJobTracking(jobId: number): Promise<JobTracking | null> {
  await ensureSchema();
  const job = await getClientJob(jobId);
  if (!job) return null;

  const [assignments, users, logs, agencies] = await Promise.all([
    sql<JobAssignment>`SELECT * FROM job_assignments WHERE job_id = ${jobId} ORDER BY id ASC;`,
    listUsers(),
    sql<WorkLog>`SELECT * FROM work_logs WHERE client_job_id = ${jobId} ORDER BY started_at ASC;`,
    listAgencies(),
  ]);

  const nameOf = (uid: number) => users.find((u) => u.id === uid)?.full_name || "Contractor";

  const areas: TrackedArea[] = assignments.rows.map((a) => {
    const mine = logs.rows.filter((l) => l.assignment_id === a.id);
    const shifts = mine.map((l) => ({
      started: l.started_at,
      ended: l.ended_at,
      hours: parseHours(l.time_spent) || hoursBetween(l.started_at, l.ended_at),
      verified: Boolean(l.verified_at),
      leaflets: l.leaflet_count,
      strava: unpackLinks(l.strava_urls),
      mapmy: unpackLinks(l.mapmy_urls),
    }));

    const segments = readStoredTrack(a.gpx_track);
    const track = segments.length ? segments : null;
    return {
      id: a.id,
      name: a.title?.trim() || a.area_note?.trim() || nameOf(a.user_id),
      area: a.area_note,
      boundary: a.boundary,
      leaflets: a.leaflet_share,
      startDate: a.start_date,
      dueDate: a.due_date,
      status: a.status,
      hours: shifts.reduce((t, sh) => t + sh.hours, 0),
      shifts,
      lastWorked: shifts.length ? shifts[shifts.length - 1].ended : null,
      links: [
        ...(a.strava_url ? [a.strava_url] : []),
        ...shifts.flatMap((sh) => [...sh.strava, ...sh.mapmy]),
      ].filter((u, i, all) => u && all.indexOf(u) === i),
      track,
      km: track ? Math.round(segmentsKm(track) * 10) / 10 : null,
    };
  });

  const dueDates = assignments.rows.map((a) => a.due_date).filter(Boolean) as string[];
  const lastDue = dueDates.length
    ? dueDates.reduce((latest, d) => (new Date(d) > new Date(latest) ? d : latest))
    : null;

  return {
    jobTitle: job.area?.trim() || job.title?.trim() || "Leaflet distribution",
    // Set by hand on the invoice page when the run did not go as planned.
    completeBy: job.invoice_period_on || lastDue || job.completed_on,
    area: job.area,
    quantity: job.quantity,
    status: job.status,
    boundary: job.boundary,
    mapCenter: job.map_center,
    agency: agencies.find((ag) => ag.id === job.agency_id)?.name ?? null,
    areas,
  };
}

/** One walk on a hand-built coverage page. */
export type CoverageRouteRow = {
  name: string;
  km: number | null;
  track: [number, number][][];
  links: string[];
};

export type CoverageMap = {
  id: number; share_key: string;
  title: string | null; client_name: string | null;
  fliers: number | null; complete_by: string | null;
  routes: string | null; created_at: string;
};

export type CoverageInput = {
  title?: string | null; clientName?: string | null;
  fliers?: number | null; completeBy?: string | null;
  routes?: CoverageRouteRow[];
};

/** Make a coverage page, and the link that opens it. Permanent, like the rest. */
export async function createCoverageMap(c: CoverageInput): Promise<{ id: number; token: string }> {
  await ensureSchema();
  const key = crypto.randomBytes(12).toString("hex");
  const r = await sql<{ id: number }>`
    INSERT INTO coverage_maps (share_key, title, client_name, fliers, complete_by, routes)
    VALUES (${key}, ${c.title ?? null}, ${c.clientName ?? null}, ${c.fliers ?? null},
            ${c.completeBy || null}, ${JSON.stringify(c.routes ?? [])})
    RETURNING id;`;
  return { id: r.rows[0].id, token: `${r.rows[0].id}-${key}` };
}

export async function updateCoverageMap(id: number, c: CoverageInput) {
  await ensureSchema();
  await sql`
    UPDATE coverage_maps SET
      title = ${c.title ?? null}, client_name = ${c.clientName ?? null},
      fliers = ${c.fliers ?? null}, complete_by = ${c.completeBy || null},
      routes = ${JSON.stringify(c.routes ?? [])}
    WHERE id = ${id};`;
}

export async function readCoverageToken(token: string): Promise<number | null> {
  const [idPart, key] = String(token || "").split("-");
  const id = Number(idPart);
  if (!Number.isInteger(id) || id <= 0 || !key) return null;
  await ensureSchema();
  const r = await sql<{ k: string | null }>`SELECT share_key AS k FROM coverage_maps WHERE id = ${id};`;
  const stored = r.rows[0]?.k;
  if (!stored) return null;
  const a = Buffer.from(stored);
  const b = Buffer.from(key);
  if (a.length !== b.length) return null;
  return crypto.timingSafeEqual(a, b) ? id : null;
}

export async function getCoverageMap(id: number): Promise<CoverageMap | null> {
  await ensureSchema();
  const r = await sql<CoverageMap>`SELECT * FROM coverage_maps WHERE id = ${id};`;
  return r.rows[0] ?? null;
}

/** Every hand-built page, newest first, without dragging the routes along. */
export async function listCoverageMaps(): Promise<Omit<CoverageMap, "routes">[]> {
  await ensureSchema();
  return (await sql<Omit<CoverageMap, "routes">>`
    SELECT id, share_key, title, client_name, fliers, complete_by, created_at
      FROM coverage_maps ORDER BY id DESC LIMIT 200;`).rows;
}

export async function deleteCoverageMap(id: number) {
  await ensureSchema();
  await sql`DELETE FROM coverage_maps WHERE id = ${id};`;
}

/** The routes on a coverage page, or an empty list if the JSON is unusable. */
export function coverageRoutes(raw: string | null): CoverageRouteRow[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as CoverageRouteRow[]) : [];
  } catch {
    return [];
  }
}

export type PageView = {
  id: number; kind: string; page_id: number; label: string | null;
  ip: string | null; city: string | null; region: string | null; country: string | null;
  agent: string | null; created_at: string;
};

/**
 * Note that a page was opened, and say whether it is worth telling anyone.
 *
 * The same person reading for ten minutes reloads, zooms and comes back; one
 * email for each of those is a reason to stop reading the emails. A quiet
 * window per page and address means the office hears the first time somebody
 * looks, and not again until they come back another day.
 */
export async function recordPageView(v: {
  kind: string; pageId: number; label?: string | null;
  ip?: string | null; city?: string | null; region?: string | null;
  country?: string | null; agent?: string | null;
}, quietHours = 6): Promise<{ worthTelling: boolean }> {
  await ensureSchema();
  const since = new Date(Date.now() - quietHours * 3_600_000).toISOString();
  const seen = await sql<{ n: number }>`
    SELECT COUNT(*)::int AS n FROM page_views
     WHERE kind = ${v.kind} AND page_id = ${v.pageId}
       AND ip IS NOT DISTINCT FROM ${v.ip ?? null}
       AND created_at > ${since};`;
  await sql`
    INSERT INTO page_views (kind, page_id, label, ip, city, region, country, agent)
    VALUES (${v.kind}, ${v.pageId}, ${v.label ?? null}, ${v.ip ?? null},
            ${v.city ?? null}, ${v.region ?? null}, ${v.country ?? null}, ${v.agent ?? null});`;
  return { worthTelling: (seen.rows[0]?.n ?? 0) === 0 };
}

export async function listPageViews(limit = 100): Promise<PageView[]> {
  await ensureSchema();
  return (await sql<PageView>`
    SELECT * FROM page_views ORDER BY created_at DESC LIMIT ${limit};`).rows;
}

/** The two kinds of link a sub-contract can have. */
export type ShareKind = "map" | "invite";

const KEY_COLUMN: Record<ShareKind, "map_key" | "invite_key"> = {
  map: "map_key",
  invite: "invite_key",
};

/**
 * This sub-contract's permanent link keys, minting them the first time.
 *
 * Written once and never rotated, so the link in somebody's messages still
 * opens next year. Generated here rather than in SQL so the randomness is the
 * crypto kind — the link is the only thing standing between a stranger and
 * signing as this worker.
 */
export async function shareKeys(assignmentId: number): Promise<{ map: string; invite: string }> {
  await ensureSchema();
  const r = await sql<{ map_key: string | null; invite_key: string | null }>`
    SELECT map_key, invite_key FROM job_assignments WHERE id = ${assignmentId};`;
  const row = r.rows[0];
  if (!row) return { map: "", invite: "" };

  let map = row.map_key;
  let invite = row.invite_key;
  if (!map) {
    map = crypto.randomBytes(10).toString("hex");
    await sql`UPDATE job_assignments SET map_key = ${map} WHERE id = ${assignmentId} AND map_key IS NULL;`;
  }
  if (!invite) {
    invite = crypto.randomBytes(12).toString("hex");
    await sql`UPDATE job_assignments SET invite_key = ${invite} WHERE id = ${assignmentId} AND invite_key IS NULL;`;
  }
  // Re-read only if a racing request won: whoever wrote first owns the key.
  if (!row.map_key || !row.invite_key) {
    const again = await sql<{ map_key: string; invite_key: string }>`
      SELECT map_key, invite_key FROM job_assignments WHERE id = ${assignmentId};`;
    if (again.rows[0]) { map = again.rows[0].map_key; invite = again.rows[0].invite_key; }
  }
  return { map: map || "", invite: invite || "" };
}

/**
 * Which sub-contract a link opens, or null.
 *
 * Compared in constant time, and only against the column for this kind of
 * link, so a map link stays a map link however it is dressed up.
 */
export async function readShareKey(kind: ShareKind, token: string): Promise<number | null> {
  const [idPart, key] = String(token || "").split("-");
  const id = Number(idPart);
  if (!Number.isInteger(id) || id <= 0 || !key) return null;
  await ensureSchema();
  const col = KEY_COLUMN[kind];
  const r = col === "map_key"
    ? await sql<{ k: string | null }>`SELECT map_key AS k FROM job_assignments WHERE id = ${id};`
    : await sql<{ k: string | null }>`SELECT invite_key AS k FROM job_assignments WHERE id = ${id};`;
  const stored = r.rows[0]?.k;
  if (!stored) return null;
  const a = Buffer.from(stored);
  const b = Buffer.from(key);
  if (a.length !== b.length) return null;
  return crypto.timingSafeEqual(a, b) ? id : null;
}

export async function deleteAssignment(id: number) {
  await ensureSchema();
  // The agreement was for this specific piece of work, so it goes with it.
  // Left behind it becomes an agreement attached to a sub-contract that no
  // longer exists — invisible everywhere, and confusing when someone goes
  // looking for why a signed job vanished.
  const row = await sql<{ job_id: number }>`
    DELETE FROM job_assignments WHERE id = ${id} RETURNING job_id;`;
  await sql`DELETE FROM job_contracts WHERE assignment_id = ${id};`;
  // Their leaflets are no longer out with anyone.
  if (row.rows[0]) await syncJobOutCount(row.rows[0].job_id);
}

/** Jobs a worker is on, whether via a sub-contract or the single-assignee field. */
export async function listJobsForWorkerAll(userId: number): Promise<ClientJob[]> {
  await ensureSchema();
  return (await sql<ClientJob>`
    SELECT DISTINCT j.* FROM client_jobs j
    LEFT JOIN job_assignments a ON a.job_id = j.id
    WHERE j.assigned_user_id = ${userId} OR a.user_id = ${userId}
    ORDER BY j.created_at DESC LIMIT 100;`).rows;
}

export async function listInterest(): Promise<JobInterest[]> {
  await ensureSchema();
  return (await sql<JobInterest>`SELECT * FROM job_interest ORDER BY created_at DESC LIMIT 500;`).rows;
}

export async function addInterest(jobId: number, userId: number, note?: string | null) {
  await ensureSchema();
  await sql`
    INSERT INTO job_interest (job_id, user_id, note) VALUES (${jobId}, ${userId}, ${note || null})
    ON CONFLICT (job_id, user_id) DO UPDATE SET note = EXCLUDED.note;`;
}

export async function removeInterest(jobId: number, userId: number) {
  await ensureSchema();
  await sql`DELETE FROM job_interest WHERE job_id = ${jobId} AND user_id = ${userId};`;
}

export async function assignJob(jobId: number, userId: number | null) {
  await ensureSchema();
  await sql`UPDATE client_jobs SET assigned_user_id = ${userId} WHERE id = ${jobId};`;
}

export async function setJobPublished(jobId: number, published: boolean) {
  await ensureSchema();
  await sql`UPDATE client_jobs SET published = ${published} WHERE id = ${jobId};`;
}

/**
 * Leaflets allocated to workers count as out for delivery, so "yet to be
 * dispatched" drops by the same amount. Recomputed from the sub-contracts each
 * time one changes, which keeps it right when a share is edited or removed.
 */
export async function syncJobOutCount(jobId: number) {
  await ensureSchema();
  // The worker's own progress decides these two numbers.
  //
  //   out for delivery  leaflets on sub-contracts the worker has ACCEPTED and
  //                     not yet finished. Work merely offered to someone isn't
  //                     out anywhere — it's still waiting to be dispatched.
  //   completed         leaflets from work marked done AND approved. Marked
  //                     done but not yet checked stays out for delivery.
  //
  // A number typed in by hand lives in *_override and wins over both.
  await sql`
    UPDATE client_jobs j
       SET delivered_count = COALESCE((
             SELECT SUM(w.leaflet_count) FROM work_logs w
              WHERE w.client_job_id = j.id AND w.verified_at IS NOT NULL), 0),
           out_count = GREATEST(0,
             COALESCE((
               SELECT SUM(a.leaflet_share) FROM job_assignments a
                WHERE a.job_id = j.id AND a.status = 'accepted'), 0)
             - COALESCE((
               SELECT SUM(w.leaflet_count) FROM work_logs w
                WHERE w.client_job_id = j.id AND w.verified_at IS NOT NULL), 0))
     WHERE j.id = ${jobId};`;
}

/**
 * Pin one of the counts to a number typed in by hand, or pass null to hand it
 * back to the automatic calculation.
 */
export async function setJobCountOverride(
  jobId: number, which: "out" | "delivered", value: number | null,
) {
  await ensureSchema();
  if (which === "out") {
    await sql`UPDATE client_jobs SET out_override = ${value} WHERE id = ${jobId};`;
  } else {
    await sql`UPDATE client_jobs SET delivered_override = ${value} WHERE id = ${jobId};`;
  }
}

/** Worker-facing job settings: pay, time, boundary and map. */
export async function setJobProgress(jobId: number, jobNumber: string | null) {
  await ensureSchema();
  await sql`UPDATE client_jobs SET job_number = ${jobNumber} WHERE id = ${jobId};`;
}

/**
 * The job's own outline, and nothing else.
 *
 * Separate from setJobBrief, which rewrites the pay, the hours and the diagram
 * in the same statement — handing it only an outline would quietly blank the
 * rest. Drawing the overall area is something you do long after those are set.
 */
/** Attach (or clear) the route walked for a sub-contract. */
export async function setAssignmentTrack(assignmentId: number, track: string | null) {
  await ensureSchema();
  await sql`UPDATE job_assignments SET gpx_track = ${track} WHERE id = ${assignmentId};`;
}

/** The recording a route came from, as a link the client can open. */
export async function setAssignmentTrackLink(assignmentId: number, url: string | null) {
  await ensureSchema();
  await sql`UPDATE job_assignments SET strava_url = ${url} WHERE id = ${assignmentId};`;
}

export async function setJobArea(jobId: number, boundary: string | null, mapCenter: string | null) {
  await ensureSchema();
  await sql`
    UPDATE client_jobs SET boundary = ${boundary}, map_center = ${mapCenter}
     WHERE id = ${jobId};`;
}

export async function setJobBrief(jobId: number, b: {
  workerPay?: number | null; allocatedTime?: string | null; minHours?: string | null;
  boundary?: string | null; mapCenter?: string | null; mapImage?: string | null;
}) {
  await ensureSchema();
  await sql`
    UPDATE client_jobs SET
      worker_pay = ${b.workerPay ?? null},
      allocated_time = ${b.allocatedTime ?? null},
      min_hours = ${b.minHours ?? null},
      boundary = ${b.boundary ?? null},
      map_center = ${b.mapCenter ?? null},
      map_image = ${b.mapImage ?? null}
    WHERE id = ${jobId};`;
}

export async function listContracts(): Promise<JobContract[]> {
  await ensureSchema();
  return (await sql<JobContract>`SELECT * FROM job_contracts ORDER BY created_at DESC LIMIT 500;`).rows;
}

export async function getContract(jobId: number, userId: number): Promise<JobContract | null> {
  await ensureSchema();
  return (await sql<JobContract>`
    SELECT * FROM job_contracts WHERE job_id=${jobId} AND user_id=${userId} LIMIT 1;`).rows[0] || null;
}

/** The agreement for one sub-contract, if it's been signed. */
export async function getContractForAssignment(assignmentId: number): Promise<JobContract | null> {
  await ensureSchema();
  return (await sql<JobContract>`
    SELECT * FROM job_contracts WHERE assignment_id = ${assignmentId} LIMIT 1;`).rows[0] || null;
}

export async function saveContract(c: {
  jobId: number; userId: number; assignmentId?: number | null; signedName: string;
  signaturePng: string; signedDate: string; schedule?: string | null;
  agreedPay?: number | null;
  signedEmail?: string | null;
}) {
  await ensureSchema();
  // Keyed on the sub-contract, so a worker holding two on one job signs twice.
  if (c.assignmentId) {
    await sql`
      INSERT INTO job_contracts
        (job_id, user_id, assignment_id, signed_name, signature_png, signed_date, schedule, agreed_pay, signed_email, agreed)
      VALUES (${c.jobId}, ${c.userId}, ${c.assignmentId}, ${c.signedName}, ${c.signaturePng},
              ${c.signedDate}, ${c.schedule || null}, ${c.agreedPay ?? null}, ${c.signedEmail ?? null}, TRUE)
      ON CONFLICT (assignment_id) WHERE assignment_id IS NOT NULL DO UPDATE SET
        signed_name = EXCLUDED.signed_name, signature_png = EXCLUDED.signature_png,
        signed_date = EXCLUDED.signed_date, agreed_pay = EXCLUDED.agreed_pay,
        signed_email = COALESCE(EXCLUDED.signed_email, job_contracts.signed_email),
        -- Re-signing over a pay change keeps the days they already gave us.
        schedule = COALESCE(EXCLUDED.schedule, job_contracts.schedule), created_at = NOW();`;
    return;
  }
  // Older jobs with no sub-contract row keep one agreement for the job.
  const existing = await sql<{ id: number }>`
    SELECT id FROM job_contracts
     WHERE job_id = ${c.jobId} AND user_id = ${c.userId} AND assignment_id IS NULL LIMIT 1;`;
  if (existing.rows[0]) {
    await sql`
      UPDATE job_contracts SET signed_name = ${c.signedName}, signature_png = ${c.signaturePng},
        signed_date = ${c.signedDate}, agreed_pay = ${c.agreedPay ?? null},
        schedule = COALESCE(${c.schedule || null}, schedule), created_at = NOW()
       WHERE id = ${existing.rows[0].id};`;
    return;
  }
  await sql`
    INSERT INTO job_contracts (job_id, user_id, signed_name, signature_png, signed_date, schedule, agreed_pay, agreed)
    VALUES (${c.jobId}, ${c.userId}, ${c.signedName}, ${c.signaturePng}, ${c.signedDate}, ${c.schedule || null}, ${c.agreedPay ?? null}, TRUE);`;
}

/** Every agreement this worker has signed, newest first. */
export async function listContractsForUser(userId: number): Promise<JobContract[]> {
  await ensureSchema();
  return (await sql<JobContract>`
    SELECT * FROM job_contracts WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 200;`).rows;
}

export async function listAgencyPayments(): Promise<AgencyPayment[]> {
  await ensureSchema();
  return (await sql<AgencyPayment>`SELECT * FROM agency_payments ORDER BY COALESCE(paid_on, created_at::date) DESC, id DESC LIMIT 500;`).rows;
}
export async function addAgencyPayment(p: {
  agencyId: number; amount: number; paidOn?: string | null; method?: string | null; note?: string | null;
}) {
  await ensureSchema();
  const r = await sql<{ id: number }>`
    INSERT INTO agency_payments (agency_id, amount, paid_on, method, note)
    VALUES (${p.agencyId}, ${p.amount}, ${p.paidOn || null}, ${p.method || null}, ${p.note || null})
    RETURNING id;`;
  return r.rows[0].id;
}
export async function deleteAgencyPayment(id: number) {
  await ensureSchema();
  await sql`DELETE FROM agency_payments WHERE id=${id};`;
}

/* --------------------------------- finance -------------------------------- */

export type FinanceEntry = {
  id: number;
  kind: "revenue" | "expense";
  amount: string;
  category: string | null;
  description: string | null;
  entry_date: string;
  created_at: string;
};

export async function listFinanceEntries(limit = 500): Promise<FinanceEntry[]> {
  await ensureSchema();
  const r = await sql<FinanceEntry>`
    SELECT * FROM finance_entries ORDER BY entry_date DESC, id DESC LIMIT ${limit};
  `;
  return r.rows;
}

export async function addFinanceEntry(e: {
  kind: "revenue" | "expense";
  amount: number;
  category?: string | null;
  description?: string | null;
  entryDate?: string | null;
}) {
  await ensureSchema();
  const r = await sql<{ id: number }>`
    INSERT INTO finance_entries (kind, amount, category, description, entry_date)
    VALUES (${e.kind}, ${e.amount}, ${e.category || null}, ${e.description || null},
            ${e.entryDate || todayAu()})
    RETURNING id;
  `;
  return r.rows[0].id;
}

export async function deleteFinanceEntry(id: number) {
  await ensureSchema();
  await sql`DELETE FROM finance_entries WHERE id = ${id};`;
}

/* ---------------------------------- users --------------------------------- */

export const nameKey = (fullName: string) => fullName.trim().toLowerCase().replace(/\s+/g, " ");

export async function findUserByName(fullName: string) {
  await ensureSchema();
  const r = await sql<PortalUser & { password_hash: string }>`
    SELECT * FROM portal_users WHERE name_key = ${nameKey(fullName)} LIMIT 1;
  `;
  return r.rows[0] || null;
}

/** Their own password from here on; the starting one stops working. */
export async function setUserPassword(id: number, passwordHash: string) {
  await ensureSchema();
  await sql`
    UPDATE portal_users SET password_hash = ${passwordHash}, password_set = TRUE
    WHERE id = ${id};`;
}

export async function findUserById(id: number) {
  await ensureSchema();
  const r = await sql<PortalUser>`SELECT * FROM portal_users WHERE id = ${id} LIMIT 1;`;
  return r.rows[0] || null;
}

export async function createUser(fullName: string, passwordHash: string) {
  await ensureSchema();
  const r = await sql<{ id: number }>`
    INSERT INTO portal_users (full_name, name_key, password_hash)
    VALUES (${fullName.trim()}, ${nameKey(fullName)}, ${passwordHash})
    RETURNING id;
  `;
  return r.rows[0].id;
}

export async function listUsers(): Promise<PortalUser[]> {
  await ensureSchema();
  const r = await sql<PortalUser>`
    SELECT id, full_name, name_key, bank_name, bank_bsb, bank_account, payid, area, notes, created_at
    FROM portal_users ORDER BY full_name ASC;
  `;
  return r.rows;
}

export async function deleteUser(id: number) {
  await ensureSchema();
  await sql`UPDATE work_logs SET user_id = NULL WHERE user_id = ${id};`;
  await sql`DELETE FROM payments WHERE user_id = ${id};`;
  await sql`DELETE FROM job_interest WHERE user_id = ${id};`;
  await sql`UPDATE client_jobs SET assigned_user_id = NULL WHERE assigned_user_id = ${id};`;
  await sql`DELETE FROM portal_users WHERE id = ${id};`;
}

/**
 * Put the register's name in step with what someone signed.
 *
 * They sign in by name, so the key moves with it. Returns false and changes
 * nothing when the name is blank, unchanged, or already taken by somebody
 * else — a signature shouldn't be able to lock anyone out of their account.
 */
/** One of the office's saved settings — the countersignature, and so on. */
export async function getSetting(key: string): Promise<string | null> {
  await ensureSchema();
  const r = await sql<{ value: string | null }>`SELECT value FROM portal_settings WHERE key = ${key};`;
  return r.rows[0]?.value ?? null;
}

export async function setSetting(key: string, value: string | null) {
  await ensureSchema();
  await sql`
    INSERT INTO portal_settings (key, value, updated_at) VALUES (${key}, ${value}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();`;
}

/** The key the countersignature lives under. */
export const REP_SIGNATURE = "rep_signature";

export async function renameUserTo(id: number, fullName: string): Promise<boolean> {
  await ensureSchema();
  const name = (fullName || "").trim();
  if (name.length < 2) return false;

  const key = nameKey(name);
  const rows = await sql<{ id: number; name_key: string }>`
    SELECT id, name_key FROM portal_users WHERE id = ${id} OR name_key = ${key};`;
  const me = rows.rows.find((r) => r.id === id);
  if (!me || me.name_key === key) return false;              // nothing to change
  if (rows.rows.some((r) => r.id !== id)) return false;      // that name is taken

  await sql`UPDATE portal_users SET full_name = ${name}, name_key = ${key} WHERE id = ${id};`;
  return true;
}

export async function updateUserNotes(
  id: number, notes: string | null, area: string | null, fullName?: string | null,
) {
  await ensureSchema();
  const name = (fullName ?? "").trim();
  if (name) {
    // The sign-in key is derived from the name, so a rename has to move both or
    // they'd be locked out of the account.
    const key = nameKey(name);
    const clash = await sql<{ id: number }>`
      SELECT id FROM portal_users WHERE name_key = ${key} AND id <> ${id} LIMIT 1;`;
    if (clash.rows.length) throw new Error(`Someone is already on the register as "${name}".`);
    await sql`
      UPDATE portal_users SET notes = ${notes}, area = ${area}, full_name = ${name}, name_key = ${key}
       WHERE id = ${id};`;
    return;
  }
  await sql`UPDATE portal_users SET notes = ${notes}, area = ${area} WHERE id = ${id};`;
}

export async function updateUserPayDetails(
  id: number,
  d: { bankName?: string | null; bankBsb?: string | null; bankAccount?: string | null; payid?: string | null },
) {
  await ensureSchema();
  await sql`
    UPDATE portal_users SET
      bank_name = ${d.bankName ?? null},
      bank_bsb = ${d.bankBsb ?? null},
      bank_account = ${d.bankAccount ?? null},
      payid = ${d.payid ?? null}
    WHERE id = ${id};
  `;
}

/* -------------------------------- work logs ------------------------------- */

export type NewWorkLog = {
  userId: number | null;
  workerName: string;
  jobNumber: string;
  startedAt: string;
  endedAt: string;
  timeSpent?: string | null;
  leafletCount?: number | null;
  areaWorked?: string | null;
  clientJobId?: number | null;
  assignmentId?: number | null;
  photos?: string | null;
  stravaUrls: string[];
  stravaStatus?: string | null;
  stravaVerified?: boolean;
  mapmyUrls?: string[];
  notes?: string | null;
};

export async function insertWorkLog(e: NewWorkLog): Promise<number | null> {
  if (!dbConfigured()) return null;
  await ensureSchema();
  const r = await sql<{ id: number }>`
    INSERT INTO work_logs
      (user_id, worker_name, job_number, started_at, ended_at, time_spent,
       leaflet_count, area_worked, client_job_id, assignment_id, photos, strava_url, strava_urls, strava_status,
       strava_verified, mapmy_urls, notes)
    VALUES
      (${e.userId}, ${e.workerName}, ${e.jobNumber}, ${e.startedAt}, ${e.endedAt},
       ${e.timeSpent || null}, ${e.leafletCount ?? null}, ${e.areaWorked || null},
       ${e.clientJobId ?? null}, ${e.assignmentId ?? null}, ${e.photos ?? null}, ${e.stravaUrls[0] || null}, ${packLinks(e.stravaUrls)}, ${e.stravaStatus || null},
       ${e.stravaVerified ?? false}, ${packLinks(e.mapmyUrls || [])}, ${e.notes || null})
    RETURNING id;
  `;
  // Marking work done doesn't complete it — approval does — but the job's
  // figures are recounted now so nothing drifts.
  if (e.clientJobId) await syncJobOutCount(e.clientJobId);
  return r.rows[0]?.id ?? null;
}

export async function listWorkLogs(limit = 500): Promise<WorkLog[]> {
  if (!dbConfigured()) return [];
  await ensureSchema();
  const r = await sql<WorkLog>`SELECT * FROM work_logs ORDER BY created_at DESC LIMIT ${limit};`;
  return r.rows;
}

export async function listWorkLogsForUser(userId: number): Promise<WorkLog[]> {
  if (!dbConfigured()) return [];
  await ensureSchema();
  const r = await sql<WorkLog>`
    SELECT * FROM work_logs WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 300;
  `;
  return r.rows;
}

/**
 * Remove a logged shift for good.
 *
 * The job's figures are recounted afterwards, or a deleted shift would leave
 * its leaflets sitting in the completed column.
 */
export async function deleteWorkLog(id: number) {
  await ensureSchema();
  const r = await sql<{ client_job_id: number | null }>`
    DELETE FROM work_logs WHERE id = ${id} RETURNING client_job_id;`;
  const jobId = r.rows[0]?.client_job_id;
  if (jobId) await syncJobOutCount(jobId);
}

/** Admin sets what a job is worth. */
export async function setWorkLogAmount(id: number, amount: number | null) {
  await ensureSchema();
  await sql`UPDATE work_logs SET amount = ${amount} WHERE id = ${id};`;
}

/** Office signs off on the tracking; only then is the shift owed. */
export async function setWorkLogVerified(id: number, verified: boolean) {
  await ensureSchema();
  if (verified) {
    await sql`UPDATE work_logs SET verified_at = COALESCE(verified_at, NOW()) WHERE id = ${id};`;
  } else {
    await sql`UPDATE work_logs SET verified_at = NULL WHERE id = ${id};`;
  }
  // Approving the tracking is what moves those leaflets to completed.
  const r = await sql<{ client_job_id: number | null }>`
    SELECT client_job_id FROM work_logs WHERE id = ${id};`;
  const jobId = r.rows[0]?.client_job_id;
  if (jobId) await syncJobOutCount(jobId);
}

/** Admin marks a job paid (or back to unpaid with null). Stamps the moment it was paid. */
export async function setWorkLogPaid(id: number, paidOn: string | null) {
  await ensureSchema();
  if (paidOn) {
    // Stamp the moment of payment only on the transition, so the recorded time doesn't drift.
    await sql`
      UPDATE work_logs
         SET paid_on = ${paidOn}, paid_at = COALESCE(paid_at, NOW())
       WHERE id = ${id};`;
  } else {
    await sql`UPDATE work_logs SET paid_on = NULL, paid_at = NULL WHERE id = ${id};`;
  }
}

/* ------------------------------- tracking --------------------------------- */

export type WorkSession = {
  id: number; user_id: number; job_id: number | null; assignment_id: number | null;
  started_at: string; ended_at: string | null; status: string;
  distance_m: number; moving_ms: number;
  inside_count: number; outside_count: number; created_at: string;
};

export type SessionPoint = {
  lat: number; lng: number; accuracy: number | null; speed: number | null;
  at: string; gap: boolean;
};

export async function startSession(a: { userId: number; jobId: number | null; assignmentId: number | null }) {
  await ensureSchema();
  // Anything left running from a previous walk is closed off first.
  await sql`
    UPDATE work_sessions SET status = 'finished', ended_at = COALESCE(ended_at, NOW())
     WHERE user_id = ${a.userId} AND status <> 'finished';`;
  const r = await sql<{ id: number }>`
    INSERT INTO work_sessions (user_id, job_id, assignment_id)
    VALUES (${a.userId}, ${a.jobId}, ${a.assignmentId})
    RETURNING id;`;
  return r.rows[0].id;
}

export async function setSessionStatus(id: number, userId: number, status: "running" | "paused" | "finished") {
  await ensureSchema();
  if (status === "finished") {
    await sql`
      UPDATE work_sessions SET status = 'finished', ended_at = COALESCE(ended_at, NOW())
       WHERE id = ${id} AND user_id = ${userId};`;
    return;
  }
  await sql`UPDATE work_sessions SET status = ${status} WHERE id = ${id} AND user_id = ${userId};`;
}

/** Append a batch of fixes and move the running totals along. */
export async function addSessionPoints(
  sessionId: number, userId: number,
  points: SessionPoint[],
  totals: { distanceM: number; movingMs: number; inside: number; outside: number },
) {
  await ensureSchema();
  const owns = await sql<{ id: number }>`
    SELECT id FROM work_sessions WHERE id = ${sessionId} AND user_id = ${userId} LIMIT 1;`;
  if (!owns.rows[0]) throw new Error("That session isn't yours.");

  for (const p of points) {
    await sql`
      INSERT INTO session_points (session_id, lat, lng, accuracy, speed, at, gap)
      VALUES (${sessionId}, ${p.lat}, ${p.lng}, ${p.accuracy}, ${p.speed}, ${p.at}, ${p.gap});`;
  }
  await sql`
    UPDATE work_sessions
       SET distance_m = ${Math.round(totals.distanceM)}, moving_ms = ${Math.round(totals.movingMs)},
           inside_count = ${totals.inside}, outside_count = ${totals.outside}
     WHERE id = ${sessionId};`;
}

export async function getSessionForAssignment(userId: number, assignmentId: number) {
  await ensureSchema();
  return (await sql<WorkSession>`
    SELECT * FROM work_sessions
     WHERE user_id = ${userId} AND assignment_id = ${assignmentId}
     ORDER BY id DESC LIMIT 1;`).rows[0] || null;
}

export async function listSessionPoints(sessionId: number): Promise<SessionPoint[]> {
  await ensureSchema();
  return (await sql<SessionPoint>`
    SELECT lat, lng, accuracy, speed, at, gap FROM session_points
     WHERE session_id = ${sessionId} ORDER BY at LIMIT 20000;`).rows;
}

/** Every tracked walk on a job, for the office. */
export async function listSessionsForJob(jobId: number): Promise<WorkSession[]> {
  await ensureSchema();
  return (await sql<WorkSession>`
    SELECT * FROM work_sessions WHERE job_id = ${jobId} ORDER BY started_at;`).rows;
}

/* -------------------------------- payments -------------------------------- */

export async function listPayments(): Promise<Payment[]> {
  await ensureSchema();
  const r = await sql<Payment>`SELECT * FROM payments ORDER BY COALESCE(paid_on, created_at::date) DESC, id DESC LIMIT 500;`;
  return r.rows;
}

export async function listPaymentsForUser(userId: number): Promise<Payment[]> {
  await ensureSchema();
  const r = await sql<Payment>`
    SELECT * FROM payments WHERE user_id = ${userId}
    ORDER BY COALESCE(paid_on, created_at::date) DESC, id DESC LIMIT 300;
  `;
  return r.rows;
}

export async function addPayment(p: {
  userId: number;
  amount: number;
  paidOn?: string | null;
  method?: string | null;
  note?: string | null;
}) {
  await ensureSchema();
  const r = await sql<{ id: number }>`
    INSERT INTO payments (user_id, amount, paid_on, method, note)
    VALUES (${p.userId}, ${p.amount}, ${p.paidOn || null}, ${p.method || null}, ${p.note || null})
    RETURNING id;
  `;
  return r.rows[0].id;
}

export async function deletePayment(id: number) {
  await ensureSchema();
  await sql`DELETE FROM payments WHERE id = ${id};`;
}
