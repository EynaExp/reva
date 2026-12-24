/**
 * Recommended *definitions* for the optional MCP registry. Nothing is pulled
 * or installed automatically: an admin picks one, checks the image name for
 * their environment, tests it, then enables it. Keeping this as data means the
 * base images never grow.
 */
export const MCP_PRESETS = [
  {
    key: 'radare2',
    name: 'radare2',
    image: 'reva-r2-mcp:latest',
    command: 'r2mcp',
    memory: '512m',
    network: false,
    note: 'Static analysis. Needs a lightweight image containing radare2 + radareorg/radare2-mcp.',
  },
  {
    key: 'mdb',
    name: 'MDB (gdb/lldb)',
    image: 'reva-mdb-mcp:latest',
    command: 'mdb-mcp',
    memory: '512m',
    network: false,
    note: 'Debugging. Build a small python image with smadi0x86/MDB-MCP and gdb.',
  },
  {
    key: 'cyberchef',
    name: 'CyberChef',
    image: 'reva-cyberchef-mcp:latest',
    command: 'node /app/index.js',
    memory: '512m',
    network: false,
    note: 'Data transforms (encodings, ciphers, hashes). Node-based image.',
  },
  {
    key: 'frida',
    name: 'Frida',
    image: 'reva-frida-mcp:latest',
    command: 'frida-mcp',
    memory: '1g',
    network: false,
    note: 'Dynamic instrumentation. Optional; only needed for mobile/obfuscated targets.',
  },
  {
    key: 'ghidra',
    name: 'Ghidra (heavy)',
    image: 'reva-ghidra-mcp:latest',
    command: 'ghidra-mcp',
    memory: '2g',
    network: false,
    note: 'Decompilation. Requires a separate ~1.5 GB image; never bundle into the base image.',
  },
];
