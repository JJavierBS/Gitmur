/** Compact age like the strips use: 4m, 3h, 2d, 1w, 5mo, 2y. `now` is unix seconds. */
export function age(time: number, now: number = Date.now() / 1000): string {
  const s = Math.max(0, now - time);
  if (s < 60) return "now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  if (d < 30) return `${Math.floor(d / 7)}w`;
  if (d < 365) return `${Math.floor(d / 30)}mo`;
  return `${Math.floor(d / 365)}y`;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "today 16:48", "yesterday 09:02", or "2025-03-14 11:20". */
export function stamp(time: number, now: number = Date.now() / 1000): string {
  const d = new Date(time * 1000);
  const today = new Date(now * 1000);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (sameDay(d, today)) return `today ${hm}`;
  const y = new Date(today);
  y.setDate(y.getDate() - 1);
  if (sameDay(d, y)) return `yesterday ${hm}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

/** 22418 -> "22k", 1300000 -> "1.3M", 640 -> "640". */
export function compactCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export const grouped = (n: number) => n.toLocaleString("en-US");
