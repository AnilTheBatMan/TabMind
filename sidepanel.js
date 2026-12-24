let selectedFocusMins = 25;
let timerInterval = null;
let lastBenchmarkMarkdown = "";

/* ---------- Navigation ---------- */

document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(btn.dataset.tab).classList.add("active");
  });
});

/* ---------- Tab Metrics & Workspaces ---------- */

async function refreshTabStats() {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  document.getElementById("open-tabs-count").textContent = tabs.length;

  const seen = new Set();
  let dups = 0;
  for (const t of tabs) {
    if (!t.url) continue;
    const key = t.url.split("#")[0];
    if (seen.has(key)) dups++;
    else seen.add(key);
  }
  document.getElementById("dup-tabs-count").textContent = dups;
}

async function renderWorkspaces() {
  const container = document.getElementById("workspaces-list");
  const { workspaces = [] } = await chrome.storage.local.get("workspaces");
  container.textContent = "";

  if (workspaces.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No saved workspaces yet.";
    container.appendChild(empty);
    return;
  }

  workspaces.forEach((ws) => {
    const card = document.createElement("div");
    card.className = "list-item";

    const top = document.createElement("div");
    top.className = "item-top";

    const title = document.createElement("span");
    title.className = "item-title";
    title.textContent = ws.name;

    const count = document.createElement("span");
    count.className = "badge";
    count.textContent = `${ws.tabs.length} tabs`;

    top.append(title, count);

    const actions = document.createElement("div");
    actions.className = "item-actions";

    const restoreBtn = document.createElement("button");
    restoreBtn.className = "mini-btn";
    restoreBtn.textContent = "Restore Group";
    restoreBtn.addEventListener("click", async () => {
      await chrome.runtime.sendMessage({ type: "RESTORE_WORKSPACE", id: ws.id });
      refreshTabStats();
    });

    const delBtn = document.createElement("button");
    delBtn.className = "mini-btn del";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", async () => {
      const updated = workspaces.filter((item) => item.id !== ws.id);
      await chrome.storage.local.set({ workspaces: updated });
      renderWorkspaces();
    });

    actions.append(restoreBtn, delBtn);
    card.append(top, actions);
    container.appendChild(card);
  });
}

document.getElementById("btn-auto-group").addEventListener("click", async () => {
  const res = await chrome.runtime.sendMessage({ type: "AUTO_GROUP_TABS" });
  document.getElementById("tabs-feedback").textContent =
    `Organized ${res?.tabCount || 0} tabs into ${res?.groupsCreated || 0} color-coded groups.`;
  refreshTabStats();
});

document.getElementById("btn-close-dups").addEventListener("click", async () => {
  const res = await chrome.runtime.sendMessage({ type: "CLOSE_DUPLICATES" });
  document.getElementById("tabs-feedback").textContent =
    res?.closedCount > 0
      ? `Closed ${res.closedCount} duplicate tab(s).`
      : "No duplicate tabs found.";
  refreshTabStats();
});

document.getElementById("btn-save-ws").addEventListener("click", async () => {
  const input = document.getElementById("workspace-name");
  const name = input.value.trim();
  const res = await chrome.runtime.sendMessage({ type: "SAVE_WORKSPACE", name });
  input.value = "";
  document.getElementById("tabs-feedback").textContent = `Saved ${res?.count || 0} tabs.`;
  renderWorkspaces();
});

/* ---------- Streaming Structured JSON Summarizer ---------- */

function setStreamStatus(text, tone = "info") {
  const bar = document.getElementById("stream-status-bar");
  bar.textContent = text;
  bar.className = `status-bar ${tone}`;
}

