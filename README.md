# TabMind — Agentic Workspace, Streaming AI & Focus (Chrome Extension MV3)

TabMind is a Manifest V3 Chrome Side Panel extension built incrementally across three sessions:

1. **Session 1 — Productivity Extension:** One-click tab auto-grouping into color-coded Chrome Tab Groups, duplicate tab cleanup, save/restore workspaces, persistent webpage highlighter with Markdown export, and a Pomodoro Focus Shield.
2. **Session 2 — Streaming Structured LLM + Evals:** Server-Sent Events (SSE) token streaming with **Gemini Flash** and **Claude Haiku**, strict 5-field JSON Schema validation, single automatic retry with error feedback, and a built-in 2-model 5-task baseline benchmark.
3. **Session 3 — Agentic AI Multi-Step Loop (`v2.0.0`):** Autonomous tool-calling agent (up to 6 turns) carrying full conversation history, displaying the live reasoning chain and raw tool payloads in the Side Panel, executing **5 custom tools** with schema validation and self-correction errors, and polling live stock price alerts every minute via `chrome.alarms`.

---

## Project Structure

```text
tabmind-extension/
├── manifest.json       # MV3 permissions (tabs, tabGroups, sidePanel, scripting, alarms, notifications)
├── background.js       # Service worker: tab ops, context menu, Focus alarms, 1m price-watch watcher
├── content.js          # Persistent DOM highlighter, toast UI, Focus Shield overlay, page extractor
├── content.css         # Styles for injected highlights, toasts, and Focus Shield
├── llm_engine.js       # Session 2: SSE streaming, JSON Schema validator, 1-retry logic, 5-task eval
├── agent_tools.js      # Session 3: 5 custom tool definitions, JSON schemas, validators & handlers
├── agent_engine.js     # Session 3: Full-history multi-turn tool loop for Gemini & Claude
├── sidepanel.html      # 5-tab UI (Tabs | AI | Agent | Focus | Eval)
├── sidepanel.css       # Side Panel styling including Reasoning Chain trace cards
├── sidepanel.js        # UI controller, trace renderer, benchmark table export, storage sync
└── README.md
```

---

## Architecture & Multi-Step Agent Loop

TabMind's `agent_engine.js` runs an iterative loop (capped at `maxSteps = 6`). Every turn sends the **entire accumulated history**, system instructions, and tool declarations back to the model so it can observe tool results, catch validation errors, and self-correct.

```mermaid
sequenceDiagram
    participant U as User (Side Panel)
    participant A as agent_engine.js (Loop <= 6)
    participant LLM as Gemini / Claude API
    participant T as agent_tools.js (5 Tools)
    participant BG as background.js / Storage

    U->>A: Task prompt
    loop Turn 1..N (full history carried every turn)
        A->>LLM: System prompt + full contents/messages + tool schemas
        LLM-->>A: Model thoughts + tool call(s) OR final answer
        alt Tool call(s) requested
            A->>T: executeTool(name, args)
            opt Alert or Vault write
                T->>BG: Save rule / highlight + start 1m alarm
            end
            T-->>A: { ok: true/false, data or error }
            A->>U: Append trace cards (Query -> Call -> Result/Error)
        else No tool calls
            A->>U: Render final verified answer + turns/latency/cost
        end
    end
```

**History Preservation Rules:**
- **Gemini (`streamGenerateContent` / `generateContent`):** Appends the exact `candidate.content` object (preserving `thoughtSignature` and `functionCall.id`) to `contents`, then appends a `role: "user"` turn containing matching `functionResponse` parts (`id`, `name`, `response`).
- **Claude (`/v1/messages`):** Echoes assistant content blocks (`thinking`, `text`, `tool_use`) verbatim into `messages`, then appends a `role: "user"` turn with matching `tool_result` blocks (`tool_use_id`, JSON `content`, and `is_error: true` when `ok === false`).

---

## Custom Agent Tools & Schemas (`agent_tools.js`)

