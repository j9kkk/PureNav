'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

// 1. Check server.js syntax
execFileSync(process.execPath, ['--check', path.join(root, 'server.js')], { stdio: 'inherit' });

// 2. Check inline script syntax inside public/index.html
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const match = html.match(/<script>([\s\S]*?)<\/script>/);
if (!match) {
  console.error('Error: <script> block not found in public/index.html');
  process.exit(1);
}
new Function(match[1]);

console.log('Syntax check passed: server.js + public/index.html');
