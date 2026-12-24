const DEFAULT_BLOCKED_DOMAINS = [
  "youtube.com",
  "reddit.com",
  "x.com",
  "twitter.com",
  "instagram.com",
  "netflix.com"
];

const CATEGORY_RULES = [
  {
    name: "Engineering",
    color: "purple",
    patterns: ["github.com", "stackoverflow.com", "gitlab.com", "localhost", "127.0.0.1", "npmjs.com", "developer.mozilla.org", "vercel.com", "aws.amazon.com"]
  },
  {
    name: "Work & Docs",
    color: "blue",
    patterns: ["docs.google.com", "drive.google.com", "mail.google.com", "calendar.google.com", "notion.so", "slack.com", "figma.com", "jira", "confluence", "linear.app", "zoom.us", "teams.microsoft.com"]
  },
  {
    name: "Research & AI",
    color: "cyan",
    patterns: ["gemini.google.com", "chatgpt.com", "claude.ai", "wikipedia.org", "arxiv.org", "scholar.google.com", "huggingface.co", "perplexity.ai", "medium.com", "substack.com"]
  },
  {
    name: "Media",
    color: "red",
    patterns: ["youtube.com", "netflix.com", "spotify.com", "twitch.tv", "vimeo.com", "hulu.com", "primevideo.com"]
  },
  {
    name: "Social",
    color: "pink",
    patterns: ["x.com", "twitter.com", "linkedin.com", "reddit.com", "instagram.com", "facebook.com", "threads.net"]
  },
  {
    name: "Shopping",
    color: "orange",
    patterns: ["amazon.", "ebay.com", "walmart.com", "target.com", "bestbuy.com", "etsy.com", "flipkart.com"]
  }
];

const ALERT_ICON_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAO0lEQVR4nGNgoBVITvv4HxmTrZEkgwhpxmsIsZpxGkKRAaRqxjBkGBgw8LFAlYRErCF4NeMziGiNpAIABCiTBN9FcUIAAAAASUVORK5CYII=";

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => { });

chrome.runtime.onInstalled.addListener(async () => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "tabmind-save-highlight",
      title: "Save highlight to TabMind Vault",
      contexts: ["selection"]
    });
  });

  const existing = await chrome.storage.local.get([
    "focusState",
    "focusStats",
    "highlights",
    "workspaces",
    "priceAlerts"
  ]);

  if (!existing.focusState) {
    await chrome.storage.local.set({
      focusState: {
        active: false,
        endTime: null,
        durationMins: 25,
        blockedDomains: DEFAULT_BLOCKED_DOMAINS,
        tempUnlockUntil: 0
      }
    });
  }
  if (!existing.focusStats) {
    await chrome.storage.local.set({
      focusStats: { completedSessions: 0, totalMinutes: 0 }
    });
  }
  if (!existing.highlights) {
    await chrome.storage.local.set({ highlights: [] });
  }
  if (!existing.workspaces) {
    await chrome.storage.local.set({ workspaces: [] });
  }
  if (!existing.priceAlerts) {
    await chrome.storage.local.set({ priceAlerts: [] });
  }

  await syncPriceWatchAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  syncPriceWatchAlarm();
});

function normalizeUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}${u.search}`;
  } catch {
    return rawUrl || "";
  }
}

/* ---------- Context Menu: Save Web Highlight ---------- */

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "tabmind-save-highlight" || !info.selectionText) {
    return;
  }

  const text = info.selectionText.replace(/\s+/g, " ").trim();
  if (!text) return;

  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    text,
    url: normalizeUrl(tab?.url || info.pageUrl || ""),
    title: tab?.title || "Untitled Page",
    createdAt: Date.now()
  };

  const { highlights = [] } = await chrome.storage.local.get("highlights");
  highlights.unshift(entry);
  await chrome.storage.local.set({ highlights: highlights.slice(0, 250) });

  if (tab?.id) {
    chrome.tabs
      .sendMessage(tab.id, { type: "HIGHLIGHT_SAVED", text })
      .catch(() => { });
  }
});

/* ---------- Tab Auto-Grouping & Workspace Helpers ---------- */

function classifyUrl(urlString) {
  const lower = (urlString || "").toLowerCase();
  for (const rule of CATEGORY_RULES) {
    if (rule.patterns.some((p) => lower.includes(p))) {
      return rule;
    }
  }
  return { name: "General", color: "green" };
}

async function autoGroupTabs() {
  const tabs = await chrome.tabs.query({ currentWindow: true, pinned: false });
  const buckets = new Map();

  for (const tab of tabs) {
    if (!tab.id || !tab.url || tab.url.startsWith("chrome://")) continue;
    const category = classifyUrl(tab.url);
    if (!buckets.has(category.name)) {
      buckets.set(category.name, { color: category.color, tabIds: [] });
    }
    buckets.get(category.name).tabIds.push(tab.id);
  }

  let groupsCreated = 0;
  for (const [name, data] of buckets.entries()) {
    if (data.tabIds.length === 0) continue;
    try {
      const groupId = await chrome.tabs.group({ tabIds: data.tabIds });
      await chrome.tabGroups.update(groupId, {
        title: name,
        color: data.color,
        collapsed: false
      });
      groupsCreated++;
    } catch {
      // Ignore tabs that closed mid-operation
    }
  }

  return { groupsCreated, tabCount: tabs.length };
}

async function closeDuplicateTabs() {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const seen = new Set();
  const duplicateIds = [];

  for (const tab of tabs) {
    if (!tab.id || !tab.url) continue;
    const key = normalizeUrl(tab.url);
    if (seen.has(key)) {
      duplicateIds.push(tab.id);
    } else {
      seen.add(key);
    }
  }

  if (duplicateIds.length > 0) {
    await chrome.tabs.remove(duplicateIds);
  }
  return { closedCount: duplicateIds.length };
}

/* ---------- Continuous Price Monitoring (Agent Tool Backend) ---------- */

async function fetchLivePrice(symbol) {
  const encoded = encodeURIComponent(symbol);
  const urls = [
    `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=1d&interval=5m`,
    `https://query2.finance.yahoo.com/v8/finance/chart/${encoded}?range=1d&interval=5m`
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const json = await res.json();
      const meta = json?.chart?.result?.[0]?.meta;
      if (typeof meta?.regularMarketPrice === "number") {
        return Math.round(meta.regularMarketPrice * 100) / 100;
      }
    } catch {
      // Try next host
    }
  }
  return null;
}

