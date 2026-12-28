# The factory workspace image: Node, Git, ripgrep and a PINNED OpenCode, plus
# the sandbox-shim helper that @cloudflare/sandbox's Files needs. Follows
# Cloudflare's "Run OpenCode in a sandbox" and the sandbox-sdk OpenCode example.
#
# Pins (change them together, and only on purpose):
#  - cloudflare/sandbox:1.0.3 matches the @cloudflare/sandbox version in
#    package.json (test/config.test.ts checks the two agree).
#  - opencode-linux-x64-baseline@1.19.4 matches OPENCODE_VERSION in
#    src/opencode.ts, whose configuration shape is 1.19.4's (the test checks
#    this too). The baseline build runs on every x64 CPU; `opencode-ai` would
#    pick a binary for the CPU of the machine that builds the image.
#  - Base images by digest. Dependabot (docker) proposes digest updates.
#
# Nothing personal and no credential is ever added to this image or to the
# container's environment (src/opencode.ts, test/opencode.test.ts). Platform
# skills under /opt/shamwari/skills are public SKILL.md files, not account data.
FROM docker.io/cloudflare/sandbox:1.0.3@sha256:fc1740c3cba26461f0ab1771287c84018ab2cca43a70ebb823087c85d780aaec AS sandbox-tools

FROM docker.io/library/node:26-trixie-slim@sha256:e6bedef217677b276c591795e169840edd9096dbf13f29df8ef8d1856b8820bc

# ripgrep: without it OpenCode tries to download rg from GitHub at run time.
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates git ripgrep \
  && rm -rf /var/lib/apt/lists/*

RUN npm install --global --ignore-scripts opencode-linux-x64-baseline@1.19.4 \
  && ln -s /usr/local/lib/node_modules/opencode-linux-x64-baseline/bin/opencode /usr/local/bin/opencode

COPY --from=sandbox-tools /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
COPY skills /opt/shamwari/skills
RUN chown -R node:node /opt/shamwari/skills

# Run as the image's unprivileged `node` user (uid 1000), not root: OpenCode
# runs code an agent wrote, so a compromised process must not own the
# container. /workspace is created for that user; its home (/home/node) holds
# OpenCode's own state. The intercept CA at /etc/cloudflare/certs is mounted
# by the platform and only read.
RUN mkdir -p /workspace && chown node:node /workspace
WORKDIR /workspace
USER node
# The Durable Object starts `opencode serve` itself (src/workspace-core.ts).
CMD ["sleep", "infinity"]
