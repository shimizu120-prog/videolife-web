import { MISSING_KEY, MIN_SECONDS, ON_PAGES } from "../config/config.js?v=1.2";
import { readProfile, sameSelection } from "./profile.js?v=1.2";
import {
  StorageError, loadState, saveState, saveProfile, observeState, clearData,
  exclusiveUpdate, reserve, renewReservation, release, setBrowserKey,
} from "./storage.js?v=1.2";
import { getApiKey, fetchFavorites, fetchInterests } from "./youtubeApi.js?v=1.2";
import { planVideos, selectVideos } from "./videoSelector.js?v=1.2";
import { periodFor, monitorSchedule } from "./scheduler.js";
import {
  historyChanges, applyChanges, updateWatch, summary, resetTemporary,
  dailyProgress, exclusions, restoreProgress, remainingSeconds,
} from "./history.js?v=1.2";
import { VideoPlayer } from "./videoPlayer.js?v=1.1";
import * as ui from "./ui.js?v=1.2";

let displayedId = null;
let replayId = null;
let viewing = null;
let player = null;
let updating = false;
let failure = null;
let retryRedraw = null;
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
  const { complete, exhausted } = summary(set);
  if (set.ended || exhausted || (complete && replayId !== set.id)) ui.showDone(set, notice);
  else ui.showList(set, notice);
}

async function selectForProfile(profile, budget, excluded, key) {
  const sources = await fetchFavorites(profile.channels, key);
  const favorites = planVideos(sources.videos, excluded, profile.count, budget, true);
  const slots = profile.count - favorites.count;
  const remaining = budget - favorites.minimum;
  // 優先枠だけで埋まる場合、検索APIは使わない。
  const candidates = slots && remaining >= MIN_SECONDS && profile.keywords.length
    ? await fetchInterests(profile.keywords, key, sources) : [];
  const interests = planVideos(candidates, excluded, slots, remaining, false);
  return { videos: selectVideos(favorites, interests, budget), missingChannels: sources.missing };
}

function canRedraw(data, request) {
  return current(data?.set) && data.set.id === request.id && !data.set.ended
    && sameSelection(data.profile, request.profile);
}

async function extract(request) {
  // 通常更新と再抽選のどちらもロック取得後に再確認する。
  const before = loadState();
  if (!before || (request ? !canRedraw(before, request) : current(before.set))) return;
  const token = revision;
  const previous = request ? before.set : null;
  const profile = before.profile;
  const budget = previous ? remainingSeconds(previous, profile.limitMinutes) : profile.limitMinutes * 60;
  if (budget < MIN_SECONDS) return;
  const schedule = previous ? { startAt: previous.startAt, nextAt: previous.nextAt }
    : periodFor(Date.now(), profile.hour, before.set);
  const records = dailyProgress(previous);
  const key = await getApiKey();
  const changes = await historyChanges(before.history, key);
  const excluded = exclusions(applyChanges(before.history, changes), records);
  const { videos, missingChannels } = await selectForProfile(profile, budget, excluded, key);

  // 通信中に別の一覧・プロフィールが確定した場合や期限を過ぎた場合は破棄する。
  const data = loadState();
  if (token !== revision || !data || before.set?.id !== data.set?.id
    || !sameSelection(data.profile, profile) || schedule.nextAt <= Date.now()) return;
  if (request && (!canRedraw(data, request) || data.set.watchedMs !== previous.watchedMs)) return;

  data.history = applyChanges(data.history, changes);
  data.set = {
    id: schedule.startAt + "-" + Math.random().toString(36).slice(2),
    // 更新時刻の変更は現在の期限を迎えた後にだけ反映する。
    profile: { ...profile, hour: previous?.profile.hour ?? profile.hour },
    ...schedule, selectedAt: Date.now(), videos, missingChannels, budgetSeconds: budget,
    archived: restoreProgress(videos, records),
    totalSeconds: videos.reduce((total, v) => total + v.seconds, 0),
    watchedMs: previous?.watchedMs ?? 0, ended: false,
  };
  // 0件も確定結果。通信に失敗したときは従来の一覧を残す。
  saveState(data);
  return data.set.id;
}