function renderValidatedSummary(result) {
  const box = document.getElementById("summary-output");
  box.textContent = "";

  if (!result.success || !result.data) {
    const errP = document.createElement("p");
    errP.className = "muted";
    errP.textContent = `Schema validation failed after retry: ${result.finalError || "Unknown error"}`;
    box.appendChild(errP);
    return;
  }

  const d = result.data;

  const chips = document.createElement("div");
  chips.className = "meta-chips";

  [
    d.category,
    `Sentiment: ${d.sentiment}`,
    `TTFT: ${result.ttftMs}ms`,
    `Total: ${result.latencyMs}ms`,
    `$${result.costUsd.toFixed(6)}`
  ].forEach((label) => {
    const span = document.createElement("span");
    span.className = "badge";
    span.textContent = label;
    chips.appendChild(span);
  });

  const heading = document.createElement("h3");
  heading.style.fontSize = "13px";
  heading.style.marginBottom = "8px";
  heading.textContent = d.title;

  const ul = document.createElement("ul");
  ul.className = "summary-list";
  d.takeaways.forEach((item) => {
    const li = document.createElement("li");
    li.textContent = item;
    ul.appendChild(li);
  });

  const actionDiv = document.createElement("div");
  actionDiv.className = "action-callout";
  const strong = document.createElement("strong");
  strong.textContent = "Next action: ";
  actionDiv.append(strong, document.createTextNode(d.action_item));

  box.append(chips, heading, ul, actionDiv);
}

function withTimeout(promise, ms, message) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms))
  ]);
}

async function extractTabTextDirect(tab) {
  const errors = [];

  try {
    const contentRes = await withTimeout(
      chrome.tabs.sendMessage(tab.id, { type: "EXTRACT_PAGE_CONTENT" }),
      2500,
      "content.js timeout"
    );
    if (contentRes?.text) return contentRes;
    errors.push("content.js returned empty text");
  } catch (err) {
    errors.push(`content.js: ${err.message}`);
  }

  try {
    const bgRes = await withTimeout(
      chrome.runtime.sendMessage({ type: "EXTRACT_TAB_TEXT", tabId: tab.id }),
      3000,
      "background executeScript timeout"
    );
    if (bgRes?.ok && bgRes.data?.text) return bgRes.data;
    errors.push(`bg executeScript: ${bgRes?.error || "no data"}`);
  } catch (err) {
    errors.push(`background: ${err.message}`);
  }

  if (chrome.scripting) {
    try {
      const results = await withTimeout(
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            const container =
              document.querySelector("article") ||
              document.querySelector("main") ||
              document.body;
            const paragraphs = Array.from(container.querySelectorAll("p"))
              .map((p) => (p.innerText || p.textContent || "").replace(/\s+/g, " ").trim())
              .filter((t) => t.length >= 40);
            const fullText =
              paragraphs.length > 0
                ? paragraphs.join("\n\n")
                : (container.innerText || "").replace(/\s+/g, " ").trim().slice(0, 6000);
            const wordCount = fullText.split(/\s+/).filter(Boolean).length;
            return {
              title: document.title || "Untitled Page",
              url: location.href,
              wordCount,
              readMinutes: Math.max(1, Math.round(wordCount / 220)),
              text: fullText.slice(0, 12000)
            };
          }
        }),
        3000,
        "direct executeScript timeout"
      );
      if (results?.[0]?.result?.text) return results[0].result;
      errors.push("direct executeScript returned empty text");
    } catch (err) {
      errors.push(`direct executeScript: ${err.message}`);
    }
  } else {
    errors.push("chrome.scripting unavailable");
  }

  throw new Error(`Could not read tab (${errors.join(" | ")})`);
}

