// Comprehensive QA/QC release gate for SoundClouDownloadR.
// Verifies type safety, zero-DOM portability, unit/integration/reference/fuzz/stress tests,
// production build, dist security/CSP invariants, CLI execution, npm audit, and license SBOM.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const ALLOWED_LICENSES = new Set(['MIT', 'Apache-2.0', 'MPL-2.0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'CC0-1.0', 'Unlicense', '0BSD', 'BlueOak-1.0.0']);

const results = [];

function runStep(name, cmd, args) {
  const start = performance.now();
  console.log(`\n=== QA/QC: ${name} ===`);
  const res = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: false });
  const ms = Math.round(performance.now() - start);
  const ok = res.status === 0;
  results.push({ name, ok, ms });
  if (!ok) {
    printScorecard();
    process.exit(res.status || 1);
  }
}

function checkLicenseSbom() {
  const start = performance.now();
  console.log('\n=== QA/QC: Runtime deps & lockfile license SBOM ===');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const runtimeDeps = Object.keys(pkg.dependencies ?? {});
  if (runtimeDeps.length > 0) {
    console.error(`FAIL: unexpected runtime dependencies: ${runtimeDeps.join(', ')}`);
    results.push({ name: 'Runtime deps & license SBOM', ok: false, ms: Math.round(performance.now() - start) });
    printScorecard();
    process.exit(1);
  }
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const packages = Object.entries(lock.packages ?? {}).filter(([k]) => k !== '');
  const counts = {};
  const bad = [];
  for (const [name, meta] of packages) {
    const lic = typeof meta.license === 'string' ? meta.license : 'UNKNOWN';
    counts[lic] = (counts[lic] ?? 0) + 1;
    if (!ALLOWED_LICENSES.has(lic)) bad.push(`${name}: ${lic}`);
    if (typeof meta.resolved === 'string' && !meta.resolved.startsWith('https://registry.npmjs.org/')) {
      bad.push(`${name}: non-npmjs resolved URL ${meta.resolved}`);
    }
    if (meta.resolved && !meta.integrity) bad.push(`${name}: missing integrity hash`);
  }
  console.log(`Runtime dependencies: 0`);
  console.log(`Locked dev packages: ${packages.length}`);
  console.log(`License breakdown: ${JSON.stringify(counts)}`);
  if (bad.length > 0) {
    console.error(`FAIL: SBOM issues:\n- ${bad.join('\n- ')}`);
    results.push({ name: 'Runtime deps & license SBOM', ok: false, ms: Math.round(performance.now() - start) });
    printScorecard();
    process.exit(1);
  }
  results.push({ name: 'Runtime deps & license SBOM', ok: true, ms: Math.round(performance.now() - start) });
}

function printScorecard() {
  console.log('\n=== QA/QC Scorecard ===');
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(36)}  ${String(r.ms).padStart(6)} ms`);
  }
}

runStep('TypeScript full check', 'npm', ['run', 'typecheck']);
runStep('Zero-DOM core & CLI check', 'npm', ['run', 'typecheck:core']);
runStep('Full Vitest suite', 'npm', ['test']);
runStep('Production Vite build', 'npm', ['run', 'build']);
runStep('Dist security & CSP gate', 'npm', ['run', 'check:dist']);
runStep('Portable CLI smoke', 'node', [
  'src/cli/index.ts',
  'normalize',
  'https://soundcloud.com/wolfie_og/track?si=abc&utm_source=x&secret_token=s-keep',
]);
runStep('npm audit (high+)', 'npm', ['audit', '--audit-level=high']);
checkLicenseSbom();

printScorecard();
console.log('\nAll QA/QC gates passed.');
