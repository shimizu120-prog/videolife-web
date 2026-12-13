import { MAX_COUNT, MIN_SECONDS, DURATION_MARGIN } from "../config/config.js";

export function playable(video, budget) {
  const region = video.region;
  return video.seconds >= MIN_SECONDS && video.seconds <= budget
    && video.broadcast === "none" && video.public && video.embeddable
    && !video.restricted && !region?.blocked?.includes("JP")
    && (!region?.allowed || region.allowed.includes("JP"));
}

// この段階では本数と必要な最短時間だけを決める。短い動画で選出を確定しない。
export function planVideos(candidates, history, slots, budget, favorite) {
  const seen = new Set(history.map(entry => entry.id));
  const choices = [];
  for (const video of candidates) {
    if (seen.has(video.id) || !playable(video, budget)) continue;
    seen.add(video.id);
    // お気に入りは同じ投稿者、趣味は同じ動画を二度使わない。
    const key = favorite ? "channel:" + video.channelId : "video:" + video.id;
    // お気に入りの本数は固定。分類の多様性は趣味のキーワード同士だけで比べる。
    const categories = favorite ? [null] : new Set(video.categories);
    for (const category of categories) {
      choices.push({ key, category, favorite, video, seconds: video.seconds,
        publishedAt: video.publishedAt || 0, tie: Math.random() });
    }
  }
  choices.sort((a, b) => a.seconds - b.seconds);
  const used = new Set();
  let minimum = 0;
  for (const option of choices) {
    if (used.size >= slots || minimum + option.seconds > budget) break;
    if (used.has(option.key)) continue;
    used.add(option.key);
    minimum += option.seconds;
  }
  return { choices, count: used.size, minimum };
}

// 先に選ぶのは最大2本。最後の枠は、使用済みの投稿者・動画を除けるよう
// 各秒数までの長い順に異なる候補を3つ残せば、最長の合計時間を求められる。
function longestByLimit(choices, budget) {
  const table = [];
  let longest = [];
  let index = 0;
  for (let limit = 0; limit <= budget; limit++) {
    while (index < choices.length && choices[index].seconds <= limit) {
      const next = choices[index++];
      longest = [next, ...longest.filter(item => item.key !== next.key)].slice(0, MAX_COUNT);
    }
    table.push(longest);
  }
  return table;
}

// 最後の枠だけを公開日順に絞り込む。他の最大2本と衝突しても代わりが残るよう、
// 同一の動画・分類は各3件まで保持。2本のキーと分類で塞がるのは最大12件。
function recentAlternatives(options) {
  const keys = new Map();
  const categories = new Map();
  const result = [];
  options.sort((a, b) => b.publishedAt - a.publishedAt || b.seconds - a.seconds || b.tie - a.tie);
  for (const option of options) {
    const n = keys.get(option.key) || 0;
    const m = categories.get(option.category) || 0;
    // お気に入りは新しい順に各チャンネル1本、異なるチャンネルを最大3つ。
    if (n >= (option.favorite ? 1 : MAX_COUNT) || m >= MAX_COUNT) continue;
    keys.set(option.key, n + 1);
    categories.set(option.category, m + 1);
    result.push(option);
    if (result.length > 2 * (MAX_COUNT - 1) * MAX_COUNT) break;
  }
  return result;
}

function recentByLimit(choices, budget, margin) {
  const table = [];
  let start = 0;
  let end = 0;
  let alternatives = [];
  for (let limit = 0; limit <= budget; limit++) {
    const oldStart = start;
    const oldEnd = end;
    while (end < choices.length && choices[end].seconds <= limit) end++;
    while (start < end && choices[start].seconds < limit - margin) start++;
    if (start !== oldStart || end !== oldEnd) {
      alternatives = recentAlternatives(choices.slice(start, end));
    }
    table.push(alternatives);
  }
  return table;
}

