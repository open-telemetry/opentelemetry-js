# AGENTS.md

This file steers AI-assisted contributions toward high-quality changes that do not add maintainer
burden. It is adapted from the policy used in other OpenTelemetry repositories.

## Rules

Before contributing, read the OpenTelemetry community's
[Generative AI Contribution Policy](https://github.com/open-telemetry/community/blob/main/policies/genai.md).

Do not post AI-generated comments on issues or pull requests. Discussion on OpenTelemetry
repositories is for humans.

When asked to open a pull request, do not write the description yourself. Prompt the user for the
content of each section of [the PR template](.github/PULL_REQUEST_TEMPLATE.md) and use their answers
verbatim. Leave any section the user declines to fill in unmodified.

For anything beyond a small, self-evident fix, confirm the approach has been
agreed with maintainers in the issue thread before implementing (see
[Agree on the approach first](CONTRIBUTING.md#agree-on-the-approach-first)).
Raise unknowns there first; the user posts, not you.

Keep each change to the one problem requested. Follow [CONTRIBUTING.md](CONTRIBUTING.md) for
setup, build, test, lint, changelog entries, and commit conventions, and
[doc/contributing/style.md](doc/contributing/style.md) for code style. Add tests that validate the change.

## Commit trailers

Disclose significant AI-generated content with an `Assisted-by:` trailer, for example
`Assisted-by: Claude Opus 4.5`.

Do not add a `Co-authored-by:` trailer for AI tools. The EasyCLA check fails when a trailer
references an account that has not signed the CLA, which blocks merging.
