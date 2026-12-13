import { SAVE_MS, TIMEOUT_MS } from "../config/config.js";

const loadError = "YouTubeの再生機能を読み込めませんでした。通信環境を確認して再試行してください。";
let apiPromise;

function loadAPI() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const timeout = setTimeout(failed, TIMEOUT_MS);
    function cleanup() {
      clearTimeout(timeout);
      script.onerror = null;
      delete window.onYouTubeIframeAPIReady;
    }
    function failed() {
      cleanup();
      script.remove();
      apiPromise = null;
      reject(new Error(loadError));
    }
    window.onYouTubeIframeAPIReady = () => {
      if (!window.YT?.Player) return failed();
      cleanup();
      resolve(window.YT);
    };
    script.onerror = failed;
    script.src = "https://www.youtube.com/iframe_api";
    document.head.append(script);
  });
  return apiPromise;
}

function describeError(code) {
  switch (code) {
    case 2: return { unavailable: true, message: "動画IDが無効なため、再生できません。" };
    case 100: return { unavailable: true, message: "動画が削除されたか、非公開になっています。" };
    case 101:
    case 150: return { unavailable: true, message: "この動画は埋め込み再生が許可されていません。" };
    case 153: return { message: "再生環境のエラー（153）です。Safariなどのブラウザで直接開き、リファラー設定を確認してください。" };
    case 5: return { message: "動画の再生に失敗しました。ブラウザや接続環境を確認してください。" };
    default: return { message: "動画を再生できませんでした。接続環境を確認して再試行してください。" };
  }
}

export class VideoPlayer {
  constructor(video, callbacks) {
    this.video = video;
    this.callbacks = callbacks;
    this.active = true;
    this.playRequested = false;
    this.started = false;
    this.lastTick = null;
  }

  async mount(target) {
    try {
      const YT = await loadAPI();
      if (!this.active) return;
      // 公式APIが target を iframe に置き換えても表示領域を参照できるようにする。
      const frame = target.parentElement;
      const { id, position, completedAt, madeForKids } = this.video;
      this.readyTimeout = setTimeout(() => this.fail({ message: loadError }), TIMEOUT_MS);
      this.player = new YT.Player(target, {
        videoId: id, width: "100%", height: "100%",
        playerVars: {
          // 自動再生は下の playVideo に一本化。音量・ミュート・字幕は利用者の設定に従う。
          origin: location.origin, playsinline: 1, controls: 1, loop: 0,
          start: completedAt || madeForKids ? 0 : position,
        },
        events: {
          onReady: () => {
            if (!this.active) return;
            clearTimeout(this.readyTimeout);
            this.callbacks.ready();
            this.startWhenVisible(frame);
          },
          onAutoplayBlocked: () => {
            if (this.active) this.callbacks.manual(true);
          },
          onStateChange: event => this.stateChange(event.data),
          onError: event => this.fail(describeError(event.data)),
        },
      });
    } catch {
      this.fail({ message: loadError });
    }
  }

  // 選択した1本だけを、タブが表示されプレイヤーの過半が見えた時点で一度再生する。
  // ブラウザが拒否した場合の再試行や、ミュートによる自動再生は行わない。
  startWhenVisible(frame) {
    if (this.playRequested || !this.active) return;
    const start = () => {
      if (!this.active || this.playRequested || document.hidden) return;
      const rect = frame.getBoundingClientRect();
      const width = Math.min(innerWidth, rect.right) - Math.max(0, rect.left);
      const height = Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top);
      if (width <= 0 || height <= 0 || width * height <= rect.width * rect.height / 2) return;
      this.playRequested = true;
      this.stopWaiting();
      try { this.player.playVideo(); }
      catch { this.callbacks.manual(true); }
    };
    start();
    if (this.playRequested || !this.active) return;
    this.observer = new IntersectionObserver(start, { threshold: [0.51, 1] });
    this.observer.observe(frame);
    this.onVisible = start;
    document.addEventListener("visibilitychange", start);
  }

  stopWaiting() {
    this.observer?.disconnect();
    this.observer = null;
    if (this.onVisible) document.removeEventListener("visibilitychange", this.onVisible);
    this.onVisible = null;
  }

  stateChange(state) {
    if (!this.active) return;
    const { PLAYING, ENDED } = window.YT.PlayerState;
    if (state === ENDED) {
      this.callbacks.ended(this.snapshot());
      return;
    }
    if (state === PLAYING) {
      this.playRequested = true;
      this.stopWaiting();
      this.callbacks.manual(false);
      if (this.video.madeForKids) return;
      this.started = true;
      if (this.lastTick === null) this.lastTick = performance.now();
      if (!this.timer) this.timer = setInterval(() => this.flush(), SAVE_MS);
    } else {
      // 一時停止だけでなくバッファリング中も計測を止める。
      this.flush();
      this.stopClock();
    }
  }

  snapshot() {
    if (this.video.madeForKids || !this.started) return {};
    // シーク量や動画の長さは使わず、再生を確認できた区間の実時間だけを足す。
    // スリープやタブ休止で長時間タイマーが止まった分は計上しない。
    const now = performance.now();
    const delta = this.lastTick === null ? 0 : now - this.lastTick;
    if (this.lastTick !== null) this.lastTick = now;
    let position;
    try { position = this.player?.getCurrentTime(); } catch { /* 破棄直前は直近の位置を維持 */ }
    return { elapsed: delta <= 2 * SAVE_MS ? Math.max(delta, 0) : 0,
      position: Number.isFinite(position) ? position : undefined };
  }

  flush() {
    if (this.active && this.started) this.callbacks.progress(this.snapshot());
  }

  fail(error) {
    if (this.active) this.callbacks.error(error, this.snapshot());
  }

  stopClock() {
    clearInterval(this.timer);
    this.timer = null;
    this.lastTick = null;
  }

  destroy() {
    this.active = false;
    this.stopWaiting();
    clearTimeout(this.readyTimeout);
    try { this.player?.destroy(); }
    catch { /* 読み込みの途中で破棄されたフレームは画面側でも取り除く */ }
    this.stopClock();
    this.player = null;
  }
}
