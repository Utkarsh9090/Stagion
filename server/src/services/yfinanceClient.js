import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.resolve(__dirname, '../../scripts/yfinance_bridge.py');

export class YFinanceClient {
  constructor({ pythonBin = process.env.PYTHON_BIN || 'python', timeoutMs = 45000 } = {}) {
    this.pythonBin = pythonBin;
    this.timeoutMs = timeoutMs;
  }

  _run(args) {
    return new Promise((resolve, reject) => {
      const proc = spawn(this.pythonBin, [SCRIPT_PATH, ...args], {
        windowsHide: true
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          proc.kill();
          reject(new Error(`yfinance bridge timed out after ${this.timeoutMs}ms`));
        }
      }, this.timeoutMs);

      proc.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });

      proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });

      proc.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });

      proc.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        const trimmed = stdout.trim();
        if (!trimmed) {
          return reject(new Error(stderr.trim() || `yfinance bridge exited with code ${code}`));
        }
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed?.error) {
            return reject(new Error(parsed.error));
          }
          resolve(parsed);
        } catch (err) {
          reject(new Error(`Failed to parse yfinance JSON: ${err.message}`));
        }
      });
    });
  }

  getHistory(symbol, { period = '2y', interval = '1wk', includeInfo = true } = {}) {
    return this._run(['history', String(symbol), period, interval, String(includeInfo)]);
  }

  getQuote(symbol) {
    return this._run(['quote', String(symbol)]);
  }

  search(query, limit = 15) {
    return this._run(['search', String(query), String(limit)]);
  }

  getBatchHistory(symbols, { period = '2y', interval = '1wk' } = {}) {
    return this._run(['batch_history', symbols.join(','), period, interval]);
  }
}
