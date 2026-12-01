// Profile backfill: copies every Firebase Authentication account (real Google name, email, photo) into users/<uid>, the profile document the Admin console reads.
// The app writes the same document from the browser when a player signs in (src/lib/profile.js), but a browser can only write ITS OWN profile, so a player who has not
// opened the app since the Admin console was added has none. This runs on the server (Admin SDK) and fills them all in. Safe to run again at any time.
// Pure apart from the `auth` / `db` objects passed in, so scripts/dev/test-profiles.mjs can run it against fakes.

// The limits are the ones in firestore.rules (name 120, photo 600, joined 60). A value above its limit is left out, never stored: the player's own later
// sign-in write is merged with this document and checked against those rules, so a too-long value here would make that write fail.
const LIMITS = { name: 120, photo: 600, joined: 60 };
const fit = (v, n) => (typeof v === "string" && v.length > 0 && v.length <= n ? v : null);

// One Auth user record -> the profile fields it can supply (only the ones that have a usable value), or null when it has no email (cannot be a profile: the rules require one).
export function profileFromAuth(u) {
  if (!u || typeof u.email !== "string" || !u.email) return null;
  const f = { name: fit(u.displayName, LIMITS.name), email: u.email, photo: fit(u.photoURL, LIMITS.photo), joined: fit(u.metadata?.creationTime, LIMITS.joined) };
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== null));
}
// Last sign-in of an Auth user, in milliseconds (null when unknown).
export const lastSignInMs = (u) => { const t = Date.parse(u?.metadata?.lastSignInTime ?? ""); return Number.isFinite(t) ? t : null; };
const ms = (ts) => (ts && typeof ts.toMillis === "function" ? ts.toMillis() : null);
const chunks = (l, n) => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, (i + 1) * n));

// auth: admin.auth()   db: admin.firestore()   Timestamp: admin.firestore.Timestamp   dry: true = read and count, write nothing.
// Returns { total, created, updated, skipped, wrote } and `list` ([{ uid, name, email, isNew }]) for display.
// A field with no value in Auth is not written, so a name already stored is never replaced by nothing. lastSeen only ever moves forward
// (the later of the stored value and the Auth last-sign-in time), so it can never overwrite a newer visit the app recorded itself.
export async function backfill({ auth, db, Timestamp, dry = false }) {
  const users = [];
  let token;
  do { const page = await auth.listUsers(1000, token); users.push(...page.users); token = page.pageToken; } while (token);

  const withEmail = users.filter((u) => profileFromAuth(u)), out = { total: users.length, created: 0, updated: 0, skipped: users.length - withEmail.length, wrote: 0 }, list = [];
  for (const group of chunks(withEmail, 300)) {
    const refs = group.map((u) => db.collection("users").doc(u.uid)), snaps = await db.getAll(...refs), batch = [];
    group.forEach((u, i) => {
      const exists = snaps[i].exists, prev = exists ? ms(snaps[i].data()?.lastSeen) : null, last = lastSignInMs(u), seen = Math.max(prev ?? -Infinity, last ?? -Infinity);
      const data = { ...profileFromAuth(u), ...(Number.isFinite(seen) ? { lastSeen: Timestamp.fromMillis(seen) } : {}) };
      batch.push([refs[i], data]); exists ? out.updated++ : out.created++;
      list.push({ uid: u.uid, name: data.name ?? null, email: data.email, isNew: !exists });
    });
    if (!dry) for (const part of chunks(batch, 400)) { const b = db.batch(); for (const [ref, data] of part) b.set(ref, data, { merge: true }); await b.commit(); out.wrote += part.length; }
  }
  return { ...out, list };
}
