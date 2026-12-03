import { describe, expect, it } from "vitest";
import { elideLink, inviteLinkForThisSite } from "./panelWords";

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

  it("shortens only the token's middle, and leaves a short link whole", () => {
    expect(elideLink("https://veridical.vercel.app/invite/abcdefghijklmnopqrstuvwxyz", 4)).toBe("https://veridical.vercel.app/invite/abcd…wxyz");
    expect(elideLink("https://veridical.vercel.app/invite/abc123", 4)).toBe("https://veridical.vercel.app/invite/abc123");
  });
});
