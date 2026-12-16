import {
  DEFAULT_COUNT, DEFAULT_HOUR, DEFAULT_LIMIT_MINUTES, LIMITS, NO_VIDEOS, UNAVAILABLE,
  ON_PAGES, MISSING_KEY, KEY_ERROR,
} from "../config/config.js";
import { statusOf, summary, remainingSeconds } from "./history.js?v=1.2";
import { browserKey, StorageError } from "./storage.js?v=1.2";
import { isThumbnail } from "./youtubeApi.js?v=1.2";

export const get = id => document.getElementById(id);
export const screen = () => document.querySelector("main > section:not([hidden])")?.id;
const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", year: "numeric", month: "long", day: "numeric", weekday: "short",
});
const hourFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const shortDate = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", month: "long", day: "numeric", weekday: "short",
});
const pad = value => String(value).padStart(2, "0");
const minutes = seconds => Math.floor(seconds / 60) + "分" + pad(seconds % 60) + "秒";
const timeLabel = seconds => seconds % 60 ? minutes(seconds) : seconds / 60 + "分";
function duration(seconds) {
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor(seconds / 60) % 60;
  return (hours ? hours + ":" + pad(mins) : mins) + ":" + pad(seconds % 60);
}
const states = { new: "未視聴", partial: "途中まで視聴", watched: "✓ 視聴済み", unavailable: "視聴不可" };

const icons = [
  [/AI|技術|プログラ|科学|パソコン|IT関連/i, "chip"],
  [/ゲーム|ホロライブ|実況|game|Vtuber/i, "game"],
  [/囲碁|将棋|チェス|ボード/, "board"],
  [/野球|スポーツ|テニス|サッカー|バスケ/, "ball"],
  [/哲学|文学|読書|歴史|学習|本屋|解説/, "book"],
  [/音楽|歌|楽器|ピアノ|music|ギター/i, "music"],
  [/旅行|自然|登山|風景|キャンプ|釣り/, "nature"],
  [/料理|食|カフェ|コーヒー|お茶/, "cup"],
];

function show(id, settings = false) {
  get("api-key").value = "";
  const changed = screen() !== id;
  for (const section of document.querySelectorAll("main > section")) section.hidden = section.id !== id;
  get("settings").hidden = !settings;
  get("back").hidden = id !== "watch";
  document.body.dataset.screen = id;
  const heading = get(id).querySelector("h1");
  document.title = heading.textContent + "｜動画安心システム";
  if (changed) {
    window.scrollTo(0, 0);
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
}

function showNext(id, set) {
  const format = id === "today" ? shortDate : dateFormat;
  const text = set && set.nextAt > Date.now()
    ? format.format(set.nextAt) + " " + hourFormat.format(set.nextAt) : "次回の動画取得時";
  get(id).querySelector(".next strong").textContent = text;
}

export function initializeUI() {
  get("key-policy").hidden = !ON_PAGES;
  get("allowed-site").textContent = location.origin + "/*";
  for (let hour = 0; hour < 24; hour++) get("hour").add(new Option(pad(hour) + ":00", hour));
  for (const limit of LIMITS) get("limit").add(new Option(limit + "分", limit));
  for (const button of document.querySelectorAll("[data-policy]")) {
    button.addEventListener("click", () => {
      get("forgot-key").hidden = true;
      try { get("forget-key").hidden = !ON_PAGES || !browserKey(); }
      catch (error) {
        if (!(error instanceof StorageError)) throw error;
        get("forget-key").hidden = true;
      }
      get("policy").showModal();
    });
  }
  get("close").addEventListener("click", () => get("policy").close());
}

export function showProfile(profile, ended = false) {
  document.body.dataset.profile = profile ? "edit" : "first";
  get("profile-title").textContent = profile ? "プロフィール設定" : "初期設定";
  get("intro").hidden = Boolean(profile);
  get("edit-intro").hidden = !profile || ended;
  get("closed-intro").hidden = !profile || !ended;
  get("keywords").value = profile?.keywords.join("\n") ?? "";
  get("channels").value = profile?.channels.join("\n") ?? "";
  get("limit").value = profile?.limitMinutes ?? DEFAULT_LIMIT_MINUTES;
  get("profile-form").elements.count.value = String(profile?.count ?? DEFAULT_COUNT);
  get("hour").value = profile?.hour ?? DEFAULT_HOUR;
  get("input-error").hidden = true;
  get("cancel").hidden = !profile;
  get("consent-row").hidden = Boolean(profile);
  get("consent").checked = false;
  get("save").querySelector("span").textContent = profile ? "保存する" : "確定する";
  show("profile");
}

export function inputError(message, field) {
  get("input-error").textContent = message;
  get("input-error").hidden = false;
  get(field).focus();
}

export function updateSaved(set) {
  const stats = set && summary(set);
  get("return").textContent = set && (set.ended || stats.complete || stats.exhausted) ? "視聴完了画面へ戻る"
    : set ? "一覧へ戻る" : "戻る";
  showNext("saved", set);
}

export function showSaved(set, message) {
  get("saved-message").textContent = message;
  updateSaved(set);
  show("saved");
}

function videoCard(video) {
  const card = get("card").content.firstElementChild.cloneNode(true);
  const icon = video.favorite ? "star" : icons.find(([pattern]) => pattern.test(video.category))?.[1] ?? "sprout";
  const status = statusOf(video);
  card.dataset.id = video.id;
  card.dataset.status = status;
  card.disabled = video.unavailable;
  const art = card.querySelector(".art");
  art.querySelector("use").setAttribute("href", "#" + icon);
  if (isThumbnail(video.thumbnail)) {
    const image = new Image();
    image.alt = "";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => image.remove(), { once: true });
    image.src = video.thumbnail;
    art.prepend(image);
  }
  card.querySelector(".duration").textContent = duration(video.seconds);
  card.querySelector(".video-title").textContent = video.title;
  card.title = video.title;
  card.querySelector(".category").textContent = video.category;
  card.querySelector(".category").prepend(art.querySelector("svg").cloneNode(true));
  if (video.favorite) card.querySelector(".category").setAttribute("aria-label", "お気に入りチャンネル " + video.channel);
  card.querySelector(".status").textContent = states[status];
  return card;
}

