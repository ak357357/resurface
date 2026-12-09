import { describe, expect, it } from "vitest";
import { reportText } from "./report";

describe("reportText", () => {
  it("aligns the values and ends with a tag line", () => {
    const t = reportText("Wall", [["Thinnest", "0.85 mm"], ["Under minimum", "1 %"]], ["Min wall 2 mm"]).split("\n");
    expect(t[0]).toBe("Wall");
    expect(t[1]).toBe("Thinnest       0.85 mm");
    expect(t[2]).toBe("Under minimum  1 %");
    expect(t[3]).toBe("Min wall 2 mm");
    expect(t[4]).toMatch(/^Resurface · /);
  });
});
