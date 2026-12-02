// npm run test:rules-contract
// Not a rules emulator test (the emulator needs a Java download). It checks that what the app WRITES (src/) agrees with what firestore.rules ALLOWS:
// every key the app sends is permitted, every key the rules require is sent, and every request carries the caller's uid.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// fileURLToPath returns a correct path on every OS (URL.pathname gives "/C:/..." on Windows, which broke the old version).
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."), ok = (n) => console.log("ok  " + n);

/* ---------- a tiny scanner: split call arguments and read the top-level keys of an object literal ---------- */
function skipString(s, i) { const q = s[i]; for (i++; i < s.length; i++) { if (s[i] === "\\") i++; else if (s[i] === q) return i; } return s.length; }
function splitTop(s, from, open, close) {          // s[from] === open; returns { parts: [source of each top-level comma-separated part], end }
  const parts = []; let depth = 0, start = from + 1;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'" || c === "`") { i = skipString(s, i); continue; }
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) { depth--; if (depth === 0) { parts.push(s.slice(start, i)); return { parts, end: i }; } }
    else if (c === "," && depth === 1) { parts.push(s.slice(start, i)); start = i + 1; }
  }
  throw new Error("unbalanced " + open + close);
}
function objectKeys(lit) {                          // lit = "{ a: 1, b, ...c }" -> { keys, spread }
  const t = lit.trim(); assert.ok(t.startsWith("{") && t.endsWith("}"), "not an object literal: " + t.slice(0, 40));
  const { parts } = splitTop(t, 0, "{", "}"), keys = []; let spread = false;
  for (const p of parts.map((x) => x.trim()).filter(Boolean)) {
    if (p.startsWith("...")) { spread = true; continue; }
    const m = /^([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(p); assert.ok(m, "cannot read key in: " + p.slice(0, 40)); keys.push(m[1]);
  }
  return { keys, spread };
}
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(jsx?|mjs)$/.test(e.name) ? [path.join(dir, e.name)] : []));
function writes(re, calls = "setDoc|addDoc|batch\\.set") {                      // every `setDoc(...)` / `addDoc(...)` / `batch.set(...)` whose first argument matches re -> [{ file, keys, spread, valueOf(key) }]
  const out = [];
  for (const f of files(path.join(ROOT, "src"))) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(new RegExp("\\b(" + calls + ")\\(", "g"))) {
      const open = m.index + m[0].length - 1, { parts } = splitTop(src, open, "(", ")");
      if (parts.length < 2 || !re.test(parts[0])) continue;
      out.push({ file: path.relative(ROOT, f), ...objectKeys(parts[1]), body: parts[1] });
    }
  }
  return out;
}
const list = (s) => [...s.matchAll(/'([^']+)'/g)].map((m) => m[1]);
const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
const block = (start) => { const i = rules.indexOf(start); assert.ok(i >= 0, "rules block not found: " + start); const j = rules.indexOf("\n    match ", i + 10); return rules.slice(i, j < 0 ? undefined : j); };
const only = (b) => list(/hasOnly\(\[([^\]]*)\]\)/.exec(b)[1]), all = (b) => list(/hasAll\(\[([^\]]*)\]\)/.exec(b)?.[1] ?? "");

/* ---------- the scanner itself ---------- */
{
  const lit = '{ v: 3, a: f(x, { y: 1 }), t: `t${u}, w`, b, ...rest, c: [1, 2], d: g(1) ?? null }';
  const r = objectKeys(lit); assert.deepEqual(r.keys, ["v", "a", "t", "b", "c", "d"]); assert.ok(r.spread);
  assert.deepEqual(splitTop("f(a, [b, c], {d: 1}, 'x,y')", 1, "(", ")").parts.map((s) => s.trim()), ["a", "[b, c]", "{d: 1}", "'x,y'"]);
  ok("scanner reads top-level keys through nested calls, strings and spreads");
}

