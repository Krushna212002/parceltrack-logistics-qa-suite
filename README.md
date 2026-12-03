# ParcelTrack OMS

## Project Overview

ParcelTrack OMS is an Indian logistics and courier operations management platform built with Node.js, Express, TypeScript, and SQLite. It models end-to-end courier operations including multi-zone volumetric rate pricing, single and bulk CSV shipment booking, 7-stage hub scanning with OTP delivery verification, NDR auto-RTO handling, COD remittance batch settlement, SLA breach detection, damage/loss claims review, merchant prepaid wallet accounting, and public AWB tracking.

## Core Modules (1–9)

1. **Volumetric Weight & Multi-Zone Rate Engine** — Computes `(L * W * H) / 5000` rounded up to 0.5 kg billing slabs across `LOCAL`, `REGIONAL`, `METRO`, and `REMOTE` zones with 8% fuel surcharge, COD fee, and 18% GST.
2. **Single Shipment Booking & AWB Shipping Label** — Server-side freight calculation, atomic wallet deduction, unique `PTK2026...` AWB generation, and printable HTML shipping labels.
3. **Bulk CSV Manifest Upload** — Parses merchant CSV manifests up to 100 rows with per-row atomic booking and downloadable error CSV reports for invalid rows.
4. **7-Step Hub Scanning & OTP Delivery** — Strict linear transitions (`BOOKED -> PICKED_UP -> ORIGIN_HUB -> IN_TRANSIT -> DEST_HUB -> OUT_FOR_DELIVERY -> DELIVERED`) with 4-digit OTP validation on delivery.
5. **NDR & 3-Attempt Auto-RTO** — Tracks Non-Delivery Report attempts (`1/3`, `2/3`) and triggers automatic `RTO_INITIATED` on attempt `3/3` with 50% base freight RTO wallet debit.
6. **COD Remittance Batch Settlement** — Groups delivered unsettled COD consignments into `CODB-2026-...` batches and credits merchant wallets atomically with double-settlement protection.
7. **Merchant Wallet, Pre-Pickup Cancel & CSV Ledger** — Supports wallet recharges, full freight refunds when cancelling `BOOKED` orders, and CSV transaction exports.
8. **SLA Breach Flagging & Claims Desk** — Flags overdue active shipments (`sla_breached = 1`) and manages merchant damage/loss claims capped at declared value with Admin approval payouts.
9. **Public AWB Tracking & Role-Aware Dashboards** — Unauthenticated `/track` portal showing 7-step progress and scan timeline while stripping PII, phone numbers, OTPs, and billing details.

## Architecture

- **Backend:** Express REST APIs (`src/routes/`) with HMAC-SHA256 JWT (`HttpOnly` cookie and `Authorization: Bearer`) and role-based access control (`ADMIN`, `MERCHANT`, `RIDER`).
- **Database:** SQLite (`sql.js` persisted atomically to `data/parceltrack.db`) with normalized schema (`src/db/schema.sql`) and realistic Indian logistics seed data (`src/db/seed.ts`).
- **Frontend:** Vanilla HTML/CSS/JS (`public/`) with `Plus Jakarta Sans` + `JetBrains Mono`, Light/Dark theme persistence, SVG status/zone charts, live freight receipt preview, and role-specific consoles.

## Seeded Accounts

| Role | Name | Email | Password | City / Hub |
| --- | --- | --- | --- | --- |
| ADMIN | Omkar Pendharkar | `omkar@parceltrack.in` | `Admin@123` | Nashik Central Hub |
| MERCHANT | Sahyadri Electronics | `dispatch@sahyadrielec.in` | `Merchant@123` | Pune (Wallet: ₹50,000.00) |
| MERCHANT | Deccan Apparels | `ops@deccanapparels.in` | `Merchant@123` | Mumbai (Wallet: ₹35,000.00) |
| RIDER | Rohan Jadhav | `rider@parceltrack.in` | `Rider@123` | Nashik Central Hub |

## Local Run Commands

```bash
npm install
npm run typecheck
npm run reset-db
npm start
```

Open `http://127.0.0.1:3100` in a browser (`GET http://127.0.0.1:3100/api/health`).

## QA Test Coverage (UI / API / SQL / k6)

Playwright runs an isolated server on port `3105` (`workers: 1`) so tests never collide with a dev server on port `3100`.

```bash
npx playwright install chromium
npm test            # Run all UI, API, and SQLite DB tests
npm run test:ui     # Run Page Object Model UI E2E tests
npm run test:api    # Run API security, RBAC, and business rule tests
npm run test:db     # Run SQLite ledger reconciliation tests
npm run report      # Open HTML Playwright report
```

Run the 50-VU k6 load test against a running server:

```bash
k6 run -e BASE_URL=http://127.0.0.1:3100 performance/k6-load-test.js
```

## Live Playwright Report

CI deploys the latest Playwright HTML report to GitHub Pages on pushes to `main`:

`https://krushna212002.github.io/parceltrack-logistics-qa-suite/`
