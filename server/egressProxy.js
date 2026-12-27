import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getEgressConfig } from './auth.js';
import { appendLog, readLogTail } from './boundedLog.js';
import { isPublicAddress } from './outboundSecurity.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(process.env.REVA_DATA_DIR || path.resolve(__dirname, '..', 'data'), 'egress.log');
let server = null;

function log(entry) {
  try {
    appendLog(LOG_FILE, { at: new Date().toISOString(), ...entry });
  } catch {
    // logging must never break a request
  }
}

export function readEgressLog(limit = 100) {
  try {
    return readLogTail(LOG_FILE, limit);
  } catch {
    return [];
  }
}

function allowed(host, config) {
  const name = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/:\d+$/, '').replace(/\.$/, '');
  const list = (config.allowlist || []).map((item) => String(item).toLowerCase().trim()).filter(Boolean);
  if (list.length && !list.some((entry) => name === entry || name.endsWith(`.${entry.replace(/^\./, '')}`))) {
    return false;
  }
  return true;
}

async function resolvePublic(host) {
  const lookupHost = String(host || '').replace(/^\[|\]$/g, '');
  const addresses = await dns.lookup(lookupHost, { all: true });
  if (!addresses.length || addresses.some((entry) => !isPublicAddress(entry.address))) {
    throw new Error('private or unresolvable address');
  }
  return addresses[0].address;
}

async function guard(host, config, kind) {
  if (!allowed(host, config)) {
    log({ kind, host, decision: 'denied', reason: 'not in allowlist' });
    return false;
  }
    try {
      return { address: await resolvePublic(host) };
    } catch (err) {
      log({ kind, host, decision: 'denied', reason: err.message });
      return null;
    }
}

/** Stop the proxy and close any active tunnel connections. */
export function stopEgressProxy() {
  const instance = server;
  server = null;
  if (!instance) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      instance.close(() => resolve());
      instance.closeIdleConnections?.();
      instance.closeAllConnections?.();
    } catch {
      resolve();
    }
  });
}

/** Start the proxy once. Sandboxes reach it through host.docker.internal. */
export function startEgressProxy() {
  const config = getEgressConfig();
  if (!config.enabled || server) return Promise.resolve({ started: false });

  return new Promise((resolve) => {
    const instance = http.createServer();
    instance.on('request', async (req, res) => {
      const configNow = getEgressConfig();
      let url;
      try {
        url = new URL(req.url);
      } catch {
        res.writeHead(400).end('Bad request');
        return;
      }
       const checked = await guard(url.hostname, configNow, 'http');
       if (!checked) {
         res.writeHead(403).end('Egress denied by REVA allowlist');
         return;
       }
      log({ kind: 'http', method: req.method, host: url.hostname, path: url.pathname.slice(0, 200), decision: 'allowed' });

      const port = Number(url.port) || 80;
      const upstream = http.request({
        // Connect to the address that passed the private-IP check. Letting
        // http.request resolve the hostname again creates a DNS rebinding gap.
        hostname: checked.address,
        family: net.isIP(checked.address),
        port,
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers: { ...req.headers, host: url.host },
      }, (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      });
      upstream.on('error', (err) => {
        log({ kind: 'http', host: url.hostname, decision: 'error', reason: err.message });
        if (!res.headersSent) res.writeHead(502).end('Upstream error');
        else res.end();
      });
      req.pipe(upstream);
    });

    instance.on('connect', async (req, clientSocket, head) => {
      const configNow = getEgressConfig();
       let authority;
       try { authority = new URL(`http://${String(req.url || '')}`); } catch { authority = null; }
       const host = authority?.hostname || '';
       const port = Number(authority?.port) || 443;
       const checked = await guard(host, configNow, 'connect');
       if (!checked) {
         clientSocket.end('HTTP/1.1 403 Egress denied by REVA allowlist\r\n\r\n');
         return;
       }
      log({ kind: 'connect', host, decision: 'allowed' });

       const upstream = net.connect({ host: checked.address, port, family: net.isIP(checked.address) }, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head?.length) upstream.write(head);
        clientSocket.pipe(upstream);
        upstream.pipe(clientSocket);
      });
      upstream.on('error', (err) => {
        log({ kind: 'connect', host, decision: 'error', reason: err.message });
        clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      });
      clientSocket.on('error', () => upstream.destroy());
    });

    instance.on('error', (err) => {
      console.error(`Egress proxy could not start on port ${config.port}: ${err.message}`);
      server = null;
      resolve({ started: false, error: err.message });
    });

    instance.listen(config.port, '0.0.0.0', () => {
      server = instance;
      console.log(`Egress proxy listening on 0.0.0.0:${config.port} (allowlist ${(config.allowlist || []).length || 'public'})`);
      resolve({ started: true, port: config.port });
    });
  });
}
