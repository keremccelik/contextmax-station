/* The two outside links the page shows, in one place. A link that is not a full address stays hidden. */
export const X_URL = 'https://x.com/';       // the entry's post on X; the bare domain hides the link
export const REPO_URL = 'https://github.com/keremccelik/contextmax-station';   // the repository; empty hides the link
export const linkable = u => { try { const l = new URL(u); return /^https?:$/.test(l.protocol) && l.pathname.replace(/\/+$/, '') + l.search + l.hash !== ''; } catch { return false; } };
