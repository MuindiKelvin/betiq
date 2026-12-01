import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { db } from "./firebase";

// The player's own profile, users/<uid>: name, email, photo, the day the account was created, and the time of this visit.
// Written once per sign-in (see App.jsx). The Admin console lists players from these documents; nothing else reads them.
// firestore.rules: only the owner writes it, the keys are fixed, and `email` must equal the email on the sign-in token.
// A failure (rules not deployed yet, offline) is ignored on purpose: the profile is a convenience and must never get in the way of using the app.
export async function saveProfile(user) {
  if (!user?.uid || !user.email) return false;
  try {
    await setDoc(doc(db, "users", user.uid), { name: user.displayName ?? null, email: user.email, photo: user.photoURL ?? null, joined: user.metadata?.creationTime ?? null, lastSeen: serverTimestamp() }, { merge: true });
    return true;
  } catch { return false; }
}
