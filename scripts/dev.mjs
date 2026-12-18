#!/usr/bin/env node
/**
 * Development runner: starts the API and the Vite dev server together, forwards their
 * output with a prefix, and shuts both down on Ctrl-C. No process supervisor dependency.
 */
import { spawn } from 'node:child_process';

const children = [];
let exiting = false;

function run(name, command, args, color) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  children.push(child);
  const prefix = `\x1b[${color}m[${name}]\x1b[0m`;
  const forward = (stream, target) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) target.write(`${prefix} ${line}\n`);
    });
  };
  forward(child.stdout, process.stdout);
  forward(child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (exiting) return;
    console.log(`${prefix} exited with code ${code}`);
    shutdown(code ?? undefined);
  });
  return child;
}

function shutdown(code) {
  if (exiting) return;
  exiting = true;
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(code ?? 0), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const apiPort = process.env.PORT ?? '4000';
console.log('Starting Printy API and web client. Open http://localhost:5173');
console.log('First run? `yarn db:reset` and `yarn seed` create the demo data.');

run('api', 'yarn', ['workspace', '@printy/api', 'dev'], '36');
run('web', 'yarn', ['workspace', '@printy/web', 'dev'], '35');

process.env.PORT = apiPort;
