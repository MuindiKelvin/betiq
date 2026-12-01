// npm run test:profiles  - the profile backfill (scripts/lib/profiles.mjs) against fake Auth and Firestore objects.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { backfill, lastSignInMs, profileFromAuth } from "../../scripts/lib/profiles.mjs";

const ok = (name) => console.log("ok  " + name);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."), rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
const blk = rules.slice(rules.indexOf("match /users/{uid} {")), allowedKeys = [...(/hasOnly\(\[([^\]]*)\]\)/.exec(blk)[1]).matchAll(/'([^']+)'/g)].map((m) => m[1]);
const lim = (k) => +new RegExp(`get\\('${k}', null\\), (\\d+)\\)`).exec(blk)[1];
const LIMITS = { name: lim("name"), photo: lim("photo"), joined: lim("joined") };

/* ---------- fakes ---------- */
const Timestamp = { fromMillis: (m) => ({ ms: m, toMillis: () => m }) };
const fakeAuth = (users, pageSize = 2) => ({ calls: 0, async listUsers(max, token) { this.calls++; assert.equal(max, 1000); const at = token ? +token : 0, users2 = users.slice(at, at + pageSize); return { users: users2, pageToken: at + pageSize < users.length ? String(at + pageSize) : undefined }; } });
function fakeDb(initial = {}) {
  const store = new Map(Object.entries(initial)), db = { store, batches: [], gets: [],
    collection: (c) => ({ doc: (id) => ({ path: `${c}/${id}`, id }) }),
    async getAll(...refs) { db.gets.push(refs.length); return refs.map((r) => ({ exists: store.has(r.path), data: () => store.get(r.path) })); },
    batch() { const ops = []; return { set: (ref, data, opt) => { assert.deepEqual(opt, { merge: true }); ops.push([ref, data]); }, async commit() { db.batches.push(ops.length); for (const [ref, data] of ops) store.set(ref.path, { ...(store.get(ref.path) ?? {}), ...data }); } }; } };
  return db;
}
const au = (i, o = {}) => ({ uid: "u" + i, email: `p${i}@gmail.com`, displayName: "Player " + i, photoURL: "https://lh3.googleusercontent.com/a/" + i, metadata: { creationTime: "Mon, 16 Nov 2026 17:58:00 GMT", lastSignInTime: "Tue, 24 Nov 2026 09:00:00 GMT" }, ...o });

/* ---------- mapping ---------- */
{
  const p = profileFromAuth(au(1));
  assert.deepEqual(p, { name: "Player 1", email: "p1@gmail.com", photo: "https://lh3.googleusercontent.com/a/1", joined: "Mon, 16 Nov 2026 17:58:00 GMT" });
  assert.equal(profileFromAuth({ uid: "x" }), null, "no email: no profile"); assert.equal(profileFromAuth(au(1, { email: "" })), null); assert.equal(profileFromAuth(null), null);
  assert.deepEqual(profileFromAuth(au(1, { displayName: undefined, photoURL: null })), { email: "p1@gmail.com", joined: "Mon, 16 Nov 2026 17:58:00 GMT" }, "missing values are left out, not stored as null");
  assert.ok(!("name" in profileFromAuth(au(1, { displayName: "" }))), "an empty name is left out");
  const long = profileFromAuth(au(1, { displayName: "n".repeat(LIMITS.name + 1), photoURL: "h".repeat(LIMITS.photo + 1) }));
  assert.ok(!("name" in long) && !("photo" in long), "values above the rules' limits are left out");
  assert.equal(profileFromAuth(au(1, { displayName: "n".repeat(LIMITS.name) })).name.length, LIMITS.name, "exactly at the limit is kept");
  assert.equal(lastSignInMs(au(1)), Date.parse("Tue, 24 Nov 2026 09:00:00 GMT")); assert.equal(lastSignInMs({}), null); assert.equal(lastSignInMs({ metadata: { lastSignInTime: "nonsense" } }), null);
  ok(`mapping: real name, email, photo; limits from firestore.rules (name ${LIMITS.name}, photo ${LIMITS.photo}, joined ${LIMITS.joined})`);
}