document.getElementById("btn-summarize").addEventListener("click", async () => {
  const btn = document.getElementById("btn-summarize");
  const rawEl = document.getElementById("stream-raw-output");
  const box = document.getElementById("summary-output");
  const badge = document.getElementById("read-time-badge");

  const modelId = document.getElementById("active-model-select").value;
  const simulateFailureOnce = document.getElementById("simulate-error-toggle").checked;

  btn.disabled = true;
  rawEl.textContent = "";
  rawEl.classList.remove("hidden");
  box.textContent = "Waiting for validated JSON...";
  setStreamStatus("Step 1/3: Reading active tab...", "info");

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) {
      setStreamStatus("Open a standard article webpage (http/https) to summarize.", "err");
      box.textContent = "No supported webpage active.";
      return;
    }

    const extracted = await withTimeout(
      extractTabTextDirect(tab),
      10000,
      "Timed out reading this tab. Refresh the article page and try again."
    );

    if (!extracted?.text || extracted.text.length < 80) {
      setStreamStatus("Not enough readable article text on this page. Open a full article.", "err");
      box.textContent = "Not enough readable text found.";
      return;
    }

    badge.textContent = `${extracted.readMinutes} min read`;
    badge.classList.remove("hidden");
    setStreamStatus("Step 2/3: Checking API key...", "info");

    const keys = await chrome.storage.local.get(["geminiApiKey", "claudeApiKey"]);
    const result = await window.TabMindLLM.runStructuredTaskWithRetry({
      modelId,
      keys,
      title: extracted.title,
      text: extracted.text,
      simulateFailureOnce,
      onStatus: (msg) => {
        const tone = msg.startsWith("Validation failed") ? "warn" : "info";
        setStreamStatus(msg, tone);
        if (tone === "warn") rawEl.textContent += "\n\n--- RETRYING WITH ERROR FEEDBACK ---\n\n";
      },
      onChunk: (delta) => {
        rawEl.textContent += delta;
        rawEl.scrollTop = rawEl.scrollHeight;
      }
    });

    if (result.success && !result.retried) {
      setStreamStatus(
        `Valid JSON on 1st pass (${result.modelLabel} • ${result.latencyMs}ms • $${result.costUsd.toFixed(6)})`,
        "ok"
      );
    } else if (result.success && result.retried) {
      setStreamStatus(
        `1st pass failed ("${result.retryError}") -> Recovered on retry! (${result.latencyMs}ms)`,
        "warn"
      );
    } else {
      setStreamStatus(`Failed validation after retry: ${result.finalError}`, "err");
    }

    renderValidatedSummary(result);
  } catch (err) {
    setStreamStatus(err.message || "Unexpected error while summarizing.", "err");
    box.textContent = "Unable to complete request.";
  } finally {
    btn.disabled = false;
  }
});

/* ---------- Session 3: Agentic AI Runner & Reasoning Chain UI ---------- */

function setAgentSummary(text, tone = "info") {
  const bar = document.getElementById("agent-summary-bar");
  bar.textContent = text;
  bar.className = `status-bar ${tone}`;
}

function appendTraceCard(evt) {
  const trace = document.getElementById("agent-trace");
  const card = document.createElement("div");

  const head = document.createElement("div");
  head.className = "trace-head";

  const label = document.createElement("span");
  const meta = document.createElement("span");

  if (evt.type === "query") {
    card.className = "trace-step query";
    label.textContent = `Query ${evt.step} → ${evt.modelLabel}`;
    meta.textContent = `History: ${evt.historyLength} msg(s)`;
    head.append(label, meta);
    card.appendChild(head);
    const body = document.createElement("p");
    body.className = "muted";
    body.textContent = "Sending full conversation + tool schemas to LLM...";
    card.appendChild(body);
  } else if (evt.type === "thought") {
    card.className = "trace-step thought";
    label.textContent = `Step ${evt.step} • Model Thought`;
    head.append(label, meta);
    const body = document.createElement("p");
    body.textContent = evt.text.slice(0, 600);
    card.append(head, body);
  } else if (evt.type === "llm_text") {
    card.className = "trace-step query";
    label.textContent = `Step ${evt.step} • LLM Response`;
    head.append(label, meta);
    const body = document.createElement("p");
    body.textContent = evt.text;
    card.append(head, body);
  } else if (evt.type === "tool_call") {
    card.className = "trace-step tool-call";
    label.textContent = `Step ${evt.step} • Tool Call: ${evt.name}`;
    meta.textContent = evt.callId ? `#${evt.callId.slice(0, 6)}` : "invoke";
    head.append(label, meta);
    const pre = document.createElement("pre");
    pre.className = "trace-json";
    pre.textContent = JSON.stringify(evt.args, null, 2);
    card.append(head, pre);
  } else if (evt.type === "tool_result") {
    card.className = evt.ok ? "trace-step tool-ok" : "trace-step tool-err";
    label.textContent = evt.ok
      ? `Step ${evt.step} • Tool Result: ${evt.name}`
      : `Step ${evt.step} • Tool Error: ${evt.name}`;
    meta.textContent = `${evt.durationMs}ms`;
    head.append(label, meta);
    card.appendChild(head);

    if (!evt.ok && evt.result?.error) {
      const errP = document.createElement("p");
      errP.style.color = "#fca5a5";
      errP.textContent = evt.result.error;
      card.appendChild(errP);
    }

    const details = document.createElement("details");
    details.className = "trace-details";
    details.open = !evt.ok || JSON.stringify(evt.result).length < 480;
    const summary = document.createElement("summary");
    summary.textContent = "View raw JSON result";
    const pre = document.createElement("pre");
    pre.className = "trace-json";
    pre.textContent = JSON.stringify(evt.result, null, 2);
    details.append(summary, pre);
    card.appendChild(details);
  } else if (evt.type === "final") {
    card.className = "trace-step final";
    label.textContent = `Final Answer (${evt.totalSteps} LLM turn(s))`;
    meta.textContent = `${evt.totalToolCalls} tool(s)`;
    head.append(label, meta);
    const body = document.createElement("div");
    body.className = "trace-final-text";
    body.textContent = evt.text;
    card.append(head, body);
  }

  trace.appendChild(card);
  trace.scrollTop = trace.scrollHeight;
}

