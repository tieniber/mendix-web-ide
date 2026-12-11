// What MxReview needs on the machine, checked up front with a message a person can act on.
import { execFileSync } from 'node:child_process';

export function checkTools() {
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 13) || !process.getBuiltinModule?.('node:sqlite')) {
    throw new Error(`MxReview needs Node.js 22.13 or later (this is ${process.version}); or use the mxreview executable, which brings its own`);
  }
  try { execFileSync('git', ['--version'], { stdio: 'pipe' }); } catch {
    throw new Error('MxReview needs git on the PATH: install it from https://git-scm.com/downloads (Studio Pro does not include a git command)');
  }
}