async function refresh(request = null) {
  if (updating || stopped) return;
  updating = true;
  const token = revision;
  let acquired = false;
  let selectedId;
  let errorMessage;
  try {
    acquired = await exclusiveUpdate(async () => { selectedId = await extract(request); });
  } catch (error) {
    if (error instanceof StorageError) throw error;
    errorMessage = error.message;
  } finally {
    updating = false;
  }
  if (stopped || token !== revision || viewing) return;
  const data = loadState();
  if (request) return finishRedraw(data, request, selectedId, errorMessage);
  failure = errorMessage;
  if (editing()) return;
  if (data && !current(data.set) && !failure && !acquired) {
    ui.feedback("動画の更新を待っています", "別のタブでの視聴または読み込みが終わると更新します。");
    return;
  }
  return home();
}

function finishRedraw(data, request, selectedId, errorMessage) {
  if (selectedId && data?.set?.id === selectedId && current(data.set)) {
    resetTemporary();
    ui.showSaved(data.set, data.set.videos.length ? "残り時間に合わせて、今日の動画を選び直しました。"
      : "残り時間と新しい条件に合う動画は見つかりませんでした。");
    return;
  }
  if (!canRedraw(data, request)) return home();
  if (remainingSeconds(data.set, data.profile.limitMinutes) < MIN_SECONDS) return saveShortBudget(data);
  retryRedraw = request;
  const message = errorMessage || "別のタブでの視聴や更新が終わってから再試行してください。";
  ui.feedback("動画を選び直せませんでした", message, message !== MISSING_KEY, false, true);
}

function home(notice = "") {
  retryRedraw = null;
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
    if (ui.screen() === "saved") ui.updateSaved(data.set);
    return;
  }
  if (retryRedraw && canRedraw(data, retryRedraw)) return;
  if (current(data.set)) {
    if (external || data.set.id !== displayedId || ui.screen() === "feedback") return home();
  } else if (!failure) return home();
}

function saveShortBudget(data) {
  data.set.profile.limitMinutes = data.profile.limitMinutes;
  saveState(data);
  ui.showSaved(data.set, summary(data.set).exhausted ? "本日の視聴時間が上限に達しました。"
    : "残り時間が5分未満のため、今日の動画はそのままです。");
}

function redraw(request) {
  retryRedraw = null;
  ui.feedback("今日の動画", "残り時間に合わせて動画を選んでいます…");
  return refresh(request);
}

function submitProfile(event) {
  event.preventDefault();
  if (updating || stopped) return;
  const initial = !ui.get("consent-row").hidden;
  let profile;
  try { profile = readProfile(event.currentTarget); }
  catch (error) { return ui.inputError(error.message, error.field ?? "keywords"); }
  if (initial && !ui.get("consent").checked) {
    return ui.inputError("利用規約とプライバシーポリシーをご確認のうえ、同意してください。", "consent");
  }
  const { data, previous } = saveProfile(profile, initial);
  failure = null;
  if (initial || !data || !current(data.set)) return home();
  replayId = null;
  if (sameSelection(previous, profile)) {
    return ui.showSaved(data.set, previous.hour === profile.hour ? "今日の動画はそのままです。"
      : "新しい更新時刻は次回の動画更新後から適用されます。");
  }
  if (data.set.ended) return ui.showSaved(data.set, "本日の視聴は終了しました。変更は次回の更新時に反映されます。");
  if (remainingSeconds(data.set, profile.limitMinutes) < MIN_SECONDS) return saveShortBudget(data);
  return redraw({ id: data.set.id, profile });
}

function retry() {
  failure = null;
  if (retryRedraw) return redraw(retryRedraw);
  return home();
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
  return retry();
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
  if (!video || video.unavailable || set.ended || summary(set).exhausted || set.id !== viewing?.setId) {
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
  if (!current(set) || set.id !== displayedId || set.ended || summary(set).exhausted) return home();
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
  click("settings", () => {
    const data = loadState();
    ui.showProfile(data?.profile, current(data?.set) && data.set.ended);
  });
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
  click("retry", retry);
  click("keep-list", () => home());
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
