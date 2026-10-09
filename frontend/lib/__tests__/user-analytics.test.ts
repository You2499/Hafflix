import { describe, expect, it } from "vitest";
import {
  filterUsers,
  formatSessionExpiry,
  isDormant,
  relativeTime,
  sortUsers,
  type AdminUserRow,
} from "../user-analytics";

const NOW = 1_800_000_000_000;
const u = (over: Partial<AdminUserRow> & { username: string }): AdminUserRow => ({
  _id: over.username,
  role: "viewer",
  createdAt: NOW - 100 * 24 * 3600 * 1000,
  updatedAt: NOW - 100 * 24 * 3600 * 1000,
  active: true,
  ...over,
});

describe("relativeTime", () => {
  it("handles empty", () => {
    expect(relativeTime(null, NOW)).toBe("Never");
    expect(relativeTime(undefined, NOW)).toBe("Never");
  });
  it("formats minutes/hours/days", () => {
    expect(relativeTime(NOW - 5 * 60000, NOW)).toBe("5m ago");
    expect(relativeTime(NOW - 3 * 3600000, NOW)).toBe("3h ago");
    expect(relativeTime(NOW - 2 * 86400000, NOW)).toBe("2d ago");
  });
  it("formats future timestamps without outputting misleading Just now", () => {
    expect(relativeTime(NOW + 5 * 60000, NOW)).toBe("in 5m");
    expect(relativeTime(NOW + 3 * 3600000, NOW)).toBe("in 3h");
    expect(relativeTime(NOW + 28 * 86400000, NOW)).toBe("in 4w");
  });
});

describe("formatSessionExpiry", () => {
  it("formats future session expiration cleanly", () => {
    expect(formatSessionExpiry(NOW + 30 * 86400000, NOW)).toBe("expires in 1mo");
    expect(formatSessionExpiry(NOW + 15 * 86400000, NOW)).toBe("expires in 15d");
    expect(formatSessionExpiry(NOW + 2 * 3600000, NOW)).toBe("expires in 2h");
    expect(formatSessionExpiry(NOW + 20 * 60000, NOW)).toBe("expires in 20m");
  });
  it("formats past session expiration cleanly", () => {
    expect(formatSessionExpiry(NOW - 10 * 60000, NOW)).toBe("expired 10m ago");
    expect(formatSessionExpiry(NOW, NOW)).toBe("expired just now");
    expect(formatSessionExpiry(null, NOW)).toBe("expired");
  });
});

describe("isDormant", () => {
  it("flags 30d+ inactive", () => {
    expect(
      isDormant(u({ username: "a", lastActiveAt: NOW - 31 * 86400000 }), NOW),
    ).toBe(true);
    expect(
      isDormant(u({ username: "b", lastActiveAt: NOW - 3600000 }), NOW),
    ).toBe(false);
    expect(isDormant(u({ username: "c", active: false }), NOW)).toBe(false);
  });
});

describe("filterUsers + sortUsers", () => {
  const rows = [
    u({ username: "gagan", role: "admin", createdAt: NOW - 10, activityCount: 50, lastActiveAt: NOW - 1000 }),
    u({ username: "viewer", createdAt: NOW - 20, activityCount: 5, lastActiveAt: NOW - 99999 }),
    u({ username: "ghost", active: false, createdAt: NOW - 5, activityCount: 1 }),
  ];
  it("filters by query/status/role", () => {
    expect(filterUsers(rows, "gag", "ALL", "ALL")).toHaveLength(1);
    expect(filterUsers(rows, "", "DISABLED", "ALL")).toHaveLength(1);
    expect(filterUsers(rows, "", "ALL", "admin")).toHaveLength(1);
  });
  it("sorts newest/name/mostActive", () => {
    expect(sortUsers(rows, "name")[0].username).toBe("gagan");
    expect(sortUsers(rows, "mostActive")[0].username).toBe("gagan");
    expect(sortUsers(rows, "newest")[0].username).toBe("ghost");
  });
});
