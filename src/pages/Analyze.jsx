import { useEffect, useMemo, useRef, useState } from "react";
import { collection, doc, serverTimestamp, setDoc, writeBatch } from "firebase/firestore";
import { Alert, Button, Card, Col, Row } from "react-bootstrap";
import { auth, db } from "../lib/firebase";
import { fresh, loadResults, useComp } from "../lib/data";
import { analyze } from "../lib/analysis";
import { MARKETS, dayLabel, pickLabel, upcoming } from "../lib/util";
import { validEdit } from "../lib/pickstate";
import { phaseOf, preMatchLock } from "../lib/phase";
import { useLive } from "../lib/useLive";
import AnalysisView from "../components/AnalysisView";
import CompSelect from "../components/CompSelect";
import { useToast } from "../components/Toasts";
import { Days, Load, Pager, SearchBox, Spin, TeamSelect, hit, usePaged } from "../components/ui";

const pairKey = (x, y) => `${Math.min(x, y)}_${Math.max(x, y)}`;

function Fixtures({ fixtures, byId, onOpen }) {
  const [q, setQ] = useState("");
  const list = fixtures.filter((f) => !q.trim() || hit(q, `${byId[f.h]?.name} ${byId[f.a]?.name} ${dayLabel(f.t)}`));
  const pg = usePaged(list, 10, q + (fixtures[0]?.league ?? ""));
  return (
    <div>
      <div className="d-flex flex-wrap align-items-center gap-3 mb-3">
        <h2 className="h5 mb-0"><i className="bi bi-calendar3 me-2 text-primary" />Upcoming fixtures <span className="small text-body-secondary fw-normal">tap one to analyze it</span></h2>
        <SearchBox value={q} onChange={setQ} placeholder="Search team or date" style={{ maxWidth: 300 }} />
      </div>
      {pg.slice.length ? <Days list={pg.slice} byId={byId} onOpen={onOpen} /> : <Alert variant="secondary">No upcoming fixtures found.</Alert>}
      <Pager page={pg.page} pages={pg.pages} onChange={pg.setPage} />
    </div>
  );
}

