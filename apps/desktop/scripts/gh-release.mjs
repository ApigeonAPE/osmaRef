import { execFileSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopDir, "..", "..");
const { version } = JSON.parse(await readFile(path.join(desktopDir, "package.json"), "utf8"));
const tag = `v${version}`;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function readReleaseNotes() {
  let content;
  try {
    content = await readFile(path.join(repoRoot, "CHANGELOG.md"), "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
  const escaped = escapeRegExp(version);
  const heading = new RegExp(`^::\\s+\\[?v?${escaped}\\]?(?:\\s|$).*$`, "m");
  const match = heading.exec(content);
  if (!match) return null;
  const start = match.index + match[0].length;
  const rest = content.slice(start);
  const nextHeading = /^::\s+\[?v?\d+\.\d+\.\d+/m.exec(rest);
  const section = (nextHeading ? rest.slice(0, nextHeading.index) : rest).trim();
  return section.length > 0 ? section : null;
}

const config = await readFile(path.join(desktopDir, "electron-builder.yml"), "utf8");
const owner = (config.match(/^\s*owner:\s*(\S+)/m) ?? [])[1];
const repo = (config.match(/^\s*repo:\s*(\S+)/m) ?? [])[1];
if (!owner || !repo) {
  throw new Error("cannot read publish owner/repo from electron-builder.yml");
}

const workflowRepo = process.env.GITHUB_REPOSITORY;
const publishRepo = `${owner}/${repo}`;
if (workflowRepo && workflowRepo.toLowerCase() !== publishRepo.toLowerCase()) {
  throw new Error(
    `Refusing to release ${publishRepo} from ${workflowRepo}. ` +
      "To release from a fork, set the publish owner and repo in apps/desktop/electron-builder.yml to match the fork.",
  );
}

const token = process.env.GITHUB_RELEASE_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
if (!token) {
  throw new Error("no GitHub token in GITHUB_RELEASE_TOKEN, GH_TOKEN or GITHUB_TOKEN");
}

const api = `https://api.github.com/repos/${publishRepo}`;
const headers = {
  authorization: `Bearer ${token}`,
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  "content-type": "application/json",
};

async function request(method, url, body, { allowMissing = false } = {}) {
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (allowMissing && res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`${method} ${url} -> ${res.status}\n${text}`);
  }
  return text.length === 0 ? null : JSON.parse(text);
}

async function findRelease() {
  const releases = await request("GET", `${api}/releases?per_page=100`);
  return releases.find(release => release.tag_name === tag) ?? null;
}

async function verifyReleaseTarget(release) {
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
  const ref = await request("GET", `${api}/git/ref/tags/${encodeURIComponent(tag)}`, undefined, {
    allowMissing: true,
  });
  let target = ref?.object;
  while (target?.type === "tag") {
    const annotated = await request("GET", `${api}/git/tags/${target.sha}`);
    target = annotated.object;
  }
  if (ref && (target?.type !== "commit" || target.sha !== commit)) {
    throw new Error(`tag ${tag} does not point to build commit ${commit}`);
  }
  if (!ref && release && release.target_commitish !== commit) {
    throw new Error(`release ${tag} targets ${release.target_commitish}, expected build commit ${commit}`);
  }
  return commit;
}

const mode = process.argv[2];
const args = process.argv.slice(3);

function hasAsset(assets, predicate) {
  return assets.some(asset => predicate(asset.name));
}

function missingAssetsFor(platform, assets) {
  const missing = [];
  const yml = version.includes("-") ? "preview.yml" : "latest.yml";
  if (platform === "win") {
    if (!hasAsset(assets, name => name.endsWith(".exe"))) missing.push(".exe");
  } else if (platform === "mac") {
    if (!hasAsset(assets, name => name.endsWith("-mac-arm64.dmg"))) missing.push("-mac-arm64.dmg");
    if (!hasAsset(assets, name => name.endsWith("-mac-x64.dmg"))) missing.push("-mac-x64.dmg");
  } else if (platform === "all") {
    if (!hasAsset(assets, name => name.endsWith(".exe"))) missing.push(".exe");
    if (!hasAsset(assets, name => name.endsWith("-x64.zip"))) missing.push("-x64.zip");
    if (!hasAsset(assets, name => name === yml)) missing.push(yml);
    if (!hasAsset(assets, name => name.endsWith("-mac-arm64.dmg"))) missing.push("-mac-arm64.dmg");
    if (!hasAsset(assets, name => name.endsWith("-mac-x64.dmg"))) missing.push("-mac-x64.dmg");
  } else {
    throw new Error(`unknown platform: ${platform} (expected "win", "mac", or "all")`);
  }
  return missing;
}

if (mode === "ensure") {
  const notes = await readReleaseNotes();
  const existing = await findRelease();
  const commit = await verifyReleaseTarget(existing);
  if (existing) {
    if (existing.draft && notes !== null) {
      await request("PATCH", `${api}/releases/${existing.id}`, { body: notes });
      console.log(`updated draft release ${tag} notes from CHANGELOG.md`);
    } else {
      console.log(`release ${tag} already exists (${existing.draft ? "draft" : "published"})`);
    }
  } else {
    await request("POST", `${api}/releases`, {
      tag_name: tag,
      target_commitish: commit,
      name: version,
      draft: true,
      prerelease: version.includes("-"),
      ...(notes !== null ? { body: notes } : { generate_release_notes: true }),
    });
    console.log(
      notes !== null
        ? `created draft release ${tag} with notes from CHANGELOG.md`
        : `created draft release ${tag} (no matching section in CHANGELOG.md; using auto-generated notes)`,
    );
  }
} else if (mode === "upload") {
  if (args.length === 0) {
    throw new Error("upload requires at least one file path");
  }
  const release = await findRelease();
  if (!release) {
    throw new Error(`release ${tag} not found`);
  }
  await verifyReleaseTarget(release);
  const full = await request("GET", `${api}/releases/${release.id}`);
  const existingAssets = full.assets ?? [];
  const uploadBase = full.upload_url.replace(/\{[^}]*\}$/, "");

  for (const fileArg of args) {
    const filePath = path.resolve(fileArg);
    const name = path.basename(filePath);
    const info = await stat(filePath);
    const duplicate = existingAssets.find(asset => asset.name === name);
    if (duplicate) {
      await request("DELETE", `${api}/releases/assets/${duplicate.id}`);
      console.log(`removed existing asset ${name}`);
    }
    const body = await readFile(filePath);
    const url = `${uploadBase}?name=${encodeURIComponent(name)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "content-type": "application/octet-stream",
        "content-length": String(info.size),
      },
      body,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`POST ${url} -> ${res.status}\n${text}`);
    }
    console.log(`uploaded ${name} (${info.size} bytes) to ${tag}`);
  }
} else if (mode === "publish") {
  const platformArg = args.find(arg => arg.startsWith("--platform="));
  const platform = platformArg ? platformArg.slice("--platform=".length) : "win";
  const release = await findRelease();
  if (!release) {
    throw new Error(`release ${tag} not found`);
  }
  await verifyReleaseTarget(release);
  if (!release.draft) {
    console.log(`release ${tag} is already published`);
  } else {
    const full = await request("GET", `${api}/releases/${release.id}`);
    const missing = missingAssetsFor(platform, full.assets ?? []);
    if (missing.length > 0) {
      throw new Error(`draft release ${tag} is missing required assets (${missing.join(", ")}); refusing to publish`);
    }
    await request("PATCH", `${api}/releases/${release.id}`, { draft: false });
    console.log(`published release ${tag}`);
  }
} else {
  throw new Error(`unknown mode: ${mode} (expected "ensure", "upload", or "publish")`);
}
