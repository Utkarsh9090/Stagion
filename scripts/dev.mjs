import { spawn } from 'node:child_process';

const server = spawn('npm', ['--workspace=server', 'run', 'dev'], {
  stdio: 'inherit',
  shell: true
});

const client = spawn('npm', ['--workspace=client', 'run', 'dev'], {
  stdio: 'inherit',
  shell: true
});

function shutdown() {
  server.kill();
  client.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
