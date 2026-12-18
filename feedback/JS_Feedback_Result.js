const fb = window.__mxfb;
const cur = fb && fb.current;
if (fb) fb.current = null;
if (cur) cur.done(result == null ? '' : String(result));
return Promise.resolve(true);
