import { MISSING_KEY, MIN_SECONDS, ON_PAGES } from "../config/config.js";
import { readProfile } from "./profile.js";
import {
  StorageError, loadState, saveState, saveProfile, observeState, clearData,
  exclusiveUpdate, reserve, renewReservation, release, setBrowserKey,
} from "./storage.js";
import { getApiKey, fetchFavorites, fetchInterests } from "./youtubeApi.js";
import { planVideos, selectVideos } from "./videoSelector.js";
import { periodFor, monitorSchedule } from "./scheduler.js";
import { historyChanges, applyChanges, updateWatch, summary, resetTemporary } from "./history.js";
import { VideoPlayer } from "./videoPlayer.js?v=1.1";
import * as ui from "./ui.js?v=1.1";

let displayedId = null;
let replayId = null;
let viewing = null;
let player = null;
let updating = false;
let failure = null;
let stopped = false;
let revision = 0;
const current = set => set && set.nextAt > Date.now();
const editing = () => ["profile", "saved"].includes(ui.screen());

function destroyPlayer() {
  player?.destroy();
  player = null;
  ui.removeFrame();
}

function leavePlayer() {
  destroyPlayer();
  if (viewing) {
    viewing = null;
    release();
  }
}

function fatal(error) {
  stopped = true;
  revision++;
  try { leavePlayer(); } catch { /* 保存自体が許可されていない場合 */ }
  const storage = error instanceof StorageError;
  ui.feedback(storage ? "保存データを確認してください" : "処理を続けられませんでした",
    storage ? error.message : "ページを再読み込みしてください。");
}

// DOM、タイマー、公式APIのどの入口からでも同期・非同期の失敗を画面に伝える。
function safe(fn) {
  return (...args) => {
    try { Promise.resolve(fn(...args)).catch(fatal); }
    catch (error) { fatal(error); }
  };
}

function renderSet(set, notice) {
  if (displayedId !== set.id) {
    resetTemporary();
    displayedId = set.id;
    replayId = null;
  }
  const { complete, available } = summary(set);
  if (available && (set.ended || (complete && replayId !== set.id))) ui.showDone(set, notice);
  else ui.showList(set, notice);
}

async function extract() {
  // ロック取得後にも再検査。別タブが先に確定したセットは変更しない。
  const before = loadState();
  if (!before || current(before.set)) return;
  const token = revision;
  const profile = before.profile;
  const schedule = periodFor(Date.now(), profile.hour, before.set);
  const key = await getApiKey();
  const changes = await historyChanges(before.history, key);
  const history = applyChanges(before.history, changes);
  const budget = profile.limitMinutes * 60;
  const sources = await fetchFavorites(profile.channels, key);
  const favorites = planVideos(sources.videos, history, profile.count, budget, true);
  const slots = profile.count - favorites.count;
  const remaining = budget - favorites.minimum;
  // 優先枠だけで埋まる場合、検索APIは使わない。
  const candidates = slots && remaining >= MIN_SECONDS && profile.keywords.length
    ? await fetchInterests(profile.keywords, key, sources) : [];
  const interests = planVideos(candidates, history, slots, remaining, false);
  const data = loadState();
  if (token !== revision || !data || current(data.set) || before.set?.id !== data.set?.id) return;

  data.history = applyChanges(data.history, changes);
  const videos = selectVideos(favorites, interests, budget);
  data.set = {
    id: schedule.startAt + "-" + Math.random().toString(36).slice(2),
    profile, ...schedule, selectedAt: Date.now(), videos,
    totalSeconds: videos.reduce((total, v) => total + v.seconds, 0),
    watchedMs: 0, ended: false, missingChannels: sources.missing,
  };
  // 0件も確定結果。途中失敗の場合はこの書き込みに到達しない。
  saveState(data);
}

async function refresh() {
  if (updating || stopped) return;
  updating = true;
  const token = revision;
  let acquired = false;
  try {
    acquired = await exclusiveUpdate(extract);
  } catch (error) {
    if (error instanceof StorageError) throw error;
    if (token === revision) failure = error.message;
  } finally {
    updating = false;
  }
  if (stopped || token !== revision || editing() || viewing) return;
  const data = loadState();
  if (data && !current(data.set) && !failure && !acquired) {
    ui.feedback("動画の更新を待っています", "別のタブでの視聴または読み込みが終わると更新します。");
    return;
  }
  return home();
}

function home(notice = "") {
  if (stopped) return;
  const data = loadState();
  if (!data) {
    failure = displayedId = replayId = null;
    resetTemporary();
    ui.showProfile(null);
    return;
  }
  if (current(data.set)) {
    failure = null;
    renderSet(data.set, notice);
    return;
  }
  if (failure) {
    ui.feedback("動画を取得できませんでした", failure, failure !== MISSING_KEY, true);
    return;
  }
  ui.feedback("今日の動画", "動画を読み込み中です…");
  return refresh();
}

function synchronize(external = false) {
  if (stopped) return;
  const data = loadState();
  if (!data) {
    if (ui.screen() !== "profile" || ui.get("consent-row").hidden) {
      revision++;
      leavePlayer();
      return home();
    }
    return;
  }
  if (viewing) {
    // 期限到来では中断しない。削除・任意終了など、別タブでの確定操作は反映する。
    if (data.set?.id !== viewing.setId || data.set.ended) {
      leavePlayer();
      return home();
    }
    renewReservation("watch");
    return;
  }
  if (updating) {
    renewReservation();
    return;
  }
  if (editing()) {
    if (!ui.get("consent-row").hidden) return home();
    if (!current(data.set) && !failure) return refresh();
    if (ui.screen() === "saved") ui.showSaved(data.set);
    return;
  }
  if (current(data.set)) {
    if (external || data.set.id !== displayedId || ui.screen() === "feedback") return home();
  } else if (!failure) return home();
}

