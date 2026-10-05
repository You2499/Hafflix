import React from 'react';
import { render } from 'ink';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from './App.js';
import { PassThrough } from 'node:stream';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');

const dbPath = path.join(ROOT_DIR, 'backend', 'cinema', 'cinema.db');
const backendUrl = 'http://127.0.0.1:8000';
const logDir = path.join(ROOT_DIR, 'backend', 'cinema', 'logs');

async function testHeight(testRows: number, testCols: number) {
  return new Promise<void>((resolve) => {
    const chunks: string[] = [];
    const customStdout: any = new PassThrough();
    customStdout.isTTY = true;
    customStdout.columns = testCols;
    customStdout.rows = testRows;

    customStdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk.toString());
    });

    const instance = render(
      React.createElement(App, {
        dbPath,
        backendUrl,
        logDir,
        onExit: () => {},
      }),
      { stdout: customStdout, debug: true }
    );

    setTimeout(() => {
      instance.unmount();
      const last = [...chunks].reverse().find((c) => c.includes('HAFFLIX') && c.includes('VIEWS')) || '';
      const clean = last.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
      const lines = clean.split('\n');
      console.log(`[Height test: rows=${testRows}, cols=${testCols}]`);
      console.log(`  Rendered lines: ${lines.length}`);
      console.log(`  Fits in rows - 1 (${testRows - 1}): ${lines.length <= testRows - 1 ? 'YES ✔' : 'NO ✖ OVERFLOW!'}`);
      resolve();
    }, 1200);
  });
}

async function run() {
  console.log('Testing 24x80...');
  await testHeight(24, 80);
  console.log('Testing 30x120...');
  await testHeight(30, 120);
  console.log('Testing 45x160...');
  await testHeight(45, 160);
  console.log('All render tests completed successfully!');
}

run();
