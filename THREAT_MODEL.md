# Threat model

This document provides scanner-specific guidance. Security scope and severity
follow the published OpenTelemetry security policy referenced below.

## What this project does

OpenTelemetry JavaScript provides APIs, SDKs, context propagation,
instrumentation, resource detection, and exporters for traces, metrics, and logs.
Its libraries run inside Node.js applications and browsers. A vulnerability can
affect the application hosting the SDK as well as its telemetry.

Production libraries in `api/`, `packages/`, `experimental/packages/`, and
`semantic-conventions/` are in scope. Experimental status does not exclude a
package from security review.

## Trust assumptions

Assume application code, custom callbacks, operator-controlled configuration,
the operating system, runtimes, and the build environment have not been
compromised. A finding must identify a defect in OpenTelemetry without assuming
the attacker already controls these elements.

Evaluate SDK and API behavior against supported use and documented contracts.
A direct call using invalid types, an internal API, or a malicious callback
alone does not demonstrate an externally exploitable vulnerability. For
application-supplied telemetry, show the path from an untrusted source to the
affected operation and identify the protection OpenTelemetry is expected to
provide.

## Where untrusted input enters

- Incoming HTTP headers and gRPC metadata carry trace context and baggage.
  Review W3C Trace Context, W3C Baggage, and B3 extraction and injection, including
  malformed values, size limits, and interactions between propagators.
- Instrumented HTTP and gRPC operations process URLs, headers, metadata, errors,
  and other values that may originate with a remote peer. Instrumentation must
  preserve the application's behavior and isolate context between concurrent
  requests.
- Span attributes, events, links, metric labels and values, and log records can
  contain application data derived from untrusted input. Establish the
  reachability and supported-use assumptions above, then follow that data through
  validation, aggregation, serialization, diagnostics, and export.
- Exporters and remote samplers receive responses from configured endpoints.
  Although the operator chooses and trusts those destinations, treat their
  responses as untrusted: an endpoint can become compromised. Review response
  parsing, error handling, timeouts, retries, compression, and handling of
  authentication headers and credentials.
- The Prometheus exporter exposes an HTTP endpoint. Review request handling and
  the encoding of metric names, labels, and values in its responses.
- Browser instrumentation observes fetch and XMLHttpRequest operations. Review
  URL matching, cross-origin propagation, and unintended disclosure of context,
  baggage, or credentials.
- Resource detectors and SDK configuration read environment variables, local
  system information, and YAML configuration. Application code, environment
  variables, configuration files, exporter destinations, and custom callbacks
  normally belong to the application operator's trust boundary. A claim that an
  attacker controls these needs a concrete path from an untrusted source.

Trace identifiers and baggage are correlation data, not authentication or
authorization credentials. The host application is responsible for deciding
which baggage and application data may be propagated or exported.

For instrumentation findings, compare the same input with instrumentation
enabled and disabled. Identify the additional crash, disclosure, or resource
consumption caused by OpenTelemetry, accounting for expected instrumentation
overhead and existing behavior of the instrumented library.

## Components to prioritize

- `packages/opentelemetry-core/` and `packages/opentelemetry-propagator-b3/`:
  propagation parsing, header serialization, attribute validation, and shared
  helpers such as object merging.
- `packages/opentelemetry-context-async-hooks/`,
  `packages/opentelemetry-context-zone/`, and
  `packages/opentelemetry-context-zone-peer-dep/`: context isolation and cleanup.
- `packages/sdk-trace/`, `packages/sdk-metrics/`, and `packages/sdk-logs/`:
  processing of application data, sampling, aggregation, buffering, and export.
- `packages/opentelemetry-resources/`: resource attribute parsing, system
  information collection, and platform-specific process execution.
- `experimental/packages/opentelemetry-instrumentation*/`: runtime patching and
  processing of incoming and outgoing requests in Node.js and browsers.
- `experimental/packages/*otlp*/`,
  `packages/opentelemetry-exporter-zipkin/`, and
  `experimental/packages/opentelemetry-exporter-prometheus/`: transports,
  serialization, response handling, and endpoint behavior.
- `experimental/packages/api-config/`, `experimental/packages/sdk-config/`,
  and `experimental/packages/opentelemetry-sdk-node/`: configuration parsing,
  validation, and SDK initialization.
- `experimental/packages/sampler-jaeger-remote/` and
  `experimental/packages/opentelemetry-propagator-env-carrier/`: remote sampling
  responses and context propagation through environment variable carriers.

Examples, benchmarks, test fixtures, and development tooling are lower priority
than shipped libraries. Use them to exercise reachable production code. The
`experimental/packages/otlp-transformer/protos/` submodule is an upstream
dependency; distinguish defects there from defects in this repository's use of
it. Packages maintained in `opentelemetry-js-contrib` are a separate repository.

For dependency findings, identify the vulnerable code path exercised by
OpenTelemetry, the affected resolved versions, and whether the declared version
range permits an upstream fix. An upstream advisory alone does not establish
reachability or impact in OpenTelemetry.

## How to exercise it

The Dockerfile leaves a compiled checkout, workspace dependencies, protobuf
fixtures, and Chromium in `/src`. Dependency installation and submodule fetching
happen while building the image. The audit runs without Internet access;
loopback servers used by unit tests can still run.

Run these commands from `/src`:

```sh
# Rebuild after changing source.
npm run compile -- --parallel=2

# Node.js unit tests.
npm test -- --parallel=2

# Browser and web worker tests using the installed headless Chromium wrapper.
npm run test:browser -- --parallel=2
npm run test:webworker -- --parallel=2

# Run one package's tests, for example the core propagation tests.
npm test --workspace=@opentelemetry/core
```

Tests live beside their packages in `test/` directories. Most Node.js tests run
TypeScript source through Mocha and ts-node; browser tests use Karma. Examples
are in `examples/` and `experimental/examples/`. End-to-end and some integration
tests require additional services, such as an OpenTelemetry Collector, which
this image does not start.

## How to assess severity

Follow the repository's inherited
[OpenTelemetry security policy](https://github.com/open-telemetry/.github/blob/main/SECURITY.md),
including its availability scope. Prioritize confidentiality and integrity.
Use CVSS v4.0 Base metrics with a score, vector, and rationale. State the affected
package, revision, configuration, attacker-controlled input, reachable entry
point, and demonstrated impact; separate observations from assumptions.

Account for effects on the host application. Distinguish an implementation
weakness, such as a resource leak or ineffective limit, from expected telemetry
drops or backpressure under overload. For availability findings, describe the
attacker's input size, request rate, and access requirements; measure CPU,
memory, or event-loop impact and any asymmetry between attacker effort and
application cost. Apply the policy's exclusions for availability attacks by
properly authenticated clients.
