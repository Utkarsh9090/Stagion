/**
 * Streamable HTTP client for the two official NSE MCP servers:
 *  - nse-bhavcopy: https://mcp.nseindia.in/bhavcopy/cm/mcp (historical EOD OHLCV, breadth, CA)
 *  - nse-cmmkt:    https://mcp.nseindia.in/cmmkt/mcp       (near real-time snapshots & indices)
 *
 * Uses Node.js native fetch only. No scraping, no unauthorized providers.
 */

const DEFAULT_BHAVCOPY_URL = 'https://mcp.nseindia.in/bhavcopy/cm/mcp';
const DEFAULT_CMMKT_URL = 'https://mcp.nseindia.in/cmmkt/mcp';

export class NseMcpError extends Error {
  constructor(message, { server, tool, statusCode = null, retryable = false, cause = null } = {}) {
    super(message);
    this.name = 'NseMcpError';
    this.server = server;
    this.tool = tool;
    this.statusCode = statusCode;
    this.retryable = retryable;
    if (cause) this.cause = cause;
  }
}

/**
 * Parse a Streamable HTTP MCP response (either JSON or SSE `data: ...` lines).
 */
function parseMcpResponseText(text) {
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed);
  }

  // Handle SSE-framed JSON-RPC response
  const dataLines = trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter(Boolean);

  for (let i = dataLines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(dataLines[i]);
    } catch {
      // continue scanning previous data line
    }
  }

  throw new Error('Unable to parse MCP response body as JSON or SSE.');
}

/**
 * Extract tool payload from JSON-RPC `tools/call` result.
 */
function extractToolPayload(rpcResponse, server, tool) {
  if (!rpcResponse) {
    throw new NseMcpError('Empty MCP response', { server, tool });
  }
  if (rpcResponse.error) {
    throw new NseMcpError(rpcResponse.error.message || 'MCP JSON-RPC error', {
      server,
      tool,
      retryable: false
    });
  }

  const result = rpcResponse.result;
  if (!result) return null;

  if (result.isError) {
    const errText = result.content?.[0]?.text || 'MCP tool returned error';
    throw new NseMcpError(errText, { server, tool, retryable: false });
  }

  const first = result.content?.[0];
  if (first && first.type === 'text' && typeof first.text === 'string') {
    try {
      return JSON.parse(first.text);
    } catch {
      return first.text;
    }
  }

  return result;
}

export class NseMcpClient {
  constructor({
    bhavcopyUrl = process.env.NSE_BHAVCOPY_MCP_URL || DEFAULT_BHAVCOPY_URL,
    cmmktUrl = process.env.NSE_CMMKT_MCP_URL || DEFAULT_CMMKT_URL,
    timeoutMs = Number(process.env.MCP_TIMEOUT_MS || 15000),
    maxRetries = Number(process.env.MCP_MAX_RETRIES || 2),
    fetchImpl = globalThis.fetch
  } = {}) {
    this.endpoints = {
      bhavcopy: bhavcopyUrl,
      cmmkt: cmmktUrl
    };
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
    this.fetchImpl = fetchImpl;
    this.requestId = 0;
  }

  async _postJsonRpc(server, method, params, { tool = method } = {}) {
    const url = this.endpoints[server];
    if (!url) {
      throw new NseMcpError(`Unknown MCP server key: ${server}`, { server, tool });
    }

    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: ++this.requestId,
      method,
      params
    });

    let lastError = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream'
          },
          body,
          signal: controller.signal
        });

        clearTimeout(timer);

        if (!res.ok) {
          const retryable = res.status >= 500 || res.status === 429;
          throw new NseMcpError(`HTTP ${res.status} from NSE MCP (${server})`, {
            server,
            tool,
            statusCode: res.status,
            retryable
          });
        }

        const text = await res.text();
        return parseMcpResponseText(text);
      } catch (err) {
        clearTimeout(timer);
        const isAbort = err?.name === 'AbortError';
        const wrapped = err instanceof NseMcpError
          ? err
          : new NseMcpError(
              isAbort ? `Timeout after ${this.timeoutMs}ms calling ${server}.${tool}` : err.message,
              { server, tool, retryable: true, cause: err }
            );
        lastError = wrapped;

        if (!wrapped.retryable || attempt >= this.maxRetries) {
          throw wrapped;
        }
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }

    throw lastError;
  }

  async callTool(server, toolName, args = {}) {
    const rpcResponse = await this._postJsonRpc(
      server,
      'tools/call',
      { name: toolName, arguments: args },
      { tool: toolName }
    );
    return extractToolPayload(rpcResponse, server, toolName);
  }

  async pingServer(server) {
    try {
      const rpc = await this._postJsonRpc(
        server,
        'initialize',
        {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'stagescope-server', version: '1.0.0' }
        },
        { tool: 'initialize' }
      );
      return {
        ok: true,
        server,
        url: this.endpoints[server],
        serverInfo: rpc?.result?.serverInfo || null
      };
    } catch (err) {
      return {
        ok: false,
        server,
        url: this.endpoints[server],
        error: err.message
      };
    }
  }

  // Convenience methods mapped strictly to verified official NSE MCP tools:
  getStockHistory(symbol, months = 24, endDate = '') {
    return this.callTool('bhavcopy', 'get_stock_history', {
      symbol: String(symbol).trim().toUpperCase(),
      months: Number(months),
      endDate: endDate || ''
    });
  }

  getIndexHistory(indexName = 'NIFTY 50', months = 24, endDate = '') {
    return this.callTool('bhavcopy', 'get_index_history', {
      indexName: String(indexName).trim(),
      months: Number(months),
      endDate: endDate || ''
    });
  }

  getCorporateActions(symbol, fromDate = '', toDate = '') {
    return this.callTool('bhavcopy', 'get_corporate_actions', {
      symbol: String(symbol).trim().toUpperCase(),
      fromDate: fromDate || '',
      toDate: toDate || ''
    });
  }

  getMarketBreadth(date = '') {
    return this.callTool('bhavcopy', 'get_market_breadth', { date: date || '' });
  }

  getMarketMood(date = '') {
    return this.callTool('bhavcopy', 'get_market_mood', { date: date || '' });
  }

  getCacheStatus() {
    return this.callTool('bhavcopy', 'get_cache_status', {});
  }

  getStockQuote(symbol) {
    return this.callTool('cmmkt', 'cm_get_stock_quote', {
      symbol: String(symbol).trim().toUpperCase()
    });
  }

  getLiveIndices(group = 'all', nameFilter = '') {
    return this.callTool('cmmkt', 'cm_get_live_indices', {
      group: group || 'all',
      nameFilter: nameFilter || ''
    });
  }

  getLiveMarketData(index = 'NIFTY 50') {
    return this.callTool('cmmkt', 'cm_get_live_market_data', {
      index: String(index || 'NIFTY 50').trim()
    });
  }

  getEquityStocks(limit = 50, symbolFilter = '') {
    return this.callTool('cmmkt', 'cm_get_equity_stocks', {
      limit: Number(limit),
      symbolFilter: symbolFilter || ''
    });
  }

  getDataStatus() {
    return this.callTool('cmmkt', 'cm_get_data_status', {});
  }

  getMarketMovers(indexName = '', limit = 10) {
    return this.callTool('cmmkt', 'nse_get_market_movers', {
      indexName: indexName || '',
      limit: Number(limit)
    });
  }
}
