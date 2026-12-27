FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d
WORKDIR /opt/studio
COPY run.mjs serve.mjs ./
COPY package.json bun.lock /warm/
RUN mkdir -p /workspace /home/bun/.bun/install/cache && chown -R bun:bun /workspace /home/bun /warm
USER bun
ENV HOME=/home/bun BUN_INSTALL_CACHE_DIR=/home/bun/.bun/install/cache
RUN cd /warm && bun install --frozen-lockfile --ignore-scripts && rm -rf node_modules
WORKDIR /workspace
ENTRYPOINT ["/bin/sleep", "infinity"]
