import { describe, expect, it } from "vitest";
import { inviteLinkForThisSite } from "./panelWords";

describe("invite link for this site (V-100, V-109)", () => {
  it("keeps the server's path and token but uses the page's own address", () => {
    expect(inviteLinkForThisSite("http://localhost:5173/invite/abc_123", "https://veridical.vercel.app"))
      .toBe("https://veridical.vercel.app/invite/abc_123");
  });

  it("accepts a bare path from the server", () => {
    expect(inviteLinkForThisSite("/invite/abc_123", "https://veridical.vercel.app"))
      .toBe("https://veridical.vercel.app/invite/abc_123");
  });

  it("defaults to the address the instructor is using", () => {
    expect(inviteLinkForThisSite("http://localhost:5173/invite/xyz")).toBe(`${window.location.origin}/invite/xyz`);
  });
});
