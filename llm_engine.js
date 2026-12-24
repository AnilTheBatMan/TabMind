window.TabMindLLM = (() => {
  const MODEL_CATALOG = {
    "gemini-3.5-flash-lite": {
      id: "gemini-3.5-flash-lite",
      label: "Gemini 3.5 Flash-Lite",
      provider: "gemini",
      inputPer1M: 0.30,
      outputPer1M: 2.50
    },
    "gemini-3.8-flash": {
      id: "gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      provider: "gemini",
      inputPer1M: 0.75,
      outputPer1M: 3.75
    },
    "claude-haiku-5-5": {
      id: "claude-haiku-5-5",
      label: "Claude Haiku 5.5",
      provider: "claude",
      inputPer1M: 0.10,
      outputPer1M: 0.50
    },
    "claude-haiku-4-5": {
      id: "claude-haiku-4-5",
      label: "Claude Haiku 4.5",
      provider: "claude",
      inputPer1M: 1.00,
      outputPer1M: 5.00
    }
  };

  const ALLOWED_CATEGORIES = [
    "Engineering",
    "Work",
    "Research",
    "News",
    "Finance",
    "Other"
  ];

  const ALLOWED_SENTIMENTS = ["positive", "neutral", "negative"];

  const SUMMARY_JSON_SCHEMA = {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string" },
      category: { type: "string", enum: ALLOWED_CATEGORIES },
      sentiment: { type: "string", enum: ALLOWED_SENTIMENTS },
      takeaways: {
        type: "array",
        items: { type: "string" },
        minItems: 3,
        maxItems: 5
      },
      action_item: { type: "string" }
    },
    required: ["title", "category", "sentiment", "takeaways", "action_item"]
  };

  const BASELINE_TASKS = [
    {
      id: "T1",
      title: "Kubernetes Workload-Aware Scheduling Release Notes",
      text: "Kubernetes 1.37 introduces workload-aware scheduling that groups pods belonging to distributed AI training jobs so clusters avoid partial allocation deadlocks. Cluster operators can define gang-scheduling policies directly in manifests, reducing idle GPU reservations by up to 28% during multi-node bursts. Teams upgrading from 1.35 should audit custom scheduler plugins before enabling the feature gate in production."
    },
    {
      id: "T2",
      title: "Federal Reserve Holds Rates Amid Cooling Core Services Inflation",
      text: "The Federal Open Market Committee held its benchmark rate steady while noting modest progress in shelter and core services disinflation. Equity futures rallied into the afternoon close as 10-year Treasury yields eased six basis points. Traders immediately repriced short-dated S&P 500 options volatility lower while shifting attention to next week's labor market revisions."
    },
    {
      id: "T3",
      title: "Postmortem: Regional DNS Resolver Latency Spike",
      text: "Between 14:10 and 14:42 UTC, upstream packet-core DNS forwarding experienced elevated NXDOMAIN retries after a malformed zone file bypassed pre-deploy linting. Automated health checks failed over secondary resolvers within four minutes, but stale negative-cache entries prolonged intermittent errors for mobile voice handoffs. Engineering added strict schema checks to the CI pipeline and capped negative TTLs at 30 seconds."
    },
    {
      id: "T4",
      title: "Quantizing 70B Models with AWQ vs FP8 on Single-Node GPUs",
      text: "Benchmarking 4-bit AWQ against FP8 on vLLM serving pipelines shows FP8 preserves near-lossless accuracy on structured JSON extraction while cutting memory bandwidth pressure almost in half. AWQ remains preferable when fitting larger context windows onto constrained VRAM, though throughput degrades slightly under high concurrency. Teams should benchmark schema adherence on their own prompts before switching quantization formats."
    },
    {
      id: "T5",
      title: "Quarterly Product Sync: Chrome Extension Onboarding Metrics",
      text: "Activation jumped 19% after moving the first-run setup into Chrome's native Side Panel instead of a modal popup. However, 34% of new users dropped off when asked for an API key before seeing a sample result. Next sprint will add an instant guided demo and clearer error banners when an API key hits rate limits."
    }
  ];

  function estimateCostUsd(modelId, inputTokens, outputTokens) {
    const model = MODEL_CATALOG[modelId];
    if (!model) return 0;
    return (
      (inputTokens / 1_000_000) * model.inputPer1M +
      (outputTokens / 1_000_000) * model.outputPer1M
    );
  }

  function validateSummaryJson(rawText) {
    const trimmed = (rawText || "").trim();
    if (!trimmed) {
      return { valid: false, error: "Empty response from model." };
    }

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return {
        valid: false,
        error: `Invalid JSON syntax: ${err.message}. Return raw JSON only with no markdown code fences.`
      };
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { valid: false, error: "Root JSON value must be an object." };
    }

    const errors = [];

    if (typeof parsed.title !== "string" || parsed.title.trim().length < 3) {
      errors.push("Field 'title' must be a non-empty string (at least 3 chars).");
    }

    if (!ALLOWED_CATEGORIES.includes(parsed.category)) {
      errors.push(
        `Field 'category' must be one of: ${ALLOWED_CATEGORIES.join(", ")}.`
      );
    }

    if (!ALLOWED_SENTIMENTS.includes(parsed.sentiment)) {
      errors.push(
        `Field 'sentiment' must be one of: ${ALLOWED_SENTIMENTS.join(", ")}.`
      );
    }

    if (
      !Array.isArray(parsed.takeaways) ||
      parsed.takeaways.length < 3 ||
      parsed.takeaways.length > 5 ||
      parsed.takeaways.some((t) => typeof t !== "string" || t.trim().length < 10)
    ) {
      errors.push(
        "Field 'takeaways' must be an array of 3 to 5 non-empty strings (each at least 10 chars)."
      );
    }

    if (
      typeof parsed.action_item !== "string" ||
      parsed.action_item.trim().length < 5
    ) {
      errors.push("Field 'action_item' must be a non-empty string.");
    }

    if (errors.length > 0) {
      return { valid: false, error: errors.join(" ") };
    }

    return { valid: true, data: parsed, error: null };
  }

  function buildPrompt({ title, text, retryContext, simulateBrokenAttempt }) {
    const schemaText = JSON.stringify(SUMMARY_JSON_SCHEMA);

    if (simulateBrokenAttempt) {
      return [
        "Summarize the article below in JSON with ONLY a 'title' field and a 'takeaways' array of 2 short items. Intentionally omit 'category', 'sentiment', and 'action_item'.",
        `Title: ${title}`,
        `Content:\n${text.slice(0, 7500)}`
      ].join("\n\n");
    }

    const base = [
      "Analyze the webpage below and return ONLY valid JSON matching this exact JSON Schema (no markdown fences, no commentary):",
      schemaText,
      `Title: ${title}`,
      `Content:\n${text.slice(0, 7500)}`
    ].join("\n\n");

    if (!retryContext) return base;

    return [
      base,
      "---",
      "Your previous response FAILED schema validation.",
      `Validation error: ${retryContext.error}`,
      `Previous invalid output:\n${retryContext.previousOutput.slice(0, 1200)}`,
      "Fix every error above and return ONLY valid JSON conforming strictly to the schema."
    ].join("\n\n");
  }

  async function streamGemini({ modelId, apiKey, prompt, enforceSchema, onChunk }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      modelId
    )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;

    const body = {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: enforceSchema
        ? {
            responseMimeType: "application/json",
            responseJsonSchema: SUMMARY_JSON_SCHEMA
          }
        : {}
    };

    const start = performance.now();
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`Gemini HTTP ${res.status}: ${errBody.slice(0, 180)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";
    let ttftMs = null;
    let inputTokens = 0;
    let outputTokens = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        try {
          const parsed = JSON.parse(payload);
          const parts = parsed?.candidates?.[0]?.content?.parts || [];
          for (const part of parts) {
            if (part.thought) continue;
            if (typeof part.text === "string" && part.text.length > 0) {
              if (ttftMs === null) ttftMs = Math.round(performance.now() - start);
              fullText += part.text;
              if (onChunk) onChunk(part.text, fullText);
            }
          }
          if (parsed.usageMetadata) {
            inputTokens = parsed.usageMetadata.promptTokenCount || inputTokens;
            const candOut = parsed.usageMetadata.candidatesTokenCount || 0;
            const thoughtOut = parsed.usageMetadata.thoughtsTokenCount || 0;
            outputTokens = candOut + thoughtOut || outputTokens;
          }
        } catch {
          // Ignore partial SSE chunk parse noise
        }
      }
    }

    return {
      rawText: fullText,
      ttftMs: ttftMs ?? Math.round(performance.now() - start),
      latencyMs: Math.round(performance.now() - start),
      inputTokens,
      outputTokens
    };
  }

  async function streamClaude({ modelId, apiKey, prompt, onChunk }) {
    const start = performance.now();
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: 700,
        stream: true,
        system:
          "You are a strict JSON generator. Return ONLY valid raw JSON matching the user's schema with no markdown fences or extra text.",
        messages: [{ role: "user", content: prompt }]
      })
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`Claude HTTP ${res.status}: ${errBody.slice(0, 180)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";
    let ttftMs = null;
    let inputTokens = 0;
    let outputTokens = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        try {
          const event = JSON.parse(payload);
          if (event.type === "message_start" && event.message?.usage) {
            inputTokens = event.message.usage.input_tokens || 0;
          } else if (
            event.type === "content_block_delta" &&
            event.delta?.type === "text_delta"
          ) {
            const delta = event.delta.text || "";
            if (delta.length > 0) {
              if (ttftMs === null) ttftMs = Math.round(performance.now() - start);
              fullText += delta;
              if (onChunk) onChunk(delta, fullText);
            }
          } else if (event.type === "message_delta" && event.usage) {
            outputTokens = event.usage.output_tokens || outputTokens;
          }
        } catch {
          // Ignore non-JSON SSE control lines
        }
      }
    }

    return {
      rawText: fullText,
      ttftMs: ttftMs ?? Math.round(performance.now() - start),
      latencyMs: Math.round(performance.now() - start),
      inputTokens,
      outputTokens
    };
  }

  async function runStructuredTaskWithRetry({
    modelId,
    keys,
    title,
    text,
    simulateFailureOnce = false,
    onStatus,
    onChunk
  }) {
    const model = MODEL_CATALOG[modelId];
    if (!model) throw new Error(`Unknown model: ${modelId}`);

    const apiKey =
      model.provider === "gemini" ? keys.geminiApiKey : keys.claudeApiKey;
    if (!apiKey) {
      throw new Error(
        `Missing ${model.provider === "gemini" ? "Gemini" : "Claude"} API key. Add it in the Eval & Keys tab.`
      );
    }

    const invokeStream = (prompt, enforceSchema) =>
      model.provider === "gemini"
        ? streamGemini({ modelId, apiKey, prompt, enforceSchema, onChunk })
        : streamClaude({ modelId, apiKey, prompt, onChunk });

    let totalLatencyMs = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    if (onStatus) onStatus(`Streaming from ${model.label} (Attempt 1)...`);

    const prompt1 = buildPrompt({
      title,
      text,
      simulateBrokenAttempt: simulateFailureOnce
    });
    const attempt1 = await invokeStream(prompt1, !simulateFailureOnce);
    totalLatencyMs += attempt1.latencyMs;
    totalInputTokens += attempt1.inputTokens;
    totalOutputTokens += attempt1.outputTokens;

    const check1 = validateSummaryJson(attempt1.rawText);
    if (check1.valid) {
      return {
        modelId,
        modelLabel: model.label,
        success: true,
        firstPassValid: true,
        retried: false,
        retryError: null,
        data: check1.data,
        rawText: attempt1.rawText,
        ttftMs: attempt1.ttftMs,
        latencyMs: totalLatencyMs,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        costUsd: estimateCostUsd(modelId, totalInputTokens, totalOutputTokens)
      };
    }

    // Validation failed -> retry ONCE with exact error message
    if (onStatus) {
      onStatus(
        `Validation failed: ${check1.error} Retrying once with error feedback...`
      );
    }

    const prompt2 = buildPrompt({
      title,
      text,
      retryContext: {
        error: check1.error,
        previousOutput: attempt1.rawText
      },
      simulateBrokenAttempt: false
    });
    const attempt2 = await invokeStream(prompt2, true);
    totalLatencyMs += attempt2.latencyMs;
    totalInputTokens += attempt2.inputTokens;
    totalOutputTokens += attempt2.outputTokens;

    const check2 = validateSummaryJson(attempt2.rawText);

    return {
      modelId,
      modelLabel: model.label,
      success: check2.valid,
      firstPassValid: false,
      retried: true,
      retryError: check1.error,
      finalError: check2.valid ? null : check2.error,
      data: check2.valid ? check2.data : null,
      rawText: attempt2.rawText,
      ttftMs: attempt1.ttftMs,
      latencyMs: totalLatencyMs,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      costUsd: estimateCostUsd(modelId, totalInputTokens, totalOutputTokens)
    };
  }

  return {
    MODEL_CATALOG,
    SUMMARY_JSON_SCHEMA,
    BASELINE_TASKS,
    validateSummaryJson,
    runStructuredTaskWithRetry
  };
})();