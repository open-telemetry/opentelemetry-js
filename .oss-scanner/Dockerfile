# Copyright The OpenTelemetry Authors
# SPDX-License-Identifier: Apache-2.0

# Match the Node.js major version used to build the project in CI.
FROM node:26-bookworm@sha256:b355f0cc26c413eda7a4e04be3d14a992b5aa37ee2a5d772f626f01f77c47255

ENV DEBIAN_FRONTEND=noninteractive \
    NX_DAEMON=false \
    NX_NO_CLOUD=true \
    NX_PARALLEL=2 \
    CHROME_BIN=/usr/local/bin/chromium-headless

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential \
        ca-certificates \
        chromium \
        git \
        python3 \
    && rm -rf /var/lib/apt/lists/*

# The scanner runs as root; Karma launches ChromeHeadless through this wrapper.
RUN printf '%s\n' '#!/bin/sh' \
        'exec /usr/bin/chromium --no-sandbox --disable-dev-shm-usage "$@"' \
        > /usr/local/bin/chromium-headless \
    && chmod +x /usr/local/bin/chromium-headless

# Keep the checkout and all dependencies in the image for the offline audit.
COPY . /src
WORKDIR /src

RUN npm run submodule \
    && npm ci --ignore-scripts --no-audit --no-fund \
    && npm run compile -- --parallel=2

CMD ["bash"]
