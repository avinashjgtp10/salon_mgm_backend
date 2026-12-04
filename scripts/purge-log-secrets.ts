// Finds credentials in old log files and removes them.
//   npx ts-node --transpile-only scripts/purge-log-secrets.ts logs/*.log           report only
//   npx ts-node --transpile-only scripts/purge-log-secrets.ts --apply logs/*.log   rewrite the files
// Stop the server (or run on rotated files) before --apply. Matching values are never printed.
import fs from "fs";
import readline from "readline";
import { once } from "events";
import { cleanLine } from "../src/config/log-redaction";

async function purge(file: string, apply: boolean) {
  const temp = `${file}.purging`;
  const out = apply ? fs.createWriteStream(temp) : null;
  let total = 0, changed = 0;
  for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) {
    total++;
    const clean = cleanLine(line);
    if (clean !== line) changed++;
    if (out && !out.write(`${clean}\n`)) await once(out, "drain");
  }
  if (out) {
    out.end();
    await once(out, "finish");
    if (changed) fs.renameSync(temp, file);
    else fs.unlinkSync(temp);
  }
  console.log(`${file}: ${changed} of ${total} lines contain secrets${apply && changed ? " (removed)" : ""}`);
}

if (require.main === module) {
  const apply = process.argv.includes("--apply");
  const files = process.argv.slice(2).filter((arg) => arg !== "--apply");
  if (!files.length) {
    console.error("Give at least one log file.");
    process.exit(1);
  }
  (async () => { for (const file of files) await purge(file, apply); })().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
