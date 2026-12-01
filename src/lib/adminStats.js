// Admin console logic. Pure (no Firebase, no DOM, no React): unit-tested in scripts/dev/test-admin.mjs.
// A "row" is one saved pick of one player, as the Admin console builds it: the pick document plus
//   uid      the player's id (the `users/<uid>` the pick lives under)
//   savedAt  when the player saved it (unix seconds; null for very old picks that have no timestamp)
// and, after settling (lib/picks.js settlePicks + lib/pickstate.js pickWithLive), the usual t / won / score / profit / live / wait.
import { buildReceipts, dayKey, isOpen, statusOf } from "./receipts.js";
import { MARKETS, dayDMY, pickLabel, pickMarket } from "./util.js";

const num = (v) => (Number.isFinite(v) ? v : -Infinity);
const sum = (l, f) => l.reduce((s, x) => s + f(x), 0);

/* ---------- people ---------- */
// The name shown for a player: profile name, else email, else a short id (a player who has picks but has not opened the app since profiles were added).
export const whoLabel = (w, uid) => w?.name || w?.email || `Player ${String(uid ?? "").slice(0, 6)}`;

/* ---------- status ---------- */
// won | lost | live | wait (postponed, overdue ...) | open (waiting for its match) | other (an old pick that can not be tracked)
export const statusKey = (p) => (p.won === true ? "won" : p.won === false ? "lost" : p.live ? "live" : p.wait ? "wait" : isOpen(p) ? "open" : "other");
export const STATUS_FILTERS = [["all", "All"], ["pending", "Pending"], ["won", "Won"], ["lost", "Lost"]];
export const inStatus = (p, f) => { const k = statusKey(p); return f === "pending" ? k === "open" || k === "live" || k === "wait" : f === "won" || f === "lost" ? k === f : true; };

/* ---------- periods and filtering ---------- */
export const PERIODS = [["all", "All time"], ["today", "Saved today"], ["7d", "Last 7 days"], ["30d", "Last 30 days"]];
// Unix seconds from which a pick counts as "saved in the period" (null = no limit). "today" starts at local midnight.
export function sinceOf(period, nowSec) {
  if (period === "today") { const d = new Date(nowSec * 1000); d.setHours(0, 0, 0, 0); return d.getTime() / 1000; }
  if (period === "7d") return nowSec - 7 * 86400;
  if (period === "30d") return nowSec - 30 * 86400;
  return null;
}
// every word typed must appear in the text (same rule as the search boxes elsewhere in the app)
export const textHit = (q, text) => { const t = String(text).toLowerCase(); return q.trim().toLowerCase().split(/\s+/).filter(Boolean).every((w) => t.includes(w)); };
// q: every typed word must appear in haystack(p). since: picks saved before it (or with no save time) are left out.
export function filterRows(rows, { q = "", status = "all", since = null, haystack = () => "" } = {}) {
  return rows.filter((p) => (since == null || (Number.isFinite(p.savedAt) && p.savedAt >= since)) && inStatus(p, status) && textHit(q, haystack(p)));
}
// Newest save first; picks without a save time last.
export const byNewest = (rows) => [...rows].sort((a, b) => num(b.savedAt) - num(a.savedAt) || String(a.uid + a.id).localeCompare(String(b.uid + b.id)));

/* ---------- numbers ---------- */
const perf = (list) => {
  const done = list.filter((p) => p.won != null), staked = done.filter((p) => p.profit != null), stake = sum(staked, (p) => p.stake), profit = sum(staked, (p) => p.profit);
  return { settled: done.length, won: done.filter((p) => p.won).length, hit: done.length ? done.filter((p) => p.won).length / done.length : null, profit: staked.length ? profit : null, roi: stake ? profit / stake : null };
};

// Headline numbers for a set of rows. today: picks saved on the local day of nowSec.
export function totals(rows, nowSec) {
  const today = dayKey(nowSec);
  return { picks: rows.length, players: new Set(rows.map((p) => p.uid)).size, today: rows.filter((p) => Number.isFinite(p.savedAt) && dayKey(p.savedAt) === today).length, open: rows.filter(isOpen).length, ...perf(rows) };
}

