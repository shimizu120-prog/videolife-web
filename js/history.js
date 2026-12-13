import { DETAIL_LIMIT, HISTORY_BATCHES, REFRESH_AGE_MS } from "../config/config.js";
import { loadState, saveState } from "./storage.js";
import { recheckHistory } from "./youtubeApi.js";

// 子ども向け（指定が確認できないものを含む）は一時的な画面遷移のみ。
// 視聴履歴・途中位置・視聴時間・完了日時はいずれも永続化しない。
const temporary = new Set();
export function resetTemporary() {
  temporary.clear();
}

export function statusOf(video) {
  if (video.unavailable) return "unavailable";
  if (video.completedAt || temporary.has(video.id)) return "watched";
  return video.position > 0 ? "partial" : "new";
}

export function summary(set) {
  const playable = set.videos.filter(v => !v.unavailable);
  const watched = playable.filter(v => statusOf(v) === "watched").length;
  return { watched, available: playable.length, complete: watched > 0 && watched === playable.length };
}

export function updateWatch(setId, videoId, { position, elapsed = 0, ended, unavailable }) {
  // 毎回最新の状態を読み、別タブで保存された設定やすでに確定した終了を上書きしない。
  const data = loadState();
  const set = data?.set;
  if (set?.id !== setId || set.ended) return false;
  const video = set.videos.find(v => v.id === videoId);
  if (!video || video.unavailable) return false;
  if (video.madeForKids && ended) {
    temporary.add(video.id);
    return true;
  }
  if (unavailable) video.unavailable = true;
  if (!video.madeForKids) {
    set.watchedMs += elapsed;
    if (!video.completedAt && position >= 0) video.position = Math.min(video.seconds, Math.floor(position));
    if (ended && !video.completedAt) {
      video.completedAt = Date.now();
      video.position = 0;
      data.history.push({ id: video.id, watchedAt: video.completedAt, checkedAt: video.fetchedAt });
    }
  }
  saveState(data);
  return true;
}

export async function historyChanges(history, key) {
  // 再確認に成功したIDは30日を越えても除外し続ける。大量の一括照会は避ける。
  const cutoff = Date.now() - REFRESH_AGE_MS;
  const due = history.filter(entry => entry.checkedAt <= cutoff)
    .sort((a, b) => a.checkedAt - b.checkedAt).slice(0, HISTORY_BATCHES * DETAIL_LIMIT);
  const changes = new Map();
  for (let i = 0; i < due.length; i += DETAIL_LIMIT) {
    const ids = due.slice(i, i + DETAIL_LIMIT).map(entry => entry.id);
    const confirmed = await recheckHistory(ids, key);
    for (const id of ids) changes.set(id, confirmed.has(id) ? Date.now() : null);
  }
  return changes;
}

export function applyChanges(history, changes) {
  return history.filter(entry => {
    if (!changes.has(entry.id)) return true;
    entry.checkedAt = changes.get(entry.id);
    return entry.checkedAt !== null;
  });
}
