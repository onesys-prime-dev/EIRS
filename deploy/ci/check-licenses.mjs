// Fails when a dependency uses a licence outside the approved list (execution-plan S0.6).
// Usage: pnpm -r licenses list --json | node deploy/ci/check-licenses.mjs   (-r: every workspace)
// A new licence needs review: add it here in a pull request that CODEOWNERS approves.
const APPROVED = new Set([
  'MIT',
  'MIT-0',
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

// Named packages only, each recorded in docs/dependencies.md. Not a general approval of the licence.
const EXCEPTIONS = new Map([
  ['dejavu-fonts-ttf', 'Unknown'], // E-3: Bitstream Vera licence; DejaVu changes are public domain
  ['mariadb', 'LGPL-2.1-or-later'], // E-4: used unmodified as a separate library
  ['elkjs', 'EPL-2.0'], // E-5: inside Prisma Studio; developer tool, never in the running app
]);

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const byLicence = JSON.parse(input);
  const bad = [];
  for (const [licence, pkgs] of Object.entries(byLicence)) {
    // SPDX expressions: "(MIT OR Apache-2.0)" needs one approved; "MIT and ISC" needs both.
    const options = licence.replace(/[()]/g, '').split(/\s+OR\s+/i);
    const ok = options.some((o) => o.split(/\s+AND\s+/i).every((l) => APPROVED.has(l.trim())));
    if (ok) continue;
    for (const p of pkgs) {
      if (EXCEPTIONS.get(p.name) === licence) continue;
      bad.push(`${p.name}@${(p.versions ?? [p.version]).join(',')}: ${licence}`);
    }
  }
  if (bad.length) {
    console.error(`Licences needing review:\n  ${bad.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`Licences OK (${Object.keys(byLicence).join(', ')})`);
});
