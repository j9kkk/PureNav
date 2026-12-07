'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

// 1. Check server.js syntax
execFileSync(process.execPath, ['--check', path.join(root, 'server.js')], { stdio: 'inherit' });

// 2. Check all inline script blocks inside public/index.html
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
if (scripts.length === 0) {
  console.error('Error: <script> block not found in public/index.html');
  process.exit(1);
}
for (const [, code] of scripts) {
  if (code.trim()) new Function(code);
}

console.log(`Syntax check passed: server.js + public/index.html (${scripts.length} script block${scripts.length > 1 ? 's' : ''})`);
