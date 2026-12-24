import dns from 'node:dns';
import net from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, fetch as guardedFetch } from 'undici';

export function isPublicAddress(address) {
  try {
    return ipaddr.process(String(address).replace(/^\[|\]$/g, '')).range() === 'unicast';
  } catch {
    return false;
  }
}

function explicitlyAllowed(url) {
  return String(process.env.REVA_PERSONAL_LLM_ALLOWED_ORIGINS || '').split(',').some(value => {
    try { return new URL(value.trim()).origin === url.origin; } catch { return false; }
  });
}

export function validatePersonalEndpoint(value, { allowQuery = false } = {}) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash || url.search && !allowQuery) {
    throw new Error('Personal provider URL must use HTTP(S) without credentials, query parameters or fragments.');
  }
  if (explicitlyAllowed(url)) return url;
  if (url.protocol !== 'https:') throw new Error('Personal providers require HTTPS unless the administrator explicitly allows the origin.');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.') && !net.isIP(host) || net.isIP(host) && !isPublicAddress(host)) {
    throw new Error('Personal providers cannot access private, local or reserved addresses. Ask an administrator to allow a trusted origin.');
  }
  return url;
}

const publicAgent = new Agent({
  connect: {
    // Resolve once at connection time and connect to that exact public address.
    // Checking every answer also prevents mixed public/private DNS responses.
    lookup(hostname, options, callback) {
      dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
        if (error) return callback(error);
        if (!addresses?.length || addresses.some(entry => !isPublicAddress(entry.address))) {
          return callback(new Error('Personal provider DNS resolved to a private or reserved address.'));
        }
        if (options?.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      });
    },
  },
});

export async function fetchPersonalProvider(value, options) {
  // Provider-generated request URLs can contain protocol parameters such as
  // Azure's api-version. The saved Base URL still forbids query parameters.
  const url = validatePersonalEndpoint(value, { allowQuery: true });
  return guardedFetch(url, { ...options, redirect: 'error', ...(explicitlyAllowed(url) ? {} : { dispatcher: publicAgent }) });
}
