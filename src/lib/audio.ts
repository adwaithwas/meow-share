/**
 * Read an audio file's duration (ms) locally via a detached <audio> element.
 * Returns null when it cannot be determined quickly.
 */
export function probeDurationMs(file: File): Promise<number | null> {
  if (!file.type.startsWith("audio/")) return Promise.resolve(null);
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement("audio");
    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      el.removeAttribute("src");
      el.load();
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 10_000);
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      const d = el.duration;
      finish(Number.isFinite(d) && d > 0 ? Math.round(d * 1000) : null);
    };
    el.onerror = () => finish(null);
    el.src = url;
  });
}
