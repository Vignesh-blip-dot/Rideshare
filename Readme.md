# Rideshare V1

A mobile-first MERN ride-coordination application where travelers heading in the same direction can browse available groups as guests, verify via email OTP, create travel requests, match and mutually accept group connections, chat in real time, and coordinate live journeys.

---

## Tech Stack

- **Backend:** Node.js, Express 5, MongoDB + Mongoose 9, Socket.IO, JWT, `express-rate-limit`
- **Frontend:** React 19, Vite, Tailwind CSS v4, Lucide React, Socket.IO Client

---

## Local Setup

### Prerequisites
- Node.js 24 LTS
- MongoDB 6.0+ running as a replica set, or an Atlas cluster. Rideshare uses transactions for bookings and trip changes.

For local development, start MongoDB with a fresh data directory and initialize a single-node replica set.

```powershell
New-Item -ItemType Directory -Path .mongo -Force
mongod --dbpath .mongo --replSet rs0 --bind_ip 127.0.0.1 --port 27017
```

Leave that process running and initialize the replica set in another terminal.

```powershell
mongosh --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})'
```

If deploying over an existing database, back it up first. The updated backend removes the old TTL indexes on travel and connection requests when it starts. Requests that MongoDB already deleted can only be recovered from backups. Set `MONGO_URI` to the replica set connection string and allow the database user to manage indexes. New login and email-link OTPs are required after deployment. Sign-in uses email only. Profile phone numbers are contact details, and unverified numbers do not reserve an account identifier.

### 1. Backend
```powershell
cd backend
npm ci
copy .env.example .env
npm start
```
Default API URL: `http://localhost:5000` (health check: `GET /health`).  
With `NODE_ENV=development` and `OTP_ECHO_DEV=true`, `POST /auth/send-otp` logs the 6-digit OTP to the console and includes `devOtp` in the JSON response for local testing.

### 2. Frontend
```powershell
cd frontend
npm ci
copy .env.example .env
npm run dev
```
Default dev URL: `http://localhost:5173`.

---

## Backend Structure

```text
backend/
├── .env.example
├── package.json
├── server.js                           # Express 5 + HTTP + Socket.IO + matching loop bootstrap
├── config/
│   ├── auth.js                         # JWT, guest token & OTP lifetimes/secrets
│   ├── db.js                           # Mongoose connection helper (MONGO_URI / db.json)
│   └── db.json                         # Local MongoDB URI fallback
├── models/
│   ├── index.js                        # Exports all 8 Mongoose models
│   ├── schemas/
│   │   └── locationSchema.js           # Shared GeoJSON [lng, lat] validator & locationSchema
│   ├── User.js                         # Email-authenticated riders and contact details
│   ├── OtpChallenge.js                 # TTL-indexed OTP challenges + attempt tracking
│   ├── RefreshToken.js                 # Hashed refresh tokens + TTL + revocation
│   ├── TravelRequest.js                # Passenger trip requests + 2dsphere + active request index
│   ├── TravelGroup.js                  # Forming/active ride groups + seat capacity rules
│   ├── ConnectionRequest.js            # Mutual acceptance (REQUEST_TO_GROUP / REQUEST / GROUP_TO_GROUP)
│   ├── Message.js                      # Persistent TEXT and SYSTEM group chat messages
│   └── Journey.js                      # Trip lifecycle + latest per-member coordinates
├── middleware/
│   ├── authMiddleware.js               # requireVerifiedUser & allowGuestOrUser
│   ├── rateLimiters.js                 # OTP send/verify, refresh & guest browse limiters
│   └── errorHandler.js                 # 404 + unified JSON error formatting
├── validators/
│   └── travelRequestValidator.js       # GeoJSON location, departure date, seat & wait-time checks
├── utils/
│   ├── AppError.js                     # Structured HTTP error class
│   ├── geo.js                          # Haversine distance, departure windows & match scoring
│   ├── phone.js                        # Phone normalization & validation
│   └── transaction.js                  # MongoDB transaction wrapper for ride state changes
├── services/
│   ├── otpProvider.js                  # Email OTP via webhook, SMTP, or local development mode
│   ├── otpService.js                   # 6-digit OTP generation, HMAC hashing, cooldown & attempts
│   ├── tokenService.js                 # Guest JWT, access JWT, refresh rotation & reuse revocation
│   ├── travelRequestService.js         # Request CRUD, auto-expiry & group-safe cancellation
│   ├── groupDiscoveryService.js        # Guest-safe anonymized public group browsing
│   ├── matchingService.js              # Compatibility scoring, split suggestions & 30s sweep loop
│   ├── groupService.js                 # Group create, leave, manual split & close-matching
│   ├── connectionService.js            # Mutual acceptance + atomic joins & group merging
│   ├── messageService.js               # Chat persistence, history pagination & SYSTEM events
│   └── journeyService.js               # GPS geofence / manual start, location upsert & completion
├── controllers/
│   ├── authController.js
│   ├── travelRequestController.js
│   ├── groupController.js
│   ├── matchingController.js
│   ├── connectionController.js
│   ├── messageController.js
│   └── journeyController.js
├── routes/
│   ├── authRoutes.js                   # /auth/*
│   ├── travelRequestRoutes.js          # /requests/*
│   ├── groupRoutes.js                  # /groups/*
│   ├── matchingRoutes.js               # /matching/*
│   ├── connectionRoutes.js             # /connections/*
│   └── journeyRoutes.js                # /journeys/*
└── socket/
    ├── emitter.js                      # Decoupled Socket.IO room emitter (user:<id>, group:<id>)
    └── index.js                        # Verified-user JWT handshake auth + live chat/location events
```

