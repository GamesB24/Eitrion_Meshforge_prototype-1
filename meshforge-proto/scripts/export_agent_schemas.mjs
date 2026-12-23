#!/usr/bin/env node
// Export MeshForge.actions names and AI Agent tool definitions from source.
// Original MIT code. Run from the repo root or from meshforge-proto/.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const proto = resolve(here, '..');
const repo = resolve(proto, '..');
const outPath = join(proto, 'docs', 'agent-actions.json');

function skipWs(src, i) {
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (c === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    break;
  }
  return i;
}

function skipString(src, i) {
  const q = src[i];
  i++;
  while (i < src.length) {
    if (src[i] === '\\') { i += 2; continue; }
    if (src[i] === q) return i + 1;
    i++;
  }
  return i;
}

function skipGroup(src, i, open, close) {
  let depth = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(src, i); continue; }
    if (c === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  throw new Error('Unbalanced ' + open + close);
}

function readIdent(src, i) {
  if (!/[A-Za-z_$]/.test(src[i] || '')) return null;
  let j = i + 1;
  while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
  return { name: src.slice(i, j), end: j };
}

function skipValue(src, i) {
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(src, i); continue; }
    if (c === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === '(') { depthParen++; i++; continue; }
    if (c === ')') { depthParen--; i++; continue; }
    if (c === '{') { depthBrace++; i++; continue; }
    if (c === '}') {
      if (depthParen === 0 && depthBrace === 0 && depthBracket === 0) return i;
      depthBrace--;
      i++;
      continue;
    }
    if (c === '[') { depthBracket++; i++; continue; }
    if (c === ']') { depthBracket--; i++; continue; }
    if (c === ',' && depthParen === 0 && depthBrace === 0 && depthBracket === 0) return i;
    i++;
  }
  return i;
}

function extractObjectKeys(src, marker) {
  const at = src.indexOf(marker);
  if (at < 0) throw new Error('Marker not found: ' + marker);
  const brace = src.indexOf('{', at);
  if (brace < 0) throw new Error('No object after marker: ' + marker);
  const keys = [];
  let i = brace + 1;
  while (i < src.length) {
    i = skipWs(src, i);
    if (src[i] === '}') break;
    if (src[i] === ',') { i++; continue; }
    if (src.startsWith('async', i) && /\s/.test(src[i + 5] || '')) i = skipWs(src, i + 5);
    if (src[i] === '"' || src[i] === "'") {
      const end = skipString(src, i);
      keys.push(src.slice(i + 1, end - 1));
      i = end;
    } else {
      const id = readIdent(src, i);
      if (!id) throw new Error('Expected key near: ' + src.slice(i, i + 40));
      keys.push(id.name);
      i = id.end;
    }
    i = skipWs(src, i);
    if (src[i] === '(') {
      i = skipGroup(src, i, '(', ')');
      i = skipWs(src, i);
      if (src[i] === '{') i = skipGroup(src, i, '{', '}');
      continue;
    }
    if (src[i] === ':') {
      i = skipValue(src, i + 1);
    }
  }
  return keys;
}

function extractProgramActionKeys(src) {
  const start = src.indexOf('export function createProgramActions');
  if (start < 0) throw new Error('createProgramActions not found');
  const marker = 'createProgrammableMaterial(opts = {})';
  const at = src.indexOf(marker, start);
  if (at < 0) throw new Error('createProgrammableMaterial not found in createProgramActions');
  const brace = src.lastIndexOf('{', at);
  if (brace < 0) throw new Error('createProgramActions return object not found');
  return extractObjectKeys(src.slice(brace), '{');
}

function unique(list) {
  const seen = new Set();
  const out = [];
  for (const name of list) {
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

export async function buildCatalog() {
  const app = readFileSync(join(proto, 'frontend', 'app.js'), 'utf8');
  const prog = readFileSync(join(proto, 'frontend', 'progmat.js'), 'utf8');
  const play = readFileSync(join(proto, 'frontend', 'gameplay.js'), 'utf8');
  const toolsMod = await import(pathToFileURL(join(proto, 'plugins', 'ai-agent', 'tools.js')).href);
  const tools = toolsMod.TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));

  const groups = [
    { source: 'meshforge-proto/frontend/app.js', marker: 'const agentActions = {', keys: extractObjectKeys(app, 'const agentActions = {') },
    { source: 'meshforge-proto/frontend/progmat.js', marker: 'export function createProgramActions', keys: extractProgramActionKeys(prog) },
    { source: 'meshforge-proto/frontend/gameplay.js', marker: 'const api = {', keys: extractObjectKeys(play, 'const api = {') },
  ];

  const actions = [];
  const seen = new Set();
  for (const group of groups) {
    for (const name of group.keys) {
      if (seen.has(name)) continue;
      seen.add(name);
      actions.push({ name, source: group.source });
    }
  }

  return {
    schemaVersion: 1,
    generatedFrom: {
      actions: groups.map((g) => g.source),
      tools: 'meshforge-proto/plugins/ai-agent/tools.js',
    },
    notes: [
      'MeshForge.actions is assembled in frontend/app.js from agentActions, createProgramActions(), and installGameplay().api.',
      'The AI Agent plugin only calls names listed in plugins/ai-agent/tools.js. There is no eval.',
    ],
    actionCount: unique(actions.map((a) => a.name)).length,
    toolCount: tools.length,
    actions,
    tools,
  };
}

export function catalogPath() {
  return outPath;
}

export function repoRoot() {
  return repo;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const catalog = await buildCatalog();
  writeFileSync(outPath, JSON.stringify(catalog, null, 2) + '\n');
  console.log('wrote', outPath, 'actions', catalog.actionCount, 'tools', catalog.toolCount);
}
