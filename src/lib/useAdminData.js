import { useEffect, useRef, useState } from "react";
import { collection, collectionGroup, onSnapshot } from "firebase/firestore";
import { db } from "./firebase";

// Live data for the Admin console. Two listeners, both only while the console is open:
//   * every player's saved picks (a collection-group query on `picks`; firestore.rules lets administrators read them, nobody else)
//   * the players' profiles (users/<uid>, see lib/profile.js)
// raw: [{ id, uid, savedAt, ...pick }] or null until the first answer. profiles: { [uid]: { uid, name, email, photo, joined, lastSeen } } or null.
// onNew(list): called with the picks that were saved while the console was open (never for the first load), e.g. to show a toast.
const sec = (ts) => (ts && typeof ts.seconds === "number" ? ts.seconds : null);
const owned = (x) => x.ref.parent.parent?.parent?.id === "users";   // users/<uid>/picks/<id> only
const mk = (x) => { const v = x.data({ serverTimestamps: "estimate" }); return { ...v, id: x.id, uid: x.ref.parent.parent.id, savedAt: sec(v.createdAt) }; };   // id and uid last: nothing in the document can override them
const DENIED = "Permission denied. Deploy the updated firestore.rules (README: Admin console) and sign in with an administrator account.";

export function useAdminData(onNew) {
  const [st, setSt] = useState({ raw: null, profiles: null, err: null }), cb = useRef(onNew);
  cb.current = onNew;
  useEffect(() => {
    let on = true, first = true;
    const fail = (e) => { if (on) setSt((s) => ({ ...s, err: e?.code === "permission-denied" ? DENIED : String(e?.message ?? e) })); };
    const stopPicks = onSnapshot(collectionGroup(db, "picks"), (snap) => {
      if (!on) return;
      const added = first ? [] : snap.docChanges().filter((c) => c.type === "added" && owned(c.doc)).map((c) => mk(c.doc));
      first = false;
      setSt((s) => ({ ...s, raw: snap.docs.filter(owned).map(mk), err: null }));
      if (added.length) cb.current?.(added);
    }, fail);
    const stopUsers = onSnapshot(collection(db, "users"), (snap) => {
      if (!on) return;
      const profiles = Object.fromEntries(snap.docs.map((x) => { const v = x.data({ serverTimestamps: "estimate" }); return [x.id, { uid: x.id, name: v.name ?? null, email: v.email ?? null, photo: v.photo ?? null, joined: v.joined ?? null, lastSeen: sec(v.lastSeen) }]; }));
      setSt((s) => ({ ...s, profiles }));
    }, fail);
    return () => { on = false; stopPicks(); stopUsers(); };
  }, []);
  return st;
}
