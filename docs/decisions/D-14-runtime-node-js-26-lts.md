# D-14. Runtime: Node.js 26 LTS

**Status:** Accepted by the user, 16 December 2026.

## Context

The repository started on Node 24 (maintenance until April 2028). Node 26 is the active LTS.

## Decision

Node 26 everywhere: `.nvmrc`, `engines >=26 <27`, CI, servers and Mode A images. TypeScript 6.0 (TypeScript 7 is out, but `typescript-eslint` supports only < 6.1).

## Consequences

Developer PCs that keep another default Node use a portable Node 26 first on PATH (README).