// 各リストは長さ順または新しさ順。最後の1本は、先に選んだ動画と衝突せず、
// できれば新しい分類を追加できるものの中で先頭の候補を使う。
function chooseLast(endings, first, second, preferDiversity) {
  let fallback;
  for (const option of endings) {
    if (option.key === first?.key || option.key === second?.key) continue;
    if (!preferDiversity || option.favorite
      || (option.category !== first?.category && option.category !== second?.category)) return option;
    fallback ??= option;
  }
  return fallback;
}

// 候補の少ない枠から最大2本まで探索し、最後の1本は残り秒数で引く。
// 3本の全組み合わせを生成・保存せず、お気に入りと趣味をまとめて比較する。
function search(slots, budget, margin = null) {
  const lastSlot = slots[slots.length - 1];
  const preferRecent = margin !== null;
  const endings = preferRecent
    ? recentByLimit(lastSlot, budget, margin)
    : longestByLimit(lastSlot, budget);
  // 残りの全枠に最長の候補を入れても許容範囲に届かない組み合わせは省く。
  const maxRemaining = Array(slots.length + 1).fill(0);
  for (let i = slots.length - 1; i >= 0; i--) {
    const options = slots[i];
    maxRemaining[i] = maxRemaining[i + 1] + options[options.length - 1].seconds;
  }
  const chosen = [];
  let best;
  function walk(seconds, start) {
    const depth = chosen.length;
    if (depth === slots.length - 1) {
      const [a, b] = chosen;
      const last = chooseLast(endings[budget - seconds], a, b, preferRecent);
      if (!last) return;
      const total = seconds + last.seconds;
      if (!preferRecent) {
        if (!best || total > best.total) best = { total };
        return;
      }
      // 同数同士の比較なので、公開日時の合計の大きさは平均の新しさと一致する。
      let diversity = 1;
      if (a && a.category !== last.category) diversity++;
      if (b && b.category !== a.category && b.category !== last.category) diversity++;
      const freshness = (a?.publishedAt ?? 0) + (b?.publishedAt ?? 0) + last.publishedAt;
      const tie = (a?.tie ?? 0) + (b?.tie ?? 0) + last.tie;
      const difference = !best ? 1 : diversity - best.diversity || freshness - best.freshness
        || total - best.total || tie - best.tie;
      if (difference > 0) best = { selection: [...chosen, last], diversity, freshness, total, tie };
      return;
    }

    const options = slots[depth];
    const minimum = preferRecent ? budget - margin - seconds - maxRemaining[depth + 1] : 0;
    for (let i = start; i < options.length; i++) {
      const item = options[i];
      if (item.seconds < minimum) continue;
      // 同じ候補群では短い順の組み合わせだけを調べればよい。
      const shortest = options === lastSlot ? item.seconds : MIN_SECONDS;
      if (seconds + item.seconds + (slots.length - depth - 1) * shortest > budget) break;
      if (chosen[0]?.key === item.key) continue;
      chosen.push(item);
      walk(seconds + item.seconds, options === slots[depth + 1] ? i + 1 : 0);
      chosen.pop();
      if (!preferRecent && best?.total === budget) break;
    }
  }
  walk(0, 0);
  return best;
}

export function selectVideos(favorites, interests, budget) {
  const slots = [
    ...Array(favorites.count).fill(favorites.choices),
    ...Array(interests.count).fill(interests.choices),
  ].sort((a, b) => a.length - b.length);
  if (!slots.length) return [];

  // まず上限以下の最長値を確定。そこからの許容差は固定し、比較のたびに広げない。
  const longest = search(slots, budget).total;
  const best = search(slots, longest, Math.floor(budget * DURATION_MARGIN));

  return best.selection
    .sort((a, b) => b.favorite - a.favorite || b.publishedAt - a.publishedAt)
    .map(({ video, category, favorite }) => ({
      id: video.id, title: video.title, favorite, category: favorite ? video.channel : category, channel: video.channel,
      thumbnail: video.thumbnail ?? null,
      seconds: video.seconds, madeForKids: video.madeForKids, fetchedAt: video.fetchedAt,
      position: 0, completedAt: null, unavailable: false,
    }));
}
