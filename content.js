(() => {
  const SHIELD_ID = "tabmind-focus-shield";

  function normalizedCurrentUrl() {
    return `${location.origin}${location.pathname}${location.search}`;
  }

  function showToast(message) {
    const existing = document.getElementById("tabmind-toast");
    if (existing) existing.remove();

    const toast = document.createElement("div");
    toast.id = "tabmind-toast";
    toast.className = "tabmind-toast";
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => toast.classList.add("visible"), 20);
    setTimeout(() => {
      toast.classList.remove("visible");
      setTimeout(() => toast.remove(), 250);
    }, 2400);
  }

  /* ---------- Persistent Webpage Highlighter ---------- */

  function applyTextHighlight(phrase) {
    if (!phrase || phrase.length < 4) return false;
    const snippet = phrase.slice(0, 120);
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          const tag = parent.tagName;
          if (
            ["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "MARK"].includes(tag) ||
            parent.closest(`#${SHIELD_ID}`)
          ) {
            return NodeFilter.FILTER_REJECT;
          }
          return node.nodeValue && node.nodeValue.includes(snippet)
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_SKIP;
        }
      }
    );

    const textNode = walker.nextNode();
    if (!textNode) return false;

    const idx = textNode.nodeValue.indexOf(snippet);
    if (idx === -1) return false;

    const range = document.createRange();
    range.setStart(textNode, idx);
    range.setEnd(textNode, idx + snippet.length);

    const mark = document.createElement("mark");
    mark.className = "tabmind-highlight";
    mark.title = "Saved in TabMind Vault";

    try {
      range.surroundContents(mark);
      return true;
    } catch {
      return false;
    }
  }

  async function restorePageHighlights() {
    try {
      const { highlights = [] } = await chrome.storage.local.get("highlights");
      const current = normalizedCurrentUrl();
      highlights
        .filter((h) => h.url === current)
        .forEach((h) => applyTextHighlight(h.text));
    } catch {
      // Ignore storage access failures on restricted frames
    }
  }

  /* ---------- Page Content Extractor (for Summarization) ---------- */

  function extractPageContent() {
    const clone = (
      document.querySelector("article") ||
      document.querySelector("main") ||
      document.body
    ).cloneNode(true);

    clone
      .querySelectorAll("script, style, nav, header, footer, aside, noscript, svg, button, form")
      .forEach((el) => el.remove());

    const paragraphs = Array.from(clone.querySelectorAll("p"))
      .map((p) => (p.textContent || "").replace(/\s+/g, " ").trim())
      .filter((t) => t.length >= 45);

    const fullText =
      paragraphs.length > 0
        ? paragraphs.join("\n\n")
        : (clone.textContent || "").replace(/\s+/g, " ").trim().slice(0, 6000);

    const wordCount = fullText.split(/\s+/).filter(Boolean).length;
    const readMinutes = Math.max(1, Math.round(wordCount / 220));

    return {
      title: document.title,
      url: normalizedCurrentUrl(),
      wordCount,
      readMinutes,
      text: fullText.slice(0, 12000)
    };
  }

  /* ---------- Focus Shield Overlay ---------- */

  function isDomainBlocked(hostname, blockedDomains = []) {
    const host = (hostname || "").toLowerCase();
    return blockedDomains.some((d) => {
      const clean = d.trim().toLowerCase().replace(/^www\./, "");
      return clean && (host === clean || host.endsWith(`.${clean}`));
    });
  }

  function removeFocusShield() {
    const el = document.getElementById(SHIELD_ID);
    if (el) el.remove();
  }

  function renderFocusShield(focusState) {
    removeFocusShield();
    if (!focusState?.active || !focusState.endTime) return;
    if (focusState.tempUnlockUntil && Date.now() < focusState.tempUnlockUntil) return;
    if (!isDomainBlocked(location.hostname, focusState.blockedDomains)) return;

    const minsLeft = Math.max(1, Math.ceil((focusState.endTime - Date.now()) / 60000));

    const shield = document.createElement("div");
    shield.id = SHIELD_ID;
    shield.className = "tabmind-focus-shield";

    const card = document.createElement("div");
    card.className = "tabmind-shield-card";

    const badge = document.createElement("div");
    badge.className = "tabmind-shield-badge";
    badge.textContent = "TABMIND FOCUS MODE";

    const heading = document.createElement("h1");
    heading.className = "tabmind-shield-title";
    heading.textContent = "Stay in flow.";

    const msg = document.createElement("p");
    msg.className = "tabmind-shield-msg";
    msg.textContent = `${location.hostname} is paused during your focus sprint. About ${minsLeft} min remaining.`;

    const unlockBtn = document.createElement("button");
    unlockBtn.className = "tabmind-shield-btn";
    unlockBtn.textContent = "Pause shield for 5 minutes";
    unlockBtn.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "TEMP_UNLOCK_FOCUS" });
      removeFocusShield();
    });

    card.append(badge, heading, msg, unlockBtn);
    shield.appendChild(card);
    document.documentElement.appendChild(shield);
  }

  async function checkFocusOnLoad() {
    try {
      const { focusState } = await chrome.storage.local.get("focusState");
      renderFocusShield(focusState);
    } catch {
      // Ignore
    }
  }

  /* ---------- Message Listeners ---------- */

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "EXTRACT_PAGE_CONTENT") {
      sendResponse(extractPageContent());
      return true;
    }
    if (msg.type === "HIGHLIGHT_SAVED") {
      applyTextHighlight(msg.text);
      showToast("Saved highlight to TabMind Vault");
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === "FOCUS_STATE_CHANGED") {
      renderFocusShield(msg.focusState);
      sendResponse({ ok: true });
      return true;
    }
  });

  restorePageHighlights();
  checkFocusOnLoad();
})();
