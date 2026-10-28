import { NPlusOneTracker } from "../src/database/extensions/n-plus-one-detector.extension";

describe("NPlusOneTracker", () => {
  it("does not flag calls below the threshold within the window", () => {
    const now = 0;
    const tracker = new NPlusOneTracker(100, 5, () => now);

    for (let i = 0; i < 4; i += 1) {
      expect(tracker.recordCall("User:findMany")).toBe(false);
    }
  });

  it("flags the call that reaches the threshold within the window", () => {
    const now = 0;
    const tracker = new NPlusOneTracker(100, 5, () => now);

    for (let i = 0; i < 4; i += 1) {
      tracker.recordCall("User:findMany");
    }
    expect(tracker.recordCall("User:findMany")).toBe(true);
  });

  it("only flags once per burst, not on every subsequent call", () => {
    const now = 0;
    const tracker = new NPlusOneTracker(100, 5, () => now);

    for (let i = 0; i < 4; i += 1) {
      tracker.recordCall("User:findMany");
    }
    expect(tracker.recordCall("User:findMany")).toBe(true);
    expect(tracker.recordCall("User:findMany")).toBe(false);
  });

  it("resets the count once the window has elapsed", () => {
    let now = 0;
    const tracker = new NPlusOneTracker(100, 5, () => now);

    for (let i = 0; i < 4; i += 1) {
      tracker.recordCall("User:findMany");
    }
    now = 200; // past the 100ms window
    expect(tracker.recordCall("User:findMany")).toBe(false);
  });

  it("tracks different keys independently", () => {
    const now = 0;
    const tracker = new NPlusOneTracker(100, 5, () => now);

    for (let i = 0; i < 4; i += 1) {
      tracker.recordCall("User:findMany");
    }
    expect(tracker.recordCall("Organization:findMany")).toBe(false);
  });
});
