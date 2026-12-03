import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "../..");

const require = createRequire(import.meta.url);
const dotenv = require(path.join(repoRoot, "server/node_modules/dotenv"));
const { Client } = require(path.join(repoRoot, "server/node_modules/pg"));

dotenv.config({ path: path.join(repoRoot, "server/.env") });

const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!connectionString) {
  console.error("ERROR: DIRECT_URL or DATABASE_URL not found in server/.env");
  process.exit(1);
}

const backupsDir = path.join(repoRoot, "backups");
fs.mkdirSync(backupsDir, { recursive: true });

const now = new Date();
const pad = (n) => String(n).padStart(2, "0");
const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
const outFile = path.join(backupsDir, `prathna_billing_backup_${timestamp}.json`);

const client = new Client({
  connectionString,
  ssl: { rejectUnauthorized: false },
});

try {
  await client.connect();
  // Enforce a strictly read-only transaction at the PostgreSQL level
  await client.query("BEGIN READ ONLY");

  const tablesRes = await client.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name;
  `);

  const tables = {};
  const counts = {};

  for (const { table_name } of tablesRes.rows) {
    const safeName = `"${table_name.replace(/"/g, '""')}"`;
    const dataRes = await client.query(`SELECT * FROM public.${safeName};`);
    tables[table_name] = dataRes.rows;
    counts[table_name] = dataRes.rowCount;
  }

  await client.query("COMMIT");

  const payload = {
    exportedAt: now.toISOString(),
    schema: "public",
    tableCounts: counts,
    tables,
  };

  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), "utf8");
  const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(2);
  console.log(`Backup written to: ${outFile} (${sizeKb} KB)`);
  console.log("Table row counts:", JSON.stringify(counts, null, 2));
} catch (err) {
  try {
    await client.query("ROLLBACK");
  } catch {}
  console.error("Backup failed:", err.message);
  process.exit(1);
} finally {
  await client.end();
}
