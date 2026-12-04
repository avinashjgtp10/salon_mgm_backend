// LOCAL TESTING ONLY. Sends your local backend a WhatsApp message "from a client", signed the way Meta signs it, so the
// webhook and the AI receptionist can be tried on your own PC (Meta can't reach localhost).
//
//   node scripts/simulate-whatsapp.js <salonId> <fromPhone> "your message"
//
// fromPhone is the full international number without "+", e.g. 919876543210.
// WARNING: the incoming message is fake, but the replies are REAL - the backend sends them through the salon's WhatsApp
// account to that number. Use only your own phone and a test salon.
const crypto = require("crypto");
const path = require("path");
const dotenv = require("dotenv");
const { Client } = require("pg");

dotenv.config({ path: path.join(__dirname, "..", ".env.local") });

async function main() {
    const [salonId, from, ...words] = process.argv.slice(2);
    const text = words.join(" ").trim();
    if (!salonId || !/^\d{10,15}$/.test(from || "") || !text) {
        throw new Error('Usage: node scripts/simulate-whatsapp.js <salonId> <fromPhone like 919876543210> "your message"');
    }
    if (/prod/i.test(process.env.DB_NAME || "")) throw new Error("Refusing to run against a production database.");

    const db = new Client({
        host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), database: process.env.DB_NAME,
        user: process.env.DB_USER, password: process.env.DB_PASSWORD, ssl: { rejectUnauthorized: false },
    });
    await db.connect();
    let config;
    try {
        const { rows } = await db.query(`SELECT phone_number_id, waba_id, app_secret FROM whatsapp_configs WHERE salon_id = $1`, [salonId]);
        config = rows[0];
    } finally {
        await db.end();
    }
    if (!config?.phone_number_id) throw new Error("This salon has no WhatsApp setup saved.");
    if (!config.app_secret) throw new Error("No App Secret is saved for this salon's WhatsApp, so the receptionist would ignore the message.");

    const body = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{
            id: String(config.waba_id || "local-test"),
            changes: [{
                field: "messages",
                value: {
                    metadata: { phone_number_id: String(config.phone_number_id).trim() },
                    contacts: [{ profile: { name: "Local Test" }, wa_id: from }],
                    messages: [{
                        id: `wamid.local-${crypto.randomUUID()}`, from, type: "text",
                        timestamp: String(Math.floor(Date.now() / 1000)), text: { body: text },
                    }],
                },
            }],
        }],
    });
    const signature = `sha256=${crypto.createHmac("sha256", String(config.app_secret).trim()).update(Buffer.from(body)).digest("hex")}`;

    // Always this PC: the script can't be pointed at a real server.
    const url = `http://localhost:${process.env.PORT || 3000}/api/v1/webhooks/whatsapp`;
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": signature }, body });
    console.log(`${res.status} ${res.ok ? "delivered to your local backend" : "rejected"}: "${text}"`);
    console.log("Watch the backend terminal and the Inbox for the reply.");
}

main().catch((err) => {
    console.error(err.cause?.code === "ECONNREFUSED" ? "Your local backend isn't running. Start it with: npm run dev" : err.message);
    process.exit(1);
});
