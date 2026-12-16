export const STORAGE_KEY = "VideoLife:state";
export const VERSION = 3;
export const DEFAULT_COUNT = 3;
export const DEFAULT_HOUR = 18;
export const MAX_COUNT = 3;
export const MIN_SECONDS = 300;
export const DEFAULT_LIMIT_MINUTES = 60;
export const LIMITS = Array.from({ length: 9 }, (_, i) => DEFAULT_LIMIT_MINUTES + 15 * i);
export const MAX_SECONDS = Math.max(...LIMITS) * 60;
export const CHANNEL_ID = /^UC[a-zA-Z0-9_-]{22}$/;
export const UPLOAD_LIMIT = 50;
export const PARALLEL_REQUESTS = 3;
export const SEARCH_LIMIT = 50;
// 最長の組み合わせから上限の1%以内なら、より最近公開された動画を優先する。
export const DURATION_MARGIN = 0.01;
export const DETAIL_LIMIT = 50;
export const TIMEOUT_MS = 15000;
export const CHECK_MS = 30000;
export const SAVE_MS = 5000;
export const HOUR_MS = 3600000;
export const DAY_MS = 24 * HOUR_MS;
export const MAX_AGE_MS = 30 * DAY_MS;
export const REFRESH_AGE_MS = 26 * DAY_MS;
export const HISTORY_BATCHES = 2;
export const VIDEO_ID = /^[a-zA-Z0-9_-]{11}$/;
// 公開版では配信ファイルにキーを含めず、利用者のブラウザ内で設定する。
export const ON_PAGES = globalThis.location?.protocol === "https:" && location.hostname.endsWith(".github.io");
export const MISSING_KEY = ON_PAGES
  ? "動画を取得するには、ご自身のYouTube Data APIキーを入力してください。"
  : "YouTube Data APIキーが設定されていません。config/apiKey.jsにAPIキーを設定してください。";
export const KEY_ERROR = "YouTube Data APIの設定エラーです。キー、APIの有効化、リファラー制限と入力内容を確認してください。";
export const NO_VIDEOS = "本日の条件に合う動画が見つかりませんでした。";
export const UNAVAILABLE = "本日は視聴可能な動画がありません。";
