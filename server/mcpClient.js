import { spawn } from 'node:child_process';
import readline from 'node:readline';

export class McpClient {
  constructor(command, args = [], options = {}) {
    this.command = command;
    this.args = args;
    this.options = options;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.tools = [];
    this.closed = false;
    this.stderrLog = [];
  }

  async connect() {
    this.proc = spawn(this.command, this.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      ...this.options,
    });

    const rl = readline.createInterface({
      input: this.proc.stdout,
      crlfDelay: Infinity,
    });

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          resolve(msg.result);
        }
      }
    });

    this.proc.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) {
        this.stderrLog.push(text);
        if (this.stderrLog.length > 50) this.stderrLog.shift();
      }
    });

    this.proc.on('exit', (code) => {
      this.closed = true;
      for (const [, { reject, timer }] of this.pending) {
        clearTimeout(timer);
        reject(new Error(`MCP process exited with code ${code}. ${this.stderrLog.slice(-3).join(' ')}`));
      }
      this.pending.clear();
    });

    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'reva-workbench', version: '1.0.0' },
    });

    this.notify('notifications/initialized', {});
    const listRes = await this.request('tools/list', {});
    this.tools = listRes?.tools || [];
    return this.tools;
  }

  notify(method, params = {}) {
    if (this.closed || !this.proc?.stdin?.writable) return;
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n';
    this.proc.stdin.write(payload);
  }

  request(method, params = {}, timeoutMs = 60000) {
    if (this.closed || !this.proc?.stdin?.writable) {
      return Promise.reject(new Error('MCP client is closed'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
      this.proc.stdin.write(payload);
    });
  }

  async callTool(name, args = {}, timeoutMs = 90000) {
    const result = await this.request('tools/call', { name, arguments: args }, timeoutMs);
    const content = result?.content || [];
    const textParts = content
      .filter((c) => c.type === 'text')
      .map((c) => c.text);
    const rawText = textParts.join('\n');

    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }

    return {
      isError: Boolean(result?.isError),
      text: rawText,
      json: parsed,
      raw: result,
    };
  }

  close() {
    this.closed = true;
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.stdin.end();
        this.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }
}
