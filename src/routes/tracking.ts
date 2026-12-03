import { Router } from 'express';
import { DatabaseClient } from '../db/database';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth';
import { syncSlaBreaches } from '../services/shipmentService';

export function createTrackingRouter(db: DatabaseClient): Router {
  const router = Router();

  // Public AWB tracking endpoint (no login required, strictly strips PII & billing/OTP)
  router.get('/track/:awb', (req, res) => {
    const rawAwb = req.params.awb;
    const awb = (Array.isArray(rawAwb) ? rawAwb[0] : rawAwb || '').trim().toUpperCase();
    if (!awb) {
      res.status(400).json({ error: 'AWB number is required' });
      return;
    }

    syncSlaBreaches(db);
    const row = db.queryOne(
      `SELECT
        s.id,
        s.awb_number,
        s.status,
        s.zone,
        s.origin_pincode,
        s.dest_pincode,
        s.payment_mode,
        s.sla_breached,
        s.ndr_attempts,
        s.promised_date,
        s.created_at,
        s.updated_at,
        op.city AS origin_city,
        op.state AS origin_state,
        dp.city AS dest_city,
        dp.state AS dest_state
      FROM shipments s
      INNER JOIN pincode_zones op ON op.pincode = s.origin_pincode
      INNER JOIN pincode_zones dp ON dp.pincode = s.dest_pincode
      WHERE s.awb_number = ?`,
      [awb]
    );

    if (!row) {
      res.status(404).json({ error: `No shipment found for AWB ${awb}` });
      return;
    }

    const events = db
      .queryAll(
        `SELECT status, location, remarks, created_at
         FROM tracking_events
         WHERE shipment_id = ?
         ORDER BY created_at ASC, id ASC`,
        [Number(row.id)]
      )
      .map((e) => ({
        status: String(e.status),
        location: String(e.location),
        remarks: String(e.remarks),
        createdAt: String(e.created_at),
      }));

    res.json({
      awbNumber: String(row.awb_number),
      status: String(row.status),
      zone: String(row.zone),
      originPincode: String(row.origin_pincode),
      originCity: String(row.origin_city),
      originState: String(row.origin_state),
      destPincode: String(row.dest_pincode),
      destCity: String(row.dest_city),
      destState: String(row.dest_state),
      paymentMode: String(row.payment_mode),
      slaBreached: Number(row.sla_breached) === 1,
      ndrAttempts: Number(row.ndr_attempts),
      promisedDate: String(row.promised_date),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      events,
    });
  });

  router.get('/dashboard/summary', requireAuth, (req: AuthenticatedRequest, res) => {
    syncSlaBreaches(db);
    const user = req.user!;

    if (user.role === 'ADMIN') {
      const kpis = db.queryOne<{
        total_shipments: number;
        active_shipments: number;
        delivered_count: number;
        ndr_rto_count: number;
        sla_breached_count: number;
        total_revenue: number;
        pending_cod_amount: number;
        pending_cod_count: number;
      }>(`
        SELECT
          COUNT(*) AS total_shipments,
          COALESCE(SUM(CASE WHEN status NOT IN ('DELIVERED', 'CANCELLED', 'RTO_DELIVERED') THEN 1 ELSE 0 END), 0) AS active_shipments,
          COALESCE(SUM(CASE WHEN status = 'DELIVERED' THEN 1 ELSE 0 END), 0) AS delivered_count,
          COALESCE(SUM(CASE WHEN ndr_attempts > 0 OR status IN ('RTO_INITIATED', 'RTO_DELIVERED') THEN 1 ELSE 0 END), 0) AS ndr_rto_count,
          COALESCE(SUM(CASE WHEN sla_breached = 1 THEN 1 ELSE 0 END), 0) AS sla_breached_count,
          COALESCE(SUM(CASE WHEN status != 'CANCELLED' THEN total_charge ELSE 0 END), 0) AS total_revenue,
          COALESCE(SUM(CASE WHEN payment_mode = 'COD' AND status = 'DELIVERED' AND cod_settled = 0 THEN cod_amount ELSE 0 END), 0) AS pending_cod_amount,
          COALESCE(SUM(CASE WHEN payment_mode = 'COD' AND status = 'DELIVERED' AND cod_settled = 0 THEN 1 ELSE 0 END), 0) AS pending_cod_count
        FROM shipments
      `);

      const pincodeStats = db.queryOne<{
        total_pincodes: number;
        serviceable_pincodes: number;
      }>(`
        SELECT
          COUNT(*) AS total_pincodes,
          COALESCE(SUM(CASE WHEN serviceable = 1 THEN 1 ELSE 0 END), 0) AS serviceable_pincodes
        FROM pincode_zones
      `);

      const openClaims = db.queryOne<{ open_claims: number }>(
        "SELECT COUNT(*) AS open_claims FROM claims WHERE status = 'OPEN'"
      );

      const statusBreakdown = db
        .queryAll('SELECT status, COUNT(*) AS count FROM shipments GROUP BY status')
        .map((r) => ({ status: String(r.status), count: Number(r.count) }));

      res.json({
        role: 'ADMIN',
        hubName: user.hubName,
        city: user.city,
        totalShipments: Number(kpis?.total_shipments ?? 0),
        activeShipments: Number(kpis?.active_shipments ?? 0),
        deliveredCount: Number(kpis?.delivered_count ?? 0),
        ndrRtoCount: Number(kpis?.ndr_rto_count ?? 0),
        slaBreachedCount: Number(kpis?.sla_breached_count ?? 0),
        totalRevenue: Number(kpis?.total_revenue ?? 0),
        pendingCodAmount: Number(kpis?.pending_cod_amount ?? 0),
        pendingCodCount: Number(kpis?.pending_cod_count ?? 0),
        openClaimsCount: Number(openClaims?.open_claims ?? 0),
        serviceablePincodes: Number(pincodeStats?.serviceable_pincodes ?? 0),
        totalPincodes: Number(pincodeStats?.total_pincodes ?? 0),
        statusBreakdown,
      });
      return;
    }

    if (user.role === 'MERCHANT') {
      const account = db.queryOne<{ wallet_balance: number }>(
        'SELECT wallet_balance FROM users WHERE id = ?',
        [user.sub]
      );

      const kpis = db.queryOne<{
        total_shipments: number;
        active_shipments: number;
        delivered_count: number;
        sla_breached_count: number;
        total_spent: number;
        pending_cod_amount: number;
      }>(
        `
        SELECT
          COUNT(*) AS total_shipments,
          COALESCE(SUM(CASE WHEN status NOT IN ('DELIVERED', 'CANCELLED', 'RTO_DELIVERED') THEN 1 ELSE 0 END), 0) AS active_shipments,
          COALESCE(SUM(CASE WHEN status = 'DELIVERED' THEN 1 ELSE 0 END), 0) AS delivered_count,
          COALESCE(SUM(CASE WHEN sla_breached = 1 THEN 1 ELSE 0 END), 0) AS sla_breached_count,
          COALESCE(SUM(CASE WHEN status != 'CANCELLED' THEN total_charge ELSE 0 END), 0) AS total_spent,
          COALESCE(SUM(CASE WHEN payment_mode = 'COD' AND status = 'DELIVERED' AND cod_settled = 0 THEN cod_amount ELSE 0 END), 0) AS pending_cod_amount
        FROM shipments
        WHERE merchant_id = ?
      `,
        [user.sub]
      );

      const openClaims = db.queryOne<{ open_claims: number }>(
        "SELECT COUNT(*) AS open_claims FROM claims WHERE merchant_id = ? AND status = 'OPEN'",
        [user.sub]
      );

      const statusBreakdown = db
        .queryAll(
          'SELECT status, COUNT(*) AS count FROM shipments WHERE merchant_id = ? GROUP BY status',
          [user.sub]
        )
        .map((r) => ({ status: String(r.status), count: Number(r.count) }));

      res.json({
        role: 'MERCHANT',
        companyName: user.companyName,
        city: user.city,
        walletBalance: Number(account?.wallet_balance ?? 0),
        totalShipments: Number(kpis?.total_shipments ?? 0),
        activeShipments: Number(kpis?.active_shipments ?? 0),
        deliveredCount: Number(kpis?.delivered_count ?? 0),
        slaBreachedCount: Number(kpis?.sla_breached_count ?? 0),
        totalSpent: Number(kpis?.total_spent ?? 0),
        pendingCodAmount: Number(kpis?.pending_cod_amount ?? 0),
        openClaimsCount: Number(openClaims?.open_claims ?? 0),
        statusBreakdown,
      });
      return;
    }

    // RIDER
    const riderStats = db.queryOne<{
      assigned_active: number;
      delivered_count: number;
      rto_count: number;
    }>(
      `
      SELECT
        COALESCE(SUM(CASE WHEN (rider_id = ? OR rider_id IS NULL) AND status NOT IN ('DELIVERED', 'CANCELLED', 'RTO_DELIVERED') THEN 1 ELSE 0 END), 0) AS assigned_active,
        COALESCE(SUM(CASE WHEN rider_id = ? AND status = 'DELIVERED' THEN 1 ELSE 0 END), 0) AS delivered_count,
        COALESCE(SUM(CASE WHEN (rider_id = ? OR rider_id IS NULL) AND status IN ('RTO_INITIATED', 'RTO_DELIVERED') THEN 1 ELSE 0 END), 0) AS rto_count
      FROM shipments
    `,
      [user.sub, user.sub, user.sub]
    );

    const assignedShipments = db
      .queryAll(
        `SELECT s.awb_number, s.status, s.dest_pincode, dp.city AS dest_city, s.payment_mode, s.cod_amount, s.ndr_attempts, s.promised_date
         FROM shipments s
         INNER JOIN pincode_zones dp ON dp.pincode = s.dest_pincode
         WHERE (s.rider_id = ? OR (s.rider_id IS NULL AND s.status NOT IN ('DELIVERED', 'CANCELLED', 'RTO_DELIVERED')))
         ORDER BY s.updated_at DESC`,
        [user.sub]
      )
      .map((r) => ({
        awbNumber: String(r.awb_number),
        status: String(r.status),
        destPincode: String(r.dest_pincode),
        destCity: String(r.dest_city),
        paymentMode: String(r.payment_mode),
        codAmount: Number(r.cod_amount),
        ndrAttempts: Number(r.ndr_attempts),
        promisedDate: String(r.promised_date),
      }));

    res.json({
      role: 'RIDER',
      hubName: user.hubName,
      city: user.city,
      assignedActive: Number(riderStats?.assigned_active ?? 0),
      deliveredCount: Number(riderStats?.delivered_count ?? 0),
      rtoCount: Number(riderStats?.rto_count ?? 0),
      assignedShipments,
    });
  });

  return router;
}
