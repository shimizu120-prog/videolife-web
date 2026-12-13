import { CHECK_MS, DAY_MS, HOUR_MS } from "../config/config.js";

// JST には夏時間がないため、端末のタイムゾーンに依存せず午前0時を求められる。
const offset = 9 * HOUR_MS;
const midnight = time => Math.floor((time + offset) / DAY_MS) * DAY_MS - offset;

export function periodFor(now, hour, previous) {
  const atHour = hour * HOUR_MS;
  if (previous && previous.profile.hour !== hour && now >= previous.nextAt) {
    // 変更直後の初回だけ旧期限から開始し、新時刻の適用は必ず翌日以降とする。
    const nextAt = midnight(previous.nextAt) + DAY_MS + atHour;
    if (now < nextAt) return { startAt: previous.nextAt, nextAt };
  }
  const today = midnight(now) + atHour;
  const startAt = now < today ? today - DAY_MS : today;
  return { startAt, nextAt: startAt + DAY_MS };
}

export function monitorSchedule(check) {
  setInterval(check, CHECK_MS);
  window.addEventListener("pageshow", check);
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) check();
  });
}
