import { workerData } from 'node:worker_threads';
import { runJob } from './worker.mjs';
import { main } from './cli.mjs';
import { checkNode } from './util.mjs';
checkNode();
globalThis.__ferryEntry = __filename;
if (workerData?.ferryJob) runJob(workerData.ferryJob);
else main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(e.message); process.exitCode = 1; });
