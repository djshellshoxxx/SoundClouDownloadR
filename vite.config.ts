import { defineConfig, type Plugin } from 'vite';

/** Pages cannot set headers, so a meta CSP is injected into production builds (dev needs inline HMR scripts). */
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  // No remote retrieval route is approved. Capability checks must remain local.
  "connect-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

function cspMeta(): Plugin {
  return {
    name: 'csp-meta',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => {
        if (!html.includes('<!--CSP-->')) {
          throw new Error('Missing <!--CSP--> placeholder in index.html');
        }
        return html.replace('<!--CSP-->', `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
      },
    },
  };
}

export default defineConfig(({ command, isPreview }) => ({
  // Explicit GitHub Pages project path for production. Override with VITE_BASE for forks or custom domains.
  base: process.env['VITE_BASE'] || (command === 'build' || isPreview ? '/SoundClouDownloadR/' : '/'),
  plugins: [cspMeta()],
  build: { target: 'es2022', sourcemap: false },
  worker: { format: 'es' },
}));
