// Passwords in the project security unit, left out of anything shown or sent to a browser.
export function redact(doc) {
  if (doc?.$Type !== 'Security$ProjectSecurity') return doc;
  return { ...doc, ...('AdminPassword' in doc ? { AdminPassword: '•••' } : {}), DemoUsers: (doc.DemoUsers || []).map((d) => (d && typeof d === 'object' ? { ...d, Password: '•••' } : d)) };
}
