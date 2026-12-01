// npm run test:admin  - who is an administrator, and the Admin console's pure logic (statuses, filters, per-player numbers, CSV, all-players receipts).
import assert from "node:assert/strict";
import { ADMIN_EMAILS, isAdmin, isAdminEmail } from "../../src/lib/admin.js";
import { PERIODS, ago, byNewest, csvCell, filterRows, inStatus, perDay, sheetReceipts, sinceOf, sortBoard, statusKey, textHit, toCsv, totals, userBoard, whoLabel } from "../../src/lib/adminStats.js";
import { layoutReceipt, receiptFile, receiptPdf, receiptSvgParts } from "../../src/lib/receipts.js";
import { settle } from "../../src/lib/util.js";

const ok = (name, fn) => { fn(); console.log("ok  " + name); };
const at = (d, h = 12) => new Date(2026, 10, d, h).getTime() / 1000;   // local time, like the app's day keys
const NOW = at(25, 15);

/* ---------- administrators ---------- */
ok("exactly the two requested addresses are administrators", () => {
  assert.deepEqual([...ADMIN_EMAILS], ["kelvinmuindi10@gmail.com", "kevinmuindi10@gmail.com"]);
  for (const e of ADMIN_EMAILS) assert.ok(isAdminEmail(e));
  assert.ok(isAdminEmail("Kelvinmuindi10@Gmail.com"), "case does not matter (the rules lower-case the token email too)");
  for (const e of ["kelvinmuindi@gmail.com", "kevinmuindi@gmail.com", "kelvinmuindi10@gmail.com.evil.com", "x kelvinmuindi10@gmail.com", " kevinmuindi10@gmail.com", "", null, undefined, 42]) assert.ok(!isAdminEmail(e), String(e));
});
ok("a user is an administrator only with a verified, listed email", () => {
  assert.ok(isAdmin({ email: "kelvinmuindi10@gmail.com", emailVerified: true }));
  assert.ok(isAdmin({ email: "KEVINMUINDI10@gmail.com", emailVerified: true }));
  assert.ok(!isAdmin({ email: "kelvinmuindi10@gmail.com", emailVerified: false }), "unverified");
  assert.ok(!isAdmin({ email: "kelvinmuindi10@gmail.com" }), "verification unknown");
  assert.ok(!isAdmin({ email: "someone@gmail.com", emailVerified: true }));
  assert.ok(!isAdmin(null) && !isAdmin(undefined) && !isAdmin({}));
});

/* ---------- fixtures ---------- */
const mk = (uid, id, o = {}) => ({ v: 3, uid, id, matchId: Number(id.replace(/\D/g, "")) || 1, league: "L1", home: "Home " + id, away: "Away " + id, market: "1X2", selection: "H", prob: 0.55, odds: null, stake: null, kickoff: at(25), t: at(25), savedAt: at(24, 10), ...o });
const won = (p, hg = 2, ag = 0) => ({ ...p, score: `${hg}–${ag}`, ...settle(p, hg, ag) });
const A = "uidAAAAAA", B = "uidBBBBBB", C = "uidCCCCCC";
const rows = [
  won(mk(A, "m1", { odds: 2, stake: 10, savedAt: at(25, 9) })),               // A: won, +10
  won(mk(A, "m2", { selection: "A", odds: 2, stake: 10, savedAt: at(24, 9) }), 2, 0),   // A: lost, -10
  mk(A, "m3", { savedAt: at(25, 11) }),                                        // A: pending
  mk(B, "m4", { savedAt: at(20, 11), t: at(21) }),                              // B: pending, saved 5 days ago
  won(mk(B, "m5", { savedAt: null })),                                          // B: won, no save time (old pick)
  mk(B, "m6", { live: { hg: 1, ag: 0 }, savedAt: at(25, 12) }),                 // B: live
  { ...mk(B, "m7", { savedAt: at(25, 13) }), wait: "postponed" },               // B: postponed
  { v: 2, uid: B, id: "old", home: "Old", away: "Pick", predicted: "H", t: at(1), savedAt: null },   // legacy: can not be tracked
];
const profiles = { [A]: { uid: A, name: "Kevin Muindi", email: "kevinmuindi10@gmail.com", photo: null, joined: "x", lastSeen: at(25, 14) }, [C]: { uid: C, name: null, email: "quiet@example.com", lastSeen: null } };

