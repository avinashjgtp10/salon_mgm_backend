import pool from "../../config/database";
import type { PoolClient } from "pg";
import logger from "../../config/logger";
import { staffRequestsService } from "./staffRequests.service";

// Hourly: remind the owner about requests that have waited 48 hours (QA P2-19). One reminder per request.
const LOCK_ID = 73190414;
const EVERY_MS = 60 * 60 * 1000;
let timer: NodeJS.Timeout | null = null;
let running = false;

export async function runRequestReminders(): Promise<number> {
  if (running) return 0;
  running = true;
  let client: PoolClient | undefined;
  let locked = false;
  try {
    client = await pool.connect();
    locked = (await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1) AS locked", [LOCK_ID])).rows[0]?.locked === true;
    if (!locked) return 0;
    return await staffRequestsService.sendReminders();
  } finally {
    if (locked && client) await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => undefined);
    client?.release();
    running = false;
  }
}

export function startRequestReminderScheduler() {
  if (timer) return;
  const run = () => void runRequestReminders().catch(error => logger.error("Request reminders failed", { error }));
  setTimeout(run, 60_000);
  timer = setInterval(run, EVERY_MS);
}
export function stopRequestReminderScheduler() { if (timer) clearInterval(timer); timer = null; }