async function syncPriceWatchAlarm() {
  const { priceAlerts = [] } = await chrome.storage.local.get("priceAlerts");
  const hasActive = priceAlerts.some((a) => !a.triggered);
  if (hasActive) {
    await chrome.alarms.create("tabmind-price-watch", { periodInMinutes: 1 });
  } else {
    await chrome.alarms.clear("tabmind-price-watch");
  }
}

async function checkPriceAlerts() {
  const { priceAlerts = [], focusState } = await chrome.storage.local.get([
    "priceAlerts",
    "focusState"
  ]);
  const activeAlerts = priceAlerts.filter((a) => !a.triggered);
  if (activeAlerts.length === 0) {
    await chrome.alarms.clear("tabmind-price-watch");
    return { checked: 0, triggered: 0 };
  }

  const priceCache = new Map();
  let triggeredCount = 0;

  for (const alert of priceAlerts) {
    if (alert.triggered) continue;
    if (!priceCache.has(alert.symbol)) {
      priceCache.set(alert.symbol, await fetchLivePrice(alert.symbol));
    }
    const price = priceCache.get(alert.symbol);
    if (price === null) continue;

    alert.currentPrice = price;
    alert.lastCheckedAt = Date.now();

    const crossed =
      (alert.direction === "above" && price >= alert.targetPrice) ||
      (alert.direction === "below" && price <= alert.targetPrice);

    if (crossed) {
      alert.triggered = true;
      alert.triggeredPrice = price;
      alert.triggeredAt = Date.now();
      triggeredCount++;

      const noteLine = alert.note ? ` — ${alert.note}` : "";
      chrome.notifications.create(`tabmind-alert-${alert.id}`, {
        type: "basic",
        iconUrl: ALERT_ICON_DATA_URL,
        title: `TabMind Alert: ${alert.symbol} ${alert.direction} $${alert.targetPrice}`,
        message: `${alert.symbol} is now $${price}${noteLine}`
      });

      if (!focusState?.active) {
        await chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
        await chrome.action.setBadgeText({ text: "!" });
      }
    }
  }

  await chrome.storage.local.set({ priceAlerts });
  await syncPriceWatchAlarm();
  return { checked: activeAlerts.length, triggered: triggeredCount };
}

/* ---------- Focus Timer & Badge Management ---------- */

async function broadcastFocusState() {
  const { focusState } = await chrome.storage.local.get("focusState");
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id && tab.url && /^https?:\/\//i.test(tab.url)) {
      chrome.tabs
        .sendMessage(tab.id, { type: "FOCUS_STATE_CHANGED", focusState })
        .catch(() => { });
    }
  }
}

async function updateFocusBadge() {
  const { focusState } = await chrome.storage.local.get("focusState");
  if (!focusState?.active || !focusState.endTime) {
    await chrome.action.setBadgeText({ text: "" });
    return;
  }

  const remainingMs = focusState.endTime - Date.now();
  if (remainingMs <= 0) {
    await finishFocusSession();
    return;
  }

  const minsLeft = Math.ceil(remainingMs / 60000);
  await chrome.action.setBadgeBackgroundColor({ color: "#4f46e5" });
  await chrome.action.setBadgeText({ text: `${minsLeft}m` });
}

