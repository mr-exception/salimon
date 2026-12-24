FROM node:22-alpine
WORKDIR /app
# Live gameplay reads the clock daemon and the leap-second list. Without the list the build must fail, not the game.
RUN apk add --no-cache chrony tzdata && test -s /usr/share/zoneinfo/leap-seconds.list
COPY package.json package-lock.json ./
RUN --mount=type=bind,source=src,target=/app/src \
    --mount=type=bind,source=tsconfig.json,target=/app/tsconfig.json \
    --mount=type=cache,id=salimon-core-npm,target=/root/.npm,sharing=locked \
    npm ci --prefer-offline --no-audit --no-fund \
    && npm run build \
    && npm prune --omit=dev --offline --no-audit --no-fund
ENV NODE_ENV=production
USER node
EXPOSE 3000
# Runs Core with its clock daemon, and ends when only a restart can revive the world.
CMD ["node", "dist/hosting.js"]
