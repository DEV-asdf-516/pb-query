import { writeFileSync } from "node:fs";
import { taggedEvidence } from "./check.js";
import { loadMatrix, matrixPath, reportPath } from "./load.js";
import { renderReport } from "./report.js";

const data = loadMatrix();
const matrix = data.matrix.map((entry) => ({ ...entry, evidence: { ...taggedEvidence(data.tests, entry.id), performance: entry.evidence.performance } }));
writeFileSync(matrixPath, `${JSON.stringify(matrix, null, 2)}\n`);
writeFileSync(reportPath, renderReport({ ...data, matrix }));
console.info(`Wrote ${matrixPath} and ${reportPath}`);
