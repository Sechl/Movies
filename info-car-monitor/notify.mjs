// Kanały powiadomień. Wszystkie są opcjonalne — konfigurujesz w config.json.
// Domyślny i najprostszy to ntfy.sh: instalujesz darmową apkę "ntfy" na telefonie,
// subskrybujesz swój temat i dostajesz push jak z normalnej aplikacji.

const UA = "info-car-monitor";

// Wysyła powiadomienie wszystkimi skonfigurowanymi kanałami. Nie rzuca wyjątkiem —
// błąd jednego kanału nie może zatrzymać monitora.
export async function notifyAll(notifyConfig, { title, message, url }) {
  const tasks = [];
  if (notifyConfig?.ntfyTopic) tasks.push(ntfy(notifyConfig, { title, message, url }));
  if (notifyConfig?.telegram?.botToken) tasks.push(telegram(notifyConfig.telegram, { title, message, url }));
  if (notifyConfig?.webhookUrl) tasks.push(webhook(notifyConfig.webhookUrl, { title, message, url }));

  const results = await Promise.allSettled(tasks);
  for (const r of results) {
    if (r.status === "rejected") {
      console.error("[notify] błąd kanału:", r.reason?.message || r.reason);
    }
  }
  if (tasks.length === 0) {
    // Brak kanału -> przynajmniej wypisz na konsolę.
    console.log(`\n🔔 ${title}\n${message}${url ? "\n" + url : ""}\n`);
  }
}

async function ntfy(cfg, { title, message, url }) {
  const server = cfg.ntfyServer || "https://ntfy.sh";
  const headers = { "User-Agent": UA, Title: encodeHeader(title), Priority: "high", Tags: "calendar" };
  if (url) headers.Click = url;
  const resp = await fetch(`${server}/${cfg.ntfyTopic}`, {
    method: "POST",
    headers,
    body: message,
  });
  if (!resp.ok) throw new Error(`ntfy HTTP ${resp.status}`);
}

async function telegram(cfg, { title, message, url }) {
  const text = `*${escapeMd(title)}*\n${escapeMd(message)}${url ? `\n${url}` : ""}`;
  const resp = await fetch(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": UA },
    body: JSON.stringify({ chat_id: cfg.chatId, text, parse_mode: "Markdown", disable_web_page_preview: false }),
  });
  if (!resp.ok) throw new Error(`Telegram HTTP ${resp.status}`);
}

async function webhook(webhookUrl, payload) {
  const resp = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": UA },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) throw new Error(`Webhook HTTP ${resp.status}`);
}

// Nagłówki HTTP muszą być ASCII; polskie znaki w tytule kodujemy jako RFC 2047.
function encodeHeader(s) {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7F]*$/.test(s)) return s;
  return `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;
}

function escapeMd(s) {
  return String(s).replace(/([_*`\[\]])/g, "\\$1");
}