/* ---------- statuses and filters ---------- */
ok("statusKey and the status filter", () => {
  assert.deepEqual(rows.map(statusKey), ["won", "lost", "open", "open", "won", "live", "wait", "other"]);
  const n = (f) => rows.filter((p) => inStatus(p, f)).length;
  assert.deepEqual([n("all"), n("pending"), n("won"), n("lost")], [8, 4, 2, 1]);   // pending = open + live + postponed
});
ok("sinceOf and filterRows (period, status, words)", () => {
  assert.equal(sinceOf("all", NOW), null);
  assert.equal(sinceOf("7d", NOW), NOW - 7 * 86400);
  assert.equal(sinceOf("today", NOW), at(25, 0));
  assert.ok(PERIODS.some(([k]) => k === "today") && PERIODS[0][0] === "all");
  const hay = (p) => `${p.home} ${p.away} ${p.uid}`;
  assert.equal(filterRows(rows, { since: at(25, 0), haystack: hay }).length, 4, "saved today (picks without a save time are left out)");
  assert.equal(filterRows(rows, { since: sinceOf("7d", NOW) }).length, 6);
  assert.equal(filterRows(rows, { q: "home m1", haystack: hay }).length, 1);
  assert.equal(filterRows(rows, { q: "UIDB", status: "won", haystack: hay }).length, 1);
  assert.equal(filterRows(rows, { q: "  ", haystack: hay }).length, 8, "blank search keeps everything");
  assert.ok(textHit("a b", "xx A yy b") && !textHit("a z", "a b") && textHit("", "anything"));
});
ok("byNewest sorts by save time, missing last", () => {
  const s = byNewest(rows);
  assert.deepEqual(s.slice(0, 3).map((p) => p.id), ["m7", "m6", "m3"]);
  assert.deepEqual(s.slice(-2).map((p) => p.id).sort(), ["m5", "old"]);
  assert.equal(rows.length, 8, "the input is not reordered");
});

