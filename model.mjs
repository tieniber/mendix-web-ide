// The model of the project this IDE was started on (core/live.mjs reads it).
import { openModel } from './core/live.mjs';
import { MPR } from './project.mjs';

export const { loadIndex, readUnit, unitFor, unitFile, stamp, language, projectTree, refsTo, searchModel } = openModel(MPR, { log: console.log });
export { isHidden, unitHash } from './core/live.mjs';
export { docName, isContainer, kindOfType, qnOf } from './core/units.mjs';
export { redact } from './shared/redact.js';
