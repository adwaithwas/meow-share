import { describe, expect, it } from "vitest";
import {
  DEFAULT_STORAGE_CEILING_BYTES,
  storageCeilingBytes,
  validateName,
} from "../src/worker/services/workspace";
import { formatBytes, formatDuration } from "../src/lib/format";

describe("validateName", () => {
  it("trims and accepts normal names", () => {
    expect(validateName("  My Song.mp3  ")).toBe("My Song.mp3");
    expect(validateName("Album (Deluxe)")).toBe("Album (Deluxe)");
  });

  it("rejects empty and whitespace-only names", () => {
    expect(() => validateName("")).toThrow();
    expect(() => validateName("   ")).toThrow();
    expect(() => validateName(42)).toThrow();
  });

  it("rejects path separators and null bytes", () => {
    expect(() => validateName("a/b")).toThrow();
    expect(() => validateName("a\\b")).toThrow();
    expect(() => validateName("a\u0000b")).toThrow();
  });

  it("rejects dot names and over-long names", () => {
    expect(() => validateName(".")).toThrow();
    expect(() => validateName("..")).toThrow();
    expect(() => validateName("x".repeat(256))).toThrow();
  });
});

describe("storageCeilingBytes", () => {
  it("defaults to 8 GiB", () => {
    expect(storageCeilingBytes({})).toBe(DEFAULT_STORAGE_CEILING_BYTES);
    expect(DEFAULT_STORAGE_CEILING_BYTES).toBe(8 * 1024 ** 3);
  });

  it("honours a numeric override", () => {
    expect(storageCeilingBytes({ STORAGE_CEILING_BYTES: "12345" })).toBe(12345);
  });

  it("ignores garbage overrides", () => {
    expect(storageCeilingBytes({ STORAGE_CEILING_BYTES: "not-a-number" })).toBe(
      DEFAULT_STORAGE_CEILING_BYTES,
    );
    expect(storageCeilingBytes({ STORAGE_CEILING_BYTES: "-5" })).toBe(
      DEFAULT_STORAGE_CEILING_BYTES,
    );
  });
});

describe("format helpers", () => {
  it("formats bytes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.0 KiB");
    expect(formatBytes(1024 ** 3)).toBe("1.0 GiB");
  });

  it("formats durations", () => {
    expect(formatDuration(null)).toBe("");
    expect(formatDuration(90_000)).toBe("1:30");
    expect(formatDuration(3_723_000)).toBe("1:02:03");
  });
});
