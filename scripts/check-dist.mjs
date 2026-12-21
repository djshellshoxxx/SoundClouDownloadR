// Release gate: the Pages bundle must hold no secrets, no stream endpoints, no inline code, and must ship a CSP.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../dist/', import.meta.url));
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
const cspMatch = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i);
if (!cspMatch) {
  problems.push('index.html: no CSP meta tag');
} else {
  const csp = cspMatch[1];
  const directives = csp.split(';').map((part) => part.trim().replace(/\s+/g, ' ')).filter(Boolean);
  for (const directive of ["default-src 'none'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "connect-src 'none'", "worker-src 'none'", "img-src 'self'"]) {
    const name = directive.split(' ', 1)[0];
    const matches = directives.filter((part) => part.split(' ', 1)[0].toLowerCase() === name);
    if (matches.length !== 1 || matches[0] !== directive) problems.push(`index.html: CSP must contain exactly ${directive}`);
  }
  if (csp.includes("'unsafe-inline'")) problems.push("index.html: CSP contains 'unsafe-inline'");
  if (csp.includes("'unsafe-eval'")) problems.push("index.html: CSP contains 'unsafe-eval'");
  if (/(?:^|[\s;])\*(?:$|[\s;])/.test(csp)) problems.push('index.html: CSP contains standalone wildcard *');
}
if (/<script(?![^>]*\ssrc=)[^>]*>/i.test(html)) problems.push('index.html: inline <script>');
if (/<style[\s>]/i.test(html) || /\sstyle=/i.test(html)) problems.push('index.html: inline style');
if (/\son[a-z]+=/i.test(html)) problems.push('index.html: inline event handler');
const rawBase = process.env.VITE_BASE || '/SoundClouDownloadR/';
const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
if (!html.includes(`${base}assets/`)) problems.push(`index.html: assets are not under the ${base} base path`);

if (problems.length) {
  console.error('dist check FAILED:\n- ' + problems.join('\n- '));
  process.exit(1);
}
console.log('dist check passed');
