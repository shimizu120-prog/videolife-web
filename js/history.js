import { DETAIL_LIMIT, HISTORY_BATCHES, REFRESH_AGE_MS } from "../config/config.js";
import { loadState, saveState } from "./storage.js?v=1.2";
import { recheckHistory } from "./youtubeApi.js?v=1.2";

// 子ども向け（指定が確認できないものを含む）は一時的な画面遷移のみ。
// 視聴履歴・途中位置・視聴時間・完了日時はいずれも永続化しない。
const temporary = new Set();
export function resetTemporary() {
  temporary.clear();
}

export function statusOf(video) {
  if (video.unavailable) return "unavailable";
  if (video.completedAt || temporary.has(video.id)) return "watched";
  return video.partial || video.position > 0 ? "partial" : "new";
}

// 合計実視聴時間は再抽選でリセットしない。端数を切り上げて予算を超えないようにする。
export function remainingSeconds(set, limitMinutes = set.profile.limitMinutes) {
  return Math.max(0, limitMinutes * 60 - Math.ceil(set.watchedMs / 1000));
}

export function summary(set) {
  const playable = set.videos.filter(v => !v.unavailable);
  const watched = playable.filter(v => statusOf(v) === "watched").length;
  const totalWatched = set.archived.filter(v => v.completedAt).length
    + set.videos.filter(v => v.completedAt || temporary.has(v.id)).length;
  const complete = watched > 0 && watched === playable.length;
  const exhausted = remainingSeconds(set) === 0;
  return { totalWatched, available: playable.length, complete, exhausted };
}

// 同じ更新期間内だけ、一覧から外れた動画も再開に必要な状態を保持する。
// 日付をまたぐ視聴は再生を始めたセットの更新期間に結び付ける。
export function dailyProgress(set) {
  const records = new Map();
  if (!set) return records;
  for (const video of [...set.archived, ...set.videos]) {
    const { id, position, completedAt, unavailable } = video;
    const partial = !completedAt && Boolean(position || video.partial);
    if (partial || completedAt || unavailable) records.set(id, { id, position, completedAt, unavailable, partial });
  }
  return records;
}

export function exclusions(history, records) {
  // 通常更新では records が空なので、前の期間までに視聴した全IDを除外する。
  const ids = new Set(history.map(item => item.id));
  for (const record of records.values()) {
    if (record.unavailable) ids.add(record.id);
    else ids.delete(record.id);
  }
  return ids;
}

export function restoreProgress(videos, records) {
  for (const video of videos) {
    const record = records.get(video.id);
    if (!record) continue;
    records.delete(video.id);
    if (video.madeForKids) continue;
    video.position = Math.min(record.position, video.seconds);
    video.completedAt = record.completedAt;
    video.partial = record.partial;
  }
  return [...records.values()];
}

function recordPosition(video, position, ended, history) {
  if (video.completedAt) return;
  if (ended) {
    video.completedAt = Date.now();
    video.position = 0;
    video.partial = false;
  } else if (Number.isFinite(position) && position >= 0) {
    // 先頭にシークしても一度視聴を始めた記録は残す。
    video.partial = Boolean(video.partial || video.position || position > 0);
    video.position = Math.min(video.seconds, Math.floor(position));
  }
  if ((video.partial || ended) && !history.some(item => item.id === video.id)) {
    history.push({ id: video.id, watchedAt: Date.now(), checkedAt: video.fetchedAt });
  }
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
    recordPosition(video, position, ended, data.history);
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
