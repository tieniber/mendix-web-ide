// What state a flag is in for the person reviewing: one model for the desktop's Flags tab and the
// phone's Inbox, so the two cannot drift. Pure functions of the flag as /api/flags gives it
// (with `commit` when a commit names it). No DOM here.

export const STATUS_LABEL = { open: 'Open', 'in-progress': 'Agent working', 'needs-info': 'Needs you', done: 'Done', wontfix: "Won't fix" };
// statuses in which the flag is still someone's work
export const LIVE = new Set(['open', 'in-progress', 'needs-info']);

// A done flag waits in To review until the user says Looks good (the server stamps f.reviewed) or
// Not quite (it reopens with their note). Closed = approved, or won't fix.
export const toReview = (f) => f.status === 'done' && !f.reviewed;
export const isClosed = (f) => (f.status === 'done' && !!f.reviewed) || f.status === 'wontfix';

// The fix is committed (a `Flag:` trailer) but the agent never ran `done`, so the flag still says
// it is being worked on. Ten minutes of grace: the agent commits a moment before it closes.
export const STUCK_MS = 10 * 60000;
export const notClosed = (f, now = Date.now()) => f.status === 'in-progress' && !!f.commit?.at && now - Date.parse(f.commit.at) > STUCK_MS;

// "In progress" is only what the flag file says: a session can claim a flag and stop. With
// nothing written for 20 minutes, it may be stalled.
export const STALL_MS = 20 * 60000;
export const stalled = (f, now = Date.now()) => f.status === 'in-progress' && !notClosed(f, now) && now - Date.parse(f.updated || f.created) > STALL_MS;

// how many flags wait on the user: a question, a change to review, a fix committed but not closed
export const attention = (list, now = Date.now()) => list.filter((f) => f.status === 'needs-info' || toReview(f) || notClosed(f, now)).length;

// no commit names it, yet there is something to look at: the working tree stands in for the commit
export const wantsPending = (f, now = Date.now()) => !f.commit && (f.status === 'done' || stalled(f, now));

export const agentCount = (f) => (f.thread || []).filter((m) => m.by === 'agent').length;

// [key, label] as shown on the flag: the key is a fixed word a page may style by
export const flagState = (f, now = Date.now()) => (notClosed(f, now) ? ['notclosed', 'Not closed']
  : toReview(f) ? ['review', 'To review']
  : f.status === 'done' ? ['reviewed', 'Approved']
  : stalled(f, now) ? ['stalled', 'Stalled']
  : [f.status, STATUS_LABEL[f.status] || '']);
