import pool from '../../config/database';
import { Payment, CreatePaymentBody, PaymentCollector } from './payments.types';
import logger from '../../config/logger';

// Bootstrap: patch the pre-existing `payments` table with the membership-wallet
// column (this table itself is created by a formal migration, not by this
// module — following the same per-module-owns-its-schema convention as
// client-memberships/cash-management/package-templates for anything added later).
export async function ensureTable(): Promise<void> {
  await pool.query(
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS membership_wallet_used NUMERIC(10,2) NOT NULL DEFAULT 0`,
  );
  await pool.query(
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS reward_points_value NUMERIC(10,2) NOT NULL DEFAULT 0`,
  );
  await pool.query(
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS tax_breakdown JSONB`,
  );
  await pool.query(
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS referral_discount_applied NUMERIC(10,2) NOT NULL DEFAULT 0`,
  );
  // Redemption amounts actually applied to this specific payment — distinct
  // from reward_points_value (the old, now-dead earn-time ₹ conversion) and
  // from referral_discount_applied (the referee's instant-discount, a
  // different mechanic). These back the "Reward Points Used"/"Referral
  // Credit Used" lines on a receipt.
  await pool.query(
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS reward_points_used NUMERIC(10,2) NOT NULL DEFAULT 0`,
  );
  await pool.query(
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS referral_credit_used NUMERIC(10,2) NOT NULL DEFAULT 0`,
  );
  // Discount given by a percentage/loyalty membership. Unlike membership_wallet_used
  // (a post-tax redemption of already-recognized revenue), this is a pre-tax price
  // reduction — it lowers the taxable base, so it must never also be folded into
  // discount_amount for revenue purposes the way the wallet is.
  await pool.query(
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS membership_discount_used NUMERIC(10,2) NOT NULL DEFAULT 0`,
  );
  // ₹ of this bill covered by sessions from an already-purchased package.
  // Like membership_discount_used (and unlike membership_wallet_used), this is
  // a PRE-TAX reduction: the customer already paid for those sessions when
  // they bought the package, so the covered value must be excluded from the
  // taxable base — never taxed and then subtracted.
  //
  // Cumulative per appointment, matching membership_discount_used: every
  // payment row for one appointment carries the same running total, so it is
  // read with MAX and never SUMmed.
  await pool.query(
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS package_used NUMERIC(10,2) NOT NULL DEFAULT 0`,
  );
}

