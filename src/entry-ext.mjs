import { workerData } from 'node:worker_threads';
import { runJob } from './worker.mjs';
import { startServer } from './mcp.mjs';
import { checkNode } from './util.mjs';
checkNode();
globalThis.__ferryEntry = __filename;
if (workerData?.ferryJob) runJob(workerData.ferryJob);
else startServer();
