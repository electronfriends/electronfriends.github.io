import { readFile } from "node:fs/promises";

const file = process.argv[2] ?? "dist/api/wemp/versions.json";
const catalog = JSON.parse(await readFile(file, "utf8"));

for (const service of ["nginx", "mariadb", "php", "phpmyadmin", "adminer"]) {
  const entry = catalog[service];
  const releases = entry?.versions ?? (entry ? [entry] : []);
  if (!Array.isArray(releases) || !releases.length)
    throw new Error("Missing " + service + " releases in " + file);

  for (const release of releases) {
    if (
      !/^\d+\.\d+\.\d+$/.test(release.version) ||
      !/^https:\/\//.test(release.downloadUrl) ||
      !/^[a-f0-9]{64}$/i.test(release.sha256)
    )
      throw new Error("Invalid " + service + " release in " + file);
  }
}
