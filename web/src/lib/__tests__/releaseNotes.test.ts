import { describe, expect, it } from "vitest";
import changelog from "../../../../CHANGELOG.md?raw";
import pkg from "../../../package.json";
import { RELEASE_NOTES } from "../releaseNotes";

describe("release notes shown in «Acerca de»", () => {
  it("start with the version being built", () => {
    expect(RELEASE_NOTES[0].version).toBe(pkg.version);
  });

  it("match the versions and dates of the changelog", () => {
    for (const r of RELEASE_NOTES) {
      expect(changelog).toContain(`## [${r.version}] - ${r.date}`);
      expect(r.changes.length).toBeGreaterThan(0);
    }
  });
});
