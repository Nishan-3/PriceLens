import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  discoverRetailerBatchFiles,
  importRetailerDirectoryToDb,
  loadRetailerDirectory,
  writeRetailerRegistrySnapshot,
} from "../ingestion/retailerDirectory.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, "../..");
const defaultDocsDir = path.join(backendRoot, "docs");
const defaultSnapshotPath = path.join(backendRoot, "data", "retailer_registry.json");

const args = process.argv.slice(2);
const syncDb = args.includes("--sync-db");
const fileArgs: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--file" && args[i + 1]) {
    fileArgs.push(path.resolve(args[++i]!));
  }
}

const files = fileArgs.length > 0 ? fileArgs : discoverRetailerBatchFiles(defaultDocsDir);
if (files.length === 0) {
  throw new Error(`No retailer directory files found in ${defaultDocsDir}`);
}

if (syncDb) {
  const { shutdownPool } = await import("../config/database.js");
  try {
    const report = await importRetailerDirectoryToDb(files);
    writeRetailerRegistrySnapshot(defaultSnapshotPath, report);
    console.log(
      `Imported ${report.persistedCount} retailers (${report.rawRowCount} rows, claimed ${report.claimedTotal ?? "N/A"}, duplicates ${report.duplicateCount}).`,
    );
    console.log("UNKNOWN link counts:", report.unknownCounts);
  } finally {
    await shutdownPool();
  }
} else {
  const parsed = loadRetailerDirectory(files);
  writeRetailerRegistrySnapshot(defaultSnapshotPath, parsed);
  console.log(
    `Parsed ${parsed.deduplicatedCount} unique retailers from ${files.length} file(s) (raw rows: ${parsed.rawRowCount}, header claimed: ${parsed.claimedTotal ?? "N/A"}, duplicates removed: ${parsed.duplicateCount}).`,
  );
  console.log("UNKNOWN link counts:", parsed.unknownCounts);
  console.log(`Wrote registry snapshot to ${defaultSnapshotPath}`);
}
