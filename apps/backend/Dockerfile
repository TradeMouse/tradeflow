FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY apps/backend/package.json ./apps/backend/package.json
RUN npm ci --omit=dev --workspaces --include-workspace-root

COPY packages ./packages
COPY apps/backend ./apps/backend

WORKDIR /app/apps/backend
EXPOSE 4180
CMD ["npm", "start"]