/* ---------- numbers ---------- */
ok("totals", () => {
  const t = totals(rows, NOW);
  assert.equal(t.picks, 8); assert.equal(t.players, 2); assert.equal(t.today, 4);
  assert.equal(t.open, 4, "m3 m4 m6 m7 wait for their match; the legacy pick never settles");
  assert.equal(t.settled, 3); assert.equal(t.won, 2); assert.equal(t.hit, 2 / 3);
  assert.equal(t.profit, 0); assert.equal(t.roi, 0);
  const none = totals([], NOW); assert.equal(none.hit, null); assert.equal(none.profit, null); assert.equal(none.players, 0);
});
ok("userBoard lists players with picks and players with only a profile", () => {
  const b = userBoard(rows, profiles), by = Object.fromEntries(b.map((u) => [u.uid, u]));
  assert.equal(b.length, 3);
  assert.equal(by[A].label, "Kevin Muindi"); assert.equal(by[A].picks, 3); assert.equal(by[A].settled, 2); assert.equal(by[A].won, 1); assert.equal(by[A].hit, 0.5);
  assert.equal(by[A].profit, 0); assert.equal(by[A].lastSaved, at(25, 11)); assert.equal(by[A].lastActive, at(25, 14));
  assert.equal(by[B].label, "Player uidBBB", "no profile: a short id"); assert.equal(by[B].picks, 5); assert.equal(by[B].lastSaved, at(25, 13)); assert.equal(by[B].lastActive, null);
  assert.equal(by[C].picks, 0); assert.equal(by[C].hit, null); assert.equal(by[C].lastSaved, null); assert.equal(by[C].label, "quiet@example.com");
  assert.equal(whoLabel(null, "abcdefghij"), "Player abcdef"); assert.equal(whoLabel({ name: "N", email: "e" }, "u"), "N");
});
ok("sortBoard", () => {
  const b = userBoard(rows, profiles), ids = (k) => sortBoard(b, k).map((u) => u.uid);
  assert.deepEqual(ids("picks"), [B, A, C]);
  assert.equal(ids("recent")[0], B, "B saved last (13:00 today)"); assert.equal(ids("recent").at(-1), C, "a player who never picked is last");
  assert.equal(ids("hit")[0], B, "B: 1 of 1 settled won (100%) beats A: 1 of 2"); assert.equal(ids("hit").at(-1), C, "no settled pick: last");
  assert.equal(ids("profit")[0], A, "only A has stakes"); assert.deepEqual(ids("name"), [A, B, C], "Kevin Muindi, Player uidBBB, quiet@example.com");
  assert.equal(b.length, 3, "sorting copies the list");
});
ok("perDay counts picks per local day, oldest first", () => {
  const d = perDay(rows, 14, NOW);
  assert.equal(d.length, 14); assert.equal(d[0].key, "2026-11-12"); assert.equal(d.at(-1).key, "2026-11-25");
  assert.equal(d.at(-1).count, 4); assert.equal(d.at(-2).count, 1); assert.equal(d.find((x) => x.key === "2026-11-20").count, 1);
  assert.equal(d.reduce((s, x) => s + x.count, 0), 6, "picks saved outside the window or with no save time are not counted");
  assert.equal(d.at(-1).short, "25");
});
ok("ago", () => {
  assert.equal(ago(NOW - 10, NOW), "just now"); assert.equal(ago(NOW - 5 * 60, NOW), "5 min ago"); assert.equal(ago(NOW - 3 * 3600, NOW), "3 h ago");
  assert.equal(ago(NOW - 2 * 86400, NOW), "2 d ago"); 
  assert.match(ago(NOW - 30 * 86400, NOW), /\d{2}\/\d{2}\/\d{4}$/); assert.equal(ago(null, NOW), "never"); assert.equal(ago(NOW + 99, NOW), "just now");
});

/* ---------- CSV ---------- */
ok("csvCell quotes, escapes and defuses spreadsheet formulas", () => {
  assert.equal(csvCell(null), ""); assert.equal(csvCell(undefined), ""); assert.equal(csvCell(0), "0"); assert.equal(csvCell(-3.5), "-3.5", "numbers are left alone");
  assert.equal(csvCell("plain"), "plain"); assert.equal(csvCell('a,b'), '"a,b"'); assert.equal(csvCell('say "hi"'), '"say ""hi"""'); assert.equal(csvCell("two\nlines"), '"two\nlines"');
  for (const f of ["=SUM(A1)", "+1", "-1", "@cmd", "\tx"]) assert.ok(csvCell(f).startsWith("'") || csvCell(f).startsWith("\"'"), f);
});
ok("toCsv: header, one line per pick, BOM, CRLF", () => {
  const out = toCsv(rows.slice(0, 3), { label: (u) => "Name " + u, email: () => "a@b.c", leagueName: () => "Premier, League" });
  assert.ok(out.startsWith("\uFEFFPlayer,Email,User ID,League,Match,Market,Pick,"));
  const lines = out.trim().split("\r\n"); assert.equal(lines.length, 4);
  assert.match(lines[1], /^Name uidAAAAAA,a@b\.c,uidAAAAAA,"Premier, League",Home m1 vs Away m1,Match result,Home win,55,2,10,\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z,/);
  assert.ok(lines[1].includes(",2–0 FT · Won"), "status text"); assert.ok(lines[2].includes(",-10"), "a negative profit stays a number");
  assert.equal(toCsv([]), "\uFEFFPlayer,Email,User ID,League,Match,Market,Pick,Model probability %,Odds,Stake,Saved at (UTC),Kick-off (UTC),Status,Score,Profit\r\n");
  const odd = toCsv([mk(A, "m9", { home: "=HYPERLINK(1)", savedAt: null, kickoff: null })]); assert.ok(odd.includes(",'=HYPERLINK(1) vs Away m9,"));
});

