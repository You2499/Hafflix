import { describe, it, expect } from "vitest";
import { treatmentOverlayStyle, treatmentScale } from "../treatment";

describe("treatmentOverlayStyle", () => {
  it("applies defaults when display is null or undefined", () => {
    const style = treatmentOverlayStyle(null, { y: 5, w: 76 });
    expect(style.width).toBe("76%");
    expect(style.left).toBe("12%"); // (100 - 76) / 2
    expect(style.bottom).toBe("5%");
    expect(style.transform).toBeUndefined();
  });

  it("applies custom scale and rotation transforms", () => {
    const style = treatmentOverlayStyle(
      { scale: 0.85, rot: 15, x: 10, y: 8, w: 80 },
      { y: 5, w: 76 }
    );
    expect(style.width).toBe("80%");
    expect(style.left).toBe("10%");
    expect(style.bottom).toBe("8%");
    expect(style.transform).toBe("scale(0.85) rotate(15deg)");
  });

  it("applies negative rotation correctly", () => {
    const style = treatmentOverlayStyle(
      { rot: -12 },
      { y: 5, w: 76 }
    );
    expect(style.transform).toBe("rotate(-12deg)");
  });

  it("ignores 0deg rotation and 1.0 scale in transform string", () => {
    const style = treatmentOverlayStyle(
      { scale: 1.0, rot: 0 },
      { y: 5, w: 76 }
    );
    expect(style.transform).toBeUndefined();
  });

  it("clamps rotation between -180 and 180 degrees", () => {
    const style1 = treatmentOverlayStyle(
      { rot: 200 },
      { y: 5, w: 76 }
    );
    expect(style1.transform).toBe("rotate(180deg)");

    const style2 = treatmentOverlayStyle(
      { rot: -250 },
      { y: 5, w: 76 }
    );
    expect(style2.transform).toBe("rotate(-180deg)");
  });
});