document.querySelectorAll(".agent-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.getElementById("agent-prompt").value = chip.dataset.prompt;
  });
});

document.getElementById("btn-clear-agent").addEventListener("click", () => {
  const trace = document.getElementById("agent-trace");
  trace.textContent = "";
  const p = document.createElement("p");
  p.className = "muted";
  p.textContent = "Trace cleared. Enter a task above and click Run Agent Loop.";
  trace.appendChild(p);
  document.getElementById("agent-step-badge").textContent = "Idle";
  document.getElementById("agent-summary-bar").className = "status-bar hidden";
});

document.getElementById("btn-run-agent").addEventListener("click", async () => {
  const btn = document.getElementById("btn-run-agent");
  const promptEl = document.getElementById("agent-prompt");
  const trace = document.getElementById("agent-trace");
  const stepBadge = document.getElementById("agent-step-badge");

  const goal = promptEl.value.trim();
  if (!goal) {
    setAgentSummary("Enter a task or click one of the preset chips first.", "warn");
    return;
  }

  const modelId = document.getElementById("agent-model-select").value;
  const keys = await chrome.storage.local.get(["geminiApiKey", "claudeApiKey"]);

  btn.disabled = true;
  trace.textContent = "";
  stepBadge.textContent = "Running…";
  setAgentSummary("Starting multi-step agent loop...", "info");

  try {
    const res = await window.TabMindAgent.runAgentLoop({
      modelId,
      keys,
      goal,
      maxSteps: 6,
      onEvent: (evt) => {
        if (evt.type === "query") stepBadge.textContent = `Loop ${evt.step}`;
        appendTraceCard(evt);
      }
    });

    stepBadge.textContent = `Done (${res.totalSteps} turns)`;
    setAgentSummary(
      `Complete • ${res.totalSteps} LLM call(s) • ${res.totalToolCalls} tool call(s) • ${res.totalLatencyMs}ms • $${res.costUsd.toFixed(6)}`,
      "ok"
    );
    renderPriceAlerts();
  } catch (err) {
    stepBadge.textContent = "Error";
    setAgentSummary(err.message || "Agent execution failed.", "err");
  } finally {
    btn.disabled = false;
  }
});

/* ---------- Price Alerts Watcher UI ---------- */

