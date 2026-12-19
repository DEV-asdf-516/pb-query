import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadCoverage } from "./load.js";
import { renderReport } from "./report.js";

const reportPath = fileURLToPath(new URL("../REPORT.md", import.meta.url));
writeFileSync(reportPath, renderReport(loadCoverage()));
console.info(`Wrote ${reportPath}`);