/* ---------- a normal run ---------- */
{
  const users = [au(1), au(2), au(3), { uid: "anon", metadata: {} }, au(5, { displayName: null })], auth = fakeAuth(users), db = fakeDb();
  const r = await backfill({ auth, db, Timestamp });
  assert.equal(auth.calls, 3, "5 accounts at 2 per page: three pages are read"); assert.equal(r.total, 5); assert.equal(r.skipped, 1); assert.equal(r.created, 4); assert.equal(r.updated, 0); assert.equal(r.wrote, 4);
  assert.equal(db.store.size, 4); assert.ok(!db.store.has("users/anon"));
  const d1 = db.store.get("users/u1"); assert.equal(d1.name, "Player 1"); assert.equal(d1.email, "p1@gmail.com"); assert.equal(d1.lastSeen.toMillis(), Date.parse("Tue, 24 Nov 2026 09:00:00 GMT"));
  assert.ok(!("name" in db.store.get("users/u5")), "a Google account without a name gets no name key (the console then shows the email)");
  assert.deepEqual(r.list.map((x) => [x.uid, x.name, x.isNew]), [["u1", "Player 1", true], ["u2", "Player 2", true], ["u3", "Player 3", true], ["u5", null, true]]);
  for (const [, d] of db.store) { for (const k of Object.keys(d)) assert.ok(allowedKeys.includes(k), `written key "${k}" is allowed by the rules`); assert.ok("email" in d); }
  ok("run: every account is read (paged), accounts without email skipped, only keys the rules allow are written");
}

/* ---------- running again, and never overwriting newer data ---------- */
{
  const newer = Date.parse("Wed, 25 Nov 2026 12:00:00 GMT"), older = Date.parse("Mon, 02 Nov 2026 12:00:00 GMT");
  const db = fakeDb({ "users/u1": { name: "Kevin (typed by the app)", email: "p1@gmail.com", lastSeen: Timestamp.fromMillis(newer) }, "users/u2": { name: "Old Name", email: "p2@gmail.com", lastSeen: Timestamp.fromMillis(older) }, "users/u3": { name: "Kept", email: "p3@gmail.com" } });
  const r = await backfill({ auth: fakeAuth([au(1), au(2), au(3, { displayName: null }), au(4)]), db, Timestamp });
  assert.equal(r.created, 1); assert.equal(r.updated, 3);
  assert.equal(db.store.get("users/u1").lastSeen.toMillis(), newer, "a newer visit recorded by the app is kept");
  assert.equal(db.store.get("users/u2").lastSeen.toMillis(), Date.parse("Tue, 24 Nov 2026 09:00:00 GMT"), "an older stored visit moves forward to the last sign-in");
  assert.equal(db.store.get("users/u3").name, "Kept", "a stored name is not replaced by nothing");
  assert.equal(db.store.get("users/u3").lastSeen.toMillis(), Date.parse("Tue, 24 Nov 2026 09:00:00 GMT"), "a missing lastSeen is filled in");
  const snap = JSON.stringify([...db.store]); const again = await backfill({ auth: fakeAuth([au(1), au(2), au(3, { displayName: null }), au(4)]), db, Timestamp });
  assert.equal(JSON.stringify([...db.store]), snap, "a second run changes nothing"); assert.equal(again.created, 0);
  ok("re-run safe: newer data is never overwritten, a second run changes nothing");
}

/* ---------- dry run and size ---------- */
{
  const db = fakeDb(), r = await backfill({ auth: fakeAuth([au(1), au(2)]), db, Timestamp, dry: true });
  assert.equal(db.store.size, 0); assert.equal(db.batches.length, 0); assert.equal(r.wrote, 0); assert.equal(r.created, 2);
  ok("dry run reads and counts, writes nothing");
  const many = Array.from({ length: 1234 }, (_, i) => au(i)), big = fakeDb(), rb = await backfill({ auth: fakeAuth(many, 1000), db: big, Timestamp });
  assert.equal(rb.wrote, 1234); assert.equal(big.store.size, 1234); assert.ok(Math.max(...big.batches) <= 400, "a batch never exceeds 400 writes (Firestore's limit is 500)"); assert.ok(Math.max(...big.gets) <= 300);
  ok("1,234 accounts: paged, read in groups of at most 300, written in batches of at most 400");
}
console.log("\nALL PROFILE BACKFILL TESTS PASSED");
