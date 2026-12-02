// npm run test:pickedit  - reopening a saved pick on the analysis page with its market, selection and numbers already chosen.
import assert from "node:assert/strict";
import { betStart, editPatch, reanalyzePre, validEdit } from "../../src/lib/pickstate.js";
import { MARKETS, pickLabel } from "../../src/lib/util.js";

const ok = (name, fn) => { fn(); console.log("ok  " + name); };
const pick = (o = {}) => ({ id: "p1", v: 3, matchId: 900, league: "L1", homeId: 1, awayId: 2, home: "A", away: "B", market: "OU25", selection: "U", prob: 0.6, odds: 2.1, stake: 10, myProb: 0.555, mktProb: 0.5, kickoff: 2e9, ...o });

ok("reanalyzePre carries the match and the pick's own choices", () => {
  assert.deepEqual(reanalyzePre(pick()), { league: "L1", h: 1, a: 2, edit: { id: "p1", market: "OU25", selection: "U", odds: 2.1, stake: 10, myProb: 0.555 } });
  const bare = reanalyzePre(pick({ odds: undefined, stake: undefined, myProb: undefined })).edit;
  assert.deepEqual([bare.odds, bare.stake, bare.myProb], [null, null, null], "missing numbers become null");
  assert.deepEqual(reanalyzePre({ id: "old", v: 2, league: "L1", homeId: 1, awayId: 2, predicted: "D" }).edit.market, "1X2", "an old pick without a market is a match-result pick");
  assert.equal(reanalyzePre({ id: "old", v: 2, league: "L1", homeId: 1, awayId: 2, predicted: "D" }).edit.selection, "D");
});
ok("betStart without an edit is the normal start", () => {
  assert.deepEqual(betStart(null, "H"), { market: "1X2", sel: "H", odds: {}, stake: "", mine: "", editing: false });
  assert.deepEqual(betStart(undefined, "A"), { market: "1X2", sel: "A", odds: {}, stake: "", mine: "", editing: false });
});
ok("betStart with an edit selects the pick's market and selection and fills in its numbers", () => {
  assert.deepEqual(betStart(reanalyzePre(pick()).edit, "H"), { market: "OU25", sel: "U", odds: { U: "2.1" }, stake: "10", mine: "55.5", editing: true });
  assert.deepEqual(betStart(reanalyzePre(pick({ odds: null, stake: null, myProb: null })).edit, "H"), { market: "OU25", sel: "U", odds: {}, stake: "", mine: "", editing: true }, "a pick saved without numbers opens with empty fields");
});
ok("every market and selection of the app round-trips", () => {
  let n = 0;
  for (const [m, def] of Object.entries(MARKETS)) for (const s of Object.keys(def.sel)) { const b = betStart(reanalyzePre(pick({ market: m, selection: s })).edit, "H"); assert.equal(b.market, m); assert.equal(b.sel, s); assert.ok(b.editing); assert.ok(pickLabel({ market: b.market, selection: b.sel })); n++; }
  assert.equal(n, Object.values(MARKETS).reduce((t, m) => t + Object.keys(m.sel).length, 0), "every selection of every market was checked");
});
ok("a market or selection that does not exist falls back to the normal start", () => {
  for (const e of [{ market: "NOPE", selection: "U" }, { market: "OU25", selection: "Z" }, { market: "constructor", selection: "x" }, { market: "__proto__", selection: "x" }, { market: "OU25", selection: "toString" }, { market: 1, selection: "U" }, { market: "OU25" }, {}, "x", 5]) {
    assert.ok(!validEdit(e), JSON.stringify(e)); assert.deepEqual(betStart(e, "D"), { market: "1X2", sel: "D", odds: {}, stake: "", mine: "", editing: false });
  }
});
ok("hostile numbers are not turned into field text", () => {
  const b = betStart({ market: "1X2", selection: "H", odds: "2.5", stake: -3, myProb: 1.4 }, "A");
  assert.deepEqual([b.odds, b.stake, b.mine, b.editing], [{}, "", "", true], "strings, negatives and probabilities of 100% or more are ignored");
  assert.deepEqual(betStart({ market: "1X2", selection: "H", odds: NaN, stake: Infinity, myProb: 0 }, "A").odds, {});
});
ok("the text it fills in is accepted by the same checks as the inline edit form", () => {
  const b = betStart(reanalyzePre(pick()).edit, "H"), r = editPatch(pick(), { odds: b.odds.U, stake: b.stake, mine: b.mine });
  assert.ok(!r.error, r.error); assert.equal(r.patch.odds, 2.1); assert.equal(r.patch.stake, 10); assert.equal(r.patch.myProb, 0.555);
});
console.log("\nALL PICK EDIT TESTS PASSED");
