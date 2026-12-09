import pool from "../../config/database";
import { Device, StaffBiometricMapping, CreateDeviceBody, UpdateDeviceBody, CreateMappingBody } from "./device.types";

// The only columns PATCH may write: keys come from the request body
const UPDATABLE_COLUMNS: (keyof UpdateDeviceBody)[] = ["name", "location", "is_active", "allowed_ips"];

export const deviceRepository = {

    // ── Devices ───────────────────────────────────────────────────────────────

    async findAll(salonId: string): Promise<Device[]> {
        const { rows } = await pool.query(
            `SELECT * FROM devices WHERE salon_id = $1 ORDER BY created_at ASC`,
            [salonId]
        );
        return rows;
    },

    async findById(id: string): Promise<Device | null> {
        const { rows } = await pool.query(
            `SELECT * FROM devices WHERE id = $1`,
            [id]
        );
        return rows[0] || null;
    },

    async findBySerialNo(serialNo: string): Promise<Device | null> {
        const { rows } = await pool.query(
            `SELECT * FROM devices WHERE serial_no = $1`,
            [serialNo]
        );
        return rows[0] || null;
    },

    async create(salonId: string, data: CreateDeviceBody): Promise<Device> {
        const { rows } = await pool.query(
            `INSERT INTO devices (salon_id, serial_no, name, location, allowed_ips)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING *`,
            [salonId, data.serial_no.trim().toUpperCase(), data.name, data.location ?? null, data.allowed_ips ?? []]
        );
        return rows[0];
    },

    async update(id: string, data: UpdateDeviceBody): Promise<Device> {
        const keys = UPDATABLE_COLUMNS.filter((k) => data[k] !== undefined);
        const setParts = keys.map((k, i) => `${String(k)} = $${i + 2}`);
        setParts.push(`updated_at = NOW()`);
        const values: any[] = [id, ...keys.map(k => (data as any)[k])];
        const { rows } = await pool.query(
            `UPDATE devices SET ${setParts.join(", ")} WHERE id = $1 RETURNING *`,
            values
        );
        return rows[0];
    },

    async delete(id: string): Promise<void> {
        await pool.query(`DELETE FROM devices WHERE id = $1`, [id]);
    },

    async updateLastSeen(serialNo: string, ip: string): Promise<void> {
        await pool.query(
            `UPDATE devices SET last_seen = NOW(), last_ip = $2, last_rejected_ip = NULL, updated_at = NOW() WHERE serial_no = $1`,
            [serialNo, ip]
        );
    },

    async recordRejectedIp(serialNo: string, ip: string): Promise<void> {
        await pool.query(`UPDATE devices SET last_rejected_ip = $2 WHERE serial_no = $1`, [serialNo, ip]);
    },

    // ── Installer claim codes ────────────────────────────────────────────────

    /** Replaces any earlier claim for this serial number. */
    async saveClaim(serialNo: string, salonId: string, codeHash: string, hours: number, createdBy: string): Promise<Date> {
        const { rows } = await pool.query(
            `INSERT INTO device_claim_codes (serial_no, salon_id, code_hash, expires_at, created_by)
             VALUES ($1, $2, $3, NOW() + make_interval(hours => $4), $5)
             ON CONFLICT (serial_no) DO UPDATE
               SET salon_id = EXCLUDED.salon_id, code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at,
                   failed_attempts = 0, created_by = EXCLUDED.created_by, created_at = NOW()
             RETURNING expires_at`,
            [serialNo, salonId, codeHash, hours, createdBy]
        );
        return rows[0].expires_at;
    },

    /** The salon a serial number is waiting to be claimed by, if any. */
    async findClaimSalon(serialNo: string): Promise<string | null> {
        const { rows } = await pool.query(`SELECT salon_id FROM device_claim_codes WHERE serial_no = $1 AND expires_at > NOW()`, [serialNo]);
        return rows[0]?.salon_id ?? null;
    },

    async listClaimedSerials(salonId: string): Promise<string[]> {
        const { rows } = await pool.query(`SELECT serial_no FROM device_claim_codes WHERE salon_id = $1 AND expires_at > NOW()`, [salonId]);
        return rows.map((r: any) => r.serial_no);
    },

    /** Uses up the claim when the code is right. One statement, so a code works only once. */
    async consumeClaim(serialNo: string, salonId: string, codeHash: string, maxAttempts: number): Promise<boolean> {
        const { rowCount } = await pool.query(
            `DELETE FROM device_claim_codes
              WHERE serial_no = $1 AND salon_id = $2 AND code_hash = $3 AND expires_at > NOW() AND failed_attempts < $4`,
            [serialNo, salonId, codeHash, maxAttempts]
        );
        return (rowCount ?? 0) > 0;
    },

    async recordClaimFailure(serialNo: string, salonId: string): Promise<void> {
        await pool.query(`UPDATE device_claim_codes SET failed_attempts = failed_attempts + 1 WHERE serial_no = $1 AND salon_id = $2`, [serialNo, salonId]);
    },

    async salonExists(salonId: string): Promise<boolean> {
        const { rows } = await pool.query(`SELECT 1 FROM salons WHERE id = $1`, [salonId]);
        return rows.length > 0;
    },

    async isSalonStaff(staffId: string, salonId: string): Promise<boolean> {
        const { rows } = await pool.query(`SELECT 1 FROM staff WHERE id = $1 AND salon_id = $2`, [staffId, salonId]);
        return rows.length > 0;
    },

    // ── Staff biometric mappings ───────────────────────────────────────────────

    async getMappings(deviceId: string): Promise<StaffBiometricMapping[]> {
        const { rows } = await pool.query(
            `SELECT m.*,
                    TRIM(CONCAT(s.first_name, ' ', COALESCE(s.last_name, ''))) AS staff_name,
                    COALESCE(s.designation, '') AS staff_role
             FROM staff_biometric_mappings m
             JOIN staff s ON s.id = m.staff_id
             WHERE m.device_id = $1
             ORDER BY m.pin::integer ASC NULLS LAST`,
            [deviceId]
        );
        return rows;
    },

    async findMappingByPin(deviceId: string, pin: string): Promise<StaffBiometricMapping | null> {
        const { rows } = await pool.query(
            `SELECT * FROM staff_biometric_mappings WHERE device_id = $1 AND pin = $2`,
            [deviceId, pin]
        );
        return rows[0] || null;
    },

    async createMapping(salonId: string, deviceId: string, data: CreateMappingBody): Promise<StaffBiometricMapping> {
        const { rows } = await pool.query(
            `INSERT INTO staff_biometric_mappings (salon_id, device_id, staff_id, pin)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (device_id, staff_id) DO UPDATE SET pin = EXCLUDED.pin
             RETURNING *`,
            [salonId, deviceId, data.staff_id, data.pin]
        );
        return rows[0];
    },

    async deleteMapping(id: string, deviceId: string, salonId: string): Promise<boolean> {
        const { rowCount } = await pool.query(
            `DELETE FROM staff_biometric_mappings WHERE id = $1 AND device_id = $2 AND salon_id = $3`,
            [id, deviceId, salonId]
        );
        return (rowCount ?? 0) > 0;
    },
};