function submitProfile(event) {
  event.preventDefault();
  const initial = !ui.get("consent-row").hidden;
  let profile;
  try { profile = readProfile(event.currentTarget); }
  catch (error) { return ui.inputError(error.message, error.field ?? "keywords"); }
  if (initial && !ui.get("consent").checked) {
    return ui.inputError("利用規約とプライバシーポリシーをご確認のうえ、同意してください。", "consent");
  }
  const data = saveProfile(profile, initial);
  if (initial || !data) return home();
  replayId = null;
  ui.showSaved(data.set);
}

function submitKey(event) {
  event.preventDefault();
  if (!ON_PAGES || ui.get("key-form").hidden || updating || stopped) return;
  const field = ui.get("api-key");
  const key = field.value.trim();
  if (!/^[a-zA-Z0-9_-]{20,160}$/.test(key)) {
    ui.get("key-error").textContent = "Google Cloudで発行したAPIキーだけを貼り付けてください。";
    ui.get("key-error").hidden = false;
    field.focus();
    return;
  }
  field.value = "";
  setBrowserKey(key, ui.get("remember-key").checked);
  failure = null;
  return home();
}

function finishDay() {
  const data = loadState();
  if (!current(data?.set) || data.set.id !== displayedId) return home();
  if (!window.confirm("本日の視聴を終了しますか？ 次回の動画更新までは視聴できなくなります。")) return;
  const latest = loadState();
  if (current(latest?.set) && latest.set.id === displayedId) {
    latest.set.ended = true;
    saveState(latest);
  }
  replayId = null;
  return home();
}

function record(sample) {
  return viewing && updateWatch(viewing.setId, viewing.videoId, sample);
}

function endPlayback(sample, message = "") {
  record(sample);
  leavePlayer();
  replayId = null;
  return home(message);
}

function playerError(error, sample) {
  if (error.unavailable) return endPlayback({ ...sample, unavailable: true }, error.message);
  if (!record(sample)) {
    leavePlayer();
    return home();
  }
  destroyPlayer();
  ui.showPlayError(error.message);
}

function startPlayer() {
  const set = loadState()?.set;
  const video = set?.videos.find(v => viewing?.videoId === v.id);
  if (!video || video.unavailable || set.ended || set.id !== viewing?.setId) {
    leavePlayer();
    return home();
  }
  const target = ui.showPlayer(video);
  player = new VideoPlayer(video, {
    ready: safe(() => { ui.get("player-loading").hidden = true; }),
    manual: safe(needed => { ui.get("manual-play").hidden = !needed; }),
    progress: safe(sample => {
      if (!record(sample)) {
        leavePlayer();
        return home();
      }
    }),
    ended: safe(sample => endPlayback({ ...sample, ended: true })),
    error: safe(playerError),
  });
  return player.mount(target);
}

function chooseVideo(event) {
  const card = event.target.closest("button[data-id]");
  if (!card || card.disabled || viewing) return;
  const set = loadState()?.set;
  if (!current(set) || set.id !== displayedId || set.ended) return home();
  if (!reserve("watch")) return ui.showList(set, "別のタブで視聴または更新中です。");
  viewing = { setId: set.id, videoId: card.dataset.id };
  return startPlayer();
}

function erase() {
  if (!window.confirm("このブラウザの動画安心システムの保存データをすべて削除しますか？ この操作は取り消せません。")) return;
  ui.get("policy").close();
  revision++;
  leavePlayer();
  clearData();
  stopped = false;
  location.reload();
}

function initialize() {
  ui.initializeUI();
  const click = (id, action) => ui.get(id).addEventListener("click", safe(action));
  if (ON_PAGES) {
    ui.get("key-form").addEventListener("submit", safe(submitKey));
    click("forget-key", () => {
      setBrowserKey("", false);
      ui.get("api-key").value = "";
      ui.get("forget-key").hidden = true;
      ui.get("forgot-key").hidden = false;
    });
  }
  ui.get("profile-form").addEventListener("submit", safe(submitProfile));
  click("cancel", () => home());
  click("return", () => home());
  click("settings", () => ui.showProfile(loadState()?.profile));
  click("cards", chooseVideo);
  click("finish", finishDay);
  click("back", () => {
    player?.flush();
    leavePlayer();
    return home();
  });
  click("replay", () => {
    replayId = displayedId;
    return home();
  });
  click("retry", () => {
    failure = null;
    return home();
  });
  click("retry-player", startPlayer);
  click("erase", erase);
  document.addEventListener("visibilitychange", safe(() => {
    if (document.hidden) player?.flush();
  }));
  window.addEventListener("pagehide", safe(() => {
    player?.flush();
    leavePlayer();
    if (updating) release();
  }));
  window.addEventListener("pageshow", safe(event => {
    if (event.persisted && ui.screen() === "watch") return home();
  }));
  observeState(safe(() => synchronize(true)));
  monitorSchedule(safe(() => synchronize()));
  return home();
}

safe(initialize)();
