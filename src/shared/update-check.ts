// @machine:
// Checks GitHub Releases (with raw manifest.json fallback) for newer Wiki Paste versions.
// Performs SemVer comparison without modifying plugin files on disk.

export const REPOSITORY_LATEST_RELEASE_API_URL =
  "https://api.github.com/repos/hawaka6667-dev/obsidian-wiki-paste/releases/latest";
export const REPOSITORY_RELEASES_LATEST_URL =
  "https://github.com/hawaka6667-dev/obsidian-wiki-paste/releases/latest";
export const REPOSITORY_RAW_MANIFEST_URL =
  "https://raw.githubusercontent.com/hawaka6667-dev/obsidian-wiki-paste/main/manifest.json";

export interface UpdateCheckResult {
  status: "up-to-date" | "update-available";
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  publishedAt?: string;
}

export interface JsonRequestResponse {
  status: number;
  json: unknown;
}

export type JsonRequester = (url: string) => Promise<JsonRequestResponse>;

function normalizeVersionString(version: string): string {
  return version.trim().replace(/^v/i, "");
}

function parseSemverParts(version: string): { core: [number, number, number]; prerelease: string[] } | null {
  const cleaned = normalizeVersionString(version);
  const dashIndex = cleaned.indexOf("-");
  const coreText = dashIndex === -1 ? cleaned : cleaned.slice(0, dashIndex);
  const prereleaseText = dashIndex === -1 ? "" : cleaned.slice(dashIndex + 1);
  const segments = coreText.split(".");
  if (segments.length < 1 || segments.length > 3 || segments.some((part) => !/^\d+$/.test(part))) {
    return null;
  }
  const major = Number.parseInt(segments[0] ?? "0", 10);
  const minor = Number.parseInt(segments[1] ?? "0", 10);
  const patch = Number.parseInt(segments[2] ?? "0", 10);
  const prerelease = prereleaseText ? prereleaseText.split(".").filter(Boolean) : [];
  return { core: [major, minor, patch], prerelease };
}

/** Returns > 0 if left > right, < 0 if left < right, and 0 when equal. */
export function compareSemver(left: string, right: string): number {
  const parsedLeft = parseSemverParts(left);
  const parsedRight = parseSemverParts(right);
  if (!parsedLeft || !parsedRight) {
    return normalizeVersionString(left).localeCompare(normalizeVersionString(right));
  }

  for (let i = 0; i < 3; i += 1) {
    if (parsedLeft.core[i] !== parsedRight.core[i]) {
      return parsedLeft.core[i] - parsedRight.core[i];
    }
  }

  if (parsedLeft.prerelease.length === 0 && parsedRight.prerelease.length === 0) {
    return 0;
  }
  if (parsedLeft.prerelease.length === 0) {
    return 1;
  }
  if (parsedRight.prerelease.length === 0) {
    return -1;
  }

  const len = Math.max(parsedLeft.prerelease.length, parsedRight.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const a = parsedLeft.prerelease[i];
    const b = parsedRight.prerelease[i];
    if (a === undefined) {
      return -1;
    }
    if (b === undefined) {
      return 1;
    }
    const aNum = /^\d+$/.test(a) ? Number.parseInt(a, 10) : null;
    const bNum = /^\d+$/.test(b) ? Number.parseInt(b, 10) : null;
    if (aNum !== null && bNum !== null && aNum !== bNum) {
      return aNum - bNum;
    }
    if (aNum !== null && bNum === null) {
      return -1;
    }
    if (aNum === null && bNum !== null) {
      return 1;
    }
    if (a !== b) {
      return a < b ? -1 : 1;
    }
  }
  return 0;
}

function extractReleaseDetails(payload: unknown): { version: string; releaseUrl: string; publishedAt?: string } | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const obj = payload as Record<string, unknown>;
  if (typeof obj.tag_name === "string" && obj.tag_name.trim()) {
    return {
      version: normalizeVersionString(obj.tag_name),
      releaseUrl: typeof obj.html_url === "string" && obj.html_url.trim()
        ? obj.html_url.trim()
        : REPOSITORY_RELEASES_LATEST_URL,
      publishedAt: typeof obj.published_at === "string" ? obj.published_at : undefined,
    };
  }
  if (typeof obj.version === "string" && obj.version.trim()) {
    return {
      version: normalizeVersionString(obj.version),
      releaseUrl: REPOSITORY_RELEASES_LATEST_URL,
    };
  }
  return null;
}

/** Queries GitHub Releases (falling back to raw manifest.json on rate limits) and compares against currentVersion. */
export async function checkForPluginUpdate(
  currentVersion: string,
  requester: JsonRequester,
): Promise<UpdateCheckResult> {
  let latest: { version: string; releaseUrl: string; publishedAt?: string } | null = null;

  try {
    const apiRes = await requester(REPOSITORY_LATEST_RELEASE_API_URL);
    if (apiRes.status >= 200 && apiRes.status < 300) {
      latest = extractReleaseDetails(apiRes.json);
    }
  } catch {
    // Fall through to raw manifest.json
  }

  if (!latest) {
    const rawRes = await requester(REPOSITORY_RAW_MANIFEST_URL);
    if (rawRes.status < 200 || rawRes.status >= 300) {
      throw new Error(`HTTP ${rawRes.status}`);
    }
    latest = extractReleaseDetails(rawRes.json);
  }

  if (!latest || !parseSemverParts(latest.version)) {
    throw new Error("Invalid version metadata");
  }

  const normalizedCurrent = normalizeVersionString(currentVersion);
  const hasUpdate = compareSemver(latest.version, normalizedCurrent) > 0;
  return {
    status: hasUpdate ? "update-available" : "up-to-date",
    currentVersion: normalizedCurrent,
    latestVersion: latest.version,
    releaseUrl: latest.releaseUrl,
    publishedAt: latest.publishedAt,
  };
}
