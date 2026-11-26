import { resolveTelegramConfig, type TelegramNotifierConfig } from "./telegram-config";

export interface TelegramNotifyOptions {
  text: string;
  chatId?: string;
  parseMode?: "HTML" | "MarkdownV2" | "Markdown";
  disableNotification?: boolean;
}

export interface TelegramTaskNotificationOptions {
  event: "task_completed" | "nudge";
  sessionId: string;
  taskId: string;
  summary?: string;
  message?: string;
  level?: "info" | "warning" | "question" | "needs_action";
  chatIdOverride?: string;
}

/**
 * Format notifikasi rapi untuk Telegram (HTML mode)
 */
export function formatTelegramNotification(opts: TelegramTaskNotificationOptions): string {
  if (opts.event === "task_completed") {
    const title = `🚀 <b>Pi Agent: Task Selesai</b>`;
    const taskInfo = `<b>Task ID:</b> <code>${escapeHtml(opts.taskId || "default")}</code>\n<b>Session:</b> <code>${escapeHtml(opts.sessionId)}</code>`;
    const summary = opts.summary
      ? `\n\n<b>Output:</b>\n${escapeHtml(opts.summary)}`
      : "";
    return `${title}\n\n${taskInfo}${summary}`;
  }

  // Event Nudge
  const levelEmojiMap: Record<string, string> = {
    info: "ℹ️",
    warning: "⚠️",
    question: "❓",
    needs_action: "🚨",
  };
  const emoji = levelEmojiMap[opts.level || "info"] || "🔔";
  const levelUpper = (opts.level || "info").toUpperCase();
  const title = `${emoji} <b>Pi Agent Nudge [${levelUpper}]</b>`;
  const taskInfo = `<b>Task ID:</b> <code>${escapeHtml(opts.taskId || "default")}</code>\n<b>Session:</b> <code>${escapeHtml(opts.sessionId)}</code>`;
  const msg = opts.message ? `\n\n<b>Pesan:</b>\n${escapeHtml(opts.message)}` : "";
  return `${title}\n\n${taskInfo}${msg}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Pecah teks jadi chunk aman untuk Telegram (batas API 4096 char/pesan).
 * Prioritas potong: batas newline terdekat; kalau tidak ada, mundur sebelum
 * entity HTML (mis. &amp;) yang nyangkut di batas potong agar entity
 * tidak terbelah dua pesan.
 */
export function splitTelegramText(text: string, maxLen = 3900): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    const window = remaining.slice(0, maxLen);
    let cut = maxLen;
    const nl = window.lastIndexOf("\n");
    if (nl > 0) {
      cut = nl + 1; // sertakan newline di akhir chunk ini
    } else {
      // Tanpa newline: cek ekor window, jangan membelah entity &...;
      const tail = window.slice(-8);
      const ampIdx = tail.lastIndexOf("&");
      if (ampIdx !== -1) {
        cut = maxLen - (tail.length - ampIdx);
      }
    }
    if (cut <= 0) cut = maxLen; // pengaman anti infinite-loop
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut);
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

/**
 * Mengirim pesan langsung ke Telegram Bot API (sendMessage).
 * Bersifat non-blocking dan graceful jika koneksi offline.
 * Teks >4096 char dipecah jadi beberapa pesan, dikirim berurutan;
 * chunk pertama memakai parse_mode (boleh ber-tag HTML), chunk lanjutan
 * dikirim plain text (tanpa parse_mode) supaya tag HTML tidak terbelah,
 * dengan penanda urutan [n/total].
 */
export async function sendTelegramNotification(
  options: TelegramNotifyOptions,
  configOverride?: TelegramNotifierConfig
): Promise<boolean> {
  const cfg = configOverride || resolveTelegramConfig();

  if (!cfg.enabled) {
    return false;
  }

  const token = cfg.botToken;
  const targetChatId = options.chatId || cfg.defaultChatId;

  if (!token || !targetChatId) {
    return false;
  }

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const chunks = splitTelegramText(options.text);
  const total = chunks.length;

  for (let i = 0; i < total; i++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10_000);

    try {
      const body: Record<string, unknown> = {
        chat_id: targetChatId,
        disable_notification: options.disableNotification || false,
      };
      if (i === 0) {
        body.text = chunks[0];
        body.parse_mode = options.parseMode || "HTML";
      } else {
        body.text = `[${i + 1}/${total}] ${chunks[i]}`;
      }

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!res.ok) {
        const errText = await res.text().catch(() => "Unknown error");
        console.warn(
          `[pi-api] ❌ Failed to send Telegram message chunk ${i + 1}/${total} (Status ${res.status}): ${errText}`
        );
        return false; // hentikan sisa chunk
      }
      console.log(
        `[pi-api] 📱 Telegram message chunk ${i + 1}/${total} sent to chat ${targetChatId}`
      );
    } catch (err: any) {
      clearTimeout(timeoutId);
      console.warn(
        `[pi-api] ❌ Telegram notification request error (chunk ${i + 1}/${total}):`,
        err?.message || err
      );
      return false;
    }
  }

  return true;
}
