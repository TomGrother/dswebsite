/**
 * Order Hub data layer — a synced, read-only-for-customers copy of production
 * door data, plus the accounts and access mappings that scope who sees what.
 *
 * Uses the same engine (better-sqlite3) and the same Railway volume (DATA_DIR)
 * as the marketing-site CMS, but in its own file (orders.db) so the frequent
 * sync churn never touches News/Case Studies content.
 */
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, "orders.db"));
db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS door (
    id                     INTEGER PRIMARY KEY,
    order_id               TEXT NOT NULL,
    order_number           TEXT,
    order_ref              TEXT,
    door_ref               TEXT,
    door_type_description  TEXT,
    customer_acc_ref       TEXT NOT NULL,
    status_id              INTEGER,
    complete_program       INTEGER NOT NULL DEFAULT 0,
    complete_punch         INTEGER NOT NULL DEFAULT 0,
    complete_bend          INTEGER NOT NULL DEFAULT 0,
    complete_weld          INTEGER NOT NULL DEFAULT 0,
    complete_buff          INTEGER NOT NULL DEFAULT 0,
    complete_paint         INTEGER NOT NULL DEFAULT 0,
    complete_pack          INTEGER NOT NULL DEFAULT 0,
    date_punch             TEXT,
    date_bend              TEXT,
    date_weld              TEXT,
    date_buff              TEXT,
    date_paint             TEXT,
    date_pack              TEXT,
    date_completion        TEXT,
    date_pack_complete     TEXT,
    finish_description     TEXT,
    paint_colour_1         TEXT,
    paint_colour_2         TEXT,
    collection_date        TEXT,
    drop_date              TEXT,
    drop_time              TEXT,
    order_ack              INTEGER,
    ack_completion         TEXT,
    ack_collection         TEXT,
    updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_door_ref     ON door (customer_acc_ref);
  CREATE INDEX IF NOT EXISTS idx_door_order   ON door (order_id);
  CREATE INDEX IF NOT EXISTS idx_door_status  ON door (status_id);
  CREATE INDEX IF NOT EXISTS idx_door_window  ON door (complete_pack, date_completion);

  CREATE TABLE IF NOT EXISTS app_user (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','staff')),
    display_name  TEXT,
    is_active     INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS domain_account_map (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    domain           TEXT NOT NULL,
    customer_acc_ref TEXT NOT NULL,
    UNIQUE (domain, customer_acc_ref)
  );
  CREATE INDEX IF NOT EXISTS idx_dam_domain ON domain_account_map (domain);

  CREATE TABLE IF NOT EXISTS user_ref_override (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id          INTEGER NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
    customer_acc_ref TEXT NOT NULL,
    UNIQUE (user_id, customer_acc_ref)
  );

  CREATE TABLE IF NOT EXISTS sync_log (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    ran_at        TEXT NOT NULL DEFAULT (datetime('now')),
    rows_received INTEGER,
    rows_upserted INTEGER,
    rows_removed  INTEGER,
    status        TEXT NOT NULL,
    message       TEXT,
    source        TEXT
  );

  -- Status-change events, captured on ingest, for the daily customer digest.
  CREATE TABLE IF NOT EXISTS door_event (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    door_id               INTEGER,
    customer_acc_ref      TEXT,
    order_number          TEXT,
    door_ref              TEXT,
    door_type_description TEXT,
    event_type            TEXT NOT NULL,
    created_at            TEXT NOT NULL DEFAULT (datetime('now')),
    notified_at           TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_event_unnotified ON door_event (notified_at, customer_acc_ref);

  -- One row per day the digest ran (guards against double-send across restarts).
  CREATE TABLE IF NOT EXISTS digest_log (
    digest_date TEXT PRIMARY KEY,
    sent_at     TEXT NOT NULL DEFAULT (datetime('now')),
    recipients  INTEGER,
    events      INTEGER
  );

  -- Self-service password resets. Only the SHA-256 of the token is stored, so a
  -- DB leak can't be used to reset anyone's password. Single-use + short expiry.
  CREATE TABLE IF NOT EXISTS password_reset (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at    TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_reset_token ON password_reset (token_hash);

  -- Portal login events: one row per successful credential sign-in, for the
  -- admin "logins per day" statistics. user_id is intentionally NOT a cascading
  -- FK — deleting an account must not rewrite historical login counts — so
  -- email/role are denormalised and the row outlives the user. The day column
  -- holds the Europe/London calendar date, stamped at write time so per-day
  -- aggregation is timezone-correct regardless of the (UTC) server clock.
  CREATE TABLE IF NOT EXISTS login_event (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    email   TEXT,
    role    TEXT,
    day     TEXT NOT NULL,
    ts      TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_login_event_day ON login_event (day);

  -- Access requests from the portal "request access" form. There is no public
  -- sign-up — staff create the real accounts — so this just captures who wants
  -- one. Persisted first (before the notification email) so a request is never
  -- lost if email sending fails or the box restarts mid-send.
  CREATE TABLE IF NOT EXISTS access_request (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    company    TEXT,
    name       TEXT,
    email      TEXT,
    phone      TEXT,
    message    TEXT,
    status     TEXT NOT NULL DEFAULT 'new',
    emailed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Migration: add columns to an existing door table (deployed DBs on the volume
// were created before door_ref / stage dates existed). SQLite has no
// ADD COLUMN IF NOT EXISTS, so check first.
(function migrate() {
  const have = new Set(db.prepare("PRAGMA table_info(door)").all().map((r) => r.name));
  const add = [
    ["door_ref", "TEXT"],
    ["complete_program", "INTEGER NOT NULL DEFAULT 0"],
    ["date_punch", "TEXT"], ["date_bend", "TEXT"], ["date_weld", "TEXT"],
    ["date_buff", "TEXT"], ["date_paint", "TEXT"], ["date_pack", "TEXT"],
    ["finish_description", "TEXT"], ["paint_colour_1", "TEXT"], ["paint_colour_2", "TEXT"],
    ["date_pack_complete", "TEXT"],
    // From dbo.door_transport: the scheduled collection (the day the doors
    // leave us) and the drop date + time (the day the delivery lands).
    ["collection_date", "TEXT"], ["drop_date", "TEXT"], ["drop_time", "TEXT"],
    // Whether the door's order acknowledgement has gone to the customer, and the
    // completion and collection dates printed on it.
    ["order_ack", "INTEGER"], ["ack_completion", "TEXT"], ["ack_collection", "TEXT"],
  ];
  for (const [name, decl] of add) if (!have.has(name)) db.exec(`ALTER TABLE door ADD COLUMN ${name} ${decl}`);

  // app_user: track when the password last changed, to invalidate older sessions.
  const userCols = new Set(db.prepare("PRAGMA table_info(app_user)").all().map((r) => r.name));
  if (!userCols.has("password_changed_at")) db.exec("ALTER TABLE app_user ADD COLUMN password_changed_at TEXT");
  // Force a new customer to set their own password on first sign-in (they're
  // created with a temporary one). Existing accounts default to 0 (not forced).
  if (!userCols.has("must_change_password")) db.exec("ALTER TABLE app_user ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0");

  // Per-customer email preferences: opt-in/out + preferred UK send hour for the
  // daily updates digest and the orders snapshot. digest_watermark = highest
  // door_event id already sent to this user, so each customer gets their own
  // once-a-day digest of only what's new since their last one.
  const prefCols = [
    ["digest_enabled", "INTEGER NOT NULL DEFAULT 1"],
    ["digest_hour", "INTEGER NOT NULL DEFAULT 7"],
    ["digest_last_sent", "TEXT"],
    ["digest_watermark", "INTEGER NOT NULL DEFAULT 0"],
    ["snapshot_enabled", "INTEGER NOT NULL DEFAULT 0"],
    ["snapshot_hour", "INTEGER NOT NULL DEFAULT 8"],
    ["snapshot_last_sent", "TEXT"],
  ];
  const seedWatermark = !userCols.has("digest_watermark");
  for (const [name, decl] of prefCols) if (!userCols.has(name)) db.exec(`ALTER TABLE app_user ADD COLUMN ${name} ${decl}`);
  // First time the watermark is added, start existing customers at the current
  // max event id so the first per-user digest doesn't dump a historical backlog.
  if (seedWatermark) db.exec("UPDATE app_user SET digest_watermark = (SELECT IFNULL(MAX(id), 0) FROM door_event)");
})();

// ---- config ----------------------------------------------------------------
// RECENT_DAYS: how long a FULLY COMPLETED order stays visible after its last
// door was actually packed (date_pack_complete). Retention is per ORDER, not
// per door — the whole order drops together once it's finished and aged out.
// STALE_DAYS: hard floor — an un-packed door scheduled more than this many days
// ago drops out, so ancient never-finished work doesn't linger forever.
const RECENT_DAYS = parseInt(process.env.RECENT_DAYS || "14", 10);
const STALE_DAYS = parseInt(process.env.STALE_DAYS || "90", 10);
const RECENT_MODIFIER = `-${RECENT_DAYS} days`;
const STALE_MODIFIER = `-${STALE_DAYS} days`;

// Production status_id semantics (confirmed with the business):
//   1 Active, 2 Query (shown as Active), 3 Complete, 4 Cancelled (hidden),
//   5 On Hold, 6 Removed (hidden).
const HIDDEN_STATUSES = [4, 6];
const STATUS = {
  1: { label: "Active", tone: "active" },
  2: { label: "Active", tone: "active" },
  3: { label: "Complete", tone: "complete" },
  5: { label: "On Hold", tone: "hold" },
};
// Accounts that see no dates on a door until it is off hold and its order
// acknowledgement has gone to them, so the portal never shows a date before the
// acknowledgement does (Secure Exit, Tom, 10 Dec 2026).
const DATES_AFTER_ACK = new Set(["SECEXIT"]);
// Programming (CNC/punch programming) is the first production step — every door
// is programmed before it's punched.
const STAGES = ["program", "punch", "bend", "weld", "buff", "paint", "pack"];

// A door counts as "done" when it's packed OR its status is Complete (3).
// A door is in the hub window when it isn't cancelled/removed AND either:
//   - it's not done, and isn't ancient (scheduled within STALE_DAYS), or
//   - it IS done, and its ORDER either still has live work, or the order's last
//     actual completion was within RECENT_DAYS.
// Retention is per ORDER so a finished order disappears as a whole, RECENT_DAYS
// after its final door was packed — not door-by-door on scheduled dates.
// Door types that aren't manufactured doors (service lines) — never store or
// show these. Matched case- and whitespace-insensitively. Defined before the
// window rules because the order-level subqueries below must apply the same
// guard: a service line sitting in orders.db must not hold an order open or
// skew its completion date.
const EXCLUDED_TYPES = new Set(["standard installation"]);
const isExcludedType = (t) => t != null && EXCLUDED_TYPES.has(String(t).trim().toLowerCase());
const EXCLUDED_LIST = [...EXCLUDED_TYPES].map((t) => `'${t.replace(/'/g, "''")}'`).join(", ");
// `a` is "" for the outer row, or an alias prefix like "d2.".
const notExcludedType = (a) =>
  `(${a}door_type_description IS NULL OR LOWER(TRIM(${a}door_type_description)) NOT IN (${EXCLUDED_LIST}))`;
// Read-time guard so any excluded rows already sitting in orders.db are hidden
// immediately (a snapshot sync also deletes them at source, but that may not
// have run yet). Applied to every customer/admin query via buildWhere.
const EXCLUDE_TYPE_SQL = notExcludedType("");

const doneFor = (a) => `(${a}complete_pack = 1 OR IFNULL(${a}status_id, 1) = 3)`;
const DONE_SQL = doneFor("");
// Completion stamp for a door: the real packed date, falling back to the
// scheduled date for legacy rows that predate date_pack_complete.
const DONE_AT_SQL = "COALESCE(date_pack_complete, date_completion)";
// Does this door's order still have at least one live (not done, not ancient) door?
const ORDER_LIVE_SQL =
  `EXISTS (SELECT 1 FROM door d2 WHERE d2.order_id = door.order_id ` +
  `AND IFNULL(d2.status_id, 1) NOT IN (${HIDDEN_STATUSES.join(",")}) ` +
  `AND ${notExcludedType("d2.")} ` +
  `AND NOT ${doneFor("d2.")} ` +
  `AND (d2.date_completion IS NULL OR d2.date_completion >= date('now', @stale)))`;
// When did the LAST FINISHED door on this order actually complete? Only finished
// doors count, so an un-packed door's (scheduled) date can't inflate it. NULL
// when the order carries no completion date at all — such an order is KEPT, not
// deleted: we can't age out what we can't date.
const ORDER_DONE_AT_SQL =
  `(SELECT MAX(COALESCE(d3.date_pack_complete, d3.date_completion)) FROM door d3 ` +
  `WHERE d3.order_id = door.order_id ` +
  `AND IFNULL(d3.status_id, 1) NOT IN (${HIDDEN_STATUSES.join(",")}) ` +
  `AND ${notExcludedType("d3.")} ` +
  `AND ${doneFor("d3.")})`;
const WINDOW_SQL =
  `IFNULL(status_id, 1) NOT IN (${HIDDEN_STATUSES.join(",")}) AND (` +
  `(NOT ${DONE_SQL} AND (date_completion IS NULL OR date_completion >= date('now', @stale))) ` +
  `OR (${DONE_SQL} AND (${ORDER_LIVE_SQL} ` +
  `OR ${ORDER_DONE_AT_SQL} IS NULL OR ${ORDER_DONE_AT_SQL} >= date('now', @recent)))` +
  `)`;

// Free/shared email domains must never scope by domain — two unrelated
// customers on gmail would otherwise see each other. These are blocked from the
// mapping table; such users must be given explicit per-user ref overrides.
const GENERIC_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk",
  "live.com", "live.co.uk", "yahoo.com", "yahoo.co.uk", "ymail.com", "icloud.com",
  "me.com", "aol.com", "btinternet.com", "msn.com", "gmx.com", "gmx.co.uk",
  "proton.me", "protonmail.com", "sky.com", "talktalk.net", "virginmedia.com",
]);
const isGenericDomain = (d) => GENERIC_DOMAINS.has(String(d || "").toLowerCase());

function domainOf(email) {
  return String(email || "").toLowerCase().split("@")[1] || "";
}

// ---- access scoping (enforced server-side on every customer query) ---------
/**
 * The set of customer_acc_ref a user may see.
 *   staff              -> null  (meaning: everything)
 *   customer w/ overrides -> exactly those refs
 *   customer, no overrides -> refs mapped to their email domain
 * A customer with no resolvable refs gets [] and therefore sees nothing.
 */
function allowedRefsForUser(user) {
  if (!user) return [];
  if (user.role === "staff") return null;
  const overrides = db
    .prepare("SELECT customer_acc_ref FROM user_ref_override WHERE user_id = ?")
    .all(user.id)
    .map((r) => r.customer_acc_ref);
  if (overrides.length) return overrides;
  const domain = domainOf(user.email);
  if (isGenericDomain(domain)) return []; // generic domains never scope by domain
  return db
    .prepare("SELECT customer_acc_ref FROM domain_account_map WHERE domain = ?")
    .all(domain)
    .map((r) => r.customer_acc_ref);
}

// ---- reads -----------------------------------------------------------------
function mapDoor(row) {
  const all = STAGES.map((s) => ({
    key: s,
    done: !!row["complete_" + s],
    date: row["date_" + s] || null,
  }));
  // Programming (no stage date) is the universal first step — always shown. A
  // door can't be manufactured without being programmed first, so treat it as
  // done whenever any later stage has started (keeps the tracker monotonic and
  // avoids a "punched but not programmed" gap on legacy rows).
  const program = all.find((s) => s.key === "program");
  if (program && !program.done) program.done = all.some((s) => s.key !== "program" && s.done);
  // Manufacturing stages appear only when they're part of this door's route
  // (they have a stage date); if none do, fall back to the full route so we
  // never render an empty tracker.
  const mfg = all.filter((s) => s.key !== "program");
  let mfgStages = mfg.filter((s) => s.date);
  if (mfgStages.length === 0) mfgStages = mfg;
  const stages = [...(program ? [program] : []), ...mfgStages];
  const packedCount = stages.filter((s) => s.done).length;
  const status = STATUS[row.status_id] || { label: "Active", tone: "active" };
  // Why a DATES_AFTER_ACK account doesn't see this door's dates yet: "hold" (on
  // hold) or "ack" (its order acknowledgement hasn't gone out); null = show them.
  // order_ack null = an older sync that doesn't send the flag: dates show as before.
  const ackRule = DATES_AFTER_ACK.has(String(row.customer_acc_ref || "").trim().toUpperCase());
  const datesHeld = !ackRule ? null : row.status_id === 5 ? "hold" : row.order_ack === 0 ? "ack" : null;
  return {
    ...row,
    datesHeld,
    onHold: row.status_id === 5,
    statusLabel: status.label,
    statusTone: status.tone,
    stages,
    packed: !!row.complete_pack,
    progress: packedCount,
  };
}

// One collection / delivery for the whole order when every door (on-hold doors
// aside, as they have no meaningful dates) shares it; otherwise "varies" and
// each door shows its own.
function sharedDate(doors, value) {
  const live = doors.filter((d) => !d.onHold && !d.datesHeld);
  const vals = live.map(value);
  if (!vals.some(Boolean)) return { value: null, varies: false };
  const same = vals.every((v) => v === vals[0]);
  return same ? { value: vals[0], varies: false } : { value: null, varies: true };
}

function transportSummary(doors) {
  const collection = sharedDate(doors, (d) => d.collection_date || null);
  const drop = sharedDate(doors, (d) => (d.drop_date ? `${d.drop_date}|${d.drop_time || ""}` : null));
  const [dropDate, dropTime] = drop.value ? drop.value.split("|") : [null, null];
  return {
    collection_date: collection.value,
    collectionVaries: collection.varies,
    drop_date: dropDate,
    drop_time: dropTime || null,
    dropVaries: drop.varies,
  };
}

function rowsToOrders(rows) {
  const byOrder = new Map();
  for (const r of rows) {
    const d = mapDoor(r);
    if (!byOrder.has(r.order_id)) {
      byOrder.set(r.order_id, {
        order_id: r.order_id,
        order_number: r.order_number,
        order_ref: r.order_ref,
        doors: [],
      });
    }
    byOrder.get(r.order_id).doors.push(d);
  }
  // Per-order summary + newest-first sort key
  const orders = [...byOrder.values()].map((o) => {
    const total = o.doors.length;
    const packed = o.doors.filter((d) => d.packed).length;
    const onHold = o.doors.filter((d) => d.onHold).length;
    const allPacked = packed === total && total > 0;
    // sort key: soonest outstanding scheduled date first; else latest date
    const dates = o.doors.map((d) => d.date_completion).filter(Boolean).sort();
    return {
      ...o,
      total,
      packed,
      onHold,
      allPacked,
      complete: o.doors.every((d) => d.status_id === 3),
      transport: transportSummary(o.doors),
      awaitingAck: o.doors.filter((d) => d.datesHeld === "ack").length,
      datesOnHold: o.doors.some((d) => d.datesHeld === "hold"),
      summary: `${packed} of ${total} doors packed`,
      sortDate: dates.length ? dates[dates.length - 1] : "",
    };
  });
  // Active/most-recent first: not-fully-packed before packed, then by date desc
  orders.sort((a, b) => {
    if (a.allPacked !== b.allPacked) return a.allPacked ? 1 : -1;
    return (b.sortDate || "").localeCompare(a.sortDate || "");
  });
  return orders;
}

function buildWhere(extra, params) {
  const clauses = [WINDOW_SQL, EXCLUDE_TYPE_SQL];
  params.recent = RECENT_MODIFIER;
  params.stale = STALE_MODIFIER;
  if (extra) clauses.push(extra);
  return clauses.join(" AND ");
}

/** Orders visible to a customer/staff user, optionally filtered by search text. */
function ordersForUser(user, opts = {}) {
  const refs = allowedRefsForUser(user);
  if (refs !== null && refs.length === 0) return [];
  const params = {};
  let extra = "";
  if (refs !== null) {
    const ph = refs.map((_, i) => "@r" + i);
    refs.forEach((r, i) => (params["r" + i] = r));
    extra = `customer_acc_ref IN (${ph.join(",")})`;
  }
  const rows = queryDoors(buildWhere(extra, params), params, opts);
  return rowsToOrders(rows);
}

/** Admin: every in-window order, with optional structured filters. */
function ordersForAdmin(opts = {}) {
  const params = {};
  const extra = [];
  if (opts.acc_ref) { extra.push("customer_acc_ref = @acc"); params.acc = opts.acc_ref; }
  if (opts.door_type) { extra.push("door_type_description LIKE @dt"); params.dt = `%${opts.door_type}%`; }
  if (opts.on_hold) { extra.push("status_id = 5"); }
  if (opts.stage && STAGES.includes(opts.stage)) { extra.push(`complete_${opts.stage} = 1`); }
  const rows = queryDoors(buildWhere(extra.join(" AND "), params), params, opts);
  return rowsToOrders(rows);
}

function queryDoors(where, params, opts) {
  let sql = `SELECT * FROM door WHERE ${where}`;
  if (opts.search) {
    sql += ` AND (order_number LIKE @q OR order_ref LIKE @q OR order_id LIKE @q)`;
    params.q = `%${opts.search}%`;
  }
  sql += ` ORDER BY order_id, id`;
  return db.prepare(sql).all(params);
}

/** A single order a user is allowed to see (scoping re-checked here). */
function orderForUser(user, orderId) {
  const orders = ordersForUser(user, {});
  return orders.find((o) => String(o.order_id) === String(orderId)) || null;
}

// ---- ingest (called by the secured API from the internal sync script) ------
const upsertStmt = db.prepare(`
  INSERT INTO door (id, order_id, order_number, order_ref, door_ref, door_type_description,
                    customer_acc_ref, status_id, complete_program, complete_punch, complete_bend,
                    complete_weld, complete_buff, complete_paint, complete_pack,
                    date_punch, date_bend, date_weld, date_buff, date_paint, date_pack,
                    date_completion, date_pack_complete, finish_description, paint_colour_1, paint_colour_2,
                    collection_date, drop_date, drop_time, order_ack, ack_completion, ack_collection, updated_at)
  VALUES (@id, @order_id, @order_number, @order_ref, @door_ref, @door_type_description,
          @customer_acc_ref, @status_id, @complete_program, @complete_punch, @complete_bend,
          @complete_weld, @complete_buff, @complete_paint, @complete_pack,
          @date_punch, @date_bend, @date_weld, @date_buff, @date_paint, @date_pack,
          @date_completion, @date_pack_complete, @finish_description, @paint_colour_1, @paint_colour_2,
          @collection_date, @drop_date, @drop_time, @order_ack, @ack_completion, @ack_collection, datetime('now'))
  ON CONFLICT(id) DO UPDATE SET
    order_id=excluded.order_id, order_number=excluded.order_number,
    order_ref=excluded.order_ref, door_ref=excluded.door_ref,
    door_type_description=excluded.door_type_description,
    customer_acc_ref=excluded.customer_acc_ref, status_id=excluded.status_id,
    complete_program=excluded.complete_program,
    complete_punch=excluded.complete_punch, complete_bend=excluded.complete_bend,
    complete_weld=excluded.complete_weld, complete_buff=excluded.complete_buff,
    complete_paint=excluded.complete_paint, complete_pack=excluded.complete_pack,
    date_punch=excluded.date_punch, date_bend=excluded.date_bend,
    date_weld=excluded.date_weld, date_buff=excluded.date_buff,
    date_paint=excluded.date_paint, date_pack=excluded.date_pack,
    date_completion=excluded.date_completion,
    date_pack_complete=excluded.date_pack_complete,
    finish_description=excluded.finish_description,
    paint_colour_1=excluded.paint_colour_1, paint_colour_2=excluded.paint_colour_2,
    collection_date=excluded.collection_date, drop_date=excluded.drop_date, drop_time=excluded.drop_time,
    order_ack=excluded.order_ack, ack_completion=excluded.ack_completion, ack_collection=excluded.ack_collection,
    updated_at=datetime('now')
`);

const b = (v) => (v ? 1 : 0);
// Transport dates arrive as YYYY-MM-DD and the drop time as HH:MM; anything else
// (or a time with no drop date) is stored as unknown rather than shown wrongly.
const isoDay = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const hhmm = (v) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) && v !== "00:00" ? v : null);

// Event capture: statements for detecting notable status changes on ingest.
const prevStmt = db.prepare("SELECT complete_pack, status_id FROM door WHERE id = ?");
const insertEventStmt = db.prepare(
  `INSERT INTO door_event (door_id, customer_acc_ref, order_number, door_ref, door_type_description, event_type)
   VALUES (@door_id, @customer_acc_ref, @order_number, @door_ref, @door_type_description, @event_type)`
);
const HOLD = 5;
// Given a door's previous stored row (or undefined) and its incoming values,
// return the notable event type, or null. baselineExisted suppresses "added"
// spam on the very first population of an empty hub.
function detectEvent(prev, packNow, statusNow, baselineExisted) {
  if (!prev) return baselineExisted ? "added" : null;
  if (!prev.complete_pack && packNow) return "packed";
  const wasHold = prev.status_id === HOLD, isHold = statusNow === HOLD;
  if (!wasHold && isHold) return "on_hold";
  if (wasHold && !isHold && !HIDDEN_STATUSES.includes(statusNow)) return "resumed";
  return null;
}

/**
 * Idempotent ingest. `snapshot: true` means the payload is the full current
 * in-window set, so any door.id not present is deleted (keeps the hub trimmed).
 * Returns counts for the sync log.
 */
const ingestDoors = db.transaction((doors, { snapshot = false } = {}) => {
  // Drop excluded service lines up front so they're never upserted, and (in
  // snapshot mode) so any already-stored ones fall out of the keep-set below.
  doors = doors.filter((d) => !isExcludedType(d.door_type_description));
  const baselineExisted = db.prepare("SELECT COUNT(*) AS n FROM door").get().n > 0;
  let upserted = 0;
  for (const d of doors) {
    // Capture the pre-image before upserting so we can detect transitions.
    const prev = prevStmt.get(Number(d.id));
    const statusNow = d.status_id == null ? null : Number(d.status_id);
    const evt = detectEvent(prev, !!b(d.complete_pack), statusNow, baselineExisted);
    if (evt) {
      insertEventStmt.run({
        door_id: Number(d.id),
        customer_acc_ref: String(d.customer_acc_ref),
        order_number: d.order_number == null ? null : String(d.order_number),
        door_ref: d.door_ref == null ? null : String(d.door_ref),
        door_type_description: d.door_type_description || null,
        event_type: evt,
      });
    }
    upsertStmt.run({
      id: d.id,
      order_id: String(d.order_id),
      order_number: d.order_number == null ? null : String(d.order_number),
      order_ref: d.order_ref == null ? null : String(d.order_ref),
      door_ref: d.door_ref == null ? null : String(d.door_ref),
      door_type_description: d.door_type_description || null,
      customer_acc_ref: String(d.customer_acc_ref),
      status_id: d.status_id == null ? null : Number(d.status_id),
      complete_program: b(d.complete_program),
      complete_punch: b(d.complete_punch), complete_bend: b(d.complete_bend),
      complete_weld: b(d.complete_weld), complete_buff: b(d.complete_buff),
      complete_paint: b(d.complete_paint), complete_pack: b(d.complete_pack),
      date_punch: d.date_punch || null, date_bend: d.date_bend || null,
      date_weld: d.date_weld || null, date_buff: d.date_buff || null,
      date_paint: d.date_paint || null, date_pack: d.date_pack || null,
      date_completion: d.date_completion || null,
      date_pack_complete: d.date_pack_complete || null,
      finish_description: d.finish_description || null,
      paint_colour_1: d.paint_colour_1 || null,
      paint_colour_2: d.paint_colour_2 || null,
      collection_date: isoDay(d.collection_date),
      drop_date: isoDay(d.drop_date),
      drop_time: isoDay(d.drop_date) ? hhmm(d.drop_time) : null,
      // null = an older sync that doesn't send it (unknown), not "not sent"
      order_ack: d.order_ack == null ? null : b(d.order_ack),
      ack_completion: isoDay(d.ack_completion),
      ack_collection: isoDay(d.ack_collection),
    });
    upserted++;
  }
  let removed = 0;
  if (snapshot) {
    const keep = new Set(doors.map((d) => Number(d.id)));
    const all = db.prepare("SELECT id FROM door").all().map((r) => r.id);
    const del = db.prepare("DELETE FROM door WHERE id = ?");
    for (const id of all) if (!keep.has(id)) { del.run(id); removed++; }
  }
  return { upserted, removed };
});

// Delete rows that have aged out of the window (belt-and-braces trim).
// opts.recentDays / opts.staleDays let the sync pass ITS retention settings, so
// the hub never prunes TIGHTER than the sync uploads — otherwise rows flap
// (deleted here, re-added by the next snapshot). We take the looser of the two.
function pruneAgedOut(opts = {}) {
  const num = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  const recent = `-${Math.max(num(opts.recentDays), RECENT_DAYS)} days`;
  const stale = `-${Math.max(num(opts.staleDays), STALE_DAYS)} days`;
  let changes = 0;
  // 1. Cancelled / removed doors, and service lines, never belong here.
  changes += db
    .prepare(`DELETE FROM door WHERE IFNULL(status_id, 1) IN (${HIDDEN_STATUSES.join(",")})`)
    .run().changes;
  changes += db.prepare(`DELETE FROM door WHERE NOT ${EXCLUDE_TYPE_SQL}`).run().changes;
  // 2. Ancient un-finished doors (never packed, long past their scheduled date).
  changes += db
    .prepare(
      `DELETE FROM door WHERE NOT ${DONE_SQL} AND date_completion IS NOT NULL AND date_completion < date('now', @stale)`
    )
    .run({ stale }).changes;
  // 3. Fully completed orders whose LAST door was packed more than RECENT_DAYS
  //    ago — dropped as a whole order. Orders with no completion date at all are
  //    kept (we can't age out what we can't date). The order list is resolved
  //    first so the DELETE isn't evaluated against a table it's mutating.
  const aged = db
    .prepare(
      `SELECT order_id FROM door GROUP BY order_id ` +
        `HAVING SUM(CASE WHEN ${DONE_SQL} THEN 0 ELSE 1 END) = 0 ` +
        `AND MAX(${DONE_AT_SQL}) IS NOT NULL ` +
        `AND MAX(${DONE_AT_SQL}) < date('now', @recent)`
    )
    .all({ recent })
    .map((r) => r.order_id);
  const del = db.prepare("DELETE FROM door WHERE order_id = ?");
  for (const oid of aged) changes += del.run(oid).changes;
  return changes;
}

function logSync(entry) {
  db.prepare(
    `INSERT INTO sync_log (rows_received, rows_upserted, rows_removed, status, message, source)
     VALUES (@rows_received, @rows_upserted, @rows_removed, @status, @message, @source)`
  ).run({
    rows_received: entry.rows_received ?? null,
    rows_upserted: entry.rows_upserted ?? null,
    rows_removed: entry.rows_removed ?? null,
    status: entry.status || "ok",
    message: entry.message || null,
    source: entry.source || null,
  });
}

// Europe/London calendar date (YYYY-MM-DD). Used to stamp login events so the
// admin per-day stats bucket correctly whatever timezone the server runs in.
function londonDay(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(d);
}

module.exports = {
  db,
  londonDay,
  RECENT_DAYS,
  STAGES,
  isGenericDomain,
  domainOf,
  allowedRefsForUser,
  ordersForUser,
  ordersForAdmin,
  orderForUser,
  ingestDoors,
  pruneAgedOut,
  logSync,
  lastSync: () => db.prepare("SELECT * FROM sync_log ORDER BY id DESC LIMIT 1").get(),
  // Most recent SUCCESSFUL sync — this is what "data last updated" means to a
  // customer (a failed attempt doesn't refresh anything).
  lastSuccessfulSync: () => db.prepare("SELECT * FROM sync_log WHERE status = 'ok' ORDER BY id DESC LIMIT 1").get(),
  recentSyncs: (n = 10) => db.prepare("SELECT * FROM sync_log ORDER BY id DESC LIMIT ?").all(n),
  doorCount: () => db.prepare("SELECT COUNT(*) AS n FROM door").get().n,
  stats: () => ({
    doors: db.prepare("SELECT COUNT(*) AS n FROM door").get().n,
    orders: db.prepare("SELECT COUNT(DISTINCT order_id) AS n FROM door").get().n,
    onHold: db.prepare("SELECT COUNT(*) AS n FROM door WHERE status_id = 5").get().n,
  }),

  // ---- daily digest: change events + run bookkeeping ----------------------
  // Highest un-notified event id (snapshot the window so events created mid-run
  // aren't marked sent without being included).
  maxUnnotifiedEventId: () =>
    db.prepare("SELECT MAX(id) AS m FROM door_event WHERE notified_at IS NULL").get().m || null,
  unnotifiedEventsUpTo: (maxId) =>
    db.prepare("SELECT * FROM door_event WHERE notified_at IS NULL AND id <= ? ORDER BY order_number, id").all(maxId),
  markEventsNotifiedUpTo: (maxId) =>
    db.prepare("UPDATE door_event SET notified_at = datetime('now') WHERE notified_at IS NULL AND id <= ?").run(maxId).changes,
  pruneOldEvents: (days = 30) =>
    db.prepare("DELETE FROM door_event WHERE created_at < datetime('now', ?)").run(`-${days} days`).changes,
  wasDigestSentOn: (date) => !!db.prepare("SELECT 1 FROM digest_log WHERE digest_date = ?").get(date),
  recordDigestRun: ({ date, recipients = 0, events = 0 }) =>
    db.prepare(
      "INSERT OR REPLACE INTO digest_log (digest_date, sent_at, recipients, events) VALUES (?, datetime('now'), ?, ?)"
    ).run(date, recipients, events),
  lastDigest: () => db.prepare("SELECT * FROM digest_log ORDER BY digest_date DESC LIMIT 1").get(),

  // ---- portal access requests (no public sign-up) -------------------------
  saveAccessRequest: ({ company, name, email, phone = null, message = null }) =>
    db.prepare("INSERT INTO access_request (company, name, email, phone, message) VALUES (?,?,?,?,?)")
      .run(company, name, email, phone, message).lastInsertRowid,
  markAccessRequestEmailed: (id) =>
    db.prepare("UPDATE access_request SET emailed_at = datetime('now') WHERE id = ?").run(id).changes,
  markAccessRequestDone: (id) =>
    db.prepare("UPDATE access_request SET status = 'done' WHERE id = ?").run(id).changes,
  recentAccessRequests: (n = 100) =>
    db.prepare("SELECT * FROM access_request ORDER BY (status = 'new') DESC, id DESC LIMIT ?").all(n),
  pendingAccessRequestCount: () =>
    db.prepare("SELECT COUNT(*) AS n FROM access_request WHERE status = 'new'").get().n,

  // ---- portal login statistics --------------------------------------------
  // Record one successful credential sign-in. `day` defaults to today (London)
  // but is injectable so tests can seed history across multiple days.
  recordLogin: ({ userId = null, email = null, role = null, day = londonDay() } = {}) =>
    db.prepare("INSERT INTO login_event (user_id, email, role, day) VALUES (?,?,?,?)")
      .run(userId, email == null ? null : String(email), role == null ? null : String(role), day),
  // Per-day counts (total logins + distinct users), most recent day first.
  // Only days that actually have logins are returned; the caller zero-fills.
  loginStatsByDay: (days = 60) =>
    db.prepare(
      `SELECT day, COUNT(*) AS logins, COUNT(DISTINCT user_id) AS users
         FROM login_event
        GROUP BY day
        ORDER BY day DESC
        LIMIT ?`
    ).all(days),
  loginTotals: () =>
    db.prepare(
      `SELECT COUNT(*) AS logins, COUNT(DISTINCT user_id) AS users,
              MIN(day) AS first_day, MAX(day) AS last_day
         FROM login_event`
    ).get(),
  // Most recent individual sign-ins (who + when). Joins app_user for the
  // current display name; falls back to the email stored on the event, which
  // survives even if the account is later deleted.
  recentLogins: (n = 20) =>
    db.prepare(
      `SELECT le.user_id, le.email, le.role, le.ts, u.display_name,
              CASE WHEN u.id IS NULL THEN 1 ELSE 0 END AS deleted
         FROM login_event le
         LEFT JOIN app_user u ON u.id = le.user_id
        ORDER BY le.ts DESC, le.id DESC
        LIMIT ?`
    ).all(n),
  // One row per user who has ever signed in: total sign-ins, distinct days, and
  // when they were last seen. Deleted accounts still appear (via the stored
  // email), flagged deleted=1.
  loginsByUser: () =>
    db.prepare(
      `SELECT le.user_id,
              COALESCE(u.email, MAX(le.email)) AS email,
              u.display_name                   AS display_name,
              COALESCE(u.role, MAX(le.role))   AS role,
              MAX(CASE WHEN u.id IS NULL THEN 1 ELSE 0 END) AS deleted,
              COUNT(*)               AS logins,
              COUNT(DISTINCT le.day) AS days,
              MAX(le.ts)             AS last_ts
         FROM login_event le
         LEFT JOIN app_user u ON u.id = le.user_id
        GROUP BY le.user_id
        ORDER BY last_ts DESC`
    ).all(),

  // ---- per-customer email preferences -------------------------------------
  getPrefs: (userId) =>
    db.prepare(
      "SELECT digest_enabled, digest_hour, digest_last_sent, digest_watermark, snapshot_enabled, snapshot_hour, snapshot_last_sent FROM app_user WHERE id = ?"
    ).get(userId),
  setPrefs: (userId, p) =>
    db.prepare(
      "UPDATE app_user SET digest_enabled=?, digest_hour=?, snapshot_enabled=?, snapshot_hour=?, updated_at=datetime('now') WHERE id = ?"
    ).run(p.digest_enabled ? 1 : 0, p.digest_hour, p.snapshot_enabled ? 1 : 0, p.snapshot_hour, userId).changes,
  maxEventId: () => db.prepare("SELECT IFNULL(MAX(id), 0) AS m FROM door_event").get().m,
  // Events for a user's refs that are newer than their watermark (and within the
  // current snapshot window, so events created mid-run aren't skipped).
  eventsForRefsSince: (refs, watermark, maxId) => {
    if (!refs || !refs.length) return [];
    const ph = refs.map(() => "?").join(",");
    return db
      .prepare(`SELECT * FROM door_event WHERE customer_acc_ref IN (${ph}) AND id > ? AND id <= ? ORDER BY order_number, id`)
      .all(...refs, watermark, maxId);
  },
  markDigestSent: (userId, date, watermark) =>
    db.prepare("UPDATE app_user SET digest_last_sent = ?, digest_watermark = ? WHERE id = ?").run(date, watermark, userId),
  markSnapshotSent: (userId, date) =>
    db.prepare("UPDATE app_user SET snapshot_last_sent = ? WHERE id = ?").run(date, userId),
  // Active customers whose chosen hour has arrived and who haven't been sent today.
  customersDueForDigest: (date, hour) =>
    db.prepare(
      "SELECT * FROM app_user WHERE role='customer' AND is_active=1 AND digest_enabled=1 AND digest_hour <= ? AND (digest_last_sent IS NULL OR digest_last_sent <> ?)"
    ).all(hour, date),
  customersDueForSnapshot: (date, hour) =>
    db.prepare(
      "SELECT * FROM app_user WHERE role='customer' AND is_active=1 AND snapshot_enabled=1 AND snapshot_hour <= ? AND (snapshot_last_sent IS NULL OR snapshot_last_sent <> ?)"
    ).all(hour, date),
  // All customers who currently want the digest (for the admin "send now" button).
  customersWithDigest: () =>
    db.prepare("SELECT * FROM app_user WHERE role='customer' AND is_active=1 AND digest_enabled=1").all(),
};
