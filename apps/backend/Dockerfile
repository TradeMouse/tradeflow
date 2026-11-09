FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

# su-exec lets the entrypoint start as root (to chown the mounted data
# volume) and then drop to the unprivileged `node` user before npm start.
RUN apk add --no-cache su-exec

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY packages ./packages
COPY apps/web/signoff.html ./apps/web/signoff.html
COPY apps/web/sms-consent.html ./apps/web/sms-consent.html
COPY apps/web/pricing.html ./apps/web/pricing.html
COPY apps/web/signup.html ./apps/web/signup.html
COPY apps/web/join.html ./apps/web/join.html
COPY apps/web/onboard.html ./apps/web/onboard.html
COPY apps/web/src ./apps/web/src
# Brand mark + related assets referenced by API-hosted consent/sign-off HTML.
COPY apps/web/assets ./apps/web/assets
COPY apps/backend ./apps/backend
COPY apps/backend/docker-entrypoint.sh /usr/local/bin/tradeflow-entrypoint.sh

# Default data directory, used only when TRADEFLOW_BACKEND_DATA_FILE isn't
# overridden and no volume is mounted (e.g. a bare `docker run` without the
# compose file) - anything written here is lost on container recreation,
# which is why deploy/vps-caddy/docker-compose.yml always mounts a host
# volume at /var/lib/tradeflow in production.
RUN mkdir -p /app/apps/backend/data \
  && chown -R node:node /app \
  && chmod 755 /usr/local/bin/tradeflow-entrypoint.sh

WORKDIR /app/apps/backend

# Remain root at image start so the entrypoint can repair ownership on the
# host-mounted volume, then drop to uid/gid 1000 (`node`) via su-exec.
# Plain `docker compose restart` does not run deploy-on-vm.sh's host chown;
# relying only on that script left production writable until the next
# manual restart recreated root-owned files and broke persistence.
ENTRYPOINT ["tradeflow-entrypoint.sh"]

EXPOSE 4180

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=12 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4180/health/ready').then((res) => process.exit(res.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["npm", "start"]
