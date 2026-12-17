// Release gate: the Pages bundle must hold no secrets, no stream endpoints, no inline code, and must ship a CSP.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../dist/', import.meta.url).pathname;
const FORBIDDEN = [
  [/client_id/i, 'client_id'],
  [/client_secret/i, 'client_secret'],
  [/oauth[_-]?token/i, 'oauth token'],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, 'JWT-like string'],
  [/Bearer\s+[A-Za-z0-9._-]{12,}/, 'bearer token'],
  [/api-v2\.soundcloud\.com/i, 'SoundCloud API endpoint'],
  [/track_authorization/i, 'track_authorization'],
];
const problems = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(js|css|html|json|map)$/.test(name)) {
      const text = readFileSync(p, 'utf8');
      for (const [re, label] of FORBIDDEN) if (re.test(text)) problems.push(`${p.replace(root, '')}: contains ${label}`);
    }
  }
}
walk(root);
const html = readFileSync(join(root, 'index.html'), 'utf8');
if (!/http-equiv="Content-Security-Policy"/.test(html)) problems.push('index.html: no CSP meta tag');
if (/<script(?![^>]*\ssrc=)[^>]*>/i.test(html)) problems.push('index.html: inline <script>');
if (/<style[\s>]/i.test(html) || /\sstyle=/i.test(html)) problems.push('index.html: inline style');
if (/\son[a-z]+=/i.test(html)) problems.push('index.html: inline event handler');
if (!/\/SoundClouDownloadR\/assets\//.test(html) && !process.env.VITE_BASE) problems.push('index.html: assets are not under the /SoundClouDownloadR/ base path');

if (problems.length) {
  console.error('dist check FAILED:\n- ' + problems.join('\n- '));
  process.exit(1);
}
console.log('dist check passed');