// Set once the column is seen, so payments keep saving before Migration/add_payment_collected_by.sql is run.
let collectedByColumnExists = false;
async function hasCollectedByColumn(): Promise<boolean> {
  if (!collectedByColumnExists) {
    // Read on the pool, not the payment's transaction: it only looks at the schema.
    const { rows } = await pool.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'payments' AND column_name = 'collected_by_staff_id'`,
    );
    collectedByColumnExists = rows.length > 0;
    if (!collectedByColumnExists) {
      logger.warn('payments.collected_by_staff_id is missing, collector not saved (run Migration/add_payment_collected_by.sql)');
    }
  }
  return collectedByColumnExists;
}

export const paymentsRepository = {

  // Cumulative (not additive) per appointment — every payment row for one
  // appointment carries the same running total, so MAX is the figure already
  // granted, matching how membership_wallet_used is recorded.
  async getMembershipDiscountForAppointment(appointmentId: string): Promise<number> {
    const { rows } = await pool.query(
      `SELECT COALESCE(MAX(membership_discount_used),0) AS total FROM payments WHERE appointment_id = $1`,
      [appointmentId],
    );
    return parseFloat(rows[0]?.total ?? '0');
  },

  // Cumulative (not additive) per appointment — same contract as
  // getMembershipDiscountForAppointment above, so a completing payment can
  // recover what a previous partial payment already recorded instead of
  // re-deriving (or double-counting) the coverage.
  async getPackageUsedForAppointment(appointmentId: string): Promise<number> {
    const { rows } = await pool.query(
      `SELECT COALESCE(MAX(package_used),0) AS total FROM payments WHERE appointment_id = $1`,
      [appointmentId],
    );
    return parseFloat(rows[0]?.total ?? '0');
  },

  /** The payment row that records a Payment Machine transaction, if it was saved. */
  async findByPosPaymentRequestId(posPaymentRequestId: string, client?: import("pg").PoolClient): Promise<Payment | null> {
    const { rows } = await (client ?? pool).query(
      `SELECT * FROM payments WHERE pos_payment_request_id = $1 LIMIT 1`,
      [posPaymentRequestId]
    );
    return rows[0] ?? null;
  },

  async create(data: CreatePaymentBody, client?: import("pg").PoolClient): Promise<Payment> {
    const db = client ?? pool;
    // Only Payment Machine payments carry pos_payment_request_id (unique —
    // the exactly-once guarantee). Left out of every other insert so a
    // database without the column still takes Cash/Card/UPI payments.
    const posLink = data.pos_payment_request_id
      ? { column: ', pos_payment_request_id', value: ', $24::uuid', params: [data.pos_payment_request_id] }
      : { column: '', value: '', params: [] as string[] };
    // Same rule for the collector: only added when one was chosen and the column exists.
    const collector = data.collected_by_staff_id && (await hasCollectedByColumn())
      ? { column: ', collected_by_staff_id', value: `, $${24 + posLink.params.length}::uuid`, params: [data.collected_by_staff_id] }
      : { column: '', value: '', params: [] as string[] };
    const { rows } = await db.query(
      `INSERT INTO payments (
        payment_id, amount,
        appointment_id, salon_id, client_id,
        gross_amount, discount_amount, ewallet_used, net_amount,
        paid_amount, due_amount,
        coupon_code, payment_method, split_details,
        status, paid_at, notes, membership_wallet_used, reward_points_value, tax_breakdown,
        referral_discount_applied, reward_points_used, referral_credit_used,
        membership_discount_used, package_used${posLink.column}${collector.column}
      ) VALUES (
        gen_random_uuid()::text, $13,
        $1,$2,$3,$4,$5,$6,$7,
        $14,$15,
        $8,$9,$10::jsonb,$11,NOW(),$12,$16,$17,$18::jsonb,
        $19,$20,$21,$22,$23${posLink.value}${collector.value}
      )
      RETURNING *`,
      [
        data.appointment_id ?? null,
        data.salon_id,
        data.client_id ?? null,
        data.gross_amount,
        data.discount_amount ?? 0,
        data.ewallet_used ?? 0,
        data.net_amount,
        data.coupon_code ?? null,
        data.payment_method,
        data.split_details ? JSON.stringify(data.split_details) : null,
        data.status ?? 'completed',
        data.notes ?? null,
        data.net_amount,          // $13 = amount
        data.paid_amount ?? data.net_amount,  // $14 = paid_amount (defaults to net_amount)
        data.due_amount ?? 0,     // $15 = due_amount
        data.membership_wallet_used ?? 0, // $16
        data.reward_points_value ?? 0, // $17 — ₹ value of reward points redeemed on this payment
        data.tax_breakdown ? JSON.stringify(data.tax_breakdown) : null, // $18
        data.referral_discount_applied ?? 0, // $19
        data.reward_points_used ?? 0,        // $20
        data.referral_credit_used ?? 0,      // $21
        data.membership_discount_used ?? 0,  // $22
        data.package_used ?? 0,              // $23
        ...posLink.params,                   // $24 — Payment Machine only
        ...collector.params,                 // the next number — only when a collector was chosen
      ]
    );
    return rows[0];
  },

  async countCompletedForClient(clientId: string): Promise<number> {
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS total FROM payments WHERE client_id = $1 AND status = 'completed'`,
      [clientId]
    );
    return Number(rows[0]?.total) || 0;
  },

  async getTotalPaidForAppointment(appointmentId: string): Promise<number> {
    const { rows } = await pool.query(
      `SELECT COALESCE(SUM(paid_amount), 0)::numeric AS total
       FROM payments
       WHERE appointment_id = $1
       AND status IN ('partial', 'completed')`,
      [appointmentId]
    );
    return parseFloat(rows[0]?.total ?? '0');
  },

  // Sums benefit amounts already consumed across every prior payment on this
  // appointment (partial or completed) — used by the pricing preview endpoint
  // so re-opening a partially-paid booking doesn't imply those amounts are
  // still "fresh" balance available to apply again. Note: eWallet/reward-
  // points/referral-credit balances are already correctly net of this
  // consumption (deducted via ledger entry at payment time), so this is
  // purely informational for the preview response, not re-applied to the
  // actual clamping math.
  async getConsumedBenefitsForAppointment(appointmentId: string): Promise<{
    ewalletUsed: number;
    membershipWalletUsed: number;
    rewardPointsUsed: number;
    referralCreditUsed: number;
  }> {
    const { rows } = await pool.query(
      `SELECT
         COALESCE(SUM(ewallet_used), 0)::numeric AS ewallet_used,
         COALESCE(SUM(membership_wallet_used), 0)::numeric AS membership_wallet_used,
         COALESCE(SUM(reward_points_used), 0)::numeric AS reward_points_used,
         COALESCE(SUM(referral_credit_used), 0)::numeric AS referral_credit_used
       FROM payments
       WHERE appointment_id = $1
       AND status IN ('partial', 'completed')`,
      [appointmentId]
    );
    const row = rows[0] ?? {};
    return {
      ewalletUsed: parseFloat(row.ewallet_used ?? '0'),
      membershipWalletUsed: parseFloat(row.membership_wallet_used ?? '0'),
      rewardPointsUsed: parseFloat(row.reward_points_used ?? '0'),
      referralCreditUsed: parseFloat(row.referral_credit_used ?? '0'),
    };
  },

  /** Who collected each payment on a bill, oldest first. Payments with no collector are left out. */
  async findCollectorsByAppointment(appointmentId: string, salonId: string): Promise<PaymentCollector[]> {
    // to_jsonb: returns nothing, rather than failing, before the column exists
    const { rows } = await pool.query(
      `SELECT p.id AS payment_id, s.id AS staff_id,
              NULLIF(TRIM(CONCAT_WS(' ', s.first_name, s.last_name)), '') AS staff_name,
              COALESCE(p.paid_amount, 0)::float AS paid_amount, p.payment_method, p.created_at
         FROM payments p
         JOIN staff s ON s.id::text = to_jsonb(p) ->> 'collected_by_staff_id' AND s.salon_id = p.salon_id
        WHERE p.appointment_id = $1 AND p.salon_id = $2 AND p.status <> 'refunded'
        ORDER BY p.created_at, p.id`,
      [appointmentId, salonId]
    );
    return rows;
  },

  /** True when the id is a staff member of this salon. */
  async isSalonStaff(staffId: string, salonId: string): Promise<boolean> {
    const { rows } = await pool.query(`SELECT 1 FROM staff WHERE id::text = $1 AND salon_id = $2`, [staffId, salonId]);
    return rows.length > 0;
  },

  /** True when the appointment is one of this salon's. */
  async isSalonAppointment(appointmentId: string, salonId: string): Promise<boolean> {
    const { rows } = await pool.query(`SELECT 1 FROM appointments WHERE id = $1 AND salon_id = $2`, [appointmentId, salonId]);
    return rows.length > 0;
  },

  async findByAppointmentIdForSalon(appointmentId: string, salonId: string): Promise<Payment | null> {
    const { rows } = await pool.query(
      `SELECT * FROM payments WHERE appointment_id = $1 AND salon_id = $2 ORDER BY created_at DESC LIMIT 1`,
      [appointmentId, salonId]
    );
    return rows[0] || null;
  },

  /** Not salon-scoped: only for callers that have already checked the appointment's salon. */
  async findByAppointmentId(appointmentId: string): Promise<Payment | null> {
    const { rows } = await pool.query(
      `SELECT * FROM payments WHERE appointment_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [appointmentId]
    );
    return rows[0] || null;
  },

  // Corrects the recorded paid amount(s) on an already-paid/partial
  // appointment down to a lower recalculated bill (editing a paid
  // appointment's items down, e.g. removing a ₹3,000 product and adding a
  // ₹150 service) — no separate refund/credit record is created, per
  // product decision; the original row(s) are corrected in place so total
  // revenue/reports show the new figure with no separate trace of the
  // difference. Newest-first: the latest payment absorbs as much of the new
  // (lower) total as it can, older rows only get whatever's left — covers
  // the common single-payment case (one row, corrected straight to the new
  // total) and the rarer split/deposit+top-up case without leaving the sum
  // wrong either way.
  async reduceForAppointment(appointmentId: string, newTotal: number, client?: import("pg").PoolClient): Promise<void> {
    const db = client ?? pool;
    const { rows } = await db.query(
      `SELECT id, paid_amount FROM payments
       WHERE appointment_id = $1 AND status IN ('partial', 'completed')
       ORDER BY created_at DESC`,
      [appointmentId]
    );
    let remaining = Math.max(0, newTotal);
    for (const row of rows) {
      const original = parseFloat(row.paid_amount ?? '0');
      const allocated = Math.min(original, remaining);
      remaining -= allocated;
      await db.query(
        `UPDATE payments
         SET paid_amount = $1, net_amount = $1, gross_amount = $1, amount = $1, due_amount = 0, updated_at = NOW()
         WHERE id = $2`,
        [allocated, row.id]
      );
    }
  },

  async findBySalonId(salonId: string, limit = 50): Promise<Payment[]> {
    const { rows } = await pool.query(
      `SELECT * FROM payments WHERE salon_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [salonId, limit]
    );
    return rows;
  },
};