/* ---------- requests ---------- */
const reqRules = block("match /requests/{id}"), reqAllowed = only(reqRules), reqKinds = list(/kind in \[([^\]]*)\]/.exec(reqRules)[1]);
const reqWrites = writes(/^\s*doc\(\s*db\s*,\s*"requests"/);
assert.ok(reqWrites.length >= 5, `expected at least 5 request write sites in src/, found ${reqWrites.length}`);
for (const w of reqWrites) {
  assert.ok(!w.spread, `${w.file}: a spread hides keys from this check`);
  for (const k of w.keys) assert.ok(reqAllowed.includes(k), `${w.file}: sends "${k}" but firestore.rules does not allow it`);
  for (const k of ["kind", "league", "at", "uid"]) assert.ok(w.keys.includes(k), `${w.file}: request is missing "${k}"`);
  assert.match(w.body, /uid\s*:\s*auth\.currentUser\??\.uid/, `${w.file}: uid must be the signed-in user's id`);
  assert.match(w.body, /at\s*:\s*serverTimestamp\(\)/, `${w.file}: "at" must be serverTimestamp() (the rules require request.time)`);
  const lit = /kind\s*:\s*"([a-z0-9]+)"/.exec(w.body); if (lit) assert.ok(reqKinds.includes(lit[1]), `${w.file}: kind "${lit[1]}" is not allowed by the rules`);
}
ok(`${reqWrites.length} request write sites match the rules (keys, kind, uid, server time)`);
assert.ok(reqAllowed.includes("uid") && /request\.resource\.data\.uid == request\.auth\.uid/.test(reqRules), "rules must bind uid to the caller");
ok("rules bind the request uid to the caller");

/* ---------- picks ---------- */
const pickRules = block("match /users/{uid}/picks/{id}"), pickAllowed = only(pickRules), pickRequired = all(pickRules);
const pickWrites = writes(/"picks"/);
assert.ok(pickWrites.length >= 3, `expected at least 3 pick write sites in src/ (analysis batch, match page, daily picks), found ${pickWrites.length}`);
assert.ok(pickWrites.some((w) => w.file.endsWith("Analyze.jsx")), "the analysis page saves picks with batch.set: that write must be checked against the rules too");
for (const w of pickWrites) {
  assert.ok(!w.spread, `${w.file}: a spread hides keys from this check`);
  for (const k of w.keys) assert.ok(pickAllowed.includes(k), `${w.file}: pick sends "${k}" but firestore.rules does not allow it`);
  for (const k of pickRequired) assert.ok(w.keys.includes(k), `${w.file}: pick is missing required "${k}"`);
  assert.match(w.body, /createdAt\s*:\s*serverTimestamp\(\)/); assert.match(w.body, /\bv\s*:\s*3\b/);
}
ok(`${pickWrites.length} pick write sites match the rules`);
// Replacing a pick (analysis page, edit mode) deletes the old one in the same batch: only ever the signed-in user's own pick, which the owner-only delete rule allows.
{
  const dels = [];
  for (const f of files(path.join(ROOT, "src"))) { const src = fs.readFileSync(f, "utf8"); for (const m of src.matchAll(/\bbatch\.delete\(/g)) dels.push({ file: path.relative(ROOT, f), arg: splitTop(src, m.index + m[0].length - 1, "(", ")").parts[0] }); }
  assert.ok(dels.length >= 1, "the replace flow must delete the old pick in the same batch");
  for (const x of dels) assert.match(x.arg, /doc\(\s*db\s*,\s*"users"\s*,\s*user\.uid\s*,\s*"picks"\s*,/, `${x.file}: batch.delete must target the signed-in user's own pick`);
  assert.match(pickRules, /allow read, delete: if request\.auth != null && request\.auth\.uid == uid;/, "deleting a pick must stay owner-only");
  ok(`${dels.length} batch delete(s) target only the signed-in user's own pick (owner-only rule)`);
}
assert.ok(!/allow[^;]*\bwrite\b/.test(pickRules), "the picks rules must not allow write (it would include update)");
const editRule = /allow update:[^;]*;/.exec(pickRules)?.[0]; assert.ok(editRule, "the picks rules must have an update rule for editing odds and stake");
const editable = list(/affectedKeys\(\)\.hasOnly\(\[([^\]]*)\]\)/.exec(editRule)?.[1] ?? "");
assert.ok(editable.length > 0 && editable.every((k) => pickAllowed.includes(k)), "editable keys must be known pick keys");
for (const k of ["v", "matchId", "kickoff", "league", "market", "selection", "prob", "createdAt", "home", "away"]) assert.ok(!editable.includes(k), `"${k}" must never be editable`);
assert.match(editRule, /request\.auth\.uid == uid/, "only the owner may edit");
assert.match(editRule, /resource\.data\.get\('kickoff', null\) is number/, "a pick without a kick-off time must not be editable");
assert.match(editRule, /request\.time\.toMillis\(\) < resource\.data\.kickoff \* 1000/, "edits must stop at kick-off, judged on the stored kick-off and the server time");
for (const k of editable) assert.match(editRule, new RegExp(`numOrNull\\(request\\.resource\\.data\\.get\\('${k}', null\\)\\)`), `edited "${k}" must be a number or null`);
ok("the picks rules allow editing only " + editable.join(", ") + ", only by the owner and only before kick-off");
const updWrites = writes(/"picks"/, "updateDoc");
assert.ok(updWrites.length >= 1, "expected the edit (updateDoc on picks) in src/");
for (const w of updWrites) { assert.ok(!w.spread, `${w.file}: a spread hides keys from this check`); assert.ok(w.keys.length > 0 && w.keys.every((k) => editable.includes(k)), `${w.file}: updateDoc sends ${w.keys} but only ${editable} may change`); }
assert.equal(writes(/./, "updateDoc").length, updWrites.length, "updateDoc is only allowed on picks (requests stay create-only)");
assert.ok(/allow update, delete: if false;/.test(reqRules), "requests must stay create-only");
const { EDITABLE } = await import("../../src/lib/pickstate.js"); assert.deepEqual([...EDITABLE].sort(), [...editable].sort(), "EDITABLE in pickstate.js must equal the rule's list");
ok("client edits touch only picks and only the editable keys (" + updWrites.length + " site)");

/* ---------- administrators and player profiles ---------- */
{
  const { ADMIN_EMAILS } = await import("../../src/lib/admin.js");
  const fn = /function isAdmin\(\)[\s\S]*?\n    \}/.exec(rules)?.[0]; assert.ok(fn, "the rules must define isAdmin()");
  assert.match(fn, /request\.auth != null/, "isAdmin() needs a signed-in user");
  assert.match(fn, /request\.auth\.token\.get\('email_verified', false\) == true/, "isAdmin() must require a verified email");
  assert.deepEqual(list(/\.lower\(\) in \[([^\]]*)\]/.exec(fn)?.[1] ?? "").sort(), [...ADMIN_EMAILS].sort(), "the administrators in firestore.rules and in src/lib/admin.js must be the same list");
  ok("isAdmin() needs a verified email and names the same administrators as the app (" + ADMIN_EMAILS.join(", ") + ")");

  // administrators may only READ: every statement that mentions isAdmin() is get / list / read
  const stmts = [...rules.matchAll(/allow\s+([a-z, ]+):[^;]*;/g)].filter((m) => m[0].includes("isAdmin()"));
  assert.ok(stmts.length >= 3, "expected admin read rules for players and picks");
  for (const m of stmts) for (const method of m[1].split(",").map((x) => x.trim())) assert.ok(["get", "list", "read"].includes(method), `isAdmin() must never grant "${method}"`);
  const grp = block("match /{path=**}/picks/{id}");
  assert.match(grp, /allow read: if isAdmin\(\);/, "administrators read every player's picks through the collection group");
  for (const m of grp.matchAll(/allow\s+([a-z, ]+):/g)) assert.equal(m[1].trim(), "read", "the collection-group rule is read-only");
  assert.ok(!/isAdmin/.test(pickRules), "creating, editing and deleting a pick is for the owner alone");
  assert.match(rules, /rules_version = '2'/, "collection-group rules need rules version 2");
  ok("administrators can only read: picks (collection group) and profiles; the pick rules name the owner alone");

  const prof = block("match /users/{uid} {"), profAllowed = only(prof), profRequired = all(prof);
  assert.match(prof, /allow create, update: if request\.auth != null && request\.auth\.uid == uid/, "only the owner writes a profile");
  assert.match(prof, /request\.resource\.data\.email == request\.auth\.token\.email/, "the stored email must be the signed-in email");
  assert.match(prof, /request\.resource\.data\.lastSeen == request\.time/, "lastSeen must be the server time");
  assert.ok(!/allow[^;]*\bdelete\b/.test(prof), "a profile can not be deleted by clients");
  assert.ok(/allow list: if isAdmin\(\);/.test(prof), "only administrators list profiles");
  const profWrites = writes(/^\s*doc\(\s*db\s*,\s*"users"\s*,\s*[^,]+\)\s*$/);
  assert.equal(profWrites.length, 1, `expected the one profile write in src/, found ${profWrites.length}`);
  for (const w of profWrites) {
    assert.ok(!w.spread, `${w.file}: a spread hides keys from this check`);
    for (const k of w.keys) assert.ok(profAllowed.includes(k), `${w.file}: profile sends "${k}" but firestore.rules does not allow it`);
    for (const k of profRequired) assert.ok(w.keys.includes(k), `${w.file}: profile is missing required "${k}"`);
    assert.match(w.body, /lastSeen\s*:\s*serverTimestamp\(\)/, `${w.file}: lastSeen must be serverTimestamp()`);
    assert.match(w.body, /email\s*:\s*user\.email\b/, `${w.file}: email must be the signed-in user's email`);
  }
  ok("the profile write in src/ matches the rules (keys, server time, signed-in email)");
}

/* ---------- never writable / never readable by clients ---------- */
const readable = list(/coll in \[([^\]]*)\]/.exec(rules)[1]);
for (const c of ["system", "users", "requests"]) assert.ok(!readable.includes(c), `"${c}" must not be in the public read list`);
ok("system data is not in the client read list");
assert.ok(readable.includes("daily"), "daily picks must be readable");
for (const c of ["daily", "schedule"]) assert.ok(JSON.parse(fs.readFileSync(path.join(ROOT, "firestore.indexes.json"), "utf8")).fieldOverrides.some((o) => o.collectionGroup === c && o.fieldPath === "list" && o.indexes.length === 0), `${c}.list must be exempt from indexing (large array)`);
ok("daily picks are readable and their list is exempt from indexing");
console.log("\nALL RULES CONTRACT TESTS PASSED");
