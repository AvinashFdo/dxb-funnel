# DXB Enrolment Funnel

React + Vite frontend with AWS Lambda + DynamoDB backend. Azure AD authentication via MSAL.

---

## Local Development

### 1. Install dependencies
```bash
npm install
```

### 2. Start the mock API server (in one terminal)
```bash
node mock-server.js
```
This runs a local in-memory API at `http://localhost:3001` — no AWS needed for local testing.

### 3. Start the dev server (in another terminal)
```bash
npm run dev
```

Open http://localhost:5173 and sign in with your NEXT Microsoft account.

> **Note:** The mock server seeds one admin user: `tech2@nexteducationgroup.com`.
> The app also has a hardcoded fallback for `tech2@nexteducationgroup.com` so you
> always get admin access even if the API is unavailable.

---

## Project Structure

```
src/
├── auth/authConfig.js       ← MSAL config + API URL
├── components/
│   ├── LoginPage.jsx        ← MS login screen
│   └── Sidebar.jsx          ← Navigation + intake selector
├── pages/
│   ├── EntryPage.jsx        ← Data entry grid
│   ├── DashboardPage.jsx    ← Personal charts + KPIs
│   ├── TeamPage.jsx         ← Aggregated team view
│   └── AdminPage.jsx        ← User management
├── App.jsx                  ← Auth flow + routing
├── api.js                   ← All API calls (axios)
├── constants.js             ← Pillars, stages, colours
└── index.css                ← Global styles (no Tailwind)

lambda/index.mjs             ← All Lambda endpoints
mock-server.js               ← Local dev API (no AWS needed)
```

---

## DynamoDB Tables

### dxb-users
- Partition key: `email` (String)
- Billing: On-demand

### dxb-data
- Partition key: `pk` (String) — format: `email#year-month`
- Billing: On-demand

---

## Lambda Environment Variables
```
USERS_TABLE=table-name
DATA_TABLE=table-name
```

---

## Frontend Deployment

1. Copy `.env.example` to `.env.local` and set `VITE_API_URL`
2. `npm run build`
3. Upload contents of `dist/` to S3
4. CloudFront error pages: 403 + 404 → `/index.html` → 200
5. Invalidate: `/*`

---

## Azure: Add localhost redirect URI

Azure Portal → App Registrations → your app → Authentication → SPA platform
→ Add `http://localhost:5173`
