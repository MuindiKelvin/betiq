// Who is an administrator. Pure (no Firebase, no DOM): unit-tested in scripts/dev/test-admin.mjs.
// This list decides what the APP shows (the Admin tab). What the DATABASE allows is decided by `isAdmin()` in firestore.rules, which holds the
// same two addresses: `npm test` fails if the two lists ever differ. Change both together, then deploy the rules (see README, "Admin console").
export const ADMIN_EMAILS = ["kelvinmuindi10@gmail.com", "kevinmuindi10@gmail.com"];

export const isAdminEmail = (e) => typeof e === "string" && ADMIN_EMAILS.includes(e.toLowerCase());

// An administrator is a signed-in user whose email the sign-in provider has verified (Google always does) and is on the list.
// Same test as the rules: `email_verified == true` and the lower-cased email in the list.
export const isAdmin = (u) => !!u && u.emailVerified === true && isAdminEmail(u.email);
