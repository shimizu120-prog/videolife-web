import {
  STORAGE_KEY, VERSION, VIDEO_ID, MAX_AGE_MS, MIN_SECONDS, MAX_SECONDS, DEFAULT_LIMIT_MINUTES, CHECK_MS,
} from "../config/config.js?v=1.2";
import { isProfile } from "./profile.js?v=1.2";

const lockKey = STORAGE_KEY + ":busy";
// プロフィールや視聴履歴にキーを混ぜない。保存を選ばない限りページ内だけで使う。
const keyStorage = STORAGE_KEY + ":youtubeKey";
let pageKey = "";
const owner = Date.now() + "-" + Math.random().toString(36).slice(2);
const corrupt = "保存データが破損しているか、対応していない形式です。再読み込みしても直らない場合は、下の「利用規約・プライバシー」から保存データを削除し、再設定してください。";
const accessError = "ブラウザの保存機能を利用できません。サイトデータの保存を許可して再読み込みしてください。";
const saveError = "データを保存できませんでした。ブラウザの空き容量とサイトデータの設定を確認し、再読み込みしてください。";
export class StorageError extends Error {}

const timestamp = value => Number.isSafeInteger(value) && value > 0 && value < 8640000000000000;
const validId = id => typeof id === "string" && VIDEO_ID.test(id);
const unique = items => new Set(items.map(item => item.id)).size === items.length;
const text = value => typeof value === "string" && value.trim().length > 0;

function validProgress(v) {
  return validId(v?.id) && Number.isSafeInteger(v.position) && v.position >= 0
    && (v.partial === undefined || typeof v.partial === "boolean")
    && typeof v.unavailable === "boolean" && (v.completedAt === null || timestamp(v.completedAt));
}

function validVideo(v, profile) {
  return validProgress(v) && text(v.title) && text(v.channel)
    && (v.favorite ? profile.channels.length > 0 && v.category === v.channel : profile.keywords.includes(v.category))
    && Number.isInteger(v.seconds) && v.seconds >= MIN_SECONDS && v.position <= v.seconds
    && typeof v.madeForKids === "boolean" && timestamp(v.fetchedAt)
    && (!v.madeForKids || (v.completedAt === null && v.position === 0 && !v.partial));
}

function validSet(set) {
  return set === null || (text(set?.id) && isProfile(set.profile)
    && timestamp(set.startAt) && timestamp(set.selectedAt) && timestamp(set.nextAt)
    && set.startAt < set.nextAt && set.selectedAt >= set.startAt
    && typeof set.ended === "boolean" && Number.isFinite(set.watchedMs) && set.watchedMs >= 0
    && (set.missingChannels === undefined || (Array.isArray(set.missingChannels)
      && set.missingChannels.every(value => set.profile.channels.includes(value))))
    && Array.isArray(set.videos) && set.videos.length <= set.profile.count
    && set.videos.every(v => validVideo(v, set.profile))
    && Array.isArray(set.archived) && set.archived.every(validProgress)
    && unique([...set.videos, ...set.archived])
    && set.totalSeconds === set.videos.reduce((total, v) => total + v.seconds, 0)
    // 残り5分未満で上限を下げた場合は、直前の一覧を抽選時の予算で検証する。
    && Number.isSafeInteger(set.budgetSeconds) && set.budgetSeconds <= MAX_SECONDS
    && set.totalSeconds <= set.budgetSeconds);
}

function validState(data) {
  return data?.version === VERSION && isProfile(data.profile) && validSet(data.set)
    && Array.isArray(data.history) && data.history.every(item =>
      validId(item?.id) && timestamp(item.checkedAt) && timestamp(item.watchedAt))
    && unique(data.history);
}

function get(key) {
  try { return localStorage.getItem(key); }
  catch { throw new StorageError(accessError); }
}

function put(key, data) {
  try { localStorage.setItem(key, JSON.stringify(data)); }
  catch { throw new StorageError(saveError); }
}

function remove(key) {
  try { localStorage.removeItem(key); }
  catch { throw new StorageError(accessError); }
}

export function browserKey() {
  if (pageKey) return pageKey;
  const raw = get(keyStorage);
  if (!raw) return "";
  try {
    const key = JSON.parse(raw);
    return typeof key === "string" ? key.trim() : "";
  } catch { return ""; }
}

