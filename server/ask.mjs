import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, PROJECT_NAME } from '../project.mjs';
import { bad } from './http.mjs';

// ---------- ask about this ----------
//
// "Ask about this" runs a read-only Claude (the `claude` command, if this machine has it): only the
// Read, Grep and Glob tools, confined to the project folder (--restricted), no MCP servers, no saved session. The element's text is in the prompt;
// the project's files can be read for the why. It cannot run commands or change anything.

const asks = new Map();
let askSeq = 0;
function startAsk({ question, qn, kind, element, mdl, text }) {
  const q = String(question || '').trim().slice(0, 4000);
  if (!q) throw bad('a question is needed');
  const id = String(++askSeq);
  const prompt = `You are answering a question about the Mendix app in this folder (project ${PROJECT_NAME}), asked from a web IDE. Answer in plain language, briefly, for someone who knows the app but not this element. Name documents by their qualified name. You may read the project's files (CLAUDE.md, docs/ and the like) for why it was built this way; you cannot run commands or change anything.

The user is looking at: ${String(kind || '').slice(0, 40)} ${String(qn || '').slice(0, 200)}${element ? `, element: ${String(element).slice(0, 200)}` : ''}.
What it is right now:
\`\`\`
${String(text || mdl || '(not available)').slice(0, 30000)}
\`\`\`

Question: ${q}`;
  const argv = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--restricted', '--tools', 'Read,Grep,Glob', '--strict-mcp-config', '--no-session-persistence'];
  const child = spawn('claude', argv, { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const r = { id, running: true, question: q, qn, startedAt: new Date().toISOString(), log: [], result: null, cost: null, exit: null, child };
  asks.set(id, r);
  for (const k of [...asks.keys()].slice(0, -10)) { const old = asks.get(k); if (old.running) old.child.kill(); asks.delete(k); }
  readStream(child, r);
  return askView(r);
}
const askView = (r) => { const { child, ...v } = r; return v; };

// Claude's stream-json output, one event a line: tool calls and text go to the log as they come,
// the last event carries the answer and what it cost.
function readStream(child, r) {
  let buf = '', err = '';
  const finish = (exit, fallback) => {
    if (!r.running) return;
    r.running = false; r.exit = exit; clearTimeout(timer);
    if (!r.result && fallback) r.result = fallback;
  };
  const timer = setTimeout(() => { child.kill(); finish(-1, 'No answer within three minutes; the question was stopped.'); }, 180000);
  const event = (line) => {
    let e; try { e = JSON.parse(line); } catch { return; }
    if (e.type === 'assistant') {
      for (const c of e.message?.content || []) {
        if (c.type === 'text' && c.text) r.log.push({ kind: 'text', text: c.text });
        if (c.type === 'tool_use') r.log.push({ kind: 'tool', text: `${c.name} ${String(c.input?.file_path || c.input?.pattern || c.input?.path || '').replace(ROOT + path.sep, '')}`.trim() });
      }
      if (r.log.length > 200) r.log.splice(0, r.log.length - 200);
    } else if (e.type === 'result') {
      r.result = typeof e.result === 'string' ? e.result : r.result;
      r.cost = typeof e.total_cost_usd === 'number' ? e.total_cost_usd : null;
    }
  };
  child.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) event(buf.slice(0, i));
  });
  child.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
  child.on('error', (e) => finish(-1, e.code === 'ENOENT' ? 'Asking needs Claude Code (the `claude` command) on this machine; it was not found.' : `Claude could not be started: ${e.message}`));
  child.on('close', (code) => { if (buf.trim()) event(buf); finish(code, code ? `Claude stopped (exit ${code}). ${err.trim().split('\n').pop() || ''}`.trim() : null); });
}

export { startAsk, askView, asks };