export function showList(set, notice = "") {
  get("date").textContent = dateFormat.format(set.startAt);
  const available = summary(set).available;
  const empty = set.videos.length ? UNAVAILABLE : NO_VIDEOS;
  const missing = set.missingChannels?.length
    ? "チャンネルが見つかりませんでした。プロフィール設定で「" + set.missingChannels.join("」「") + "」をご確認ください。" : "";
  get("notice").textContent = [notice, available ? "" : empty, missing].filter(Boolean).join(" ");
  get("notice").hidden = !get("notice").textContent;
  get("cards").replaceChildren(...set.videos.map(videoCard));
  const elapsed = Math.ceil(set.watchedMs / 1000);
  get("elapsed").textContent = timeLabel(elapsed);
  get("remaining").textContent = timeLabel(remainingSeconds(set));
  get("duration").textContent = timeLabel(set.totalSeconds);
  get("max-duration").textContent = set.profile.limitMinutes + "分";
  get("bar").max = set.profile.limitMinutes * 60;
  get("bar").value = elapsed;
  get("bar").setAttribute("aria-valuetext", timeLabel(elapsed) + "、上限" + set.profile.limitMinutes + "分");
  get("finish").hidden = !available || set.ended;
  showNext("today", set);
  show("today", true);
}

export function showDone(set, notice = "") {
  const { totalWatched, complete, exhausted } = summary(set);
  if (exhausted && !notice) notice = "本日の視聴時間が上限に達しました。";
  get("done-notice").hidden = !notice;
  get("done-notice").textContent = notice;
  get("watched").textContent = totalWatched + "本";
  get("time").textContent = minutes(Math.ceil(set.watchedMs / 1000));
  get("local-stats").textContent = "このアプリ内の記録です。"
    + (set.videos.some(v => v.madeForKids) ? "子ども向け・指定不明の動画は視聴時間に含みません。" : "");
  get("replay").hidden = set.ended || exhausted || !complete;
  showNext("done", set);
  show("done", true);
}

export function showPlayer(video) {
  get("player-loading").hidden = false;
  get("manual-play").hidden = true;
  get("play-error").hidden = true;
  get("retry-player").hidden = true;
  get("video-title").textContent = video.title;
  get("limited").hidden = !video.madeForKids;
  const target = document.createElement("div");
  get("frame").replaceChildren(target);
  get("frame").hidden = false;
  show("watch");
  return target;
}

export function removeFrame() {
  get("manual-play").hidden = true;
  get("frame").replaceChildren();
  get("frame").hidden = true;
  get("player-loading").hidden = true;
}

export function showPlayError(message) {
  get("play-error").textContent = message;
  get("play-error").hidden = false;
  get("retry-player").hidden = false;
}

export function feedback(title, message, retry = false, settings = false, redraw = false) {
  const setup = ON_PAGES && (message === MISSING_KEY || message === KEY_ERROR);
  get("key-form").hidden = !setup;
  get("key-error").hidden = true;
  get("remember-key").checked = false;
  get("feedback-title").textContent = setup && message === MISSING_KEY ? "YouTubeとの接続設定" : title;
  get("feedback-message").textContent = message;
  get("retry").hidden = !retry || setup;
  get("keep-list").hidden = get("redraw-note").hidden = !redraw;
  show("feedback", settings);
}
