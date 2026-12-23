FROM node:22-alpine
WORKDIR /app
RUN apk add --no-cache chrony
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
CMD ["node", "dist/main.js"]
