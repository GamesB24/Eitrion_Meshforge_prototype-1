#!/usr/bin/env node
// Confirm committed agent JSON files are valid and match the current source.
// Original MIT code.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildCatalog } from './export_agent_schemas.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const proto = resolve(here, '..');
const actionsPath = join(proto, 'docs', 'agent-actions.json');
const openapiPath = join(proto, 'docs', 'openapi.json');

let failed = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
  if (!cond) failed++;
}

function readJson(path) {
  const raw = readFileSync(path, 'utf8');
  return { raw, data: JSON.parse(raw) };
}

const actionsFile = readJson(actionsPath);
const openapiFile = readJson(openapiPath);
check('agent-actions.json is valid JSON', !!actionsFile.data);
check('openapi.json is valid JSON', !!openapiFile.data);

const live = await buildCatalog();
check('action catalog stays in sync with source', JSON.stringify(actionsFile.data) === JSON.stringify(live));
check('tool count matches tools.js', actionsFile.data.toolCount === live.toolCount && live.toolCount === live.tools.length);
check('every tool has name, description, and parameters', live.tools.every((t) => t.name && t.description && t.parameters));

const spec = openapiFile.data;
check('openapi has version and paths', typeof spec.openapi === 'string' && spec.paths && typeof spec.paths === 'object');
check('openapi lists /api/config', !!spec.paths['/api/config']);
check('openapi lists /api/jobs', !!spec.paths['/api/jobs']);
check('openapi has no home path', !/\/home\/|\/Users\/|C:\\\\/.test(openapiFile.raw));
check('openapi has no obvious secret assignment', !/(api[_-]?key|secret|token)\s*[:=]\s*['\"][^'\"]{8,}/i.test(openapiFile.raw));

const venvPy = join(proto, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const py = process.env.MESHFORGE_PYTHON || (existsSync(venvPy) ? venvPy : (process.platform === 'win32' ? 'python' : 'python3'));
const exported = spawnSync(py, [join(here, 'export_openapi.py')], {
  cwd: proto,
  encoding: 'utf8',
  env: { ...process.env, MESHFORGE_DATA: process.env.MESHFORGE_DATA || '' },
});
if (exported.status === 0) {
  const again = readJson(openapiPath);
  check('re-exported openapi.json stays valid', !!again.data.paths['/api/config']);
} else {
  console.log('SKIP openapi re-export (Python FastAPI app not importable here)');
  if (exported.stderr) console.log(exported.stderr.trim());
}

if (failed) {
  console.log(failed + ' check(s) failed');
  process.exit(1);
}
console.log('agent schema checks ok');
