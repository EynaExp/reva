#!/usr/bin/env node
import { main } from '../cli/reva.js';

const code = await main(process.argv.slice(2));
// Team modes keep running until a signal arrives; client mode resolves on exit.
if (code) process.exitCode = code;
