// The small things every answer needs: sending one, reading a JSON body, and refusing a call that
// another site's page is trying to make through the user's browser.

// a request the caller got wrong (400), or one for something that is not there (404)
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readBody(req, max = 5e6) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0, done = false;
    const fail = (e) => { if (!done) { done = true; reject(e); } };
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { fail(bad('the request is too large', 413)); req.destroy(); } else parts.push(c);
    });
    req.on('error', fail);
    req.on('close', () => fail(bad('the request was cut off')));
    req.on('end', () => { if (done) return; done = true; try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch { reject(bad('the request body is not JSON')); } });
  });
}

// A page on another site must not be able to drive the IDE through the user's browser: a flag it
// plants would reach the agent as the user's own words. So every /api/ call but the in-app ones
// (which answer the running app, see inappCors) must come from the IDE's own pages, and a POST must
// be JSON, which a cross-site form cannot send. Tools without a browser (curl, the app's server)
// send neither header and pass.
function foreign(req, url) {
  if (!url.pathname.startsWith('/api/') || url.pathname.startsWith('/api/inapp/')) return null;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && !(site === 'none' && req.method === 'GET')) return 'This call is only answered for the IDE\'s own pages.';
  const origin = req.headers.origin;
  if (origin) { let host = null; try { host = new URL(origin).host; } catch { /* "null" */ } if (host !== req.headers.host) return 'This call is only answered for the IDE\'s own pages.'; }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.method !== 'POST') return 'Only GET and POST are answered.';
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return 'A POST must be application/json.';
  }
  return null;
}

export { bad, send, readBody, foreign };
