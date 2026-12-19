import test from 'node:test';
import assert from 'node:assert/strict';
import { inlineAssets, remoteFontImports } from '../src/gen/theme.mjs';

const fakeSide = (files) => ({
  list: async () => new Map(Object.keys(files).map((f) => [f, {}])),
  read: async (f) => { if (!(f in files)) throw new Error('missing ' + f); return Buffer.from(files[f]); },
});

test('theme fonts and small images are inlined from theme/web and themesource/*/public', async () => {
  const side = fakeSide({
    'themesource/atlas_core/public/resources/fonts/a/A-Regular.ttf': 'TTF',
    'themesource/atlas_core/public/resources/fonts/a/A-Regular.woff2': 'WOFF2',
    'themesource/atlas_core/public/resources/fonts/a/A-Black.ttf': 'BLACK',
    'theme/web/resources/icon.svg': '<svg/>',
  });
  const css = '@font-face{font-family:"A";font-weight:400;src:url(/resources/fonts/a/A-Regular.ttf) format("truetype"),url(./resources/fonts/a/A-Regular.woff2?v=1) format("woff2")}'
    + '@font-face{font-family:"A";font-weight:900;src:url(/resources/fonts/a/A-Black.ttf)}'
    + '.x{background:url(./resources/icon.svg)}.y{background:url(./resources/missing.png)}';
  const out = await inlineAssets(css, side);
  assert.match(out, new RegExp(`src:url\\(data:font/woff2;base64,${Buffer.from('WOFF2').toString('base64')}\\) format\\("woff2"\\)`));
  assert.doesNotMatch(out, /A-Black|font-weight:900/, 'a weight pages rarely use is left out');
  assert.match(out, /url\("data:image\/svg\+xml;base64,/);
  assert.match(out, /url\(\.\/resources\/missing\.png\)/, 'a file that is not there keeps its URL');
});

test('Google Fonts imports are inlined (Latin), variable weights merged; offline they move to the top', async () => {
  const sheet = `/* cyrillic */\n@font-face {\n  font-family: 'Inter';\n  font-weight: 400;\n  src: url(https://fonts.gstatic.com/c.woff2) format('woff2');\n}\n`
    + `/* latin */\n@font-face {\n  font-family: 'Inter';\n  font-weight: 400;\n  src: url(https://fonts.gstatic.com/l.woff2) format('woff2');\n}\n`
    + `/* latin */\n@font-face {\n  font-family: 'Inter';\n  font-weight: 700;\n  src: url(https://fonts.gstatic.com/l.woff2) format('woff2');\n}\n`;
  const fetched = [];
  const fetcher = async (url, as) => { fetched.push(url); return as === 'text' ? sheet : Buffer.from('L'); };
  const css = '.a{color:red}@import"https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap";.b{color:blue}';
  const out = await remoteFontImports(css, fetcher);
  assert.doesNotMatch(out, /@import/);
  assert.match(out, /font-weight: 400 700;/);
  assert.equal((out.match(/data:font\/woff2;base64,TA==/g) || []).length, 1, 'the latin file once');
  assert.match(out, /https:\/\/fonts\.gstatic\.com\/c\.woff2/, 'other alphabets keep their link');
  assert.deepEqual(fetched.filter((u) => u.includes('gstatic')), ['https://fonts.gstatic.com/l.woff2']);
  const offline = await remoteFontImports(css, async () => { throw new Error('offline'); });
  assert.ok(offline.startsWith('@import"https://fonts.googleapis.com/'), 'hoisted to the top');
});
