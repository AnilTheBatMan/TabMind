window.TabMindAgent = (() => {
  const SYSTEM_PROMPT = [
    "You are TabMind Agent, an autonomous multi-step Chrome research assistant.",
    "You MUST use your provided tools whenever a task requires live stock prices, historical daily price bars, recent news, exact math calculations, setting background price alerts, or saving findings to TabMind Vault.",
    "Never invent or estimate stock prices, news dates, URLs, or arithmetic results.",
    "When linking news dates to stock price moves: call both search_stock_news and get_stock_price_history; if an article date falls on a weekend or market holiday, explicitly note that and match it to the next available trading session.",
    "Use safe_math_calculator for sums, averages, percentages, exponentials, and Fibonacci numbers (fib(n) is 0-indexed: first 6 are fib(0)=0, fib(1)=1, fib(2)=1, fib(3)=2, fib(4)=3, fib(5)=5; state your indexing assumption clearly).",
    "If any tool returns { ok: false, error: ... }, read the error message carefully and retry once with corrected parameters when possible.",
    "Finish with a clear, concise, structured answer citing only verified numbers and dates from your tool results."
  ].join("\n");

  function toGeminiSchema(node) {
    if (!node || typeof node !== "object") return node;
    const out = {};
    if (node.type) out.type = String(node.type).toUpperCase();
    if (node.description) out.description = node.description;
    if (Array.isArray(node.enum)) out.enum = node.enum;
    if (Array.isArray(node.required)) out.required = node.required;
    if (node.properties) {
      out.properties = {};
      for (const [k, v] of Object.entries(node.properties)) {
        out.properties[k] = toGeminiSchema(v);
      }
    }
    if (node.items) {
      out.items = toGeminiSchema(node.items);
    }
    return out;
  }

  function estimateCost(modelMeta, inputTokens, outputTokens) {
    if (!modelMeta) return 0;
    return (
      (inputTokens / 1_000_000) * modelMeta.inputPer1M +
      (outputTokens / 1_000_000) * modelMeta.outputPer1M
    );
  }

  async function callGeminiTurn({ modelId, apiKey, contents, functionDeclarations }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      modelId
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        tools: [{ functionDeclarations }]
      })
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`Gemini HTTP ${res.status}: ${errBody.slice(0, 220)}`);
    }

    const data = await res.json();
    const candidate = data?.candidates?.[0];
    if (!candidate?.content) {
      const reason = candidate?.finishReason || data?.promptFeedback?.blockReason || "EMPTY";
      throw new Error(`Gemini returned no candidate content (${reason}).`);
    }

    const usage = data.usageMetadata || {};
    const inputTokens = usage.promptTokenCount || 0;
    const outputTokens =
      (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0);

    return {
      content: candidate.content,
      inputTokens,
      outputTokens
    };
  }

  async function callClaudeTurn({ modelId, apiKey, messages, claudeTools }) {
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
        max_tokens: 1500,
        system: SYSTEM_PROMPT,
        tools: claudeTools,
        messages
      })
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`Claude HTTP ${res.status}: ${errBody.slice(0, 220)}`);
    }

    const data = await res.json();
    const usage = data.usage || {};
    return {
      content: data.content || [],
      stopReason: data.stop_reason,
      inputTokens: usage.input_tokens || 0,
      outputTokens: usage.output_tokens || 0
    };
  }

  async function runAgentLoop({ modelId, keys, goal, maxSteps = 6, onEvent }) {
    const catalog = window.TabMindLLM?.MODEL_CATALOG || {};
    const modelMeta = catalog[modelId];
    if (!modelMeta) {
      throw new Error(`Unknown model '${modelId}'.`);
    }

    const apiKey =
      modelMeta.provider === "gemini" ? keys.geminiApiKey : keys.claudeApiKey;
    if (!apiKey) {
      throw new Error(
        `Missing ${modelMeta.provider === "gemini" ? "Gemini" : "Claude"} API key. Add it in the Eval tab.`
      );
    }

    const emit = (evt) => {
      if (typeof onEvent === "function") onEvent(evt);
    };

    const defs = window.TabMindTools.TOOL_DEFINITIONS;
    const functionDeclarations = defs.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: toGeminiSchema(t.parameters)
    }));
    const claudeTools = defs.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters
    }));

    const startAll = performance.now();
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalToolCalls = 0;

    if (modelMeta.provider === "gemini") {
      // Full conversation history carried across every turn
      const contents = [{ role: "user", parts: [{ text: goal }] }];

      for (let step = 1; step <= maxSteps; step++) {
        emit({
          type: "query",
          step,
          modelLabel: modelMeta.label,
          historyLength: contents.length
        });

        const turn = await callGeminiTurn({
          modelId,
          apiKey,
          contents,
          functionDeclarations
        });
        totalInputTokens += turn.inputTokens;
        totalOutputTokens += turn.outputTokens;

        // Preserve exact candidate.content (including thoughtSignature & call id)
        const modelContent = {
          ...turn.content,
          role: turn.content.role || "model"
        };
        contents.push(modelContent);

        const parts = modelContent.parts || [];
        const thoughtTexts = parts
          .filter((p) => p.thought && typeof p.text === "string" && p.text.trim())
          .map((p) => p.text.trim());
        const visibleTexts = parts
          .filter((p) => !p.thought && typeof p.text === "string" && p.text.trim())
          .map((p) => p.text.trim());
        const functionCalls = parts
          .filter((p) => p.functionCall)
          .map((p) => p.functionCall);

        if (thoughtTexts.length > 0) {
          emit({ type: "thought", step, text: thoughtTexts.join("\n") });
        }

        if (functionCalls.length === 0) {
          const finalText = visibleTexts.join("\n\n") || "(Model returned no text.)";
          const stats = {
            totalSteps: step,
            totalToolCalls,
            totalLatencyMs: Math.round(performance.now() - startAll),
            totalInputTokens,
            totalOutputTokens,
            costUsd: estimateCost(modelMeta, totalInputTokens, totalOutputTokens)
          };
          emit({ type: "final", step, text: finalText, ...stats });
          return { text: finalText, ...stats };
        }

        if (visibleTexts.length > 0) {
          emit({ type: "llm_text", step, text: visibleTexts.join("\n") });
        }

        const responseParts = [];
        for (const fc of functionCalls) {
          totalToolCalls++;
          emit({
            type: "tool_call",
            step,
            name: fc.name,
            args: fc.args || {},
            callId: fc.id || ""
          });

          const t0 = performance.now();
          const result = await window.TabMindTools.executeTool(fc.name, fc.args || {});
          const durationMs = Math.round(performance.now() - t0);

          emit({
            type: "tool_result",
            step,
            name: fc.name,
            callId: fc.id || "",
            ok: result.ok !== false,
            result,
            durationMs
          });

          responseParts.push({
            functionResponse: {
              ...(fc.id ? { id: fc.id } : {}),
              name: fc.name,
              response: result
            }
          });
        }

        contents.push({ role: "user", parts: responseParts });
      }
    } else {
      // Claude Messages API full-history tool loop
      const messages = [{ role: "user", content: goal }];

      for (let step = 1; step <= maxSteps; step++) {
        emit({
          type: "query",
          step,
          modelLabel: modelMeta.label,
          historyLength: messages.length
        });

        const turn = await callClaudeTurn({
          modelId,
          apiKey,
          messages,
          claudeTools
        });
        totalInputTokens += turn.inputTokens;
        totalOutputTokens += turn.outputTokens;

        // Echo assistant content blocks unchanged
        messages.push({ role: "assistant", content: turn.content });

        const blocks = Array.isArray(turn.content) ? turn.content : [];
        const thoughts = blocks
          .filter((b) => b.type === "thinking" && b.thinking)
          .map((b) => b.thinking);
        const texts = blocks
          .filter((b) => b.type === "text" && b.text?.trim())
          .map((b) => b.text.trim());
        const toolUses = blocks.filter((b) => b.type === "tool_use");

        if (thoughts.length > 0) {
          emit({ type: "thought", step, text: thoughts.join("\n") });
        }

        if (toolUses.length === 0 || turn.stopReason !== "tool_use") {
          const finalText = texts.join("\n\n") || "(Model returned no text.)";
          const stats = {
            totalSteps: step,
            totalToolCalls,
            totalLatencyMs: Math.round(performance.now() - startAll),
            totalInputTokens,
            totalOutputTokens,
            costUsd: estimateCost(modelMeta, totalInputTokens, totalOutputTokens)
          };
          emit({ type: "final", step, text: finalText, ...stats });
          return { text: finalText, ...stats };
        }

        if (texts.length > 0) {
          emit({ type: "llm_text", step, text: texts.join("\n") });
        }

        const resultBlocks = [];
        for (const tu of toolUses) {
          totalToolCalls++;
          emit({
            type: "tool_call",
            step,
            name: tu.name,
            args: tu.input || {},
            callId: tu.id
          });

          const t0 = performance.now();
          const result = await window.TabMindTools.executeTool(tu.name, tu.input || {});
          const durationMs = Math.round(performance.now() - t0);

          emit({
            type: "tool_result",
            step,
            name: tu.name,
            callId: tu.id,
            ok: result.ok !== false,
            result,
            durationMs
          });

          resultBlocks.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: JSON.stringify(result),
            ...(result.ok === false ? { is_error: true } : {})
          });
        }

        messages.push({ role: "user", content: resultBlocks });
      }
    }

    const fallbackMsg = `Reached maximum agent loop limit (${maxSteps} steps) before final answer.`;
    const stats = {
      totalSteps: maxSteps,
      totalToolCalls,
      totalLatencyMs: Math.round(performance.now() - startAll),
      totalInputTokens,
      totalOutputTokens,
      costUsd: estimateCost(modelMeta, totalInputTokens, totalOutputTokens)
    };
    emit({ type: "final", step: maxSteps, text: fallbackMsg, ...stats });
    return { text: fallbackMsg, ...stats };
  }

  return { runAgentLoop };
})();