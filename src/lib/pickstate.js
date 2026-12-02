import { MARKETS, pickMarket, pickSel, settle } from "./util.js";
import { validOdds } from "./value.js";

// The only fields of a saved pick that may change, and only before kick-off (firestore.rules enforces both).
export const EDITABLE = ["odds", "stake", "myProb", "mktProb"];
// Same test as the rule: a stored kick-off time that is still in the future (and, for the screen, nothing known yet about the match).
export const canEditPick = (p, nowMs) => p.v === 3 && !!p.matchId && typeof p.kickoff === "number" && p.kickoff * 1000 > nowMs && p.won == null && !p.live && !p.wait;
// Turns the three edit fields (text) into the update, or an error message. The market probability was worked out from the old odds, so it is cleared when the odds change.
export function editPatch(p, { odds, stake, mine }) {
  const txt = (v) => String(v ?? "").trim().replace(",", "."), o = txt(odds), s = txt(stake), m = txt(mine);
  const od = o === "" ? null : Number(o), st = s === "" ? null : Number(s), my = m === "" ? null : Number(m);
  if (od != null && !validOdds(od)) return { error: "Odds must be a decimal number above 1, for example 2.10." };
  if (st != null && !(Number.isFinite(st) && st > 0)) return { error: "Stake must be a number above 0." };
  if (st != null && od == null) return { error: "Add the odds too: a stake needs a price." };
  if (my != null && !(Number.isFinite(my) && my > 0 && my < 100)) return { error: "Your probability must be between 0 and 100." };
  return { patch: { odds: od, stake: st, myProb: my == null ? null : my / 100, mktProb: od === (p.odds ?? null) ? (p.mktProb ?? null) : null } };
}

// Opening an open pick for changing: the analysis page gets the match plus the pick's own market, selection and typed numbers (its "edit" mode, see pages/Analyze.jsx).
// Saving there replaces this pick: the rules never let a saved pick's market or selection change in place, so the new pick is created and this one deleted in one batch.
export const reanalyzePre = (p) => ({ league: p.league, h: p.homeId, a: p.awayId, edit: { id: p.id, market: pickMarket(p), selection: pickSel(p), odds: p.odds ?? null, stake: p.stake ?? null, myProb: p.myProb ?? null } });
// Is this the market and selection of a real market line? (a stored value from an old app version, or a damaged one, must never break the page)
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export const validEdit = (e) => !!e && typeof e.market === "string" && typeof e.selection === "string" && own(MARKETS, e.market) && own(MARKETS[e.market].sel, e.selection);
// Starting values of the bet card on the analysis page. Normal: "Match result" on the model's favourite (`outcome`), nothing typed.
// Editing a pick: its market and selection, and the numbers saved with it (odds of the selection, stake, own % as typed). Same text the card's own fields hold.
export function betStart(edit, outcome) {
  if (!validEdit(edit)) return { market: "1X2", sel: outcome, odds: {}, stake: "", mine: "", editing: false };
  const pos = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
  return { market: edit.market, sel: edit.selection, odds: pos(edit.odds) ? { [edit.selection]: String(edit.odds) } : {}, stake: pos(edit.stake) ? String(edit.stake) : "",
    mine: pos(edit.myProb) && edit.myProb < 1 ? String(Math.round(edit.myProb * 1000) / 10) : "", editing: true };
}

// A saved pick plus the newest evidence about its match. `phase` comes from phaseOf (live feed, finals, change feed, schedule).
// A result from the data sync (p.won already set by loadPicks) is authoritative and is never overridden.
// Result: the pick, with one of: settled (score, won, profit, fin: "FT"), live (live: row), or a waiting state (wait: kind).
export function pickWithLive(p, phase) {
  if (p.won != null || p.v !== 3 || !p.matchId || !phase) return p;
  if (phase.kind === "finished" && phase.hg != null && phase.ag != null) return { ...p, score: `${phase.hg}–${phase.ag}`, ...settle(p, phase.hg, phase.ag), from: phase.src };
  if (phase.kind === "live") return { ...p, live: phase.row, liveStale: phase.stale };
  if (["overdue", "left", "postponed", "cancelled", "disrupted"].includes(phase.kind)) return { ...p, wait: phase.kind, raw: phase.raw };
  return p;
}