async function renderPriceAlerts() {
  const container = document.getElementById("alerts-list");
  const { priceAlerts = [] } = await chrome.storage.local.get("priceAlerts");
  container.textContent = "";

  if (priceAlerts.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No active price alerts. Ask the Agent to set one!";
    container.appendChild(empty);
    return;
  }

  priceAlerts.forEach((alert) => {
    const card = document.createElement("div");
    card.className = "list-item";

    const top = document.createElement("div");
    top.className = "item-top";

    const title = document.createElement("span");
    title.className = "item-title";
    title.textContent = `${alert.symbol} ${alert.direction} $${alert.targetPrice}`;

    const badge = document.createElement("span");
    badge.className = alert.triggered ? "badge alert-badge-hit" : "badge alert-badge-ok";
    badge.textContent = alert.triggered
      ? `Triggered @ $${alert.triggeredPrice}`
      : `Live: $${alert.currentPrice ?? "—"}`;

    top.append(title, badge);

    const actions = document.createElement("div");
    actions.className = "item-actions";

    const delBtn = document.createElement("button");
    delBtn.className = "mini-btn del";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", async () => {
      const updated = priceAlerts.filter((a) => a.id !== alert.id);
      await chrome.storage.local.set({ priceAlerts: updated });
      await chrome.runtime.sendMessage({ type: "SYNC_ALERT_ALARM" });
      renderPriceAlerts();
    });

    actions.appendChild(delBtn);
    card.append(top, actions);
    container.appendChild(card);
  });
}

document.getElementById("btn-check-alerts").addEventListener("click", async () => {
  const fb = document.getElementById("alerts-feedback");
  fb.textContent = "Checking live prices...";
  const res = await chrome.runtime.sendMessage({ type: "CHECK_ALERTS_NOW" });
  fb.textContent = `Checked ${res?.checked || 0} active alert(s), triggered ${res?.triggered || 0}.`;
  renderPriceAlerts();
});

/* ---------- 2-Model Baseline Benchmark ---------- */

function buildMarkdownTable(rows) {
  const header = [
    "| Model | Tasks | Success Rate | 1st-Pass Valid JSON | Final Valid JSON | Avg TTFT (ms) | Avg Latency (ms) | Total Cost (USD) |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |"
  ];
  const body = rows.map(
    (r) =>
      `| ${r.label} | ${r.total} | ${r.successPct}% (${r.successCount}/${r.total}) | ${r.firstPassPct}% | ${r.finalValidPct}% | ${r.avgTtftMs} | ${r.avgLatencyMs} | $${r.totalCost.toFixed(6)} |`
  );
  return [...header, ...body].join("\n");
}

