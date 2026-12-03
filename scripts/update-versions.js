import { createHash } from "node:crypto";
import { appendFile, readFile, writeFile } from "node:fs/promises";

const file = new URL("../api/wemp/versions.json", import.meta.url);
const versionPattern = /^\d+\.\d+\.\d+$/;
const newestFirst = (a, b) => b.localeCompare(a, "en", { numeric: true });

async function request(url, method = "GET") {
  const response = await fetch(url, {
    method,
    signal: AbortSignal.timeout(60000),
    headers: { "User-Agent": "Wemp release catalog" },
  });
  if (!response.ok) throw new Error(url + " returned HTTP " + response.status);
  return response;
}
async function json(url) {
  return (await request(url)).json();
}
function release(version, downloadUrl, sha256) {
  if (!versionPattern.test(version) || !/^[a-f0-9]{64}$/i.test(sha256 ?? ""))
    throw new Error("Invalid release metadata for " + downloadUrl);
  return { version, downloadUrl, sha256: sha256.toLowerCase() };
}
async function nginx() {
  const page = await (
    await request("https://nginx.org/en/download.html")
  ).text();
  const versions = [
    ...page.matchAll(/href="[^"]*?nginx-(\d+\.\d+\.\d+)\.zip"/g),
  ].map((match) => match[1]);
  const version = versions.sort(newestFirst)[0];
  if (!version) throw new Error("No Windows Nginx ZIP found");
  const url = "https://nginx.org/download/nginx-" + version + ".zip";
  const hash = createHash("sha256");
  for await (const chunk of (await request(url)).body) hash.update(chunk);
  return release(version, url, hash.digest("hex"));
}
async function mariadb() {
  const base = "https://downloads.mariadb.org/rest-api/mariadb/";
  const { major_releases } = await json(base);
  const series = major_releases
    .filter((item) => item.release_status === "Stable")
    .map((item) => item.release_id)
    .sort(newestFirst)[0];
  const { releases } = await json(base + series + "/");
  for (const version of Object.keys(releases)
    .filter((v) => versionPattern.test(v))
    .sort(newestFirst)) {
    const name = "mariadb-" + version + "-winx64.zip";
    const zip = releases[version].files.find((item) => item.file_name === name);
    if (zip)
      return release(
        version,
        "https://archive.mariadb.org/mariadb-" +
          version +
          "/winx64-packages/" +
          name,
        zip.checksum.sha256sum,
      );
  }
  throw new Error("No stable MariaDB Windows ZIP found");
}
async function php() {
  const base = "https://downloads.php.net/~windows/releases/";
  const records = await json(base + "releases.json");
  const versions = await Promise.all(
    Object.entries(records)
      .filter(([key]) => /^\d+\.\d+$/.test(key))
      .map(async ([, record]) => {
        const build = Object.keys(record).find((key) =>
          /^nts-\w+-x64$/.test(key),
        );
        if (!build)
          throw new Error("No Windows x64 NTS build for PHP " + record.version);
        const { path, sha256 } = record[build].zip;
        let url = base + path;
        const check = await fetch(url, {
          method: "HEAD",
          signal: AbortSignal.timeout(30000),
        });
        if (check.status === 404) {
          url = base + "archives/" + path;
          await request(url, "HEAD");
        } else if (!check.ok)
          throw new Error("PHP ZIP returned HTTP " + check.status);
        return release(record.version, url, sha256);
      }),
  );
  if (!versions.length) throw new Error("Empty PHP catalog");
  return {
    versions: versions.sort((a, b) => newestFirst(a.version, b.version)),
  };
}
async function phpmyadmin() {
  const { version } = await json(
    "https://www.phpmyadmin.net/home_page/version.json",
  );
  const url =
    "https://files.phpmyadmin.net/phpMyAdmin/" +
    version +
    "/phpMyAdmin-" +
    version +
    "-all-languages.zip";
  const checksum = await (await request(url + ".sha256")).text();
  return release(version, url, checksum.trim().split(/\s+/)[0]);
}
async function adminer() {
  const info = await json(
    "https://api.github.com/repos/vrana/adminer/releases/latest",
  );
  const version = info.tag_name.replace(/^v/, "");
  const asset = info.assets.find(
    (item) => item.name === "adminer-" + version + ".php",
  );
  if (!asset || info.draft || info.prerelease)
    throw new Error("No stable Adminer PHP asset");
  return release(
    version,
    asset.browser_download_url,
    asset.digest?.replace(/^sha256:/, ""),
  );
}
const previous = JSON.parse(await readFile(file, "utf8"));
const catalog = {};
let review = false;
for (const fetchRelease of [nginx, mariadb, php, phpmyadmin, adminer]) {
  const id = fetchRelease.name;
  const next = await fetchRelease();
  const before = previous[id]?.versions ?? (previous[id] ? [previous[id]] : []);
  for (const item of next.versions ?? [next]) {
    const exact = before.find((old) => old.version === item.version);
    if (exact?.sha256 && exact.sha256 !== item.sha256)
      throw new Error(
        id +
          " " +
          item.version +
          " checksum changed. Review the upstream artifact.",
      );
    if (
      !before.some(
        (old) =>
          old.version.split(".").slice(0, 2).join(".") ===
          item.version.split(".").slice(0, 2).join("."),
      )
    )
      review = true;
  }
  catalog[id] = next;
}
await writeFile(file, JSON.stringify(catalog, null, 2) + "\n");
if (process.env.GITHUB_OUTPUT)
  await appendFile(process.env.GITHUB_OUTPUT, "review=" + review + "\n");
