// BetIQ player profiles: every Firebase Authentication account (real Google name, email, photo) -> users/<uid>, so the Admin console shows real names
// for ALL players at once, not only for those who have opened the app since the Admin console was added.
//   npm run profiles:dry     shows what would be written (reads, never writes)
//   npm run profiles:local   writes them (reads .env if present; needs serviceAccountKey.json in this folder)
//   npm run profiles         CI / server: credentials from FIREBASE_SERVICE_ACCOUNT or serviceAccountKey.json
// Safe to run again: it only adds or fills in fields and never lowers a last-visit time (see scripts/lib/profiles.mjs).
import fs from "node:fs";
import { backfill } from "./lib/profiles.mjs";

const env = process.env, DRY = env.DRY_RUN === "1" || process.argv.includes("--dry");
let admin;
try {
  admin = (await import("firebase-admin")).default;
  let sa;
  try { sa = env.FIREBASE_SERVICE_ACCOUNT ? JSON.parse(env.FIREBASE_SERVICE_ACCOUNT) : JSON.parse(fs.readFileSync("serviceAccountKey.json", "utf8")); }
  catch (e) { throw new Error(`no usable service account (${e.code === "ENOENT" ? `serviceAccountKey.json not found in ${process.cwd()}` : e.message}). Run this from the project folder with serviceAccountKey.json in it, or set FIREBASE_SERVICE_ACCOUNT.`); }
  admin.initializeApp({ credential: admin.credential.cert(sa) });
  const r = await backfill({ auth: admin.auth(), db: admin.firestore(), Timestamp: admin.firestore.Timestamp, dry: DRY });
  for (const p of r.list.slice(0, 25)) console.log(`${p.isNew ? "new    " : "update "} ${p.uid}  ${(p.name ?? "(no name in the Google account)").padEnd(28)} ${p.email}`);
  if (r.list.length > 25) console.log(`... and ${r.list.length - 25} more`);
  console.log(`\n${DRY ? "DRY RUN (nothing written): " : ""}${r.total} account(s) in Firebase Authentication: ${r.created} new profile(s), ${r.updated} updated, ${r.skipped} skipped (no email).${DRY ? "" : ` ${r.wrote} written.`}`);
} catch (e) {
  console.error("profiles failed:", e.code ? `${e.code}: ${e.message}` : e.message);
  process.exitCode = 1;
} finally {
  if (admin?.apps?.length) await admin.app().delete();
}
