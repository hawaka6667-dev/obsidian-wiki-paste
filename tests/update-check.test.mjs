import assert from "node:assert/strict";
import { test } from "node:test";
import {
  REPOSITORY_LATEST_RELEASE_API_URL,
  REPOSITORY_RAW_MANIFEST_URL,
  REPOSITORY_RELEASES_LATEST_URL,
  checkForPluginUpdate,
  compareSemver,
} from "../src/shared/update-check.ts";

test("compareSemver compares standard and prerelease versions accurately", () => {
  assert.equal(compareSemver("0.2.31", "0.2.30") > 0, true);
  assert.equal(compareSemver("v0.2.30", "0.2.30"), 0);
  assert.equal(compareSemver("0.2.9", "0.2.10") < 0, true);
  assert.equal(compareSemver("1.0.0", "1.0.0-beta.1") > 0, true);
});

test("checkForPluginUpdate detects updates from GitHub Releases API and falls back on rate limit", async () => {
  const updateResult = await checkForPluginUpdate("0.2.30", async (url) => {
    assert.equal(url, REPOSITORY_LATEST_RELEASE_API_URL);
    return {
      status: 200,
      json: {
        tag_name: "0.2.31",
        html_url: "https://github.com/hawaka6667-dev/obsidian-wiki-paste/releases/tag/0.2.31",
        published_at: "2026-12-17T02:00:00Z",
      },
    };
  });
  assert.equal(updateResult.status, "update-available");
  assert.equal(updateResult.latestVersion, "0.2.31");

  const visited = [];
  const fallbackResult = await checkForPluginUpdate("0.2.31", async (url) => {
    visited.push(url);
    if (url === REPOSITORY_LATEST_RELEASE_API_URL) {
      return { status: 403, json: { message: "API rate limit exceeded" } };
    }
    return {
      status: 200,
      json: { id: "wiki-paste", version: "0.2.31" },
    };
  });
  assert.deepEqual(visited, [REPOSITORY_LATEST_RELEASE_API_URL, REPOSITORY_RAW_MANIFEST_URL]);
  assert.equal(fallbackResult.status, "up-to-date");
  assert.equal(fallbackResult.releaseUrl, REPOSITORY_RELEASES_LATEST_URL);
});