// One entry per player: everyone who has a profile (even with no picks yet) and everyone who has picks (even with no profile).
// profiles: { [uid]: { name, email, photo, joined, lastSeen } }.
export function userBoard(rows, profiles = {}) {
  const by = new Map(), slot = (uid) => { if (!by.has(uid)) by.set(uid, []); return by.get(uid); };
  for (const p of rows) slot(p.uid).push(p);
  for (const uid of Object.keys(profiles)) slot(uid);
  return [...by].map(([uid, list]) => {
    const w = profiles[uid] ?? null, saved = list.map((p) => p.savedAt).filter(Number.isFinite);
    return { uid, who: w, label: whoLabel(w, uid), rows: list, picks: list.length, open: list.filter(isOpen).length, ...perf(list), lastSaved: saved.length ? Math.max(...saved) : null, lastActive: w?.lastSeen ?? null };
  });
}
export const SORTS = [["recent", "Most recent"], ["picks", "Most picks"], ["hit", "Best hit rate"], ["profit", "Best profit"], ["name", "Name"]];
export function sortBoard(list, key) {
  if (key === "name") return [...list].sort((a, b) => a.label.localeCompare(b.label));
  const f = { picks: (u) => u.picks, hit: (u) => num(u.hit), profit: (u) => num(u.profit) }[key] ?? ((u) => num(u.lastSaved ?? u.lastActive));
  return [...list].sort((a, b) => f(b) - f(a) || b.picks - a.picks || a.label.localeCompare(b.label));   // NaN (two missing values) is falsy: the next test decides
}

// Picks saved per local day for the last n days, oldest first: [{ key, label, short, count }]. Noon is used as the anchor so a daylight-saving change can not skip or repeat a day.
export function perDay(rows, n, nowSec) {
  const base = new Date(nowSec * 1000); base.setHours(12, 0, 0, 0);
  const days = Array.from({ length: n }, (_, i) => { const t = base.getTime() / 1000 - (n - 1 - i) * 86400; return { key: dayKey(t), label: dayDMY(t), short: String(new Date(t * 1000).getDate()), count: 0 }; });
  const at = new Map(days.map((d) => [d.key, d]));
  for (const p of rows) if (Number.isFinite(p.savedAt)) { const d = at.get(dayKey(p.savedAt)); if (d) d.count++; }
  return days;
}

// "just now", "12 min ago", "5 h ago", "3 d ago"; older: the date. Not a number: "never".
export function ago(t, nowSec) {
  if (!Number.isFinite(t)) return "never";
  const s = Math.max(0, Math.round(nowSec - t));
  if (s < 45) return "just now";
  if (s < 3600) return Math.max(1, Math.floor(s / 60)) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + " h ago";
  if (s < 7 * 86400) return Math.floor(s / 86400) + " d ago";
  return dayDMY(t);
}

/* ---------- receipts ---------- */
// One receipt per match day with EVERY player's picks in it; each pick carries `by` (the player), which the receipt prints under the league.
// Its number starts BIQ-A so it can never be mistaken for a player's own receipt of the same day (BIQ-yyyymmdd).
export const sheetReceipts = (rows, label) => buildReceipts(rows.map((p) => ({ ...p, by: label(p.uid) }))).map((r) => ({ ...r, id: "BIQ-A" + r.key.replace(/-/g, "") }));

/* ---------- CSV export ---------- */
const COLS = ["Player", "Email", "User ID", "League", "Match", "Market", "Pick", "Model probability %", "Odds", "Stake", "Saved at (UTC)", "Kick-off (UTC)", "Status", "Score", "Profit"];
// One CSV field. Text that starts with = + - @ (or a tab / carriage return) is prefixed with ' so a spreadsheet never runs it as a formula; numbers are left alone.
export function csvCell(v) {
  if (v == null) return "";
  let s = String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const iso = (t) => (Number.isFinite(t) ? new Date(t * 1000).toISOString() : "");
// UTF-8 with a byte-order mark (Excel then reads accents correctly), CRLF line ends.
export function toCsv(rows, { label = () => "", email = () => "", leagueName = () => null } = {}) {
  const lines = [COLS.map(csvCell).join(",")];
  for (const p of rows) {
    lines.push([label(p.uid), email(p.uid), p.uid, leagueName(p.league) ?? p.league, `${p.home} vs ${p.away}`, MARKETS[pickMarket(p)]?.label ?? pickMarket(p), pickLabel(p),
      typeof p.prob === "number" ? Math.round(p.prob * 1000) / 10 : null, p.odds ?? null, p.stake ?? null, iso(p.savedAt), iso(p.kickoff), statusOf(p), p.score ?? null, typeof p.profit === "number" ? Number(p.profit.toFixed(2)) : null].map(csvCell).join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
