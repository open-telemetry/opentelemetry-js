# OpenTelemetry SDK for Node.js

[![NPM Published Version][npm-img]][npm-url]
[![Apache License][license-image]][license-image]

**Note: This is an experimental package under active development. New releases may include breaking changes.**

The `@opentelemetry/sdk-node` package provides functionality to configure and start a full OpenTelemetry SDK for Node.js including traces, metrics, and logs.
It does *not* include instrumentations. Many users should consider the [`@opentelemetry/auto-instrumentations-node`](https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/auto-instrumentations-node) package, which combines this package and a number of curated instrumentations for popular Node.js modules.

(For usage of OpenTelemetry JS in the browser, please see the [OpenTelemetry Browser repository](https://github.com/open-telemetry/opentelemetry-browser).)

## `NodeSDK` or `startNodeSdk`?

This package is currently in a transition period from the long-time `new NodeSDK()` class for starting an SDK, to the newer `startNodeSdk()` function.

The [`NodeSDK()`](#nodesdk) class:

- supports configuration via `OTEL_*` environment variables, [per the OpenTelemetry specification](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#general-sdk-configuration), plus some Node.js-specific environment variables; and
- supports programmatic configuration via options to the constructor

The [`startNodeSdk()`](#startnodesdk) function:

- supports the same environment variable configuration;
- supports programmatic configuration, but with **some changes** to the supported options; and
- adds support for [Declarative Configuration](https://opentelemetry.io/docs/specs/otel/configuration/#declarative-configuration)

`startNodeSdk()` is currently under active development.

## `startNodeSdk`

To get started, call the `startNodeSdk()` function.

```js
// telemetry.mjs
import * as os from 'node:os';
import { startNodeSdk } from '@opentelemetry/sdk-node';

const sdk = startNodeSdk({
  resourceAttributes: {
    // It is good practice to at least set `service.name`.
    // https://opentelemetry.io/docs/specs/semconv/resource/service/
    'service.name': 'my-app',
  },
});

// It is good practice to call the returned `shutdown` function before process
// exit, to ensure any buffered telemetry is sent.
// Error handling for sdk.shutdown() is omitted for brevity.
process.once('beforeExit', async () => {
  await sdk.shutdown();
});
process.on('SIGTERM', async () => {
  await sdk.shutdown();
  process.exit(128 + os.constants.signals.SIGTERM);
});
```

Typically you will want to include some instrumentations, to get automatic
telemetry from common npm packages that your application uses:

```js
// telemetry.mjs
// ...

// For example, explicitly provide some instrumentations:
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
const sdk = startNodeSdk({
  // ...
  instrumentations: [
    new HttpInstrumentation(),
    new ExpressInstrumentation(),
  ],
});

// OR, use the curated and supported set of instrumentations from the
// auto-instrumentations-node package.
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
const sdk = startNodeSdk({
  // ...
  instrumentations: getNodeAutoInstrumentations(),
});

// ...
```

Then use Node.js `--import` to load this SDK bootstrap file before your
application starts.  Many instrumentations need to start before application code
loads the modules to be instrumented. A good way (but not the only way) to
ensure that, is to use `--import`.

```bash
node --import ./telemetry.mjs app.js
```

**Note: Much of OpenTelemetry JS documentation is written assuming the compiled application is run as CommonJS.**
For more details on ECMAScript Modules vs CommonJS, refer to [esm-support](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/esm-support.md).

### startNodeSdk Configuration

When calling `startNodeSdk()`, how the SDK is configured is determined as follows:

1. If the `OTEL_CONFIG_FILE` environment variable is set, the file it points to
   is processed as a [Declarative Config](https://opentelemetry.io/docs/specs/otel/configuration/#declarative-configuration)
   YAML file that fully describes the SDK.
   See the [declarative config example](../../examples/declarative-config/).

   With declarative config, **none of the `OTEL_*` environment variables are used** (unless they are specifically referenced in the YAML file).
   As well, most of the programmatic options to `startNodeSdk()` are ignored.
   The only programmatic options used with declarative config are:
   `instrumentations`, `componentProviderRegistries`, and `customizeConfig`.
   See [`interface StartSdkFromConfigOptions`](https://open-telemetry.github.io/opentelemetry-js/interfaces/_opentelemetry_sdk-node.StartSdkFromConfigOptions.html) in the API docs.

2. Otherwise, the SDK is configured from (a) programmatic options to `startNodeSdk()`, and (b) `OTEL_*` environment variables.

   Programmatic options include `logLevel`, `resourceAttributes`, `spanProcessors`, etc.
   See [`interface StartSdkFromEnvOptions`](https://open-telemetry.github.io/opentelemetry-js/interfaces/_opentelemetry_sdk-node.StartSdkFromEnvOptions.html) in the API docs.
   **Note**: These options differ from `new NodeSDK()`. See the [Migrating from `NodeSDK` to `startNodeSdk`](#migrating-from-nodesdk-to-startnodesdk) below.

   If programmatic options for a component are not given, then a default
   component is created configured with relevant `OTEL_*` envvars.
   The full set of `OTEL_*` envvars described [by the spec](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#general-sdk-configuration)
   are supported, plus a few Node.js-specific `OTEL_NODE_*` envvars.
   See [Environment Variable Configuration](#environment-variable-configuration) below.

## Migrating from `NodeSDK` to `startNodeSdk`

If migrating from `new NodeSDK(...)` to `startNodeSdk(...)`, there are number of differences in the programmatic options and environment variables.

- **Default diagnostic log level is "info"**.
  With `NodeSDK` if the `OTEL_LOG_LEVEL` envvar was not set, then *no diagnostic logger was created*.
  This meant that SDK `diag.warn` and `diag.error` messages were not printed.
  To get the old behavior use:

    ```js
    import { getStringFromEnv } from '@opentelemetry/core';
    const logLevel = getStringFromEnv('OTEL_LOG_LEVEL') ?? 'none';
    startNodeSdk({ logLevel });
    ```

- Options to configure the *Resource* have changed:
  - Dropped the unnecessary `autoDetectResources`. To disable resource detection, pass in `resourceDetectors: []`.
  - **Replaced `resource` with `resourceAttributes`** and `baseResource`.
    [`resource` is a footgun](https://github.com/open-telemetry/opentelemetry-js/pull/6988#discussion_r3754084464) that was frequently used incorrectly.
    Naive usage would result in the spec-mandated `service.name` fallback value and `telemetry.sdk.*` attributes *not* being set.
    Most users will never need to use `baseResource`.
  - Dropped `serviceName`: Use `resourceAttributes`, for example:

    ```js
    resourceAttributes: {
      'service.name': 'my-svc',
      'service.version': '1.2.3',
    }
    ```

  - The **mapping of resource detector names to functionality in the `OTEL_NODE_RESOURCE_DETECTORS` envvar has changed.**
    Note that the *default* behavior, if the envvar is not specified, *has not changed*.

    With `NodeSDK`:
    - `host`: `host.*` resource attributes
    - `os`: `os.*` resource attributes
    - `serviceinstance`: `service.instance.id` resource attribute
    - `process`: `process.*` resource attributes
    - `env`: reads `service.name` from the `OTEL_SERVICE_NAME` envvar and
      attributes from the `OTEL_RESOURCE_ATTRIBUTES` envvar
    - `all`: special value indicating that all of the above detectors should be used
    - `none`: special value indicating that no resource detectors should be used

    With `startNodeSdk` the names and semantics have changed to conform with
    the spec requirement that [`OTEL_RESOURCE_ATTRIBUTES` is always read](https://opentelemetry.io/docs/specs/otel/resource/sdk/#specifying-resource-information-via-an-environment-variable)
    and some [recommended names from the declarative config schema](https://github.com/open-telemetry/opentelemetry-configuration/blob/v1.2.0/schema/resource.yaml#L110-L139). Changes are in bold.
    - **`host`**: `host.*` and `os.*` resource attributes
    - **`service`**: reads `service.name` from the `OTEL_SERVICE_NAME` envvar and sets `service.instance.id`
    - `process`: `process.*` resource attributes
    - `all`: special value indicating that all of the above detectors should be used
    - `none`: special value indicating that no resource detectors should be used
    - **Removed** `os`, `serviceinstance`, and `env`.
    - **`OTEL_RESOURCE_ATTRIBUTES` is always read.** It no longer requires specifying the `env` detector name.

- Dropped `traceExporter`.
  This overlaps with `spanProcessors`, which can lead to some confusion. Use one of:
  - `OTEL_TRACES_EXPORTER` environment variable
  - `spanProcessors` option, e.g.:
    `spanProcessors: [new BatchSpanProcessor({ exporter: myTraceExporter })],`
    Note: Using this example means that `OTEL_BSP_` environment variables to configure the `BatchSpanProcessor` are not read.

- Dropped `contextManager`.
  Node.js users should always want `AsyncLocalStorageContextManager`, which is used by default.
  This option can be re-added later if there is a demonstrable need.

There are also some new options:

- New `logLevel` option.
  With `NodeSDK` the diagnostic log level can only be set via `OTEL_LOG_LEVEL`.
- New `logRecordLimits` option.
  Added for parity with the existing `spanLimits`.

## `NodeSDK`

To get started, create a `NodeSDK` instance and `.start()` it.

```js
// telemetry.mjs
import * as os from 'node:os';
import { NodeSDK } from '@opentelemetry/sdk-node';

const sdk = new NodeSDK({
  // It is good practice to at least set `service.name`.
  // https://opentelemetry.io/docs/specs/semconv/resource/service/
  serviceName: 'my-app',
});
sdk.start();

// It is good practice to call the returned `shutdown` function before process
// exit, to ensure any buffered telemetry is sent.
// Error handling for sdk.shutdown() is omitted for brevity.
process.once('beforeExit', async () => {
  await sdk.shutdown();
});
process.on('SIGTERM', async () => {
  await sdk.shutdown();
  process.exit(128 + os.constants.signals.SIGTERM);
});
```

Typically you will want to include some instrumentations, to get automatic
telemetry from common npm packages that your application uses:

```js
// telemetry.mjs
// ...

// For example, explicitly provide some instrumentations:
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
const sdk = new NodeSDK({
  // ...
  instrumentations: [
    new HttpInstrumentation(),
    new ExpressInstrumentation(),
  ],
});

// OR, use the curated and supported set of instrumentations from the
// auto-instrumentations-node package.
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
const sdk = new NodeSDK({
  // ...
  instrumentations: getNodeAutoInstrumentations(),
});

// ...
```

Then use Node.js `--import` to load this SDK bootstrap file before your
application starts.  Many instrumentations need to start before application code
loads the modules to be instrumented. A good way (but not the only way) to
ensure that, is to use `--import`.

```bash
node --import ./telemetry.mjs app.js
```

**Note: Much of OpenTelemetry JS documentation is written assuming the compiled application is run as CommonJS.**
For more details on ECMAScript Modules vs CommonJS, refer to [esm-support](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/esm-support.md).

### NodeSDK Configuration

When creating a `new NodeSDK()`, the SDK is configured from (a) programmatic options, and (b) `OTEL_*` environment variables.

Programmatic options include `serviceName`, `spanProcessors`, `sampler`, etc.
See [`interface NodeSDKConfiguration`](https://open-telemetry.github.io/opentelemetry-js/interfaces/_opentelemetry_sdk-node.NodeSDKConfiguration.html) in the API docs.
**Note**: These options differ from `startNodeSdk()`. See the [Migrating from `NodeSDK` to `startNodeSdk`](#migrating-from-nodesdk-to-startnodesdk).

If programmatic options for a component are not given, then a default component
is created configured with relevant `OTEL_*` envvars.
The full set of `OTEL_*` envvars described [by the spec](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#general-sdk-configuration)
are supported, plus a few Node.js-specific `OTEL_NODE_*` envvars.
See [Environment Variable Configuration](#environment-variable-configuration) below.

## Environment Variable Configuration

`OTEL_*` environment variables may be used to configure SDK components.
For both `startNodeSdk()` and `NodeSDK()`, the full set of `OTEL_*` envvars described [by the spec](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#general-sdk-configuration)
are supported.
Some common SDK environment variables are:

- `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS` are commonly used to specify where the SDK should send telemetry data and any required authentication information.
- `OTEL_SERVICE_NAME`: Set the important `service.name` resource attribute.
- `OTEL_SDK_DISABLED`: Setting `OTEL_SDK_DISABLED=true` can be useful to temporarily disable the SDK for debugging.
- `OTEL_LOG_LEVEL`: See below.
- [`OTEL_TRACES_EXPORTER`, `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER`](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#exporter-selection)
  can be useful to disable a signal (`OTEL_METRICS_EXPORTER=none`)
  or to duplicate telemetry to stdout for debugging (`OTEL_TRACES_EXPORTER=otlp,console`).
- `OTEL_CONFIG_FILE`: Specify a [Declarative Config](https://opentelemetry.io/docs/specs/otel/configuration/#declarative-configuration) YAML file to fully specify the SDK config. (*Note*: this is not supported by `NodeSDK`. Use `startNodeSdk()`.)

In addition, a few Node.js-specific `OTEL_NODE_*` environment variables are also used. These are described here.

### `OTEL_LOG_LEVEL`

Though `OTEL_LOG_LEVEL` is specified in [the spec](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#general-sdk-configuration),
the particular values supported vary between languages.
For Node.js the values supported are (case-insensitive):

- `NONE`
- `ERROR`
- `WARN`
- `INFO`
- `DEBUG`
- `VERBOSE`
- `ALL`

With `startNodeSdk()` the default level is `INFO`.
With `NodeSDK()` the default level is effectively `NONE`: if `OTEL_LOG_LEVEL` is
not set, then no diagnostic logger is created.

### `OTEL_NODE_RESOURCE_DETECTORS`

`OTEL_NODE_RESOURCE_DETECTORS` is a comma-separated list of the detector names.
If not specified, the *default behavior* is that all of the following resource
detectors are used.

> [!NOTE]
> If you are using `register` or `getResourceDetectors()` from [`@opentelemetry/auto-instrumentations-node`](https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/auto-instrumentations-node), it supports additional resource detectors. Refer to its documentation.

The default behavior is the same with `startNodeSdk()` and `NodeSDK()`.
However, if `OTEL_NODE_RESOURCE_DETECTORS` is specified then the supported
detector names and semantics **differs between `startNodeSdk()` and `NodeSDK`**.

With `NodeSDK`:

- `host`: `host.*` resource attributes
- `os`: `os.*` resource attributes
- `serviceinstance`: `service.instance.id` resource attribute
- `process`: `process.*` resource attributes
- `env`: reads `service.name` from the `OTEL_SERVICE_NAME` envvar and
  attributes from the `OTEL_RESOURCE_ATTRIBUTES` envvar
- `all`: special value indicating that all of the above detectors should be used
- `none`: special value indicating that no resource detectors should be used

When using `NodeSDK` one should always specify the `env` detector *last*,
e.g. `OTEL_NODE_RESOURCE_DETECTORS=os,serviceinstance,env`. This is because
the *last* detector wins. If `OTEL_RESOURCE_ATTRIBUTES` attempts to override
an attribute value from another detector, then it should win.

With `startNodeSdk` the names and semantics have changed to conform with
the spec requirement that [`OTEL_RESOURCE_ATTRIBUTES` is always read](https://opentelemetry.io/docs/specs/otel/resource/sdk/#specifying-resource-information-via-an-environment-variable)
and some [recommended names from the declarative config schema](https://github.com/open-telemetry/opentelemetry-configuration/blob/v1.2.0/schema/resource.yaml#L110-L139). Changes are in bold.

- **`host`**: `host.*` and `os.*` resource attributes
- **`service`**: reads `service.name` from the `OTEL_SERVICE_NAME` envvar and sets `service.instance.id`
- `process`: `process.*` resource attributes
- `all`: special value indicating that all of the above detectors should be used
- `none`: special value indicating that no resource detectors should be used
- **Removed** `os`, `serviceinstance`, and `env`.
- **`OTEL_RESOURCE_ATTRIBUTES` is always read.** It no longer requires specifying the `env` detector name.

### `OTEL_NODE_EXPERIMENTAL_SDK_METRICS`

OpenTelemetry defines internal [metrics for self-monitoring of SDK components](https://opentelemetry.io/docs/specs/semconv/otel/sdk-metrics/).
Until this spec is stabilized, the following environment variable must be used
to enable these metrics:

```bash
OTEL_NODE_EXPERIMENTAL_SDK_METRICS=true
```

Currently a subset of the specified metrics are implemented. See the following
linkes for details:

- Metric reader metrics: [MetricReaderMetrics](../../../packages//sdk-metrics/src/export/MetricReaderMetrics.ts)
- Logger metrics: [LoggerMetrics.ts](../sdk-logs/src/LoggerMetrics.ts)
- Span metrics: [TracerMetrics.ts](../../../packages/sdk-trace/src/TracerMetrics.ts)

Limitation: When using `startNodeSdk()` and declarative config (via `OTEL_CONFIG_FILE`)
there is currently **no way** to enable SDK self-monitoring metrics.

### Filtering detected resource attributes with declarative config

With declarative config, `resource.detection/development.attributes` selects
which attributes the configured detectors may contribute. `included` and
`excluded` are lists of attribute name patterns, where `*` matches any number
of characters (including none) and `?` matches exactly one. Matching is
case-sensitive. If `included` is omitted, all detected attributes are kept;
`excluded` is applied afterwards, so it wins when a name matches both.

```yaml
resource:
  detection/development:
    attributes:
      excluded:
        - host.name
        - process.command*
    detectors:
      - host:
      - process:
      - service:
```

The filter only applies to detector output. Attributes set with
`resource.attributes` or `resource.attributes_list` are never filtered.

### Span attribute count limits

Use the specification names for span event and link attribute limits:

| Environment variable | Deprecated fallback | Span limit |
| -------------------- | ------------------- | ---------- |
| `OTEL_EVENT_ATTRIBUTE_COUNT_LIMIT` | `OTEL_SPAN_ATTRIBUTE_PER_EVENT_COUNT_LIMIT` | Maximum number of attributes per span event |
| `OTEL_LINK_ATTRIBUTE_COUNT_LIMIT` | `OTEL_SPAN_ATTRIBUTE_PER_LINK_COUNT_LIMIT` | Maximum number of attributes per span link |

The specification name takes precedence when it has a valid value, including `0`.
The old names are deprecated and remain supported as fallbacks during the transition described in [#7242](https://github.com/open-telemetry/opentelemetry-js/issues/7242).
For example, replace `OTEL_SPAN_ATTRIBUTE_PER_EVENT_COUNT_LIMIT=64` with `OTEL_EVENT_ATTRIBUTE_COUNT_LIMIT=64`.
An explicitly configured `spanLimits` value overrides the corresponding environment value.

## Declarative Configuration

To configure `startNodeSdk()` with YAML, set the `OTEL_CONFIG_FILE` environment
variable to the path of a YAML file that follows the OpenTelemetry declarative
configuration schema. See the [OpenTelemetry specification](https://opentelemetry.io/docs/specs/otel/configuration/#declarative-configuration)
for details.

### TracerConfigurator

Use `tracer_provider.tracer_configurator/development` to enable or disable
individual tracers. This example disables tracers whose names start with
`noisy-` and leaves all other tracers enabled:

```yaml
file_format: "1.1"
tracer_provider:
  tracer_configurator/development:
    default_config:
      enabled: true
    tracers:
      - name: "noisy-*"
        config:
          enabled: false
  processors:
    - batch:
        exporter:
          otlp_http:
            endpoint: http://localhost:4318/v1/traces
```

```js
const { startNodeSdk } = require('@opentelemetry/sdk-node');
const sdk = startNodeSdk();
```

Matching is case-sensitive and uses the first matching entry. Each entry checks
for an exact name match before wildcard matching. `*` matches any number of
characters and `?` matches one character. Unmatched tracers use
`default_config`. A missing `enabled` value defaults to `true`, including in a
matched entry's `config`. Disabled tracers preserve parent context without
recording spans. This feature is opt-in and experimental. Configuration is
evaluated once per tracer and cannot be changed at runtime.

## Useful links

- For more information on OpenTelemetry, visit: <https://opentelemetry.io/>
- For more about OpenTelemetry JavaScript: <https://github.com/open-telemetry/opentelemetry-js>
- For help or feedback on this project, join us in [GitHub Discussions][discussions-url]

## License

Apache 2.0 - See [LICENSE][license-url] for more information.

[discussions-url]: https://github.com/open-telemetry/opentelemetry-js/discussions
[license-url]: https://github.com/open-telemetry/opentelemetry-js/blob/main/LICENSE
[license-image]: https://img.shields.io/badge/license-Apache_2.0-green.svg?style=flat
[npm-url]: https://www.npmjs.com/package/@opentelemetry/sdk-node
[npm-img]: https://badge.fury.io/js/%40opentelemetry%2Fsdk-node.svg
