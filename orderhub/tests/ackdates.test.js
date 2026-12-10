/**
 * Secure Exit sees no dates on a door until it is off hold and its order
 * acknowledgement has gone out (db.js DATES_AFTER_ACK). Other customers unchanged.
 * Run with:  node --test orderhub/tests
 */
const test = require("node:test");
const assert = require("node:assert");
const os = require("os");
const path = require("path");
const fs = require("fs");

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "oh-ackdates-"));
delete process.env.RESEND_API_KEY;

const store = require("../db");
const auth = require("../auth");
const notify = require("../notify");

const d = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const door = (id, order_id, acc, extra = {}) => ({
  id, order_id, order_number: order_id, customer_acc_ref: acc, status_id: 2, complete_pack: 0,
  date_completion: d(20), collection_date: d(20), drop_date: d(22), ...extra,
});
let secexit, other;
const orderOf = (user, id) => store.ordersForUser(user, {}).find((o) => o.order_id === id);
const doorOf = (o, id) => o.doors.find((x) => x.id === id);

test.before(async () => {
  auth.addMapping("securexit.example", "SECEXIT");
  auth.addMapping("other.example", "OTHER");
  secexit = await auth.createUser({ email: "a@securexit.example", password: "Password123!", role: "customer" });
  other = await auth.createUser({ email: "b@other.example", password: "Password123!", role: "customer" });
  store.ingestDoors([
    door(1, "ACKED", "SECEXIT", { order_ack: true }),
    door(2, "NOTACKED", "SECEXIT", { order_ack: false }),
    door(3, "HELD", "SECEXIT", { order_ack: false, status_id: 5 }),
    door(4, "MIXED", "SECEXIT", { order_ack: true }),
    door(5, "MIXED", "SECEXIT", { order_ack: false }),
    door(6, "OLDSYNC", "SECEXIT", {}),                       // a sync from before the flag existed
    door(7, "OTHERS", "OTHER", { order_ack: false }),
    door(8, "OTHERHOLD", "OTHER", { order_ack: false, status_id: 5 }),
  ], { snapshot: true });
});

test("an acknowledged Secure Exit door shows its dates", () => {
  const o = orderOf(secexit, "ACKED");
  assert.strictEqual(doorOf(o, 1).datesHeld, null);
  assert.strictEqual(o.transport.collection_date, d(20));
  assert.strictEqual(o.awaitingAck, 0);
});

test("before its acknowledgement, a Secure Exit door shows no dates", () => {
  const o = orderOf(secexit, "NOTACKED");
  assert.strictEqual(doorOf(o, 2).datesHeld, "ack");
  assert.strictEqual(o.transport.collection_date, null);
  assert.strictEqual(o.transport.drop_date, null);
  assert.strictEqual(o.awaitingAck, 1);
  assert.strictEqual(doorOf(orderOf(secexit, "OLDSYNC"), 6).datesHeld, null, "an older sync without the flag: dates as before");
});

test("an on-hold Secure Exit door shows no dates and says why", () => {
  const o = orderOf(secexit, "HELD");
  assert.strictEqual(doorOf(o, 3).datesHeld, "hold");
  assert.strictEqual(o.datesOnHold, true);
  assert.strictEqual(o.transport.collection_date, null);
});

test("a part-acknowledged order shows only the acknowledged doors' dates", () => {
  const o = orderOf(secexit, "MIXED");
  assert.strictEqual(o.transport.collection_date, d(20), "from the acknowledged door");
  assert.strictEqual(doorOf(o, 5).datesHeld, "ack");
  assert.strictEqual(o.awaitingAck, 1);
});

test("other customers are unchanged", () => {
  assert.strictEqual(doorOf(orderOf(other, "OTHERS"), 7).datesHeld, null);
  assert.strictEqual(orderOf(other, "OTHERS").transport.collection_date, d(20), "dates before an acknowledgement, as today");
  const h = orderOf(other, "OTHERHOLD");
  assert.strictEqual(doorOf(h, 8).datesHeld, null);
  assert.strictEqual(h.datesOnHold, false);
});

test("the orders email says the same", () => {
  const { html } = notify.renderOrdersEmail(secexit, store.ordersForUser(secexit, {}));
  assert.match(html, /Dates will be confirmed on your order acknowledgement/);
  assert.match(html, /Dates will be issued once doors are off hold and have been scheduled/);
  const { html: theirs } = notify.renderOrdersEmail(other, store.ordersForUser(other, {}));
  assert.doesNotMatch(theirs, /Dates will be/);
});
