function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * 将带时区 ISO 字符串（如 Fitbit / g-health 返回的 UTC Z）或无时区北京时间字符串
 * 统一格式化为东八区 (UTC+8) 的 HH:mm 或 HH:mm:ss。
 */
export function formatBjtClock(ts?: string | null, withSeconds = false): string {
  if (!ts) return withSeconds ? "--:--:--" : "--:--";
  const trimmed = ts.trim();
  if (!trimmed) return withSeconds ? "--:--:--" : "--:--";

  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) {
      const bjt = new Date(ms + 8 * 3600_000);
      const hh = pad2(bjt.getUTCHours());
      const mm = pad2(bjt.getUTCMinutes());
      const ss = pad2(bjt.getUTCSeconds());
      return withSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
    }
  }

  const m = /(\d{2}):(\d{2})(?::(\d{2}))?/.exec(trimmed);
  if (!m) return trimmed;
  return withSeconds ? `${m[1]}:${m[2]}:${m[3] || "00"}` : `${m[1]}:${m[2]}`;
}

export function formatBjtTimeRange(start?: string | null, end?: string | null): string {
  return `${formatBjtClock(start, false)} – ${formatBjtClock(end, false)}`;
}
