import path from 'node:path';
import { McpClient } from './mcpClient.js';
import { availableLeanreaTools } from './leanreaTools.js';

async function safeCall(mcp, toolName, args = {}) {
  try {
    const res = await mcp.callTool(toolName, args);
    return {
      ok: !res.isError,
      data: res.json ?? res.text,
      rawText: res.text,
    };
  } catch (err) {
    return {
      ok: false,
      error: err.message,
      data: null,
      rawText: '',
    };
  }
}

function detectFormatInspectors(filename, sessionData) {
  const ext = path.extname(filename).toLowerCase();
  const sessionStr = JSON.stringify(sessionData || '').toLowerCase();
  const inspectors = [];

  if (ext === '.apk' || sessionStr.includes('android') || sessionStr.includes('apk')) {
    inspectors.push({ tool: 'inspect_android', args: {} });
    inspectors.push({ tool: 'inspect_flutter', args: {} });
    inspectors.push({ tool: 'inspect_arsc', args: {} });
  }
  if (ext === '.asar' || ext === '.js' || ext === '.mjs' || ext === '.cjs' || sessionStr.includes('electron')) {
    inspectors.push({ tool: 'analyze_javascript', args: {} });
  }
  if (ext === '.map') {
    inspectors.push({ tool: 'inspect_sourcemap', args: {} });
  }
  if (ext === '.wasm' || sessionStr.includes('wasm')) {
    inspectors.push({ tool: 'inspect_wasm', args: {} });
  }
  if (ext === '.sqlite' || ext === '.db' || ext === '.sqlite3' || sessionStr.includes('sqlite')) {
    inspectors.push({ tool: 'inspect_sqlite', args: {} });
  }
  if (ext === '.pcap' || ext === '.pcapng' || ext === '.har') {
    inspectors.push({ tool: 'inspect_capture', args: {} });
  }
  if (ext === '.gguf' || ext === '.safetensors') {
    inspectors.push({ tool: 'inspect_model_artifact', args: {} });
  }
  if (ext === '.pck') {
    inspectors.push({ tool: 'inspect_godot', args: {} });
  }
  if (ext === '.plist') {
    inspectors.push({ tool: 'inspect_plist', args: {} });
  }
  if (ext === '.class' || ext === '.jar') {
    inspectors.push({ tool: 'inspect_java', args: {} });
  }
  if (ext === '.pdb') {
    inspectors.push({ tool: 'inspect_pdb', args: {} });
  }
  if (ext === '.core' || sessionStr.includes('coredump')) {
    inspectors.push({ tool: 'inspect_coredump', args: {} });
  }
  if (ext === '.bin' || ext === '.img' || ext === '.squashfs' || sessionStr.includes('squashfs') || sessionStr.includes('firmware')) {
    inspectors.push({ tool: 'analyze_firmware', args: {} });
  }
  if (sessionStr.includes('golang') || sessionStr.includes('go ') || sessionStr.includes('pclntab')) {
    inspectors.push({ tool: 'inspect_go', args: {} });
  }
  if (sessionStr.includes('.net') || sessionStr.includes('dotnet') || sessionStr.includes('cil') || ext === '.dll' || ext === '.exe') {
    inspectors.push({ tool: 'inspect_dotnet', args: {} });
  }
  if (sessionStr.includes('ms-dos') || sessionStr.includes('mz')) {
    inspectors.push({ tool: 'inspect_dos', args: {} });
  }
  if (sessionStr.includes('elf') || sessionStr.includes('mach-o') || sessionStr.includes('dwarf')) {
    inspectors.push({ tool: 'inspect_dwarf', args: {} });
  }

  return inspectors;
}

/** Reconnect to an existing MCP container without re-running initial analysis. */
export async function connectMcp(containerName, targetPath) {
  const mcp = new McpClient('docker', [
    'exec', '-i', containerName, '/usr/local/bin/rea', 'mcp',
  ]);
  const tools = await mcp.connect();
  return {
    mcp,
    availableTools: [
      ...tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
      ...availableLeanreaTools(),
    ],
    analysis: { targetPath },
  };
}

export async function startMcpAndAnalyze(containerName, filename, targetPath, files = []) {
  const mcp = new McpClient('docker', [
    'exec',
    '-i',
    containerName,
    '/usr/local/bin/rea',
    'mcp',
  ]);

  const tools = await mcp.connect();
  const resolvedTarget = targetPath || `/workspace/input/${filename}`;

  const openResult = await safeCall(mcp, 'open_binary', { path: resolvedTarget });
  const sessionResult = await safeCall(mcp, 'binary_session', {});

  const [
    functionsResult,
    stringsResult,
    rulesResult,
    cryptoResult,
    auditResult,
    regionsResult,
    sbomResult,
  ] = await Promise.all([
    safeCall(mcp, 'list_functions', {}),
    safeCall(mcp, 'search_strings', { query: '' }),
    safeCall(mcp, 'run_rules', {}),
    safeCall(mcp, 'inspect_crypto', {}),
    safeCall(mcp, 'audit', {}),
    safeCall(mcp, 'classify_regions', {}),
    safeCall(mcp, 'get_sbom', {}),
  ]);

  const formatInspectors = detectFormatInspectors(filename, sessionResult.data);
  const specialized = {};
  for (const item of formatInspectors) {
    const res = await safeCall(mcp, item.tool, item.args);
    if (res.ok && res.data) {
      specialized[item.tool] = res.data;
    }
  }

  return {
    mcp,
    availableTools: [
      ...tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
      ...availableLeanreaTools(),
    ],
    analysis: {
      targetPath,
      activeTarget: resolvedTarget,
      filename,
      files,
      fileCount: Array.isArray(files) ? files.length : 0,
      open: openResult.data,
      session: sessionResult.data,
      functions: functionsResult.data,
      strings: stringsResult.data,
      rules: rulesResult.data,
      crypto: cryptoResult.data,
      audit: auditResult.data,
      regions: regionsResult.data,
      sbom: sbomResult.data,
      specialized,
    },
  };
}