// pre.edit (optional): a saved pick opened for changing (from My Picks). The analysis then starts on that pick's market and selection, and saving replaces it:
// the new pick is created and the old one deleted in ONE batch, so a failure can never leave both or neither. onEditDone: leave edit mode (back to My Picks).
export default function Analyze({ user, d, pre, onEditDone }) {
  const [edit, setEdit] = useState(pre?.edit ?? null), saving = useRef(false);
  const [code, setCode] = useState(pre?.league ?? d.compCode ?? d.entries[0]?.code);
  const [h, setH] = useState(pre?.h ?? null), [a, setA] = useState(pre?.a ?? null);
  const { doc: liveDoc, nowMs } = useLive(), toast = useToast();
  const [out, setOut] = useState(null), [h2hInfo, setH2h] = useState(null), [msg, setMsg] = useState(null), [busy, setBusy] = useState(false), [saved, setSaved] = useState(false);
  const s = useComp(code), comp = d.byCode[code];
  const byId = useMemo(() => { const m = { ...d.byId }; for (const t of s.data?.teams ?? []) m[t.id] = { ...t, league: code }; return m; }, [d.byId, s.data, code]);
  const teams = s.data?.teams ?? [], act = teams.filter((t) => t.active);
  const pool = (act.length ? act : teams).map((t) => ({ ...t, league: code })).sort((x, y) => String(x.name).localeCompare(String(y.name)));
  const fixtures = upcoming((s.data?.fixtures ?? []).filter((f) => !["postponed", "cancelled", "canceled"].includes(f.s))).map((f) => ({ ...f, league: code }));
  // choosing a team pre-fills its next opponent from the upcoming fixtures (home team picks the away side and vice versa)
  const pickH = (id) => { setH(id); if (id && !a) { const f = fixtures.find((x) => x.h === id); if (f) setA(f.a); } };
  const pickA = (id) => { setA(id); if (id && !h) { const f = fixtures.find((x) => x.a === id); if (f) setH(f.h); } };

  useEffect(() => { if (pre?.h && pre?.a && s.data) run(pre.h, pre.a); /* eslint-disable-next-line */ }, [s.data]);

  async function run(hid, aid) {
    setMsg(null); setOut(null); setSaved(false); setH2h(null);
    if (edit && (hid !== pre?.h || aid !== pre?.a)) setEdit(null);   // a different match is a new pick, never a replacement of the one being edited
    const H = pool.find((t) => t.id === hid) ?? byId[hid], A = pool.find((t) => t.id === aid) ?? byId[aid];
    if (!H || !A || H.id === A.id) return setMsg({ type: "warning", text: "Pick two different teams." });
    setBusy(true);
    try {
      const lg = await loadResults(code);
      if (!lg.results.length) throw new Error("No results synced for this competition yet.");
      const fx = fixtures.find((f) => f.h === H.id && f.a === A.id) ?? null;
      const [hd, rq, det] = await Promise.all([fresh("h2h", pairKey(H.id, A.id)).catch(() => null), fresh("requests", "h2h_" + pairKey(H.id, A.id)).catch(() => null), fx ? fresh("details", fx.id).catch(() => null) : null]);
      setH2h({ doc: hd, queued: !!rq, canRequest: !!fx });
      setOut({ ...analyze({ results: lg.results, H, A, byId, code, comp, extraH2H: hd?.matches }), fx, details: det });
    } catch (e) { setMsg({ type: "danger", text: "Analysis failed: " + e.message }); }
    setBusy(false);
  }
  const phase = out?.fx ? phaseOf(out.fx, liveDoc, nowMs) : null, lock = preMatchLock(phase);
  async function save(pick) {
    if (lock) { setMsg({ type: "danger", text: lock }); return; }
    if (saving.current) return;   // a double tap must not save twice
    saving.current = true;
    try {
      const { H, A, fx } = out, batch = writeBatch(db);
      batch.set(doc(collection(db, "users", user.uid, "picks")), { v: 3, matchId: fx?.id ?? null, kickoff: phase?.t ?? fx?.t ?? null, league: code, homeId: H.id, awayId: A.id, home: H.name, away: A.name,
        market: pick.market, selection: pick.selection, prob: pick.prob, odds: pick.odds, stake: pick.stake, myProb: pick.myProb ?? null, mktProb: pick.mktProb ?? null, createdAt: serverTimestamp() });
      if (edit?.id) batch.delete(doc(db, "users", user.uid, "picks", edit.id));   // editing: the old pick goes in the same atomic write
      await batch.commit();
      setSaved(true);
      if (edit?.id) { toast.push({ text: "Pick replaced" }); onEditDone?.(); } else toast.push({ text: "Saved to My Picks" });
    } catch (e) { setMsg({ type: "danger", text: "Could not save: " + e.message }); }
    finally { saving.current = false; }
  }
  async function requestH2H() {
    setH2h((x) => ({ ...x, busy: true }));
    try {
      const { H, A, fx } = out;
      await setDoc(doc(db, "requests", "h2h_" + pairKey(H.id, A.id)), { kind: "h2h", league: code, eid: fx.id, h: H.id, a: A.id, at: serverTimestamp(), uid: auth.currentUser?.uid });
      setH2h((x) => ({ ...x, queued: true, busy: false }));
    } catch (e) { setH2h((x) => ({ ...x, busy: false })); setMsg({ type: "danger", text: "Could not queue the request: " + e.message }); }
  }
  const changeComp = (c) => { setCode(c); setH(null); setA(null); setOut(null); setMsg(null); setEdit(null); };
  const back = () => { setOut(null); setMsg(null); setSaved(false); setH2h(null); setEdit(null); window.scrollTo({ top: 0, behavior: "smooth" }); };   // back to the matches list
  const openFx = (m) => { setH(m.h); setA(m.a); run(m.h, m.a); window.scrollTo({ top: 0, behavior: "smooth" }); };

  return (
    <div className="d-flex flex-column gap-3">
      <p className="text-body-secondary mb-0">Choose a competition and two teams. BetIQ reads their form, head-to-head history and statistics, then estimates the result.</p>
      <Card className="picker"><Card.Body className="d-flex flex-column gap-3">
        <Row className="g-2"><Col xs={12} md={6} lg={4}><CompSelect entries={d.entries} value={code} onChange={changeComp} /></Col></Row>
        {s.err ? <Alert variant="warning" className="mb-0">{s.err}</Alert> : !s.data ? <Spin kind="inline" /> : (
          <Row className="g-2 align-items-end">
            <Col xs={12} md><TeamSelect label="Home team" teams={pool} value={h} disabledId={a} onChange={pickH} placeholder="Choose home team" /></Col>
            <Col xs="auto" className="d-none d-md-block pb-1"><Button variant="outline-secondary" aria-label="Swap teams" disabled={!h && !a} onClick={() => { setH(a); setA(h); }}><i className="bi bi-arrow-left-right" /></Button></Col>
            <Col xs={12} md><TeamSelect label="Away team" teams={pool} value={a} disabledId={h} onChange={pickA} placeholder="Choose away team" /></Col>
            <Col xs={12} md="auto" className="d-grid"><Button variant="primary" size="lg" disabled={busy || !h || !a} onClick={() => run(h, a)}>{busy ? "Analyzing…" : <><i className="bi bi-lightning-charge-fill me-1" />Analyze</>}</Button></Col>
          </Row>)}
      </Card.Body></Card>
      {msg && <Alert variant={msg.type} className="mb-0">{msg.text}</Alert>}
      {edit && out && !busy && <Alert variant="info" className="mb-0 d-flex align-items-center gap-2 flex-wrap">
        <i className="bi bi-pencil-square" aria-hidden="true" />
        <span className="me-auto">Changing your pick{validEdit(edit) && <>: <strong>{MARKETS[edit.market].label}, {pickLabel(edit)}</strong></>}. {validEdit(edit) && "Its market, selection, odds, stake and % are filled in below. "}Choose what you want and press <strong>Replace my pick</strong>: the new pick takes the place of the old one.</span>
        <Button size="sm" variant="outline-secondary" onClick={onEditDone}>Cancel</Button>
      </Alert>}
      {busy && <Spin />}
      {out && !busy && <div><Button size="sm" variant="outline-secondary" onClick={back}><i className="bi bi-arrow-left me-1" />Back to matches</Button></div>}
      {out && <AnalysisView out={out} fx={out.fx} byId={byId} onSave={save} saved={saved} locked={lock} h2hInfo={h2hInfo} onRequestH2H={requestH2H} details={out.details} edit={edit} />}
      {!out && !busy && s.data && (fixtures.length ? <Fixtures fixtures={fixtures} byId={byId} onOpen={openFx} /> : <Alert variant="info">No upcoming fixtures in this competition right now. You can still pick any two teams above.</Alert>)}
    </div>
  );
}
