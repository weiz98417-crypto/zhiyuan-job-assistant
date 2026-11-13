// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import ScanCompanyChip from "@/components/discover/ScanCompanyChip";

afterEach(() => cleanup());

it("票34 F12：进度条公司名保留完整文本，用 CSS 省略号而非硬截 3 字", () => {
  render(<ScanCompanyChip name="字节跳动" jobsFound={3} />);
  const chip = screen.getByTitle("字节跳动");
  expect(chip.className).toContain("max-w-[9rem]");
  expect(chip.textContent).toContain("字节跳动");
  expect(chip.textContent).toContain("3");
  const label = chip.querySelector("span.truncate");
  expect(label?.textContent).toBe("字节跳动");
});
