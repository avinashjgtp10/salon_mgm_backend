import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { deviceRepository } from "./device.repository";
import { attendanceService } from "../attendance/attendance.service";
import { getIO, deviceRoom } from "../../config/socket";
import { hashClaimCode, isIpAllowed, newClaimCode, normalizeIp, parseAllowedIps } from "./device.security";
import { getSalonTimezone } from "../../config/salonTimezone";
import { zonedInstant } from "../attendance/staffAttendance.rules";
import { Device, StaffBiometricMapping, CreateDeviceBody, UpdateDeviceBody, CreateMappingBody } from "./device.types";

// In-memory store for machines that have connected but aren't registered yet.
// Cleared on server restart (machines reconnect quickly, so that's fine).
type PendingEntry = { sn: string; ip: string; firstSeen: Date; lastSeen: Date };
const pendingDevices = new Map<string, PendingEntry>();

// ── Live device updates (socket, no polling) ─────────────────────────────────
// The Attendance page's Connected Devices card is event-driven: it loads once
// and then listens for "devices:changed" instead of re-requesting on a timer.
//   { refresh: true }                 -> list / pending set changed (add, edit,
//                                        remove, connect, new device discovered):
//                                        the client refetches once.
//   { device_id, last_seen, last_ip } -> a registered device's heartbeat: the
//                                        client patches that card in place, no request.
// A device can't announce going offline, so "offline" is derived client-side
// from how long ago last_seen was. That makes heartbeats the one genuinely live
// signal — they are forwarded at most once per HEARTBEAT_EMIT_MS per device (a
// machine may ping far more often), comfortably inside the 2-minute online
// window the UI uses.
const HEARTBEAT_EMIT_MS = 45_000;
const lastHeartbeatEmit = new Map<string, number>();

// Only the owning salon's verified owners/admins are in this room. Never broadcast.
function emitDevicesChanged(salonId: string, payload: Record<string, unknown>): void {
    try {
        getIO().to(deviceRoom(salonId)).emit("devices:changed", payload);
    } catch { /* socket not initialised (tests) */ }
}

const CLAIM_HOURS = 24;
const MAX_CLAIM_ATTEMPTS = 5;
// Anyone can call /iclock with a made-up serial number, so the pending list is bounded
const MAX_PENDING = 500;
const PENDING_TTL_MS = 60 * 60_000;

function prunePending(): void {
    const cutoff = Date.now() - PENDING_TTL_MS;
    for (const [sn, entry] of pendingDevices) if (entry.lastSeen.getTime() < cutoff) pendingDevices.delete(sn);
    while (pendingDevices.size >= MAX_PENDING) pendingDevices.delete(pendingDevices.keys().next().value as string);
}

const unauthorisedDevice = () => new AppError(403, "Device not authorised", "DEVICE_NOT_AUTHORISED");

// Registers a serial number for the salon holding its claim code
async function claimDevice(salonId: string, data: CreateDeviceBody): Promise<Device> {
    const serialNo = data.serial_no.trim().toUpperCase();
    const code = String(data.claim_code ?? "").trim();
    if (!code) throw new AppError(400, "Enter the claim code from your installer", "CLAIM_CODE_REQUIRED");
    const allowed = data.allowed_ips === undefined ? undefined : parseAllowedIps(data.allowed_ips);
    if (await deviceRepository.findBySerialNo(serialNo))
        throw new AppError(409, "A device with this serial number is already registered", "DUPLICATE");
    if (!(await deviceRepository.consumeClaim(serialNo, salonId, hashClaimCode(code), MAX_CLAIM_ATTEMPTS))) {
        await deviceRepository.recordClaimFailure(serialNo, salonId);
        // One message for wrong, expired, locked and another salon's code
        throw new AppError(400, "That claim code isn't valid for this device. Ask your installer for a new one.", "INVALID_CLAIM_CODE");
    }
    const seenFrom = pendingDevices.get(serialNo)?.ip;
    const device = await deviceRepository.create(salonId, {
        serial_no: serialNo,
        name: data.name.trim(),
        location: data.location?.trim() || undefined,
        allowed_ips: allowed ?? (seenFrom ? [seenFrom] : []),
    });
    pendingDevices.delete(serialNo);
    emitDevicesChanged(salonId, { refresh: true });
    return device;
}

