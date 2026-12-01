import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Badge, Button, Card, Col, Form, ListGroup, Row } from "react-bootstrap";
import { isAdmin, isAdminEmail } from "../lib/admin";
import { useAdminData } from "../lib/useAdminData";
import { settlePicks } from "../lib/picks";
import { pickWithLive } from "../lib/pickstate";
import { phaseOf } from "../lib/phase";
import { useLive } from "../lib/useLive";
import { PERIODS, SORTS, STATUS_FILTERS, ago, byNewest, filterRows, perDay, sheetReceipts, sinceOf, sortBoard, statusKey, textHit, toCsv, totals, userBoard, whoLabel } from "../lib/adminStats";
import { MARKETS, dateTimeLabel, dayLabel, dmy, pct, pickLabel, pickMarket } from "../lib/util";
import { buildReceipts, money, slug } from "../lib/receipts";
import { Pager, SearchBox, Spin, Stat, usePaged } from "../components/ui";
import { Count } from "../components/Motion";
import ReceiptPreview from "../components/ReceiptPreview";
import { useToast } from "../components/Toasts";
import { Receipt, tone } from "./Picks";

// Admin console (administrators only: lib/admin.js in the app, `isAdmin()` in firestore.rules in the database).
// Everything here is READ-ONLY: an administrator sees every player's picks, when each was saved, previews and downloads receipts, and exports a CSV,
// but cannot create, change or delete a player's pick (the rules do not allow it).
const when = (t) => (Number.isFinite(t) ? dateTimeLabel(t) : "n/a");
const rowKey = (p) => p.uid + "/" + p.id;
const mark = (p) => `${p.home} vs ${p.away}`;
function saveFile(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const csvName = (tag) => `betiq-picks-${dmy(Date.now() / 1000, "-")}${slug(tag) ? "-" + slug(tag) : ""}.csv`;

/* ---------- small pieces ---------- */
function Avatar({ w, label, size = 36 }) {
  const [bad, setBad] = useState(false);
  if (w?.photo && !bad) return <img src={w.photo} alt="" width={size} height={size} className="rounded-circle flex-shrink-0" referrerPolicy="no-referrer" onError={() => setBad(true)} />;
  return <span className="avatar-fallback" style={{ width: size, height: size, fontSize: size * 0.42 }}>{(label || "?")[0].toUpperCase()}</span>;
}
// u: { who: profile | null, label }
function Who({ u, size = 36 }) {
  const email = u.who?.email;
  return (
    <span className="d-flex align-items-center gap-2 min-w-0">
      <Avatar w={u.who} label={u.label} size={size} />
      <span className="d-flex flex-column min-w-0">
        <span className="fw-medium text-truncate">{u.label}{isAdminEmail(email) && <Badge bg="warning" text="dark" className="ms-2 align-middle">Admin</Badge>}</span>
        <span className="tiny text-body-secondary text-truncate">{email ?? "profile not synced yet"}</span>
      </span>
    </span>
  );
}
function Status({ p }) {
  const k = statusKey(p);
  return (
    <div className="text-end" style={{ minWidth: 118 }}>
      {k === "won" || k === "lost" ? <><Badge bg={k === "won" ? "success" : "danger"}>{p.score} · FT · {k === "won" ? "Won" : "Lost"}</Badge>{typeof p.profit === "number" && <div className={"small " + (p.profit >= 0 ? "text-success" : "text-danger")}>{money(p.profit)}</div>}</>
        : k === "live" ? <Badge bg="danger" className={p.liveStale ? "opacity-50" : ""}>Live · {p.live.hg ?? "–"}–{p.live.ag ?? "–"}</Badge>
        : k === "wait" ? <Badge bg="warning" text="dark">{p.wait === "postponed" ? "Postponed" : p.wait === "cancelled" ? "Cancelled" : "Awaiting result"}</Badge>
        : <Badge bg="secondary">{p.v !== 3 ? "Not tracked" : p.matchId ? "Pending" : "No fixture"}</Badge>}
    </div>
  );
}
// One pick inside a receipt: read-only, with the time the player saved it. showWho: the all-players sheet names the player on every line.
function AdminPick({ p, lg, showWho }) {
  return (
    <ListGroup.Item className="d-flex align-items-center gap-3 flex-wrap py-2">
      <div className="flex-fill" style={{ minWidth: 180 }}>
        <div className="fw-medium">{mark(p)}</div>
        <div className="small text-body-secondary"><i className="bi bi-trophy me-1" />{lg?.name ?? p.league}{showWho && p.by && <><span className="mx-1">·</span><i className="bi bi-person me-1" />{p.by}</>}</div>
        <div className="tiny text-body-secondary"><i className="bi bi-clock-history me-1" />Saved {when(p.savedAt)} · Kick-off {when(p.kickoff)}</div>
      </div>
      <div className="text-end"><div>{pickLabel(p)}</div><div className="small text-body-secondary">{MARKETS[pickMarket(p)]?.label}{typeof p.prob === "number" && ` · ${pct(p.prob)}`}</div></div>
      {typeof p.odds === "number" && <div className="text-end small"><div>@ {p.odds.toFixed(2)}</div>{p.stake ? <div className="text-body-secondary">stake {p.stake}</div> : null}</div>}
      <Status p={p} />
    </ListGroup.Item>
  );
}
function DayBars({ list }) {
  const max = Math.max(1, ...list.map((x) => x.count));
  return (
    <div className="adm-bars" role="img" aria-label={`Picks saved per day, last ${list.length} days`}>
      {list.map((x, i) => <div key={x.key} className="adm-bar" title={`${x.label}: ${x.count} pick${x.count === 1 ? "" : "s"}`}><i className={x.count ? "" : "zero"} style={{ height: `calc((100% - 16px) * ${x.count / max})`, animationDelay: `${i * 25}ms` }} /><span>{x.short}</span></div>)}
    </div>
  );
}

/* ---------- receipts (a player's own, or the all-players day sheets): the same card, preview and PDF as My Picks ---------- */
function ReceiptList({ receipts, d, who, extra, renderPick, resetKey }) {
  const [opened, setOpened] = useState({}), [preview, setPreview] = useState(null), pg = usePaged(receipts, 6, resetKey);
  const isOpen = (r) => (r.key in opened ? opened[r.key] : r.open || r.key === receipts[0]?.key);
  const toggle = (r) => setOpened((o) => ({ ...o, [r.key]: !isOpen(r) }));
  const setAll = (v) => setOpened(Object.fromEntries(receipts.map((r) => [r.key, v])));
  if (!receipts.length) return <Alert variant="secondary" className="mb-0">No receipts to show.</Alert>;
  return (
    <>
      <div className="d-flex gap-2 justify-content-end">
        <Button size="sm" variant="outline-secondary" onClick={() => setAll(true)}><i className="bi bi-arrows-expand me-1" />Expand all</Button>
        <Button size="sm" variant="outline-secondary" onClick={() => setAll(false)}><i className="bi bi-arrows-collapse me-1" />Collapse all</Button>
      </div>
      {pg.slice.map((r) => <Receipt key={r.key} r={r} d={d} who={who} extra={extra} open={isOpen(r)} onToggle={() => toggle(r)} onPreview={setPreview} renderPick={renderPick} />)}
      <Pager page={pg.page} pages={pg.pages} onChange={pg.setPage} />
      <ReceiptPreview receipt={preview} opts={{ leagueName: (c) => d.byCode[c]?.name ?? null, who, ...extra }} onHide={() => setPreview(null)} />
    </>
  );
}

/* ---------- tab 1: activity (every pick, newest save first) ---------- */
function FeedRow({ p, u, lg, nowSec, isNew, onUser }) {
  return (
    <ListGroup.Item className={"d-flex align-items-center gap-3 flex-wrap py-3" + (isNew ? " adm-new" : "")}>
      <button type="button" className="btn btn-link p-0 border-0 text-start text-decoration-none text-body adm-who" title="Open this player" onClick={() => onUser(p.uid)}><Who u={u} /></button>
      <div className="flex-fill" style={{ minWidth: 200 }}>
        <div className="fw-medium">{isNew && <Badge bg="success" className="me-2">New</Badge>}{mark(p)}</div>
        <div className="small text-body-secondary"><i className="bi bi-trophy me-1" />{lg?.name ?? p.league} · {MARKETS[pickMarket(p)]?.label}: <span className="text-body">{pickLabel(p)}</span>{typeof p.prob === "number" && ` · ${pct(p.prob)}`}</div>
      </div>
      {typeof p.odds === "number" && <div className="text-end small"><div>@ {p.odds.toFixed(2)}</div>{p.stake ? <div className="text-body-secondary">stake {p.stake}</div> : null}</div>}
      <div className="small text-body-secondary text-end">
        <div title={when(p.savedAt)}><i className="bi bi-clock me-1" />Saved {ago(p.savedAt, nowSec)}</div>
        <div>Kick-off {when(p.kickoff)}</div>
      </div>
      <Status p={p} />
    </ListGroup.Item>
  );
}
function Activity({ rows, prof, d, nowSec, fresh, onUser }) {
  const [q, setQ] = useState(""), [status, setStatus] = useState("all"), [period, setPeriod] = useState("all");
  const lgName = (c) => d.byCode[c]?.name ?? "";
  const hay = (p) => `${whoLabel(prof[p.uid], p.uid)} ${prof[p.uid]?.email ?? ""} ${mark(p)} ${lgName(p.league)} ${p.league} ${pickLabel(p)} ${MARKETS[pickMarket(p)]?.label ?? ""} ${Number.isFinite(p.savedAt) ? dmy(p.savedAt) : ""} ${Number.isFinite(p.t) ? dmy(p.t) : ""}`;
  const list = useMemo(() => byNewest(filterRows(rows, { q, status, since: sinceOf(period, Math.floor(nowSec)), haystack: hay })), [rows, q, status, period, prof, d, Math.floor(nowSec / 60)]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pg = usePaged(list, 12, q + status + period);
  const exportCsv = () => saveFile(csvName(), toCsv(list, { label: (uid) => whoLabel(prof[uid], uid), email: (uid) => prof[uid]?.email ?? "", leagueName: (c) => d.byCode[c]?.name ?? null }), "text/csv;charset=utf-8");
  return (
    <>
      <div className="d-flex flex-wrap gap-2 align-items-center">
        <SearchBox value={q} onChange={setQ} placeholder="Search player, team, league, pick or date" style={{ maxWidth: 380 }} />
        <Form.Select size="sm" style={{ width: "auto" }} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>{STATUS_FILTERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Form.Select>
        <Form.Select size="sm" style={{ width: "auto" }} aria-label="Saved" value={period} onChange={(e) => setPeriod(e.target.value)}>{PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Form.Select>
        <Button size="sm" variant="outline-secondary" className="ms-auto" disabled={!list.length} onClick={exportCsv}><i className="bi bi-filetype-csv me-1" />Export CSV ({list.length})</Button>
      </div>
      {!list.length ? <Alert variant="secondary" className="mb-0">{rows.length ? "No picks match these filters." : "No player has saved a pick yet. New picks appear here the moment they are saved."}</Alert>
        : <Card><ListGroup variant="flush">{pg.slice.map((p) => <FeedRow key={rowKey(p)} p={p} u={{ who: prof[p.uid] ?? null, label: whoLabel(prof[p.uid], p.uid) }} lg={d.byCode[p.league]} nowSec={nowSec} isNew={fresh.has(rowKey(p))} onUser={onUser} />)}</ListGroup></Card>}
      <Pager page={pg.page} pages={pg.pages} onChange={pg.setPage} />
    </>
  );
}

/* ---------- tab 2: players ---------- */
function Players({ board, nowSec, onUser }) {
  const [sort, setSort] = useState("recent"), [q, setQ] = useState("");
  const list = useMemo(() => sortBoard(board.filter((u) => textHit(q, `${u.label} ${u.who?.email ?? ""}`)), sort), [board, q, sort]);
  const pg = usePaged(list, 10, q + sort);
  const key = (u) => (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onUser(u.uid); } };
  return (
    <>
      <div className="d-flex flex-wrap gap-2 align-items-center">
        <SearchBox value={q} onChange={setQ} placeholder="Search name or email" style={{ maxWidth: 320 }} />
        <Form.Select size="sm" style={{ width: "auto" }} aria-label="Sort players" value={sort} onChange={(e) => setSort(e.target.value)}>{SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Form.Select>
        <span className="tiny text-body-secondary ms-auto">{list.length} player{list.length === 1 ? "" : "s"}</span>
      </div>
      {!list.length ? <Alert variant="secondary" className="mb-0">No players match.</Alert>
        : <Card><ListGroup variant="flush">{pg.slice.map((u) => (
          <ListGroup.Item as="div" role="button" tabIndex={0} key={u.uid} className="list-group-item-action d-flex align-items-center gap-3 flex-wrap py-3" style={{ cursor: "pointer" }} onClick={() => onUser(u.uid)} onKeyDown={key(u)}>
            <div style={{ flex: "1 1 220px", minWidth: 0 }}><Who u={u} /></div>
            <div className="text-center"><div className="num fs-5">{u.picks}</div><div className="tiny text-body-secondary">picks</div></div>
            <div className="text-center"><div className="num fs-5">{u.open}</div><div className="tiny text-body-secondary">pending</div></div>
            <div style={{ minWidth: 130 }}>{u.hit != null ? <div className="d-flex align-items-center gap-2 small text-body-secondary" title={`${pct(u.hit)} hit rate`}>Won <strong className="text-body">{u.won}/{u.settled}</strong><div className="hit-bar"><span className={"bg-" + tone(u)} style={{ width: `${Math.round(u.hit * 100)}%` }} /></div></div> : <span className="small text-body-secondary">no results yet</span>}</div>
            <div style={{ minWidth: 64 }}>{u.profit != null && <strong className={"small " + (u.profit >= 0 ? "text-success" : "text-danger")}>{money(u.profit)}</strong>}</div>
            <div className="small text-body-secondary text-end" style={{ minWidth: 130 }}><div>Last pick {ago(u.lastSaved, nowSec)}</div><div>Last visit {ago(u.lastActive, nowSec)}</div></div>
            <i className="bi bi-chevron-right text-body-secondary" aria-hidden="true" />
          </ListGroup.Item>))}</ListGroup></Card>}
      <Pager page={pg.page} pages={pg.pages} onChange={pg.setPage} />
    </>
  );
}

/* ---------- one player: every pick, grouped in receipts by match day ---------- */
function Detail({ u, d, nowSec, onBack }) {
  const [q, setQ] = useState(""), lgName = (c) => d.byCode[c]?.name ?? "";
  const receipts = useMemo(() => buildReceipts(u.rows.filter((p) => textHit(q, `${mark(p)} ${lgName(p.league)} ${pickLabel(p)} ${dmy(p.t)}`))), [u.rows, q, d]);   // eslint-disable-line react-hooks/exhaustive-deps
  const joined = Date.parse(u.who?.joined ?? ""), extra = useMemo(() => ({ tag: u.label }), [u.label]);
  const exportCsv = () => saveFile(csvName(u.label), toCsv(byNewest(u.rows), { label: () => u.label, email: () => u.who?.email ?? "", leagueName: (c) => d.byCode[c]?.name ?? null }), "text/csv;charset=utf-8");
  const tiles = [["Picks", <Count value={u.picks} />], ["Pending", <Count value={u.open} />], ["Settled", <Count value={u.settled} />], ["Hit rate", u.hit != null ? <Count value={u.hit * 100} suffix="%" /> : "n/a"],
    ...(u.profit != null ? [["Profit (units)", <Count value={u.profit} format={money} />], ["ROI", u.roi != null ? <Count value={u.roi} format={(v) => pct(v, 1)} /> : "n/a"]] : [])];
  return (
    <>
      <div className="d-flex align-items-center gap-2 flex-wrap">
        <Button variant="outline-secondary" size="sm" onClick={onBack}><i className="bi bi-arrow-left me-1" />All players</Button>
        <Button variant="outline-secondary" size="sm" className="ms-auto" disabled={!u.rows.length} onClick={exportCsv}><i className="bi bi-filetype-csv me-1" />Export CSV</Button>
      </div>
      <Card className="pitch"><Card.Body className="d-flex align-items-center gap-3 flex-wrap">
        <div style={{ flex: "1 1 260px", minWidth: 0 }}><Who u={u} size={56} /></div>
        <div className="small text-body-secondary">
          <div>Joined {Number.isFinite(joined) ? dayLabel(joined / 1000) : "n/a"}</div>
          <div>Last visit {ago(u.lastActive, nowSec)}{Number.isFinite(u.lastActive) && ` · ${when(u.lastActive)}`}</div>
          <div>Last pick saved {ago(u.lastSaved, nowSec)}{Number.isFinite(u.lastSaved) && ` · ${when(u.lastSaved)}`}</div>
        </div>
      </Card.Body></Card>
      <Row className="g-3">{tiles.map(([l, v]) => <Col xs={6} md key={l}><Card><Card.Body><Stat value={v} label={l} /></Card.Body></Card></Col>)}</Row>
      {u.rows.length > 0 && <SearchBox value={q} onChange={setQ} placeholder="Search team, league, pick or date" style={{ maxWidth: 340 }} />}
      {!u.rows.length ? <Alert variant="secondary" className="mb-0">{u.label} has not saved a pick yet.</Alert>
        : <ReceiptList receipts={receipts} d={d} who={u.label} extra={extra} resetKey={u.uid + q} renderPick={(p) => <AdminPick key={rowKey(p)} p={p} lg={d.byCode[p.league]} />} />}
    </>
  );
}

/* ---------- tab 3: day receipts for all players together ---------- */
const SHEET = { tag: "all", title: "ALL PICKS · ADMIN" };
function Sheets({ rows, prof, d }) {
  const [q, setQ] = useState(""), lgName = (c) => d.byCode[c]?.name ?? "";
  const sheets = useMemo(() => sheetReceipts(rows.filter((p) => textHit(q, `${whoLabel(prof[p.uid], p.uid)} ${prof[p.uid]?.email ?? ""} ${mark(p)} ${lgName(p.league)} ${pickLabel(p)} ${dmy(p.t)}`)), (uid) => whoLabel(prof[uid], uid)), [rows, prof, q, d]);   // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="d-flex flex-wrap gap-2 align-items-center">
        <SearchBox value={q} onChange={setQ} placeholder="Filter by player, team, league or date" style={{ maxWidth: 380 }} />
        <span className="tiny text-body-secondary">One receipt per match day with every player's picks; each line names the player. Preview it, then download the PDF.</span>
      </div>
      <ReceiptList receipts={sheets} d={d} who="" extra={SHEET} resetKey={q} renderPick={(p) => <AdminPick key={rowKey(p)} p={p} lg={d.byCode[p.league]} showWho />} />
    </>
  );
}

/* ---------- the console ---------- */
function Console({ d }) {
  const toast = useToast(), { doc: liveDoc, finals, nowMs } = useLive(), nowSec = nowMs / 1000;
  const [view, setView] = useState("activity"), [sel, setSel] = useState(null), [fresh, setFresh] = useState(() => new Set()), timers = useRef([]), profRef = useRef({});

  // a pick saved while this page is open: a toast, and the row is marked "New" for a few seconds
  const onNew = useCallback((list) => {
    for (const p of list.slice(0, 3)) toast.push({ text: `${whoLabel(profRef.current[p.uid], p.uid)} saved ${mark(p)} · ${pickLabel(p)}`, tone: "info", ms: 6000 });
    if (list.length > 3) toast.push({ text: `${list.length - 3} more picks saved`, tone: "info" });
    const keys = list.map(rowKey);
    setFresh((f) => new Set([...f, ...keys]));
    timers.current.push(setTimeout(() => setFresh((f) => { const n = new Set(f); keys.forEach((k) => n.delete(k)); return n; }), 6000));
  }, [toast]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const { raw, profiles, err } = useAdminData(onNew), prof = useMemo(() => profiles ?? {}, [profiles]);
  profRef.current = prof;

  // settle finished matches from the synced results (the same code My Picks uses), then add the live feed's newest evidence
  const [settled, setSettled] = useState(null), [serr, setSerr] = useState(null);
  useEffect(() => {
    if (!raw) return undefined;
    let on = true;
    settlePicks(raw.map((p) => ({ ...p }))).then((r) => { if (on) { setSettled(r); setSerr(null); } }, (e) => { if (on) setSerr(e.message); });
    return () => { on = false; };
  }, [raw]);
  const rows = useMemo(() => settled && settled.map((p) => pickWithLive(p, p.v === 3 && p.matchId ? phaseOf({ id: p.matchId, t: p.t }, liveDoc, nowMs, finals) : null)), [settled, liveDoc, finals, nowMs]);
  const all = useMemo(() => rows ?? [], [rows]);
  const board = useMemo(() => userBoard(all, prof), [all, prof]), sum = useMemo(() => totals(all, Math.floor(nowSec)), [all, nowSec]);
  const days = useMemo(() => perDay(all, 14, Math.floor(nowSec)), [all, nowSec]);
  const who = sel ? board.find((u) => u.uid === sel) : null;
  const openUser = (uid) => { setSel(uid); window.scrollTo({ top: 0 }); };

  const tiles = [["Players with picks", <Count value={board.filter((u) => u.picks).length} />, `${board.length} known`], ["Picks saved", <Count value={sum.picks} />], ["Saved today", <Count value={sum.today} />], ["Pending", <Count value={sum.open} />],
    ["Hit rate", sum.hit != null ? <Count value={sum.hit * 100} suffix="%" /> : "n/a", sum.settled ? `${sum.won} of ${sum.settled} settled` : undefined], ...(sum.profit != null ? [["Profit (units)", <Count value={sum.profit} format={money} />]] : [])];
  const TABS = [["activity", "Activity", "activity", all.length], ["players", "Players", "people-fill", board.length], ["sheets", "Day receipts", "receipt", null]];

  return (
    <div className="d-flex flex-column gap-3">
      <div className="d-flex align-items-center gap-2 gap-md-3 flex-wrap">
        <h1 className="h3 mb-0"><i className="bi bi-shield-lock-fill me-2 text-primary" />Admin console</h1>
        <span className="verified-chip"><i className="bi bi-patch-check-fill" />Administrator</span>
        <span className="ms-auto small text-body-secondary d-flex align-items-center gap-2"><span className="adm-dot" aria-hidden="true" />Live: updates as players save picks</span>
      </div>
      {err && <Alert variant="danger" className="mb-0">{err}</Alert>}
      {serr && <Alert variant="warning" className="mb-0">Some results could not be loaded, so some picks may still show as pending: {serr}</Alert>}
      {!rows && !err && <Spin kind="matches" rows={5} />}
      {rows && (who ? <Detail u={who} d={d} nowSec={nowSec} onBack={() => setSel(null)} /> : (
        <>
          <Row className="g-3">{tiles.map(([l, v, s]) => <Col xs={6} md key={l}><Card><Card.Body><Stat value={v} label={l} sub={s} /></Card.Body></Card></Col>)}</Row>
          <Card><Card.Body><div className="d-flex align-items-center mb-2"><span className="small text-body-secondary">Picks saved per day · last 14 days</span></div><DayBars list={days} /></Card.Body></Card>
          <div className="btn-group align-self-start flex-wrap" role="group" aria-label="Admin sections">
            {TABS.map(([k, l, i, n]) => <Button key={k} size="sm" variant={view === k ? "primary" : "outline-secondary"} aria-pressed={view === k} onClick={() => setView(k)}><i className={`bi bi-${i} me-1`} />{l}{n != null && <Badge bg="dark" className="ms-1">{n}</Badge>}</Button>)}
          </div>
          {view === "activity" ? <Activity rows={all} prof={prof} d={d} nowSec={nowSec} fresh={fresh} onUser={openUser} />
            : view === "players" ? <Players board={board} nowSec={nowSec} onUser={openUser} />
            : <Sheets rows={all} prof={prof} d={d} />}
        </>))}
    </div>
  );
}

export default function Admin({ user, d }) {
  if (!isAdmin(user)) return <Alert variant="warning"><i className="bi bi-shield-lock me-2" />This page is for administrators only.</Alert>;
  return <Console d={d} />;
}