| Tool Name | Purpose | Required / Optional Parameters | Validation & Self-Correction Errors |
| :--- | :--- | :--- | :--- |
| **`get_stock_price_history`** | Fetches live price and daily OHLCV bars (`%` change) via Yahoo Finance `v8/finance/chart` (`query1` → `query2` fallback). | `symbol` *(string, req)*<br>`range` *(`"5d" \| "1mo" \| "3mo"`, opt, default `"1mo"`)* | Rejects malformed tickers (`^[A-Z0-9.\-^]{1,10}$`). Catches ambiguous index aliases (`SPX` → suggests `^GSPC` or `SPY`, `NDX` → `^NDX`/`QQQ`, `VIX` → `^VIX`, etc.) and returns Yahoo 404 hints so the LLM retries cleanly. |
| **`search_stock_news`** | Queries live Google News RSS for dated headlines over the past 1–30 days (`YYYY-MM-DD`, title, source, URL). | `query` *(string, req)*<br>`days` *(integer `1–30`, opt, default `30`)*<br>`max_results` *(integer `1–15`, opt, default `10`)* | Validates non-empty query, numeric range bounds (`1–30` days, `1–15` results), HTTP status, and XML parse errors. Returns a helpful empty-match note advising full company names. |
| **`safe_math_calculator`** | Deterministic CSP-safe recursive-descent math evaluator (zero `eval()` or `new Function()`). | `expression` *(string, req)* | Supports `+ - * / % ^ ( )`, `pi`, `e`, `exp`, `ln`, `log`, `log10`, `sqrt`, `abs`, `round(x, d)`, `floor`, `ceil`, `sin`, `cos`, `tan`, `pow(a, b)`, `min`, `max`, `sum`, `avg`, `mean`, and 0-indexed `fib(n)` (`0 <= n <= 70`). Reports division by zero, unknown functions/identifiers, bad arity, and overflow. |
| **`set_price_alert`** | Checks live price first, persists threshold rule in `chrome.storage.local`, and starts a 1-minute `tabmind-price-watch` alarm with OS notifications and `"!"` badge alert. | `symbol` *(string, req)*<br>`direction` *(`"above" \| "below"`, req)*<br>`target_price` *(number `> 0`, req)*<br>`note` *(string, opt, max 120 chars)* | Rejects invalid directions or non-positive targets, verifies ticker live via `get_stock_price_history`, and flags `already_crossed: true` if current price already satisfies the condition. |
| **`save_research_to_vault`** | Persists structured research findings into TabMind's Highlights Vault (max 250 items, exportable to `.md`). | `title` *(string, req)*<br>`content` *(string, req)*<br>`url` *(string, opt)* | Rejects blank `title` or `content` and returns saved ID plus updated Vault item count. |

---

## Verified Example Calculation (`safe_math_calculator`)

Because the assignment calls out exponential Fibonacci sums as a classic LLM hallucination trap, `safe_math_calculator` evaluates it deterministically:

- **0-indexed first 6 (`0, 1, 1, 2, 3, 5`):** `sum(exp(fib(0)), exp(fib(1)), exp(fib(2)), exp(fib(3)), exp(fib(4)), exp(fib(5)))`
  - Terms: `1.0000 + 2.7183 + 2.7183 + 7.3891 + 20.0855 + 148.4132`
  - **Exact Sum:** `182.3243`
- **1-indexed first 6 (`1, 1, 2, 3, 5, 8`):** `sum(exp(fib(1)), exp(fib(2)), exp(fib(3)), exp(fib(4)), exp(fib(5)), exp(fib(6)))`
  - **Exact Sum:** `3162.2823`

---

## Evaluation Results

### Single-Article Streaming Sample (Mashable, Dec 16, 2026)

| Model | Valid JSON (1st Pass) | TTFT (ms) | Total Latency (ms) | Est. Cost (USD) |
| :--- | :---: | :---: | :---: | :---: |
| Gemini 3.5 Flash-Lite | Yes | 7,431 | 7,825 | $0.000696 |
| Gemini 3.8 Flash | Yes | 6,364 | 7,519 | $0.004115 |

### 5-Task Baseline Benchmark (Session 2)

> Run **Eval → Run 5-Task Baseline on 2 Models**, click **Copy Markdown**, and replace the table below with the exported output.

| Model | Tasks | Success Rate | 1st-Pass Valid JSON | Final Valid JSON | Avg TTFT (ms) | Avg Latency (ms) | Total Cost (USD) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Gemini 3.5 Flash-Lite | 5 | *(run Eval tab)* | — | — | — | — | — |
| Gemini 3.8 Flash | 5 | *(run Eval tab)* | — | — | — | — | — |

---

## Local Setup & Security

1. Open `chrome://extensions/` and enable **Developer mode**.
2. Click **Load unpacked** and select `tabmind-extension/`.
3. Confirm **Site access** is set to **Allow on all sites** in **Details**.
4. Pin **TabMind**, open **Eval**, enter your **Gemini API key** (and optional **Claude API key**), and click **Save Keys**.
   - **Security note:** API keys are stored strictly in browser-local `chrome.storage.local` and are never written to any source file or committed to Git.

---

## Session 3 Built-In Demo Presets (`Agent` Tab)

1. **News ↔ Price:** Fetches 30-day NVDA news (`search_stock_news`) and daily price history (`get_stock_price_history`), notes weekends/holidays, computes the average `%` move (`safe_math_calculator`), and saves the summary to the Highlights Vault (`save_research_to_vault`).
2. **Fib Exp Sum:** Evaluates the sum of exponentials of the first 6 Fibonacci numbers using `safe_math_calculator`.
3. **Set Price Alert:** Queries SPY's live price, adds `$5` via `safe_math_calculator`, and registers a 1-minute background monitor (`set_price_alert`).
4. **Error + Retry:** Intentionally calls `get_stock_price_history` with `SPX` so the tool returns an actionable error recommending `^GSPC` / `SPY`, proving self-correction across Query 1 → Error → Query 2.