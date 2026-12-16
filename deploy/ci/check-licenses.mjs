// Fails when a dependency uses a licence outside the approved list (execution-plan S0.6).
// Usage: pnpm licenses list --json | node deploy/ci/check-licenses.mjs
// A new licence needs review: add it here in a pull request that CODEOWNERS approves.
const APPROVED = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'CC-BY-4.0',
  'Unlicense',
  'Python-2.0',
  // Weak, file-level copyleft: used unmodified as a library (lightningcss, build tool only).
  'MPL-2.0',
]);

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const byLicence = JSON.parse(input);
  const bad = [];
  for (const [licence, pkgs] of Object.entries(byLicence)) {
    // SPDX expressions such as "(MIT OR Apache-2.0)": approved if any alternative is approved.
    const options = licence.replace(/[()]/g, '').split(/\s+OR\s+/);
    if (!options.some((l) => APPROVED.has(l.trim()))) {
      for (const p of pkgs)
        bad.push(`${p.name}@${(p.versions ?? [p.version]).join(',')}: ${licence}`);
    }
  }
  if (bad.length) {
    console.error(`Licences needing review:\n  ${bad.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`Licences OK (${Object.keys(byLicence).join(', ')})`);
});
