# ParcelTrack OMS

## Project Overview

ParcelTrack OMS is an Indian logistics and courier operations management system. It provides multi-zone volumetric rate calculation, single shipment booking with AWB shipping labels, prepaid merchant wallet accounting with pre-pickup cancellation refunds, pincode serviceability controls, and public AWB tracking.

## Tech Stack

- **Runtime:** Node.js, TypeScript (`strict` mode)
- **Web Framework:** Express
- **Database:** SQLite (`sql.js` persisted to `data/parceltrack.db`)
- **Authentication:** HMAC-SHA256 JWT (`HttpOnly` cookie and `Authorization: Bearer` header)
- **Frontend:** HTML, CSS, vanilla JavaScript (light-mode operations UI)

## Seeded Accounts

| Role | Name | Email | Password | City / Hub |
| --- | --- | --- | --- | --- |
| ADMIN | Omkar Pendharkar | `omkar@parceltrack.in` | `Admin@123` | Nashik Central Hub |
| MERCHANT | Sahyadri Electronics | `dispatch@sahyadrielec.in` | `Merchant@123` | Pune (Wallet: ₹50,000.00) |
| MERCHANT | Deccan Apparels | `ops@deccanapparels.in` | `Merchant@123` | Mumbai (Wallet: ₹35,000.00) |
| RIDER | Rohan Jadhav | `rider@parceltrack.in` | `Rider@123` | Nashik Central Hub |

## Local Run Steps

```bash
npm install
npm run typecheck
npm run reset-db
npm start
```

Open `http://127.0.0.1:3100` in a browser.

- Login portal: `http://127.0.0.1:3100/login`
- Public AWB tracking: `http://127.0.0.1:3100/track`
- Operations dashboard: `http://127.0.0.1:3100/dashboard`
- Health check: `GET http://127.0.0.1:3100/api/health`
