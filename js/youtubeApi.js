import {
  SEARCH_LIMIT, DETAIL_LIMIT, TIMEOUT_MS, MISSING_KEY, VIDEO_ID, CHANNEL_ID,
  UPLOAD_LIMIT, PARALLEL_REQUESTS, ON_PAGES, KEY_ERROR,
} from "../config/config.js";
import { channelLookup } from "./profile.js";
import { browserKey } from "./storage.js?v=1.2";

const endpoint = "https://youtube.googleapis.com/youtube/v3/";
const invalid = "YouTubeからの応答を確認できませんでした。時間をおいて再試行してください。";
const connection = "YouTubeに接続できません。通信環境を確認してください。";

export async function getApiKey() {
  if (ON_PAGES) {
    const key = browserKey();
    if (!key) throw new Error(MISSING_KEY);
    return key;
  }
  const config = await import("../config/apiKey.js").catch(() => null);
  const key = typeof config?.API_KEY === "string" ? config.API_KEY.trim() : "";
  if (!key) throw new Error(MISSING_KEY);
  return key;
}

function apiError(status, error) {
  const reasons = [error?.status, error?.errors?.[0]?.reason, error?.details?.[0]?.reason].join(" ");
  if (status === 429 || /quota|dailyLimit|rateLimit|RESOURCE_EXHAUSTED/i.test(reasons)) {
    return "YouTube Data APIの利用上限に達しました。時間をおいて再試行してください。";
  }
  if (status >= 500) return "YouTubeのサービスに接続できません。時間をおいて再試行してください。";
  if ([400, 401, 403].includes(status)) return KEY_ERROR;
  return invalid;
}

async function list(resource, params, key) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response, data;
  try {
    // キーをリクエストURLやエラー表示に含めない。
    response = await fetch(endpoint + resource + "?" + new URLSearchParams(params), {
      headers: { "X-Goog-Api-Key": key }, signal: controller.signal, cache: "no-store",
    });
    data = await response.json();
  } catch (error) {
    if (controller.signal.aborted) throw new Error("YouTubeからの応答がタイムアウトしました。");
    throw new Error(error instanceof SyntaxError ? invalid : connection);
  } finally {
    clearTimeout(timer);
  }
  const reason = data?.error?.errors?.[0]?.reason;
  // 存在しないチャンネル、公開投稿のないチャンネルだけを読み飛ばす。
  if (resource === "channels" && reason === "channelNotFound") return [];
  if (resource === "playlistItems" && ["playlistNotFound", "playlistItemsNotAccessible"].includes(reason)) return [];
  if (!response.ok || data?.error) throw new Error(apiError(response.status, data?.error));
  if (data?.items === undefined && data?.pageInfo?.totalResults === 0) return [];
  if (!Array.isArray(data?.items)) throw new Error(invalid);
  return data.items;
}

export function durationSeconds(value) {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value);
  if (!match || !match.slice(1).some(Boolean) || value.endsWith("T")) throw new Error(invalid);
  const [days, hours, minutes, seconds] = match.slice(1).map(n => Number(n || 0));
  const total = ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
  if (!Number.isSafeInteger(total)) throw new Error(invalid);
  return total;
}

const hasText = value => typeof value === "string" && value.trim().length > 0;

export function isThumbnail(url) {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password
      && !parsed.port && (parsed.hostname.endsWith(".ytimg.com") || parsed.hostname === "img.youtube.com");
  } catch { return false; }
}

function thumbnailFor(thumbnails) {
  // 一覧の表示幅に合う16:9の画像を優先。URLがなくても動画は抽出可能。
  for (const size of ["medium", "high", "standard", "maxres", "default"]) {
    const url = thumbnails?.[size]?.url;
    if (isThumbnail(url)) return url;
  }
  return null;
}

function parseVideo(item, categories) {
  const { snippet, contentDetails: details, status } = item;
  const region = details?.regionRestriction;
  // 取得時刻は全候補でほぼ同じになるので、選出には動画本来の公開日時を使う。
  const publishedAt = typeof snippet?.publishedAt === "string" ? Date.parse(snippet.publishedAt) : NaN;
  if (!hasText(snippet?.title) || !hasText(snippet.channelTitle) || !CHANNEL_ID.test(snippet.channelId)
    || !["live", "upcoming", "none"].includes(snippet.liveBroadcastContent)
    || typeof status?.embeddable !== "boolean" || !hasText(status.privacyStatus)
    || !hasText(details?.duration)
    || (region && ![region.allowed, region.blocked].every(list =>
      list === undefined || (Array.isArray(list) && list.every(hasText))))) {
    throw new Error(invalid);
  }
  return {
    id: item.id, categories, title: snippet.title, channel: snippet.channelTitle, channelId: snippet.channelId,
    thumbnail: thumbnailFor(snippet.thumbnails),
    publishedAt: Number.isFinite(publishedAt) ? publishedAt : 0,
    seconds: durationSeconds(details.duration), broadcast: snippet.liveBroadcastContent,
    public: status.privacyStatus === "public" && (!status.uploadStatus || status.uploadStatus === "processed"),
    embeddable: status.embeddable, restricted: details.contentRating?.ytRating === "ytAgeRestricted",
    region, madeForKids: status.madeForKids !== false, fetchedAt: Date.now(),
  };
}