async function requireOwnDevice(id: string, salonId: string): Promise<Device> {
    const device = await deviceRepository.findById(id);
    if (!device || device.salon_id !== salonId) throw new AppError(404, "Device not found", "NOT_FOUND");
    return device;
}

export const deviceService = {

    // ── Device CRUD ──────────────────────────────────────────────────────────

    async listDevices(salonId: string): Promise<Device[]> {
        return deviceRepository.findAll(salonId);
    },

    async addDevice(salonId: string, data: CreateDeviceBody): Promise<Device> {
        if (!data.serial_no?.trim()) throw new AppError(400, "serial_no is required", "VALIDATION_ERROR");
        if (!data.name?.trim())      throw new AppError(400, "name is required",      "VALIDATION_ERROR");
        return claimDevice(salonId, data);
    },

    async updateDevice(id: string, salonId: string, data: UpdateDeviceBody): Promise<Device> {
        await requireOwnDevice(id, salonId);
        const patch = data.allowed_ips === undefined ? data : { ...data, allowed_ips: parseAllowedIps(data.allowed_ips) };
        const updated = await deviceRepository.update(id, patch);
        emitDevicesChanged(salonId, { refresh: true });
        return updated;
    },

    async removeDevice(id: string, salonId: string): Promise<void> {
        await requireOwnDevice(id, salonId);
        await deviceRepository.delete(id);
        emitDevicesChanged(salonId, { refresh: true });
    },

    // ── Installer claim codes (super admin) ───────────────────────────────────

    /** The code is returned once and only its hash is stored. */
    async issueClaimCode(serialNo: string, salonId: string, createdBy: string): Promise<{ serial_no: string; claim_code: string; expires_at: Date }> {
        const sn = serialNo.trim().toUpperCase();
        if (!sn || !/^[0-9a-f-]{36}$/i.test(salonId)) throw new AppError(400, "serial_no and salon_id are required", "VALIDATION_ERROR");
        if (!(await deviceRepository.salonExists(salonId))) throw new AppError(404, "Salon not found", "NOT_FOUND");
        if (await deviceRepository.findBySerialNo(sn)) throw new AppError(409, "A device with this serial number is already registered", "DUPLICATE");
        const code = newClaimCode();
        const expiresAt = await deviceRepository.saveClaim(sn, salonId, hashClaimCode(code), CLAIM_HOURS, createdBy);
        emitDevicesChanged(salonId, { refresh: true });
        return { serial_no: sn, claim_code: code, expires_at: expiresAt };
    },

    // ── Staff PIN mappings ────────────────────────────────────────────────────

    async getMappings(deviceId: string, salonId: string): Promise<StaffBiometricMapping[]> {
        await requireOwnDevice(deviceId, salonId);
        return deviceRepository.getMappings(deviceId);
    },

    async addMapping(deviceId: string, salonId: string, data: CreateMappingBody): Promise<StaffBiometricMapping> {
        await requireOwnDevice(deviceId, salonId);
        if (!data.staff_id || !data.pin?.trim())
            throw new AppError(400, "staff_id and pin are required", "VALIDATION_ERROR");
        if (!(await deviceRepository.isSalonStaff(data.staff_id, salonId)))
            throw new AppError(404, "Staff not found", "NOT_FOUND");
        return deviceRepository.createMapping(salonId, deviceId, data);
    },

    async removeMapping(mappingId: string, deviceId: string, salonId: string): Promise<void> {
        if (!(await deviceRepository.deleteMapping(mappingId, deviceId, salonId)))
            throw new AppError(404, "Mapping not found", "NOT_FOUND");
    },

    // ── ADMS: process attendance push from machine ────────────────────────────

    async processAttLog(serialNo: string, rawBody: string, ip: string): Promise<number> {
        const device = await deviceRepository.findBySerialNo(serialNo);
        // Refused with an error status, not "OK: 0", so a genuine machine keeps its logs and sends them again
        if (!device || !device.is_active || !isIpAllowed(ip, device.allowed_ips)) {
            logger.warn("ADMS: punch refused", { serialNo, ip, reason: !device ? "unregistered" : !device.is_active ? "inactive" : "address not allowed" });
            throw unauthorisedDevice();
        }

        // Update heartbeat
        await deviceRepository.updateLastSeen(serialNo, ip);

        const lines = rawBody.trim().split(/\r?\n/).filter(l => l.trim());
        let processed = 0;

        for (const line of lines) {
            try {
                const fields = parseLine(line);
                if (!fields) continue;

                const { pin, timeStr, status } = fields;

                const mapping = await deviceRepository.findMappingByPin(device.id, pin);
                if (!mapping) {
                    logger.warn("ADMS: no staff mapping for PIN", { deviceId: device.id, pin });
                    continue;
                }

                // The machine sends the salon's local wall-clock time — convert it with the salon timezone
                const [punchDate, punchTime = "00:00:00"] = timeStr.trim().split(/[ T]/);
                const timestamp = zonedInstant(punchDate, punchTime, await getSalonTimezone(device.salon_id)).toISOString();

                // status 0/4 = check-in, 1/2/5 = check-out
                const checkType: "in" | "out" = (status === 0 || status === 4) ? "in" : "out";

                await attendanceService.push(device.salon_id, {
                    staff_id: mapping.staff_id,
                    check_type: checkType,
                    timestamp,
                    source: "biometric",
                });

                processed++;
                logger.info("ADMS: processed attendance", { serialNo, pin, checkType, timestamp });
            } catch (err) {
                logger.warn("ADMS: failed to process line", { line, err });
            }
        }

        return processed;
    },

    async handleHeartbeat(serialNo: string, rawIp: string): Promise<void> {
        const ip = normalizeIp(rawIp);
        const device = await deviceRepository.findBySerialNo(serialNo);
        if (device) {
            pendingDevices.delete(serialNo);
            if (!isIpAllowed(ip, device.allowed_ips)) {
                // Shown to the owner, who can allow it if their network address changed
                if (device.last_rejected_ip !== ip) {
                    await deviceRepository.recordRejectedIp(serialNo, ip);
                    emitDevicesChanged(device.salon_id, { refresh: true });
                }
                return;
            }
            await deviceRepository.updateLastSeen(serialNo, ip);
            const now = Date.now();
            if (now - (lastHeartbeatEmit.get(serialNo) ?? 0) >= HEARTBEAT_EMIT_MS) {
                lastHeartbeatEmit.set(serialNo, now);
                emitDevicesChanged(device.salon_id, {
                    device_id: device.id,
                    last_seen: new Date(now).toISOString(),
                    last_ip: ip,
                });
            }
        } else {
            // Unregistered: visible only to the salon an installer issued its claim code for
            const existing = pendingDevices.get(serialNo);
            if (!existing) prunePending();
            pendingDevices.set(serialNo, {
                sn: serialNo,
                ip,
                firstSeen: existing?.firstSeen ?? new Date(),
                lastSeen: new Date(),
            });
            if (!existing) {
                logger.info("ADMS: discovered unregistered device", { serialNo, ip });
                const salonId = await deviceRepository.findClaimSalon(serialNo);
                if (salonId) emitDevicesChanged(salonId, { refresh: true });
            }
        }
    },

    // ── Device discovery ──────────────────────────────────────────────────────

    async getPending(salonId: string): Promise<PendingEntry[]> {
        const mine = new Set(await deviceRepository.listClaimedSerials(salonId));
        return Array.from(pendingDevices.values())
            .filter((p) => mine.has(p.sn))
            .sort((a, b) => b.lastSeen.getTime() - a.lastSeen.getTime());
    },

    async connectPending(salonId: string, sn: string, data: Omit<CreateDeviceBody, "serial_no">): Promise<Device> {
        return claimDevice(salonId, { ...data, serial_no: sn });
    },
};

// ── ATTLOG line parser ─────────────────────────────────────────────────────────
// Handles both tab-separated key=value format and positional format

function parseLine(line: string): { pin: string; timeStr: string; status: number } | null {
    const parts = line.split("\t");
    if (parts.length < 3) return null;

    let pin: string, timeStr: string, status: number;

    if (parts[0].includes("=")) {
        // Key=Value format: PIN=1\tTime=2026-06-19 09:15:00\tStatus=0\t...
        const map: Record<string, string> = {};
        for (const p of parts) {
            const eq = p.indexOf("=");
            if (eq > -1) map[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).trim();
        }
        pin     = map["PIN"]    || "";
        timeStr = map["TIME"]   || "";
        status  = parseInt(map["STATUS"] || "0", 10);
    } else {
        // Positional format: 1\t2026-06-19 09:15:00\t0\t1
        pin     = parts[0].trim();
        timeStr = parts[1].trim();
        status  = parseInt(parts[2].trim() || "0", 10);
    }

    if (!pin || !timeStr) return null;
    return { pin, timeStr, status };
}
