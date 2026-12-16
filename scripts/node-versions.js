// Prints the Node.js versions CI has to cover, in GITHUB_OUTPUT format. They come
// from the official release schedule, so an LTS line is picked up the day it is
// promoted and dropped the day it reaches end of life.
const fs = require("fs");
const path = require("path");

const SCHEDULE_URL =
  "https://raw.githubusercontent.com/nodejs/Release/main/schedule.json";

function resolveNodeVersions(schedule, enginesRange, today) {
  const floor = /^>=(\d+\.\d+\.\d+)$/.exec(enginesRange);
  if (!floor) {
    throw new Error(
      `engines.node must be a bare minimum such as ">=22.12.0", got "${enginesRange}".`
    );
  }

  const lts = [];
  const upcoming = [];
  for (const [name, line] of Object.entries(schedule)) {
    // ISO dates order correctly as strings
    if (!line.lts || today < line.start || today >= line.end) {
      continue;
    }
    (today >= line.lts ? lts : upcoming).push(`${name.slice(1)}.x`);
  }

  if (!lts.length) {
    throw new Error("The Node.js release schedule lists no active LTS line.");
  }

  const byMajor = (a, b) => parseInt(a, 10) - parseInt(b, 10);
  lts.sort(byMajor);
  upcoming.sort(byMajor);

  const required = [floor[1], ...lts];
  return {
    lts,
    upcoming,
    required,
    all: [...required, ...upcoming],
    latest: lts[lts.length - 1],
  };
}

async function main() {
  const response = await fetch(SCHEDULE_URL);
  if (!response.ok) {
    throw new Error(`${SCHEDULE_URL} responded with ${response.status}`);
  }

  const { engines } = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")
  );
  const versions = resolveNodeVersions(
    await response.json(),
    engines.node,
    new Date().toISOString().slice(0, 10)
  );

  for (const [key, value] of Object.entries(versions)) {
    console.log(
      `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`
    );
  }
}

module.exports = { resolveNodeVersions };

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
