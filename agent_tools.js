window.TabMindTools = (() => {
  const TICKER_HINTS = {
    SPX: "Try '^GSPC' for the S&P 500 index or 'SPY' for the S&P 500 ETF.",
    NDX: "Try '^NDX' for the Nasdaq-100 index or 'QQQ' for the Nasdaq-100 ETF.",
    DJI: "Try '^DJI' for the Dow Jones Industrial Average or 'DIA' for the ETF.",
    RUT: "Try '^RUT' for the Russell 2000 index or 'IWM' for the ETF.",
    VIX: "Try '^VIX' for the CBOE Volatility Index."
  };

  /* ---------- Safe CSP-Compliant Math Parser (No eval / new Function) ---------- */

  const MATH_CONSTANTS = {
    pi: Math.PI,
    e: Math.E
  };

  function calcFib(n) {
    if (!Number.isInteger(n) || n < 0 || n > 70) {
      throw new Error("fib(n) requires an integer n between 0 and 70 (0-indexed: fib(0)=0, fib(1)=1, fib(2)=1, fib(3)=2, fib(4)=3, fib(5)=5).");
    }
    let a = 0;
    let b = 1;
    for (let i = 0; i < n; i++) {
      const next = a + b;
      a = b;
      b = next;
    }
    return a;
  }

  const MATH_FUNCTIONS = {
    exp: { exact: 1, fn: (x) => Math.exp(x) },
    ln: {
      exact: 1,
      fn: (x) => {
        if (x <= 0) throw new Error("ln(x) requires x > 0.");
        return Math.log(x);
      }
    },
    log: {
      exact: 1,
      fn: (x) => {
        if (x <= 0) throw new Error("log(x) requires x > 0 (natural log).");
        return Math.log(x);
      }
    },
    log10: {
      exact: 1,
      fn: (x) => {
        if (x <= 0) throw new Error("log10(x) requires x > 0.");
        return Math.log10(x);
      }
    },
    sqrt: {
      exact: 1,
      fn: (x) => {
        if (x < 0) throw new Error("sqrt(x) requires x >= 0.");
        return Math.sqrt(x);
      }
    },
    abs: { exact: 1, fn: (x) => Math.abs(x) },
    floor: { exact: 1, fn: (x) => Math.floor(x) },
    ceil: { exact: 1, fn: (x) => Math.ceil(x) },
    sin: { exact: 1, fn: (x) => Math.sin(x) },
    cos: { exact: 1, fn: (x) => Math.cos(x) },
    tan: { exact: 1, fn: (x) => Math.tan(x) },
    pow: { exact: 2, fn: (a, b) => Math.pow(a, b) },
    round: {
      min: 1,
      max: 2,
      fn: (x, d = 0) => {
        if (!Number.isInteger(d) || d < 0 || d > 12) {
          throw new Error("round(x, decimals) expects decimals to be an integer 0–12.");
        }
        const f = Math.pow(10, d);
        return Math.round(x * f) / f;
      }
    },
    fib: { exact: 1, fn: (n) => calcFib(n) },
    sum: { min: 1, fn: (...xs) => xs.reduce((a, b) => a + b, 0) },
    avg: { min: 1, fn: (...xs) => xs.reduce((a, b) => a + b, 0) / xs.length },
    mean: { min: 1, fn: (...xs) => xs.reduce((a, b) => a + b, 0) / xs.length },
    min: { min: 1, fn: (...xs) => Math.min(...xs) },
    max: { min: 1, fn: (...xs) => Math.max(...xs) }
  };

  function tokenizeMath(src) {
    const tokens = [];
    let i = 0;

    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }

      if (/[0-9.]/.test(ch)) {
        const start = i;
        let numStr = "";
        while (i < src.length && /[0-9.]/.test(src[i])) numStr += src[i++];
        if (i < src.length && (src[i] === "e" || src[i] === "E")) {
          const next = src[i + 1];
          const after = src[i + 2];
          if (
            /[0-9]/.test(next || "") ||
            ((next === "+" || next === "-") && /[0-9]/.test(after || ""))
          ) {
            numStr += src[i++];
            if (src[i] === "+" || src[i] === "-") numStr += src[i++];
            while (i < src.length && /[0-9]/.test(src[i])) numStr += src[i++];
          }
        }
        if (numStr === "." || numStr.split(".").length > 2) {
          throw new Error(`Invalid number '${numStr}' at position ${start}.`);
        }
        tokens.push({ type: "NUM", value: Number(numStr), pos: start });
        continue;
      }

      if (/[a-zA-Z_]/.test(ch)) {
        const start = i;
        let ident = "";
        while (i < src.length && /[a-zA-Z0-9_]/.test(src[i])) ident += src[i++];
        tokens.push({ type: "ID", value: ident.toLowerCase(), pos: start });
        continue;
      }

      if ("+-*/%^(),".includes(ch)) {
        tokens.push({ type: "OP", value: ch, pos: i });
        i++;
        continue;
      }

      throw new Error(`Unexpected character '${ch}' at position ${i}.`);
    }

    return tokens;
  }

  function evaluateMathExpression(expression) {
    if (typeof expression !== "string" || !expression.trim()) {
      throw new Error("Expression must be a non-empty string, e.g., 'sum(exp(0), exp(1), exp(1), exp(2), exp(3), exp(5))'.");
    }

    const tokens = tokenizeMath(expression.trim());
    if (tokens.length === 0) throw new Error("Expression contains no tokens.");
    let pos = 0;

    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];

    function parseExpr() {
      let left = parseTerm();
      while (peek()?.type === "OP" && (peek().value === "+" || peek().value === "-")) {
        const op = consume().value;
        const right = parseTerm();
        left = op === "+" ? left + right : left - right;
      }
      return left;
    }

    function parseTerm() {
      let left = parsePower();
      while (
        peek()?.type === "OP" &&
        (peek().value === "*" || peek().value === "/" || peek().value === "%")
      ) {
        const op = consume().value;
        const right = parsePower();
        if ((op === "/" || op === "%") && right === 0) {
          throw new Error("Division or modulo by zero is undefined.");
        }
        if (op === "*") left *= right;
        else if (op === "/") left /= right;
        else left %= right;
      }
      return left;
    }

    function parsePower() {
      const base = parseUnary();
      if (peek()?.type === "OP" && peek().value === "^") {
        consume();
        const exponent = parsePower();
        return Math.pow(base, exponent);
      }
      return base;
    }

    function parseUnary() {
      if (peek()?.type === "OP" && (peek().value === "+" || peek().value === "-")) {
        const op = consume().value;
        const val = parseUnary();
        return op === "-" ? -val : val;
      }
      return parsePrimary();
    }

    function parsePrimary() {
      const tok = peek();
      if (!tok) {
        throw new Error("Unexpected end of expression.");
      }

      if (tok.type === "NUM") {
        consume();
        return tok.value;
      }

      if (tok.type === "OP" && tok.value === "(") {
        consume();
        const val = parseExpr();
        if (peek()?.type !== "OP" || peek().value !== ")") {
          throw new Error(`Missing closing parenthesis ')' after position ${tok.pos}.`);
        }
        consume();
        return val;
      }

      if (tok.type === "ID") {
        consume();
        if (peek()?.type === "OP" && peek().value === "(") {
          const spec = MATH_FUNCTIONS[tok.value];
          if (!spec) {
            throw new Error(
              `Unknown function '${tok.value}'. Supported functions: ${Object.keys(MATH_FUNCTIONS).join(", ")}.`
            );
          }
          consume(); // "("
          const args = [];
          if (!(peek()?.type === "OP" && peek().value === ")")) {
            args.push(parseExpr());
            while (peek()?.type === "OP" && peek().value === ",") {
              consume();
              args.push(parseExpr());
            }
          }
          if (peek()?.type !== "OP" || peek().value !== ")") {
            throw new Error(`Missing closing ')' for function '${tok.value}'.`);
          }
          consume(); // ")"

          if (spec.exact !== undefined && args.length !== spec.exact) {
            throw new Error(`Function '${tok.value}' expects ${spec.exact} argument(s), got ${args.length}.`);
          }
          if (spec.min !== undefined && args.length < spec.min) {
            throw new Error(`Function '${tok.value}' requires at least ${spec.min} argument(s).`);
          }
          if (spec.max !== undefined && args.length > spec.max) {
            throw new Error(`Function '${tok.value}' accepts at most ${spec.max} argument(s).`);
          }

          return spec.fn(...args);
        }

        if (tok.value in MATH_CONSTANTS) {
          return MATH_CONSTANTS[tok.value];
        }

        throw new Error(
          `Unknown identifier '${tok.value}'. Constants: ${Object.keys(MATH_CONSTANTS).join(", ")}. Functions: ${Object.keys(MATH_FUNCTIONS).join(", ")}.`
        );
      }

      throw new Error(`Unexpected token '${tok.value}' at position ${tok.pos}.`);
    }

    const result = parseExpr();
    if (pos < tokens.length) {
      throw new Error(`Unexpected trailing token '${tokens[pos].value}' at position ${tokens[pos].pos}.`);
    }
    if (!Number.isFinite(result)) {
      throw new Error("Calculation resulted in Infinity or NaN (numeric overflow or invalid domain).");
    }
    return result;
  }

  /* ---------- Market Data & News Helpers ---------- */

  async function fetchYahooChart(symbol, range = "1mo") {
    const encoded = encodeURIComponent(symbol);
    const hosts = [
      `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=${range}&interval=1d`,
      `https://query2.finance.yahoo.com/v8/finance/chart/${encoded}?range=${range}&interval=1d`
    ];

    let lastError = null;
    for (const url of hosts) {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (res.status === 404) {
          const hint = TICKER_HINTS[symbol] ? ` ${TICKER_HINTS[symbol]}` : "";
          throw new Error(`Ticker '${symbol}' was not found on Yahoo Finance.${hint}`);
        }
        if (!res.ok) {
          lastError = new Error(`Yahoo Finance returned HTTP ${res.status}.`);
          continue;
        }
        const json = await res.json();
        const chartResult = json?.chart?.result?.[0];
        if (!chartResult) {
          const errDesc = json?.chart?.error?.description || "No chart data returned";
          const hint = TICKER_HINTS[symbol] ? ` ${TICKER_HINTS[symbol]}` : "";
          throw new Error(`${errDesc} for '${symbol}'.${hint}`);
        }
        return chartResult;
      } catch (err) {
        lastError = err;
        if (err.message.includes("not found") || err.message.includes("Try '^")) {
          throw err;
        }
      }
    }

    throw lastError || new Error("Unable to reach Yahoo Finance.");
  }

  function formatDateInTz(unixSec, tz = "America/New_York") {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(new Date(unixSec * 1000));
    } catch {
      return new Date(unixSec * 1000).toISOString().slice(0, 10);
    }
  }

  function round2(n) {
    return typeof n === "number" && Number.isFinite(n)
      ? Math.round(n * 100) / 100
      : null;
  }

  /* ---------- Tool Declarations (Canonical JSON Schema) ---------- */

  const TOOL_DEFINITIONS = [
    {
      name: "get_stock_price_history",
      description:
        "Fetch real current price and daily historical OHLCV bars for a stock, ETF, or market index from Yahoo Finance. Use this whenever asked about current stock prices, daily price movements, or linking news dates to stock moves. For indices use Yahoo symbols like '^GSPC' (S&P 500), '^NDX', '^VIX', or ETFs like 'SPY', 'QQQ'.",
      parameters: {
        type: "object",
        properties: {
          symbol: {
            type: "string",
            description: "Ticker symbol, e.g., 'NVDA', 'AAPL', 'SPY', 'MSFT', '^GSPC'."
          },
          range: {
            type: "string",
            enum: ["5d", "1mo", "3mo"],
            description: "Historical lookback window. Default '1mo'."
          }
        },
        required: ["symbol"]
      }
    },
    {
      name: "search_stock_news",
      description:
        "Search live news headlines via Google News RSS for a ticker, company, or topic over the last 1–30 days. Returns article publication dates (YYYY-MM-DD), headlines, sources, and URLs. Use this before correlating news dates with historical stock price moves.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search keywords, e.g., 'NVDA Nvidia' or 'Apple earnings'."
          },
          days: {
            type: "integer",
            description: "Lookback window in days (1 to 30). Default 30."
          },
          max_results: {
            type: "integer",
            description: "Maximum articles to return (1 to 15). Default 10."
          }
        },
        required: ["query"]
      }
    },
    {
      name: "safe_math_calculator",
      description:
        "Deterministic exact math evaluator (no LLM guessing). Always use this for arithmetic, percentages, averages, exponentials, logarithms, roots, and Fibonacci calculations. Supports: +, -, *, /, %, ^, parentheses, constants (pi, e), and functions: exp(x), ln(x), log(x), log10(x), sqrt(x), abs(x), round(x, d), floor(x), ceil(x), sin(x), cos(x), tan(x), pow(a, b), min(...), max(...), sum(...), avg(...), mean(...), fib(n) where fib is 0-indexed (fib(0)=0, fib(1)=1, fib(2)=1, fib(3)=2, fib(4)=3, fib(5)=5, fib(6)=8).",
      parameters: {
        type: "object",
        properties: {
          expression: {
            type: "string",
            description:
              "Mathematical expression to evaluate, e.g., 'sum(exp(fib(0)), exp(fib(1)), exp(fib(2)), exp(fib(3)), exp(fib(4)), exp(fib(5)))' or 'avg(2.14, -1.35, 0.88)'."
          }
        },
        required: ["expression"]
      }
    },
    {
      name: "set_price_alert",
      description:
        "Create a persistent background stock price alert monitored every 1 minute via Chrome alarms. Checks the real current price first, saves the alert rule, and triggers a desktop Chrome notification + badge alert when the price crosses above or below target_price.",
      parameters: {
        type: "object",
        properties: {
          symbol: {
            type: "string",
            description: "Ticker symbol to monitor, e.g., 'SPY', 'NVDA', 'AAPL'."
          },
          direction: {
            type: "string",
            enum: ["above", "below"],
            description: "Trigger when price crosses 'above' or 'below' target_price."
          },
          target_price: {
            type: "number",
            description: "Positive numeric target price threshold in the asset's currency."
          },
          note: {
            type: "string",
            description: "Optional short reminder note shown when the alert fires."
          }
        },
        required: ["symbol", "direction", "target_price"]
      }
    },
    {
      name: "save_research_to_vault",
      description:
        "Save a verified research finding, news-price table summary, or calculation result into TabMind's persistent Highlights Vault (visible under AI & Vault and exportable to Markdown).",
      parameters: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "Concise note title, e.g., 'NVDA 30-Day News vs Price Study'."
          },
          content: {
            type: "string",
            description: "Research summary or key findings to store."
          },
          url: {
            type: "string",
            description: "Optional source URL reference."
          }
        },
        required: ["title", "content"]
      }
    }
  ];

  /* ---------- Tool Execution Handlers ---------- */

  async function runGetStockPriceHistory(args = {}) {
    const raw = String(args.symbol || "").trim().toUpperCase();
    if (!raw || !/^[A-Z0-9.\-^]{1,10}$/.test(raw)) {
      return {
        ok: false,
        error: `Invalid ticker symbol '${args.symbol ?? ""}'. Use 1–10 alphanumeric characters (e.g., NVDA, SPY, AAPL, ^GSPC).`
      };
    }

    if (TICKER_HINTS[raw]) {
      return {
        ok: false,
        error: `Ambiguous or unsupported index alias '${raw}'. ${TICKER_HINTS[raw]}`
      };
    }

    const range = ["5d", "1mo", "3mo"].includes(args.range) ? args.range : "1mo";

    try {
      const chart = await fetchYahooChart(raw, range);
      const meta = chart.meta || {};
      const tz = meta.exchangeTimezoneName || "America/New_York";
      const timestamps = chart.timestamp || [];
      const quote = chart.indicators?.quote?.[0] || {};
      const bars = [];

      for (let i = 0; i < timestamps.length; i++) {
        const close = quote.close?.[i];
        const open = quote.open?.[i];
        if (typeof close !== "number") continue;

        const prevClose = bars.length > 0 ? bars[bars.length - 1].close : open;
        const changePct =
          typeof prevClose === "number" && prevClose > 0
            ? round2(((close - prevClose) / prevClose) * 100)
            : null;

        bars.push({
          date: formatDateInTz(timestamps[i], tz),
          open: round2(open),
          high: round2(quote.high?.[i]),
          low: round2(quote.low?.[i]),
          close: round2(close),
          change_pct: changePct,
          volume: quote.volume?.[i] ?? null
        });
      }

      if (bars.length === 0) {
        return {
          ok: false,
          error: `No trading bars returned for '${raw}' in range '${range}'.`
        };
      }

      const firstClose = bars[0].close;
      const lastClose = bars[bars.length - 1].close;
      const totalChangePct =
        firstClose > 0 ? round2(((lastClose - firstClose) / firstClose) * 100) : null;

      return {
        ok: true,
        symbol: meta.symbol || raw,
        exchange: meta.exchangeName || "N/A",
        currency: meta.currency || "USD",
        timezone: tz,
        current_price: round2(meta.regularMarketPrice ?? lastClose),
        range,
        total_change_pct: totalChangePct,
        trading_days_returned: bars.length,
        daily_bars: bars.slice(-30)
      };
    } catch (err) {
      return {
        ok: false,
        error: `Stock price lookup failed: ${err.message}`
      };
    }
  }

  async function runSearchStockNews(args = {}) {
    const query = String(args.query || "").trim();
    if (!query) {
      return {
        ok: false,
        error: "Parameter 'query' is required. Provide a company name or ticker such as 'NVDA Nvidia' or 'Apple'."
      };
    }

    const days = args.days === undefined ? 30 : Number(args.days);
    if (!Number.isFinite(days) || days < 1 || days > 30) {
      return {
        ok: false,
        error: `Parameter 'days' must be a number between 1 and 30 (received '${args.days}').`
      };
    }

    const maxResults = args.max_results === undefined ? 10 : Math.floor(Number(args.max_results));
    if (!Number.isFinite(maxResults) || maxResults < 1 || maxResults > 15) {
      return {
        ok: false,
        error: `Parameter 'max_results' must be an integer between 1 and 15 (received '${args.max_results}').`
      };
    }

    const fullQuery = `${query} when:${Math.round(days)}d`;
    const feedUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(fullQuery)}&hl=en-US&gl=US&ceid=US:en`;

    try {
      const res = await fetch(feedUrl, { cache: "no-store" });
      if (!res.ok) {
        return {
          ok: false,
          error: `Google News RSS returned HTTP ${res.status}. Retry in a moment or simplify query.`
        };
      }

      const xmlText = await res.text();
      const xmlDoc = new DOMParser().parseFromString(xmlText, "text/xml");
      if (xmlDoc.querySelector("parsererror")) {
        return {
          ok: false,
          error: "Could not parse Google News RSS XML response."
        };
      }

      const items = Array.from(xmlDoc.querySelectorAll("item")).slice(0, maxResults);
      const articles = items.map((item) => {
        const rawTitle = item.querySelector("title")?.textContent || "";
        const source = item.querySelector("source")?.textContent || "";
        const pubDateRaw = item.querySelector("pubDate")?.textContent || "";
        const url = item.querySelector("link")?.textContent || "";
        const parsedDate = new Date(pubDateRaw);
        const date = Number.isNaN(parsedDate.getTime())
          ? pubDateRaw
          : parsedDate.toISOString().slice(0, 10);

        const suffix = source ? ` - ${source}` : "";
        const title = suffix && rawTitle.endsWith(suffix)
          ? rawTitle.slice(0, -suffix.length).trim()
          : rawTitle.trim();

        return { date, title, source, url };
      });

      if (articles.length === 0) {
        return {
          ok: true,
          query,
          window_days: Math.round(days),
          count: 0,
          articles: [],
          note: `No news articles matched '${query}' in the past ${Math.round(days)} days. Try searching the company's full name.`
        };
      }

      return {
        ok: true,
        query,
        window_days: Math.round(days),
        count: articles.length,
        articles
      };
    } catch (err) {
      return {
        ok: false,
        error: `Google News RSS search failed: ${err.message}`
      };
    }
  }

  async function runSafeMathCalculator(args = {}) {
    try {
      const value = evaluateMathExpression(args.expression);
      return {
        ok: true,
        expression: args.expression,
        result: value,
        rounded_6dp: Math.round(value * 1_000_000) / 1_000_000
      };
    } catch (err) {
      return {
        ok: false,
        error: `Math evaluation error: ${err.message}`
      };
    }
  }

  async function runSetPriceAlert(args = {}) {
    const symbol = String(args.symbol || "").trim().toUpperCase();
    const direction = String(args.direction || "").trim().toLowerCase();
    const targetPrice = Number(args.target_price);
    const note = String(args.note || "").trim().slice(0, 120);

    if (direction !== "above" && direction !== "below") {
      return {
        ok: false,
        error: `Parameter 'direction' must be 'above' or 'below' (received '${args.direction}').`
      };
    }
    if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
      return {
        ok: false,
        error: `Parameter 'target_price' must be a positive number (received '${args.target_price}').`
      };
    }

    // Verify ticker exists and capture live baseline price
    const quoteCheck = await runGetStockPriceHistory({ symbol, range: "5d" });
    if (!quoteCheck.ok) {
      return quoteCheck;
    }

    const currentPrice = quoteCheck.current_price;
    const alreadyCrossed =
      (direction === "above" && currentPrice >= targetPrice) ||
      (direction === "below" && currentPrice <= targetPrice);

    const alert = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      symbol: quoteCheck.symbol,
      direction,
      targetPrice: round2(targetPrice),
      currentPrice,
      currency: quoteCheck.currency,
      note,
      createdAt: Date.now(),
      triggered: false,
      triggeredPrice: null,
      triggeredAt: null
    };

    const { priceAlerts = [] } = await chrome.storage.local.get("priceAlerts");
    priceAlerts.unshift(alert);
    await chrome.storage.local.set({ priceAlerts: priceAlerts.slice(0, 30) });

    try {
      await chrome.runtime.sendMessage({ type: "SYNC_ALERT_ALARM" });
    } catch {
      // Service worker will sync on next wake
    }

    return {
      ok: true,
      alert_id: alert.id,
      symbol: alert.symbol,
      direction: alert.direction,
      target_price: alert.targetPrice,
      current_price: currentPrice,
      already_crossed: alreadyCrossed,
      check_interval_minutes: 1,
      message: alreadyCrossed
        ? `Alert saved for ${alert.symbol} (${direction} $${alert.targetPrice}). Note: current price ($${currentPrice}) already meets this condition and will trigger on the next check.`
        : `Alert active: watching ${alert.symbol} every 1 minute for price ${direction} $${alert.targetPrice} (currently $${currentPrice}).`
    };
  }

  async function runSaveResearchToVault(args = {}) {
    const title = String(args.title || "").trim();
    const content = String(args.content || "").trim();
    const url = String(args.url || "chrome-extension://tabmind/agent").trim();

    if (!title || !content) {
      return {
        ok: false,
        error: "Both 'title' and 'content' are required non-empty strings to save into TabMind Vault."
      };
    }

    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title: title.slice(0, 140),
      text: content.slice(0, 3000),
      url,
      createdAt: Date.now()
    };

    const { highlights = [] } = await chrome.storage.local.get("highlights");
    highlights.unshift(entry);
    const updated = highlights.slice(0, 250);
    await chrome.storage.local.set({ highlights: updated });

    return {
      ok: true,
      saved_id: entry.id,
      title: entry.title,
      total_vault_items: updated.length,
      message: "Saved to TabMind Highlights Vault (view under AI & Vault tab)."
    };
  }

  const EXECUTORS = {
    get_stock_price_history: runGetStockPriceHistory,
    search_stock_news: runSearchStockNews,
    safe_math_calculator: runSafeMathCalculator,
    set_price_alert: runSetPriceAlert,
    save_research_to_vault: runSaveResearchToVault
  };

  async function executeTool(name, args) {
    const fn = EXECUTORS[name];
    if (!fn) {
      return {
        ok: false,
        error: `Unknown tool '${name}'. Available tools: ${Object.keys(EXECUTORS).join(", ")}.`
      };
    }
    try {
      return await fn(args || {});
    } catch (err) {
      return {
        ok: false,
        error: `Unexpected error inside tool '${name}': ${err.message}`
      };
    }
  }

  return {
    TOOL_DEFINITIONS,
    executeTool
  };
})();