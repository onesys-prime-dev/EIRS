# D-08. Automatic checks: GitHub Actions

**Status:** Accepted by the user (CI/CD set-up), 16 December 2026.

## Context

The code is on GitHub.

## Decision

GitHub Actions for CI (`ci.yml`) and security scans (`security.yml`). Actions pinned to commit SHAs, `permissions: contents: read` by default, no secrets in pull request jobs.

## Consequences

CodeQL on a private repository needs GitHub Advanced Security; check the plan before the repository goes private.
