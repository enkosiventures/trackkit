# Security Policy

## Supported versions

Trackkit is in its 0.x beta. Security fixes are released for the latest minor version only.

| Version | Supported |
| ------- | --------- |
| 0.1.x   | ✅        |
| < 0.1   | ❌        |

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Report privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability** (https://github.com/enkosiventures/trackkit/security/advisories/new).

Include:

- the affected version and entry point (`trackkit`, `trackkit/ssr`, or a provider entry),
- steps to reproduce, ideally a minimal snippet or repository,
- the impact you expect (for example data sent without consent, data leaking between users, script injection).

We aim to acknowledge reports within 5 working days and to agree a disclosure date with you once a fix is ready.

## Scope

Trackkit handles analytics data and consent decisions, so we treat these as security issues as well as classic vulnerabilities:

- events, user IDs or props sent or stored when consent or Do Not Track says they should not be,
- data from one user or request appearing in another's,
- any path that loads or executes remote code in the host page.
