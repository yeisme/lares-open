import { writeFile } from 'node:fs/promises';
import { runV3IntelligenceEval } from '../src/social/eval-suite.js';

const outPath = process.argv[2];
const report = runV3IntelligenceEval();
const json = `${JSON.stringify(report, null, 2)}\n`;

if (outPath) {
  await writeFile(outPath, json, 'utf8');
}
process.stdout.write(json);
if (!report.passed) {
  process.exit(1);
}
