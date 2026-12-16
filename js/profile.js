import { CHANNEL_ID, MAX_COUNT, LIMITS } from "../config/config.js";

export function parseKeywords(text) {
  const lines = text.split(/\r\n?|\n/).map(line => line.trim()
    .replace(/^(?:[・･●○◯■□◆◇▪▫•‣▶※*＊\-－–—]+|[0-9０-９]+[.．、)）](?![0-9０-９])|[①-⑳])/u, "")
    .trim());
  return [...new Set(lines.filter(Boolean))];
}

// 入力されたURL自体にはアクセスせず、公式APIで指定できる識別子に変換する。
export function channelLookup(value) {
  if (typeof value !== "string") return null;
  if (CHANNEL_ID.test(value)) return { id: value };
  let name = value.replace(/^＠/, "@");
  if (!name.startsWith("@")) {
    try {
      const url = new URL(/^https?:\/\//i.test(value) ? value : "https://" + value);
      if (!/^(?:(?:www|m)\.)?youtube\.com$/.test(url.hostname)
        || url.username || url.password || url.port) return null;
      const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      if (parts[0] === "channel" && CHANNEL_ID.test(parts[1])) return { id: parts[1] };
      if (parts[0] === "user" && /^[\p{L}\p{M}\p{N}_.-]+$/u.test(parts[1] ?? "")) {
        return { forUsername: parts[1] };
      }
      name = parts[0];
    } catch { return null; }
  }
  if (!/^@[\p{L}\p{M}\p{N}_.·-]+$/u.test(name) || !/[\p{L}\p{N}]/u.test(name)) return null;
  return { forHandle: name.normalize("NFC") };
}

function parseChannels(text) {
  const channels = new Map();
  for (const entry of parseKeywords(text)) {
    const lookup = channelLookup(entry);
    if (!lookup) {
      const error = new Error("「" + entry.slice(0, 35) + "」を確認してください。@ハンドル名か、YouTubeのチャンネルURL（/@…、/channel/…、/user/…）を入力してください。");
      error.field = "channels";
      throw error;
    }
    // 共有URLに含まれるクエリ文字列は保存しない。
    const canonical = lookup.forHandle ?? (lookup.id
      ? "https://www.youtube.com/channel/" + lookup.id
      : "https://www.youtube.com/user/" + lookup.forUsername);
    const identity = lookup.id ?? canonical.toLowerCase();
    if (!channels.has(identity)) channels.set(identity, canonical);
  }
  return [...channels.values()];
}

export function isProfile(value) {
  return Array.isArray(value?.keywords) && Array.isArray(value.channels)
    && value.keywords.length + value.channels.length > 0
    && value.channels.every(channel => channelLookup(channel))
    && new Set(value.channels).size === value.channels.length
    && LIMITS.includes(value.limitMinutes)
    && value.keywords.every(word => typeof word === "string" && word.trim() && !/[\n\r]/.test(word))
    && new Set(value.keywords).size === value.keywords.length
    && Number.isInteger(value.count) && value.count >= 1 && value.count <= MAX_COUNT
    && Number.isInteger(value.hour) && value.hour >= 0 && value.hour <= 23;
}

// 並べ替えや空行の整理、更新時刻の変更だけでは動画を選び直さない。
export function sameSelection(a, b) {
  const sameItems = (left, right) => {
    const values = new Set(left);
    return left.length === right.length && right.every(item => values.has(item));
  };
  return a.count === b.count && a.limitMinutes === b.limitMinutes
    && sameItems(a.keywords, b.keywords) && sameItems(a.channels, b.channels);
}

export function readProfile(form) {
  const data = new FormData(form);
  const profile = {
    keywords: parseKeywords(data.get("keywords")),
    channels: parseChannels(data.get("channels")),
    limitMinutes: Number(data.get("limit")),
    count: Number(data.get("count")),
    hour: Number(data.get("hour")),
  };
  if (!profile.keywords.length && !profile.channels.length) {
    throw new Error("お気に入りチャンネルか趣味・興味を、少なくとも1つ入力してください。");
  }
  if (!isProfile(profile)) throw new Error("動画本数、合計再生時間の上限、更新時刻を確認してください。");
  return profile;
}
