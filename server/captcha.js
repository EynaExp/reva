import crypto from 'node:crypto';

const captchas = new Map();
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TTL_MS = 5 * 60 * 1000;

function escapeXml(text) {
  return String(text).replace(/[<>&"']/g, (c) => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;',
  })[c]);
}

function randomChar() {
  return CHARS[crypto.randomInt(0, CHARS.length)];
}

export function generateCaptcha() {
  const now = Date.now();
  for (const [id, entry] of captchas) {
    if (entry.expiresAt < now) captchas.delete(id);
  }
  const id = crypto.randomBytes(12).toString('hex');
  const code = Array.from({ length: 5 }, randomChar).join('');
  captchas.set(id, { code, expiresAt: Date.now() + TTL_MS });

  const chars = code.split('').map((ch, i) => {
    const x = 24 + i * 56 + crypto.randomInt(-4, 5);
    const y = 34 + crypto.randomInt(-6, 7);
    const rotate = crypto.randomInt(-18, 19);
    const size = 26 + crypto.randomInt(0, 5);
    return `<text x="${x}" y="${y}" font-family="monospace" font-size="${size}" font-weight="600" fill="currentColor" transform="rotate(${rotate} ${x} ${y})">${escapeXml(ch)}</text>`;
  }).join('');

  const lines = Array.from({ length: 5 }, () => {
    const x1 = crypto.randomInt(0, 300);
    const y1 = crypto.randomInt(0, 50);
    const x2 = crypto.randomInt(0, 300);
    const y2 = crypto.randomInt(0, 50);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="currentColor" stroke-width="1" opacity="0.22"/>`;
  }).join('');

  // currentColor lets the same SVG adapt to the light and dark themes. The
  // background comes from #captchaImage's CSS, so it fills the whole border.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 50" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Captcha code" style="display:block;width:100%;height:100%">${lines}${chars}</svg>`;
  return { id, svg };
}

export function verifyCaptcha(id, answer) {
  if (!id || !answer) return false;
  const entry = captchas.get(String(id));
  if (!entry || entry.expiresAt < Date.now()) {
    captchas.delete(String(id));
    return false;
  }
  if (String(answer).trim().toUpperCase() !== entry.code) return false;
  captchas.delete(String(id));
  return true;
}

export function captchaEnabled() {
  return process.env.REVA_DISABLE_CAPTCHA !== '1';
}
