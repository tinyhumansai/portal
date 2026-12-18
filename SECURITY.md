# Security Policy

## Supported Versions

This package is pre-1.0. Security fixes target the `main` branch and the latest
release on npm.

## Reporting A Vulnerability

Please do not open a public issue for a suspected vulnerability.

Use GitHub's [private vulnerability reporting][gh-pvr] for this repository, or
email `security@tinyhumans.ai`. Include:

- a description of the issue;
- affected versions or commits;
- reproduction steps or a proof of concept;
- an impact assessment;
- any suggested fix or mitigation.

We will acknowledge reports as quickly as practical and coordinate disclosure
before publishing details.

[gh-pvr]: https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability

## Scope

In scope:

- a payment made for more than requested, to another address, asset, or
  network, or without the caller asking for it;
- unsafe handling of wallet keys, session tokens, API keys, or user data,
  including a secret reaching output, logs, errors, or a file;
- the session file becoming readable by other users;
- input handling that allows unintended file, process, or network access,
  including MCP `save_to` paths escaping the working directory;
- the CLI or MCP server sending a request to an administrative route;
- dependency vulnerabilities with a practical exploit path through this
  package's API, CLI, or MCP server.

Generally out of scope:

- vulnerabilities in applications that use this package incorrectly;
- issues that require an attacker to already control the host or the user's
  account;
- advisories in dependencies with no reachable path from this package.

## Practices

- Payments go through the official x402 libraries only, capped at exactly the
  requested amount and restricted to the network, asset, and recipient the
  Portal API's configuration names.
- Wallet keys are read from the environment or a file, never from a flag value,
  and are never stored. Only the session token is stored, in a `0600` file.
- Credentials are kept in private fields and are never printed.
- The MCP server's account tools are opt-in, and the deposit tool needs its own
  flag (`--allow-payments`).
- The npm package is published from CI with provenance.
- Dependabot proposes weekly npm and GitHub Actions updates; dependency install
  scripts run only when approved in `pnpm-workspace.yaml`.
- Secrets never enter the repository. `.env` is git-ignored, and
  `.env.example` documents variables with placeholder values only.