/* ---------- receipts for all players ---------- */
ok("sheetReceipts: one receipt per match day, every player's picks, named", () => {
  const s = sheetReceipts(rows, (u) => whoLabel(profiles[u], u));
  assert.deepEqual(s.map((r) => r.key), ["2026-11-25", "2026-11-21", "2026-11-01"]);
  const day = s[0]; assert.equal(day.id, "BIQ-A20261125"); assert.equal(day.picks.length, 6);
  assert.deepEqual([...new Set(day.picks.map((p) => p.by))].sort(), ["Kevin Muindi", "Player uidBBB"]);
  assert.equal(rows[0].by, undefined, "the rows themselves are not changed");
});
ok("the printed receipt names the player; the preview and the PDF still agree", () => {
  const r = sheetReceipts(rows, (u) => whoLabel(profiles[u], u))[0], o = { who: "", title: "ALL PICKS · ADMIN", now: NOW, leagueName: () => "League", tag: "all" };
  const L = layoutReceipt(r, o), texts = L.items.filter((i) => i.k === "text").map((i) => i.t), pdf = receiptPdf(r, o);
  assert.equal(texts.filter((t) => t === "Player: Kevin Muindi").length, 3); assert.equal(texts.filter((t) => t === "Player: Player uidBBB").length, 3);
  assert.ok(texts.includes("ALL PICKS · ADMIN")); assert.ok(pdf.includes("(Player: Kevin Muindi)") && pdf.includes("BIQ-A20261125"));
  const parts = receiptSvgParts(L), n = (re) => (pdf.match(re) || []).length;
  assert.equal(parts.filter((x) => x.tag === "text").length, n(/ Tj ET/g)); assert.equal(parts.filter((x) => x.tag === "rect").length, n(/ re f/g)); assert.ok(pdf.includes(`/MediaBox [0 0 ${L.W} ${L.H}]`));
  // a normal receipt (no `by`) is unchanged: no "Player:" line, and a pick without a name never prints "undefined"
  const plain = layoutReceipt({ ...r, picks: r.picks.map(({ by, ...p }) => p) }, o).items.filter((i) => i.k === "text").map((i) => i.t);
  assert.ok(!plain.some((t) => t.startsWith("Player:") || t.includes("undefined")));
  const blank = layoutReceipt({ ...r, picks: r.picks.map((p) => ({ ...p, by: "" })) }, o).items.filter((i) => i.k === "text").map((i) => i.t); assert.ok(!blank.some((t) => t.startsWith("Player:")));
});
ok("receipt file names: the tag is optional and always safe", () => {
  const r = { key: "2026-11-25" };
  assert.equal(receiptFile(r), "betiq-receipt-25-11-2026.pdf"); assert.equal(receiptFile(r, ""), "betiq-receipt-25-11-2026.pdf"); assert.equal(receiptFile(r, null), "betiq-receipt-25-11-2026.pdf");
  assert.equal(receiptFile(r, "Kevin Muindi"), "betiq-receipt-25-11-2026-kevin-muindi.pdf"); assert.equal(receiptFile(r, "all"), "betiq-receipt-25-11-2026-all.pdf");
  assert.equal(receiptFile(r, "José Ñandú"), "betiq-receipt-25-11-2026-jose-nandu.pdf"); assert.equal(receiptFile(r, "../../etc/passwd"), "betiq-receipt-25-11-2026-etc-passwd.pdf");
  assert.equal(receiptFile(r, "名前"), "betiq-receipt-25-11-2026.pdf", "nothing usable left: no tag");
  assert.ok(/^betiq-receipt-25-11-2026-[a-z0-9-]{1,30}\.pdf$/.test(receiptFile(r, "x".repeat(80) + " tail")));
  assert.equal(receiptFile({ key: "daily-2026-11-25-L1" }), "betiq-receipt-daily-25-11-2026-L1.pdf", "daily receipts keep their name");
});
console.log("\nALL ADMIN TESTS PASSED");
