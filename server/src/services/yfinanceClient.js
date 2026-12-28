import { spawn } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.resolve(__dirname, '../../scripts/yfinance_bridge.py');

export class YFinanceClient {
  constructor({
    pythonBin = process.env.PYTHON_BIN || 'python',
    timeoutMs = 45000,
    workers = Number(process.env.YFINANCE_WORKERS || 8)
  } = {}) {
    this.pythonBin = pythonBin;
    this.timeoutMs = timeoutMs;
    this.workers = Math.max(1, Math.min(16, Number(workers) || 8));
    this._proc = null;
    this._rl = null;
    this._nextId = 1;
    this._pending = new Map();
    this._disposed = false;
    this._cleanupHook = null;
  }

  _ensureWorker() {
    if (this._disposed) {
      throw new Error('YFinanceClient has been disposed.');
    }
    if (this._proc && !this._proc.killed && this._proc.exitCode === null) {
      return this._proc;
    }

    const proc = spawn(this.pythonBin, [SCRIPT_PATH, 'serve', String(this.workers)], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        // Ignore stray non-JSON library log lines so the worker stays healthy
        return;
      }
      if (msg.id === null || msg.id === undefined) return;
      const entry = this._pending.get(msg.id);
      if (!entry) return;
      this._pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error));
      } else {
        entry.resolve(msg.result);
      }
    });

    let stderrBuf = '';
    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });

    const failAllPending = (reason) => {
      if (this._proc === proc) {
        this._proc = null;
        this._rl = null;
      }
      for (const [id, entry] of this._pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        this._pending.delete(id);
      }
    };

    proc.on('error', (err) => {
      failAllPending(`yfinance worker error: ${err.message}`);
    });

    proc.on('close', (code) => {
      const msg = stderrBuf.trim() || `yfinance worker exited with code ${code}`;
      failAllPending(msg);
    });

    if (!this._cleanupHook) {
      this._cleanupHook = () => this.dispose();
      process.once('exit', this._cleanupHook);
    }

    this._proc = proc;
    this._rl = rl;
    return proc;
  }

  _run(cmd, args = []) {
    return new Promise((resolve, reject) => {
      let proc;
      try {
        proc = this._ensureWorker();
      } catch (err) {
        return reject(err);
      }

      const id = this._nextId++;
      const timer = setTimeout(() => {
        if (this._pending.has(id)) {
          this._pending.delete(id);
          reject(new Error(`yfinance bridge timed out after ${this.timeoutMs}ms (${cmd})`));
        }
      }, this.timeoutMs);

      this._pending.set(id, { resolve, reject, timer });

      try {
        proc.stdin.write(`${JSON.stringify({ id, cmd, args })}\n`);
      } catch (err) {
        this._pending.delete(id);
        clearTimeout(timer);
        reject(new Error(`Failed to write to yfinance worker: ${err.message}`));
      }
    });
  }

  warmup() {
    return this._run('ping', []);
  }

  dispose() {
    this._disposed = true;
    if (this._rl) {
      this._rl.close();
      this._rl = null;
    }
    if (this._proc) {
      try {
        this._proc.stdin.end();
        this._proc.kill();
      } catch {
        // ignore shutdown errors
      }
      this._proc = null;
    }
    for (const [id, entry] of this._pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('YFinanceClient disposed.'));
      this._pending.delete(id);
    }
  }

  getHistory(symbol, { period = '2y', interval = '1wk', includeInfo = true } = {}) {
    return this._run('history', [String(symbol), period, interval, String(includeInfo)]);
  }

  getInfo(symbol) {
    return this._run('info', [String(symbol)]);
  }

  getQuote(symbol) {
    return this._run('quote', [String(symbol)]);
  }

  getBatchQuotes(symbols = []) {
    return this._run('batch_quotes', [symbols.join(',')]);
  }

  search(query, limit = 15) {
    return this._run('search', [String(query), String(limit)]);
  }

  getBatchHistory(symbols, { period = '2y', interval = '1wk' } = {}) {
    return this._run('batch_history', [symbols.join(','), period, interval]);
  }
}