function renderBenchmarkTable(rows) {
  const wrap = document.getElementById("benchmark-table-wrap");
  wrap.textContent = "";

  const table = document.createElement("table");
  table.className = "bench-table";

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  ["Model", "Success", "Valid JSON", "Avg ms", "Cost"].forEach((h) => {
    const th = document.createElement("th");
    th.textContent = h;
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);

  const tbody = document.createElement("tbody");
  rows.forEach((r) => {
    const tr = document.createElement("tr");
    [
      r.label,
      `${r.successPct}%`,
      `${r.firstPassPct}% / ${r.finalValidPct}%`,
      `${r.avgLatencyMs}`,
      `$${r.totalCost.toFixed(5)}`
    ].forEach((val) => {
      const td = document.createElement("td");
      td.textContent = val;
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });

  table.append(thead, tbody);
  wrap.appendChild(table);
}

document.getElementById("btn-run-benchmark").addEventListener("click", async () => {
  const btn = document.getElementById("btn-run-benchmark");
  const statusEl = document.getElementById("benchmark-status");
  const copyBtn = document.getElementById("btn-copy-md");

  const modelA = document.getElementById("bench-model-a").value;
  const modelB = document.getElementById("bench-model-b").value;

  if (modelA === modelB) {
    statusEl.textContent = "Select two different models to compare.";
    return;
  }

  const keys = await chrome.storage.local.get(["geminiApiKey", "claudeApiKey"]);
  const tasks = window.TabMindLLM.BASELINE_TASKS;
  const resultsSummary = [];

  btn.disabled = true;
  copyBtn.classList.add("hidden");

  try {
    for (const modelId of [modelA, modelB]) {
      const meta = window.TabMindLLM.MODEL_CATALOG[modelId];
      let successCount = 0;
      let firstPassCount = 0;
      let finalValidCount = 0;
      let sumLatency = 0;
      let sumTtft = 0;
      let totalCost = 0;

      for (let i = 0; i < tasks.length; i++) {
        const t = tasks[i];
        statusEl.textContent = `Running ${meta.label} — Task ${i + 1}/${tasks.length} (${t.id})...`;
        try {
          const res = await window.TabMindLLM.runStructuredTaskWithRetry({
            modelId,
            keys,
            title: t.title,
            text: t.text
          });
          if (res.success) {
            successCount++;
            finalValidCount++;
          }
          if (res.firstPassValid) firstPassCount++;
          sumLatency += res.latencyMs;
          sumTtft += res.ttftMs;
          totalCost += res.costUsd;
        } catch (err) {
          statusEl.textContent = `Error on ${meta.label} (${t.id}): ${err.message}`;
          btn.disabled = false;
          return;
        }
      }

      resultsSummary.push({
        label: meta.label,
        total: tasks.length,
        successCount,
        successPct: Math.round((successCount / tasks.length) * 100),
        firstPassPct: Math.round((firstPassCount / tasks.length) * 100),
        finalValidPct: Math.round((finalValidCount / tasks.length) * 100),
        avgTtftMs: Math.round(sumTtft / tasks.length),
        avgLatencyMs: Math.round(sumLatency / tasks.length),
        totalCost
      });
    }

    renderBenchmarkTable(resultsSummary);
    lastBenchmarkMarkdown = buildMarkdownTable(resultsSummary);
    copyBtn.classList.remove("hidden");
    statusEl.textContent = "Benchmark complete! Click 'Copy Markdown' to paste into your repo README.";
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-copy-md").addEventListener("click", async () => {
  if (!lastBenchmarkMarkdown) return;
  await navigator.clipboard.writeText(lastBenchmarkMarkdown);
  document.getElementById("benchmark-status").textContent = "Copied Markdown table to clipboard!";
});

/* ---------- Highlights Vault & Markdown Export ---------- */

async function renderHighlights(query = "") {
  const container = document.getElementById("highlights-list");
  const { highlights = [] } = await chrome.storage.local.get("highlights");
  const q = query.trim().toLowerCase();

  const filtered = q
    ? highlights.filter(
      (h) =>
        h.text.toLowerCase().includes(q) ||
        (h.title || "").toLowerCase().includes(q)
    )
    : highlights;

  container.textContent = "";

  if (filtered.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = q ? "No matching highlights." : "No saved highlights yet.";
    container.appendChild(empty);
    return;
  }

  filtered.forEach((item) => {
    const card = document.createElement("div");
    card.className = "list-item";

    const link = document.createElement("a");
    link.className = "item-title";
    link.href = item.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = item.title;

    const quote = document.createElement("p");
    quote.className = "item-quote";
    quote.textContent = item.text;

    const actions = document.createElement("div");
    actions.className = "item-actions";

    const delBtn = document.createElement("button");
    delBtn.className = "mini-btn del";
    delBtn.textContent = "Remove";
    delBtn.addEventListener("click", async () => {
      const updated = highlights.filter((h) => h.id !== item.id);
      await chrome.storage.local.set({ highlights: updated });
      renderHighlights(document.getElementById("vault-search").value);
    });

    actions.appendChild(delBtn);
    card.append(link, quote, actions);
    container.appendChild(card);
  });
}

document.getElementById("vault-search").addEventListener("input", (e) => {
  renderHighlights(e.target.value);
});

document.getElementById("btn-export-md").addEventListener("click", async () => {
  const { highlights = [] } = await chrome.storage.local.get("highlights");
  if (highlights.length === 0) return;

  const lines = ["# TabMind Highlights Vault", ""];
  highlights.forEach((h) => {
    lines.push(`## [${h.title}](${h.url})`);
    lines.push(`> ${h.text}`);
    lines.push("");
  });

  const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "tabmind-highlights.md";
  a.click();
  URL.revokeObjectURL(url);
});

/* ---------- Focus Mode UI ---------- */

function formatClock(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const s = String(totalSec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

async function syncFocusUi() {
  const { focusState, focusStats } = await chrome.storage.local.get([
    "focusState",
    "focusStats"
  ]);

  const pill = document.getElementById("focus-pill");
  const display = document.getElementById("timer-display");
  const statsText = document.getElementById("focus-stats-text");

  statsText.textContent = `Completed sprints: ${focusStats?.completedSessions || 0} (${focusStats?.totalMinutes || 0} mins)`;

  if (focusState?.active && focusState.endTime) {
    const remaining = focusState.endTime - Date.now();
    if (remaining > 0) {
      pill.classList.remove("hidden");
      display.textContent = formatClock(remaining);
    } else {
      pill.classList.add("hidden");
      display.textContent = `${String(selectedFocusMins).padStart(2, "0")}:00`;
    }
  } else {
    pill.classList.add("hidden");
    display.textContent = `${String(selectedFocusMins).padStart(2, "0")}:00`;
  }

  renderBlockedDomains(focusState?.blockedDomains || []);
}

function renderBlockedDomains(domains) {
  const container = document.getElementById("domains-list");
  container.textContent = "";

  domains.forEach((domain) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.appendChild(document.createTextNode(domain));

    const rm = document.createElement("button");
    rm.type = "button";
    rm.textContent = "×";
    rm.addEventListener("click", async () => {
      const { focusState } = await chrome.storage.local.get("focusState");
      const updated = {
        ...focusState,
        blockedDomains: (focusState.blockedDomains || []).filter((d) => d !== domain)
      };
      await chrome.storage.local.set({ focusState: updated });
      syncFocusUi();
    });

    chip.appendChild(rm);
    container.appendChild(chip);
  });
}

document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".preset-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    selectedFocusMins = Number(btn.dataset.mins);
    syncFocusUi();
  });
});

document.getElementById("btn-start-focus").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({
    type: "START_FOCUS",
    durationMins: selectedFocusMins
  });
  syncFocusUi();
});

