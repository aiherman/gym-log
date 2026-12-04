/**
 * 北京时间（UTC+8）日期工具与连续训练天数计算
 * 避免 Cloudflare Workers 默认 UTC 时区在 BJT 00:00-08:00 产生日期偏差。
 */

const BJT_OFFSET_MS = 8 * 3600_000;
const DAY_MS = 86400_000;

function toBjtDate(now: Date = new Date()): Date {
  return new Date(now.getTime() + BJT_OFFSET_MS);
}

/** 返回 BJT 当天 YYYY-MM-DD */
export function todayBjt(now: Date = new Date()): string {
  return toBjtDate(now).toISOString().slice(0, 10);
}

/** 返回距离 BJT 今天 offsetDays 天（正数=未来，负数=过去）的 YYYY-MM-DD */
export function dateOffsetBjt(offsetDays: number, now: Date = new Date()): string {
  return new Date(toBjtDate(now).getTime() + offsetDays * DAY_MS).toISOString().slice(0, 10);
}

/** 返回 BJT 当月 1 号 YYYY-MM-DD */
export function monthStartBjt(now: Date = new Date()): string {
  return todayBjt(now).slice(0, 7) + "-01";
}

/** 返回距离 BJT 当前日期 N 个月前的 YYYY-MM-DD */
export function monthsAgoBjt(months: number, now: Date = new Date()): string {
  const bjt = toBjtDate(now);
  const d = new Date(Date.UTC(bjt.getUTCFullYear(), bjt.getUTCMonth() - months, bjt.getUTCDate()));
  return d.toISOString().slice(0, 10);
}

/** 格式化为 SQLite datetime('now') 兼容的 UTC 字符串 YYYY-MM-DD HH:MM:SS */
export function formatUtcSqlDatetime(date: Date): string {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

/** 计算连续训练天数：当前连击（今天或昨天有练即计入）与历史最长 */
export function calcStreak(dates: string[], today: string): { currentStreak: number; longestStreak: number } {
  if (dates.length === 0) return { currentStreak: 0, longestStreak: 0 };

  const uniqueSorted = Array.from(new Set(dates)).sort();
  const set = new Set(uniqueSorted);

  let longest = 1;
  let cur = 1;
  for (let i = 1; i < uniqueSorted.length; i++) {
    const diff = Math.round((Date.parse(uniqueSorted[i] + "T00:00:00Z") - Date.parse(uniqueSorted[i - 1] + "T00:00:00Z")) / DAY_MS);
    if (diff === 1) cur++;
    else cur = 1;
    if (cur > longest) longest = cur;
  }

  let currentStreak = 0;
  const cursor = new Date(today + "T00:00:00Z");
  if (!set.has(today)) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  while (set.has(cursor.toISOString().slice(0, 10))) {
    currentStreak++;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }

  return { currentStreak, longestStreak: longest };
}
