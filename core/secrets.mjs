// Passwords in the project's documents (its admin and demo users, and the databases its configurations
// name), replaced before a review hands a document to a page: the page may be a file that is uploaded
// and shared. The replacement is the same for the same password and differs for another, so the page
// still sees that one changed; it is keyed by a secret of this process, so it cannot be guessed back.
import crypto from 'node:crypto';

const KEY = crypto.randomBytes(32);
const WITH_SECRETS = new Set(['Security$ProjectSecurity', 'Settings$ProjectSettings']);
const seal = (s) => '•••' + crypto.createHmac('sha256', KEY).update(s).digest('hex').slice(0, 8);

export function sealPasswords(doc) {
  if (!WITH_SECRETS.has(doc?.$Type)) return doc;
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' && x && /password$/i.test(k) ? seal(x) : walk(x)]));
  };
  return walk(doc);
}
