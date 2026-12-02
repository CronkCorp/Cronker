import { expect, test } from "vitest";
import { stamp, stamped } from "../../daemon/src/stamp.js";

/** The local time `cronk-runner` leads each line it prints with. */

test("a stamp is the local date and time to the second", () => {
  expect(stamp(new Date(2026, 11, 2, 9, 5, 7, 999))).toBe("2026-12-02 09:05:07");
});

test("a stamped writer leads every line with the time it is given, or the time now", () => {
  const written: string[] = [];
  const print = stamped((line) => written.push(line), () => new Date(2026, 11, 2, 13, 0, 0));
  print("Connected.");
  print("Two\nlines", new Date(2026, 11, 1, 23, 59, 59));
  expect(written).toEqual(["2026-12-02 13:00:00 Connected.", "2026-12-01 23:59:59 Two", "2026-12-01 23:59:59 lines"]);
});
