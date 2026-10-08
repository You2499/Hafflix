import React from 'react';
import { render } from 'ink';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from './App.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');

// Parse CLI flags (~/... expands to $HOME — a literal tilde resolves to a
// nonexistent path and the dashboard silently shows an empty universe).
function expandHome(p: string): string {
  if (p === "~") return process.env.HOME || p;
  if (p.startsWith("~/")) return path.join(process.env.HOME || "", p.slice(2));
  return p;
}

const args = process.argv.slice(2);
let dbPath = process.env.HAFFLIX_TUI_DB || path.join(ROOT_DIR, 'backend', 'cinema', 'cinema.db');
let backendUrl = process.env.BACKEND_URL || 'http://127.0.0.1:8000';
let logDir = process.env.LOG_DIR || path.join(ROOT_DIR, 'backend', 'cinema', 'logs');

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--db' && args[i + 1]) {
    dbPath = path.resolve(expandHome(args[i + 1]));
    i++;
  } else if (args[i] === '--backend-url' && args[i + 1]) {
    backendUrl = args[i + 1];
    i++;
  } else if (args[i] === '--log-dir' && args[i + 1]) {
    logDir = path.resolve(expandHome(args[i + 1]));
    i++;
  }
}

dbPath = path.resolve(expandHome(dbPath));
logDir = path.resolve(expandHome(logDir));

if (!fs.existsSync(dbPath)) {
  console.error(`hafflix-tui: database not found: ${dbPath}`);
  process.exit(1);
}

let appExitCode = 0;

const handleExit = (code: number) => {
  appExitCode = code;
};

// Launch Ink with alternateScreen enabled for clean fullscreen terminal TUI
const instance = render(
  React.createElement(App, {
    dbPath,
    backendUrl,
    logDir,
    onExit: handleExit,
  }),
  {
    alternateScreen: true,
  }
);

instance.waitUntilExit().then(() => {
  process.exit(appExitCode);
});

process.on('SIGINT', () => {
  instance.unmount();
  process.exit(0);
});

process.on('SIGTERM', () => {
  instance.unmount();
  process.exit(0);
});