---

## Backend Features & API Reference

### Health
- `GET /health` — Reports API and MongoDB connection status.

### Authentication & Guest Access (`/auth`)
- `POST /auth/guest` — Issues a short-lived signed Guest JWT (`role: "GUEST"`) for public browsing without creating a user record.
- `POST /auth/send-otp` — Rate-limited; enforces 60s resend cooldown and stores HMAC-hashed 6-digit OTPs in `OtpChallenge` (TTL expiry).
- `POST /auth/verify-otp` — Timing-safe verification with max-attempt protection; creates/updates `User` (`emailVerified: true`) and returns access + refresh tokens.
- `POST /auth/refresh` — Single-use refresh token rotation with reuse detection.
- `POST /auth/logout` — Revokes the submitted refresh token.
- `GET /auth/me` · `PATCH /auth/profile` — Verified-user profile read and onboarding completion (`name`, `userType`, `affiliation`, `email`, `profileImage`).

### Travel Requests (`/requests`, Verified Users Only)
- `POST /requests` — Creates a `SEARCHING` request (`pickupLocation`, `destination`, `expectedDeparture`, `maxWaitingTime`, `passengerCount` 1–8), enforces one active request per user, and triggers an async matching sweep.
- `GET /requests/active` · `GET /requests/history` · `GET /requests/:id` — Automatically expires stale `SEARCHING` requests before returning results.
- `PATCH /requests/:id` — Edits `SEARCHING` requests only (blocked once `MATCHED`).
- `POST /requests/:id/cancel` · `DELETE /requests/:id` — Cancels `SEARCHING` or `MATCHED` requests (unless the group journey is `ACTIVE`), marks the member `LEFT`, cancels pending connections, and cancels empty groups.

### Matching Engine & Guest Discovery (`/groups/available`, `/matching`)
- `GET /groups/available` — Accessible to **Guests and Verified Users**; returns anonymized `FORMING` groups (no member PII).
- `GET /matching/suggestions` — Ranks compatible `FORMING` groups and solo `SEARCHING` requests (1 km pickup radius, 2 km destination radius, overlapping departure + waiting window, seat capacity check), produces `splitSuggestions` when total demand exceeds `maxMembers`, and lists pending connections.
- `GET /matching/groups/:groupId/suggestions` — Returns compatible requests and `GROUP_TO_GROUP` merge suggestions for active group members.
- **Continuous Sweep Loop:** Runs every 30 seconds (and async on request create/update) to expire stale requests/connections, move past-cutoff groups to `READY`, and emit `MATCH_SUGGESTION` alerts.

### Connections & Group Lifecycle (`/connections`, `/groups`)
- `POST /connections` · `GET /connections` — Initiates and lists `REQUEST_TO_GROUP`, `REQUEST_TO_REQUEST`, and `GROUP_TO_GROUP` connections.
- `POST /connections/:id/accept` · `POST /connections/:id/decline` · `POST /connections/:id/cancel` — Two-sided mutual acceptance (`requesterAccepted` + `groupAccepted`):
  - `REQUEST_TO_GROUP`: atomically adds the passenger to `TravelGroup` and marks their `TravelRequest` `MATCHED`.
  - `REQUEST_TO_REQUEST`: creates a new `FORMING` `TravelGroup` for both travelers.
  - `GROUP_TO_GROUP`: merges the smaller group into the larger surviving group and posts a `SYSTEM` chat message.
