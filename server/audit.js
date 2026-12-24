import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendLog, readLogTail } from './boundedLog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUDIT_FILE = path.join(process.env.REVA_DATA_DIR || path.resolve(__dirname, '..', 'data'), 'audit.log');

export function audit(username, action, target, status = 200, detail = '') {
  try {
    appendLog(AUDIT_FILE, {
      at: new Date().toISOString(),
      user: String(username || 'anonymous').slice(0, 100),
      action: String(action || '').slice(0, 80),
      target: String(target || '').slice(0, 512),
      status,
      detail: String(detail).slice(0, 300),
    });
  } catch {
    // audit logging must never break a request
  }
}

export function readAudit(limit = 200) {
  try {
    return readLogTail(AUDIT_FILE, limit);
  } catch {
    return [];
  }
}