async function finishFocusSession() {
  const { focusState, focusStats = { completedSessions: 0, totalMinutes: 0 } } =
    await chrome.storage.local.get(["focusState", "focusStats"]);

  const duration = focusState?.durationMins || 25;
  const updatedState = {
    ...focusState,
    active: false,
    endTime: null,
    tempUnlockUntil: 0
  };
  const updatedStats = {
    completedSessions: (focusStats.completedSessions || 0) + 1,
    totalMinutes: (focusStats.totalMinutes || 0) + duration
  };

  await chrome.alarms.clear("tabmind-focus-tick");
  await chrome.alarms.clear("tabmind-focus-done");
  await chrome.storage.local.set({
    focusState: updatedState,
    focusStats: updatedStats
  });
  await chrome.action.setBadgeText({ text: "" });
  await broadcastFocusState();
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "tabmind-focus-tick") {
    updateFocusBadge();
  } else if (alarm.name === "tabmind-focus-done") {
    finishFocusSession();
  } else if (alarm.name === "tabmind-price-watch") {
    checkPriceAlerts();
  }
});

/* ---------- Message Router ---------- */

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === "AUTO_GROUP_TABS") {
      sendResponse(await autoGroupTabs());
      return;
    }

    if (msg.type === "CLOSE_DUPLICATES") {
      sendResponse(await closeDuplicateTabs());
      return;
    }

    if (msg.type === "SYNC_ALERT_ALARM") {
      await syncPriceWatchAlarm();
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === "CHECK_ALERTS_NOW") {
      sendResponse(await checkPriceAlerts());
      return;
    }

    if (msg.type === "SAVE_WORKSPACE") {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const urls = tabs
        .map((t) => ({ url: t.url, title: t.title }))
        .filter((t) => t.url && /^https?:\/\//i.test(t.url));

      const { workspaces = [] } = await chrome.storage.local.get("workspaces");
      workspaces.unshift({
        id: `${Date.now()}`,
        name: msg.name || `Workspace ${workspaces.length + 1}`,
        tabs: urls,
        savedAt: Date.now()
      });
      await chrome.storage.local.set({ workspaces: workspaces.slice(0, 30) });
      sendResponse({ ok: true, count: urls.length });
      return;
    }

    if (msg.type === "RESTORE_WORKSPACE") {
      const { workspaces = [] } = await chrome.storage.local.get("workspaces");
      const target = workspaces.find((w) => w.id === msg.id);
      if (!target || !target.tabs?.length) {
        sendResponse({ ok: false });
        return;
      }
      const createdIds = [];
      for (const item of target.tabs) {
        const created = await chrome.tabs.create({ url: item.url, active: false });
        if (created.id) createdIds.push(created.id);
      }
      if (createdIds.length > 0) {
        const groupId = await chrome.tabs.group({ tabIds: createdIds });
        await chrome.tabGroups.update(groupId, {
          title: target.name,
          color: "blue"
        });
      }
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === "START_FOCUS") {
      const { focusState } = await chrome.storage.local.get("focusState");
      const durationMins = Number(msg.durationMins) || 25;
      const endTime = Date.now() + durationMins * 60 * 1000;
      const updated = {
        blockedDomains: focusState?.blockedDomains || DEFAULT_BLOCKED_DOMAINS,
        active: true,
        durationMins,
        endTime,
        tempUnlockUntil: 0
      };
      await chrome.storage.local.set({ focusState: updated });
      await chrome.alarms.create("tabmind-focus-tick", { periodInMinutes: 0.5 });
      await chrome.alarms.create("tabmind-focus-done", { when: endTime });
      await updateFocusBadge();
      await broadcastFocusState();
      sendResponse({ ok: true, focusState: updated });
      return;
    }

    if (msg.type === "STOP_FOCUS") {
      const { focusState } = await chrome.storage.local.get("focusState");
      const updated = {
        ...(focusState || {}),
        active: false,
        endTime: null,
        tempUnlockUntil: 0
      };
      await chrome.alarms.clear("tabmind-focus-tick");
      await chrome.alarms.clear("tabmind-focus-done");
      await chrome.storage.local.set({ focusState: updated });
      await chrome.action.setBadgeText({ text: "" });
      await broadcastFocusState();
      sendResponse({ ok: true, focusState: updated });
      return;
    }

    if (msg.type === "TEMP_UNLOCK_FOCUS") {
      const { focusState } = await chrome.storage.local.get("focusState");
      if (focusState?.active) {
        const updated = {
          ...focusState,
          tempUnlockUntil: Date.now() + 5 * 60 * 1000
        };
        await chrome.storage.local.set({ focusState: updated });
        await broadcastFocusState();
      }
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === "EXTRACT_TAB_TEXT") {
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: msg.tabId },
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
        });
        sendResponse({ ok: true, data: results?.[0]?.result || null });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
      return;
    }

    sendResponse({ ok: false });
  })();

  return true;
});