document.getElementById("btn-stop-focus").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "STOP_FOCUS" });
  syncFocusUi();
});

document.getElementById("btn-add-domain").addEventListener("click", async () => {
  const input = document.getElementById("domain-input");
  const domain = input.value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!domain) return;

  const { focusState } = await chrome.storage.local.get("focusState");
  const set = new Set(focusState?.blockedDomains || []);
  set.add(domain);
  await chrome.storage.local.set({
    focusState: { ...(focusState || {}), blockedDomains: Array.from(set) }
  });
  input.value = "";
  syncFocusUi();
});

/* ---------- API Keys Storage ---------- */

document.getElementById("btn-save-key").addEventListener("click", async () => {
  const geminiApiKey = document.getElementById("gemini-key").value.trim();
  const claudeApiKey = document.getElementById("claude-key").value.trim();
  await chrome.storage.local.set({ geminiApiKey, claudeApiKey });
  document.getElementById("settings-feedback").textContent = "API keys saved locally.";
});

document.getElementById("btn-clear-key").addEventListener("click", async () => {
  document.getElementById("gemini-key").value = "";
  document.getElementById("claude-key").value = "";
  await chrome.storage.local.remove(["geminiApiKey", "claudeApiKey"]);
  document.getElementById("settings-feedback").textContent = "API keys cleared.";
});

/* ---------- Init & Live Storage Sync ---------- */

chrome.storage.onChanged.addListener((changes) => {
  if (changes.highlights) {
    renderHighlights(document.getElementById("vault-search").value);
  }
  if (changes.workspaces) renderWorkspaces();
  if (changes.focusState || changes.focusStats) syncFocusUi();
  if (changes.priceAlerts) renderPriceAlerts();
});

chrome.tabs.onCreated.addListener(refreshTabStats);
chrome.tabs.onRemoved.addListener(refreshTabStats);

document.addEventListener("DOMContentLoaded", async () => {
  refreshTabStats();
  renderWorkspaces();
  renderHighlights();
  renderPriceAlerts();
  syncFocusUi();

  const { geminiApiKey, claudeApiKey } = await chrome.storage.local.get([
    "geminiApiKey",
    "claudeApiKey"
  ]);
  if (geminiApiKey) document.getElementById("gemini-key").value = geminiApiKey;
  if (claudeApiKey) document.getElementById("claude-key").value = claudeApiKey;

  timerInterval = setInterval(syncFocusUi, 1000);
});

window.addEventListener("unload", () => clearInterval(timerInterval));