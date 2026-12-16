# OSS Scanner enrollment

This directory prepares OpenTelemetry JavaScript for
[Anthropic OSS Scanner](https://github.com/anthropics/oss-scanner). The build and
threat model are maintained here so they can change with the project.

## Build and test locally

From the root of this repository, with Docker running:

```sh
docker build -f .oss-scanner/Dockerfile -t opentelemetry-js-oss-scanner .
docker run --rm -it --network=none opentelemetry-js-oss-scanner bash
```

Inside the container, run:

```sh
npm test -- --parallel=2
npm run test:browser -- --parallel=2
npm run test:webworker -- --parallel=2
```

The build uses the root lockfile, initializes the pinned protobuf submodule, and
compiles the workspaces. It includes the dependencies needed for Node.js,
browser, and web worker unit tests. `Dockerfile.dockerignore` excludes local
dependencies and build output while keeping Git metadata and the checked-in
instrumentation module fixtures. Tests are run separately from the image build.