async function detailsFor(ids, key, statusOnly = false) {
  const items = await list("videos", {
    part: statusOnly ? "status" : "snippet,contentDetails,status",
    id: ids.join(","),
    fields: statusOnly ? "pageInfo(totalResults),items(id,status(privacyStatus,madeForKids))"
      : "pageInfo(totalResults),items(id,snippet(title,channelId,channelTitle,publishedAt,liveBroadcastContent,thumbnails),"
        + "contentDetails(duration,contentRating,regionRestriction),status(privacyStatus,uploadStatus,embeddable,madeForKids))",
  }, key);
  if (!items.every(item => ids.includes(item?.id) && hasText(item?.status?.privacyStatus))) {
    throw new Error(invalid);
  }
  return items;
}

export async function recheckHistory(ids, key) {
  const items = await detailsFor(ids, key, true);
  return new Set(items.filter(item => item.status.privacyStatus === "public"
    && item.status.madeForKids === false).map(item => item.id));
}

async function fetchDetails(sources, key) {
  const ids = [...sources.keys()];
  const candidates = [];
  for (let i = 0; i < ids.length; i += DETAIL_LIMIT) {
    const items = await detailsFor(ids.slice(i, i + DETAIL_LIMIT), key);
    for (const item of items) {
      if (item.status.privacyStatus !== "public") continue;
      candidates.push(parseVideo(item, [...sources.get(item.id)]));
    }
  }
  return candidates;
}

// 登録数が多くても全件を一斉に問い合わせない。
async function inGroups(values, action) {
  for (let i = 0; i < values.length; i += PARALLEL_REQUESTS) {
    await Promise.all(values.slice(i, i + PARALLEL_REQUESTS).map(action));
  }
}

async function findUploads(channels, key) {
  const uploads = new Map();
  const missing = [];
  const byId = new Map();
  const requests = [];
  for (const entry of channels) {
    const filter = channelLookup(entry);
    if (filter.id) byId.set(filter.id, entry);
    else requests.push({ filter, entry });
  }
  const ids = [...byId.keys()];
  for (let i = 0; i < ids.length; i += DETAIL_LIMIT) {
    const group = ids.slice(i, i + DETAIL_LIMIT);
    requests.push({ filter: { id: group.join(",") }, group });
  }
  await inGroups(requests, async ({ filter, entry, group }) => {
    const results = await list("channels", {
      ...filter, part: "contentDetails", maxResults: group?.length ?? 1,
      fields: "pageInfo(totalResults),items(id,contentDetails/relatedPlaylists/uploads)",
    }, key);
    for (const item of results) {
      const playlist = item?.contentDetails?.relatedPlaylists?.uploads;
      if (!CHANNEL_ID.test(item?.id) || !hasText(playlist) || (group && !group.includes(item.id))) {
        throw new Error(invalid);
      }
      // ハンドルとチャンネルURLが同一の投稿者を指す場合も一度だけ取得する。
      uploads.set(item.id, playlist);
    }
    if (group) {
      for (const id of group) if (!results.some(item => item.id === id)) missing.push(byId.get(id));
    } else if (!results.length) missing.push(entry);
  });
  return { uploads, missing };
}

export async function fetchFavorites(channels, key) {
  const { uploads, missing } = await findUploads(channels, key);
  const sources = new Map();
  await inGroups([...uploads.values()], async playlistId => {
    const posts = await list("playlistItems", {
      part: "contentDetails", playlistId, maxResults: UPLOAD_LIMIT,
      fields: "pageInfo(totalResults),items(contentDetails/videoId)",
    }, key);
    for (const item of posts) {
      const id = item?.contentDetails?.videoId;
      if (typeof id !== "string" || !VIDEO_ID.test(id)) throw new Error(invalid);
      sources.set(id, []);
    }
  });
  const videos = await fetchDetails(sources, key);
  return {
    videos: videos.filter(video => uploads.has(video.channelId)),
    channelIds: new Set(uploads.keys()), missing,
  };
}

export async function fetchInterests(keywords, key, favorites) {
  // 検索元のキーワードをすべて保持し、詳細の照会はIDごとに1回にまとめる。
  const sources = new Map();
  for (const keyword of keywords) {
    const results = await list("search", {
      part: "snippet", type: "video", q: keyword, order: "date", maxResults: SEARCH_LIMIT,
      videoEmbeddable: true, videoSyndicated: true, fields: "pageInfo(totalResults),items(id/videoId)",
    }, key);
    for (const result of results) {
      const id = result?.id?.videoId;
      if (typeof id !== "string" || !VIDEO_ID.test(id)) throw new Error(invalid);
      if (!sources.has(id)) sources.set(id, new Set());
      sources.get(id).add(keyword);
    }
  }
  // 検索にも出た登録先の動画で同じ投稿者を二重に選ばない。
  for (const video of favorites.videos) sources.delete(video.id);
  const videos = await fetchDetails(sources, key);
  return videos.filter(video => !favorites.channelIds.has(video.channelId));
}
