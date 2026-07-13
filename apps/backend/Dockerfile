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

WORKDIR /app/apps/backend
EXPOSE 4180
CMD ["npm", "start"]