export function setBrowserKey(key, remember) {
  if (remember && key) put(keyStorage, key);
  else remove(keyStorage);
  pageKey = remember ? "" : key;
}

export function saveState(data) {
  if (!validState(data)) throw new StorageError(corrupt);
  put(STORAGE_KEY, data);
}

export function loadState() {
  const raw = get(STORAGE_KEY);
  if (raw === null) return null;
  let data;
  try { data = JSON.parse(raw); }
  catch { throw new StorageError(corrupt); }
  // 現在のセットと次回用プロフィールは別々に移行する。期限・再生位置・履歴はそのまま残す。
  const migrating = data?.version === 1 || data?.version === 2;
  if (data?.version === 1) {
    const upgrade = profile => ({ ...profile, channels: [], limitMinutes: DEFAULT_LIMIT_MINUTES });
    data.profile = upgrade(data.profile);
    if (data.set && typeof data.set === "object") data.set.profile = upgrade(data.set.profile);
  }
  if (migrating) {
    if (data.set && typeof data.set === "object") {
      data.set.archived = [];
      data.set.budgetSeconds = data.set.profile?.limitMinutes * 60;
    }
    data.version = VERSION;
  }
  if (!validState(data)) throw new StorageError(corrupt);

  // 旧版は再生途中のIDを履歴に持たない。現在の一覧から復元できる分を取り込む。
  if (migrating && data.set) {
    for (const v of data.set.videos) {
      if (v.madeForKids || (!v.position && !v.completedAt) || data.history.some(item => item.id === v.id)) continue;
      data.history.push({ id: v.id, watchedAt: v.completedAt ?? data.set.selectedAt, checkedAt: v.fetchedAt });
    }
  }

  // 閉じていた間に期限を過ぎたAPIデータは、表示・利用する前に破棄する。
  const cutoff = Date.now() - MAX_AGE_MS;
  const history = data.history.filter(entry => entry.checkedAt > cutoff);
  const expired = data.set && (data.set.selectedAt <= cutoff
    || data.set.videos.some(v => v.fetchedAt <= cutoff));
  if (migrating || expired || history.length !== data.history.length) {
    if (expired) data.set = null;
    data.history = history;
    saveState(data);
  }
  return data;
}

export function saveProfile(profile, initial) {
  const data = loadState();
  if (initial !== !data) return {};
  const previous = data?.profile;
  const next = data || { version: VERSION, set: null, history: [] };
  next.profile = profile;
  saveState(next);
  return { data: next, previous };
}

export function clearData() {
  setBrowserKey("", false);
  remove(STORAGE_KEY);
  remove(lockKey);
}

export function observeState(callback) {
  window.addEventListener("storage", event => {
    if (!event.key || event.key === STORAGE_KEY || (event.key === lockKey && !event.newValue)) callback();
  });
}

// HTTPS・localhost では Web Locks を使う。LAN の HTTP 等でも期限付きの
// 予約を置き、別タブの同時取得とプレイヤー表示中の更新をできる限り防ぐ。
function lease() {
  let last;
  const raw = get(lockKey);
  try { last = JSON.parse(raw); } catch { last = null; }
  return last?.expires > Date.now() && last.expires <= Date.now() + 4 * CHECK_MS ? last : null;
}

export function reserve(kind) {
  if (lease()) return false;
  put(lockKey, { owner, kind, expires: Date.now() + 3 * CHECK_MS });
  return lease()?.owner === owner;
}

export function renewReservation(kind) {
  const held = lease();
  if (!held && kind === "watch") return reserve(kind);
  if (held?.owner === owner) put(lockKey, { ...held, expires: Date.now() + 3 * CHECK_MS });
}

export function release() {
  if (lease()?.owner === owner) remove(lockKey);
}

export async function exclusiveUpdate(action) {
  const run = async () => {
    if (!reserve("update")) return false;
    try {
      await action();
      return true;
    } finally { release(); }
  };
  if (navigator.locks) {
    return navigator.locks.request(lockKey, { ifAvailable: true }, lock => lock ? run() : false);
  }
  return run();
}
