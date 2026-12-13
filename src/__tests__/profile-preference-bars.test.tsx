// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import PreferenceBars from "@/app/profile/PreferenceBars";

afterEach(() => cleanup());

describe("profile preference bars", () => {
  // 回归：保存求职底线后 preferences 可能只有部分字段（没有 companySize/industry/workStyle），
  // 组件不得因此抛错，整页画像必须仍然可渲染。
  it("renders the empty state when preference sub-objects are missing", () => {
    render(<PreferenceBars preferences={{}} />);
    expect(screen.getByText(/完成更多评估后/)).toBeTruthy();
  });

  it("renders only the branches that have data", () => {
    render(<PreferenceBars preferences={{ companySize: { large: 0.4, sme: 0, startup: 0 } }} />);
    expect(screen.getByText("大厂")).toBeTruthy();
    expect(screen.getByText("40%")).toBeTruthy();
    expect(screen.queryByText("行业偏好")).toBeNull();
  });
});
