# Tradeflow Mobile (Phase 4 Foundation - Slice 1)

This folder now contains a practical Expo + React Native baseline wired to existing Tradeflow backend contracts.

## Implemented in this slice

- Backend connectivity config screen (base URL, bearer token, org ID)
- Job list fetch from `GET /api/jobs`
- Job detail/review screen from `GET /api/jobs/:id`
- Approve/send action via `PUT /api/jobs/:id` (`status: approved`) followed by `POST /api/jobs/:id/send`
- Local persistence of backend config in device storage
- Explicit UI placeholders for microphone and photo capture integration (Phase 4 next slice)

## Not implemented yet (intentional)

- Native microphone recording and audio upload pipeline
- Native camera/photo picker and image upload workflow
- Authentication UX beyond direct token entry
- Offline-first queueing for mobile writes
- E2E mobile tests and release build configuration

## Backend contract assumptions

This app uses the current backend API shape already implemented in `apps/backend/src/server.js`:

- `GET /api/jobs`
- `GET /api/jobs/:id`
- `PUT /api/jobs/:id`
- `POST /api/jobs/:id/send`
- Required headers:
  - `Authorization: Bearer <token>`
  - `x-tradeflow-org: <org-id>`
  - optional `Idempotency-Key` for send calls

`Approve + Send` executes two backend calls:

1. Set job to `approved` (status transition enforcement still applies: `ready_for_review -> approved`).
2. Persist outbound send delivery metadata on the job via `/send`.

## Run locally

1. Install dependencies:
   - `cd apps/mobile`
   - `npm install`
2. Start Expo:
   - `npm run start`
3. Launch target:
   - `npm run android`
   - `npm run ios`
   - `npm run web`

## Device connectivity note

If running on a physical device, set backend URL to your machine LAN IP, for example:

- `http://192.168.1.50:4180`

`http://localhost:4180` only works when the app runtime shares localhost with the backend.

## File map

- `App.js` - app shell and screen orchestration
- `src/storage/backend-config-store.js` - persisted backend config
- `src/api/tradeflow-client.js` - minimal API client
- `src/screens/backend-config-screen.js` - connectivity setup UI
- `src/screens/job-list-screen.js` - jobs list UI
- `src/screens/job-detail-screen.js` - job detail/review + approve/send + capture placeholders
