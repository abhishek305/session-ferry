import { parentPort } from 'node:worker_threads';
import { runSync } from './engine.mjs';
import * as C from './code.mjs';
export function runJob({ kind, req, flag, folder, account, code }) {
  if (kind === 'sync') return runSync(req, flag);
  const out = []; let error;
  try { if (account) out.push(C.describe(C.syncAccounts(C.defaultConfigDir(), account))); } catch (e) { error = e.message; }
  try { if (folder) out.push(C.describe(C.syncFolder(folder, { code })).replace(/Pairing code for your other computer:.*/g, 'To connect your other computer, open the sync screen: it shows the pairing code.')); } catch (e) { error = [error, e.message].filter(Boolean).join(' '); }
  parentPort.postMessage({ text: out.join('\n').replaceAll('Add --keep-forever to stop that.', 'Offer to keep them longer with keep_sessions_longer.'), error });
}