- `POST /groups` · `GET /groups/my` · `GET /groups/:id` — Create a group from an active request or view current group details.
- `POST /groups/:id/leave` — Leave a group (`reopenRequest` option supported).
- `PATCH /groups/:id/close-matching` — Locks a `FORMING` group to `READY` and cancels pending join requests.
- `POST /groups/:id/split` — Lets the organizer split selected active members into a new `TravelGroup`.

### Socket.IO & Group Chat (`/groups/:id/messages`)
- **Handshake Auth:** Requires a verified user's `accessToken` (guests are rejected) and auto-joins `user:<id>` and active `group:<id>` rooms.
- **REST Chat:** `GET /groups/:id/messages` (cursor-paginated history) and `POST /groups/:id/messages`.
- **Socket Events:**
  - Client → Server: `group:join`, `group:leave`, `chat:send` (ack), `journey:location` (ack).
  - Server → Client: `chat:message`, `notification:match_suggestion`, `notification:connection_request`, `notification:connection_updated`, `notification:group_updated`, `journey:started`, `journey:location_updated`, `journey:completed`, `journey:cancelled`.

### Journey Management (`/journeys`, Verified Active Members)
- `POST /journeys/start` — Starts an `IN_PROGRESS` journey; verifies GPS distance against `pickupRadiusMeters` when `startMethod: "GPS"` or accepts `startMethod: "MANUAL"` with `pickupConfirmed: true`. Marks the group `ACTIVE`.
- `PATCH /journeys/:id/location` (and Socket `journey:location`) — Upserts the member's latest `[lng, lat]` in `memberLocations[]` and broadcasts `journey:location_updated`.
- `GET /journeys/group/:groupId` · `GET /journeys/:id` — Fetch journey status and latest member locations.
- `POST /journeys/:id/complete` · `POST /journeys/:id/cancel` — Organizer closes the `Journey`, `TravelGroup`, and members' `TravelRequest`s (`COMPLETED` / `CANCELLED`).

---

An SOS posts to the group chat and attempts an in-app alert. It does not verify that others received it and does not contact emergency services. The SOS screen includes a separate call button.

## Frontend Structure (Phase 1 — Rove-Inspired Green Theme)

```text
frontend/
├── .env.example
├── index.html
├── package.json
└── src/
    ├── index.css                                       # Tailwind v4 + warm mint surface (#f6faf7)
    ├── App.jsx                                         # Root state & tab navigation
    ├── api/
    │   ├── client.js                                   # Bearer JWT wrapper + single-flight token refresh
    │   └── endpoints.js                                # Auth, request, group, matching & connection APIs
    ├── context/
    │   ├── AuthContext.jsx                             # Auto guest session + in-place OTP modal trigger
    │   └── ToastContext.jsx                            # Global toast notifications
    ├── components/
    │   ├── layout/AppShell.jsx                         # Sticky header + mobile bottom nav + desktop tabs
    │   ├── location/LocationPicker.jsx                 # Address input, preset hubs, browser GPS & coords toggle
    │   ├── groups/GroupCard.jsx                        # Reusable group summary card
    │   └── ui/Primitives.jsx                           # Button, Card, Badge, Modal, EmptyState
    ├── features/
    │   ├── auth/
    │   │   ├── AuthModal.jsx                           # Email OTP + devOtp helper + onboarding profile step
    │   │   └── ProfileView.jsx                         # Guest prompt or verified profile editor & logout
    │   ├── home/HomeView.jsx                           # Request form / active search card + available groups feed
    │   ├── matching/MatchingResultsView.jsx            # Compatible groups, solo travelers, split & pending requests
    │   └── group/MyGroupPlaceholderView.jsx            # Group details, member list, accept/decline, leave/close
    └── utils/
        └── formatters.js                               # Date/time & distance formatting helpers
```

### Frontend Status
- **Phase 1 (Complete):** Guest auto-session, Email OTP & onboarding modal, Home route form & public group feed, Matching Results, Profile, and basic My Group coordination.
- **Journey tools:** Socket.IO notifications, group chat, pickup check-in, GPS/manual departure, and opt-in live location sharing. A shared public link shows trip details plus the creator’s fresh position while they share it.

