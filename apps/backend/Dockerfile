FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY packages ./packages
COPY apps/web/signoff.html ./apps/web/signoff.html
COPY apps/web/sms-consent.html ./apps/web/sms-consent.html
COPY apps/web/src ./apps/web/src
COPY apps/backend ./apps/backend

# Default data directory, used only when TRADEFLOW_BACKEND_DATA_FILE isn't
# overridden and no volume is mounted (e.g. a bare `docker run` without the
# compose file) - anything written here is lost on container recreation,
# which is why deploy/vps-caddy/docker-compose.yml always mounts a host
# volume at /var/lib/tradeflow in production.
RUN mkdir -p /app/apps/backend/data && chown -R node:node /app

WORKDIR /app/apps/backend

# Run as the image's built-in unprivileged `node` user (uid/gid 1000) rather
# than root. deploy/vps-caddy/deploy-on-vm.sh already chowns the host data
# directory to 1000:1000 before every deploy - this Dockerfile was the one
# piece not honoring that; the container was still running as root despite
# the deploy script provisioning the mounted volume for uid 1000.
USER node

EXPOSE 4180

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=12 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4180/health/ready').then((res) => process.exit(res.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["npm", "start"]
