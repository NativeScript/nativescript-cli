// Installs a packed CLI the way a user would and checks that it starts cleanly on
// the running Node.js version. Usage: node smoke-test-package.js <tarball>
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { engines } = require("../package.json");

const tarball = path.resolve(process.argv[2]);
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-smoke-"));

function run(command, args) {
  const result = spawnSync(command, args, { cwd: workDir, encoding: "utf8" });
  const output = `${result.stdout || ""}${result.stderr || ""}`;
  console.log(`$ ${command} ${args.join(" ")}\n${output}`);
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} exited with ${result.status}`);
  }
  return output;
}

try {
  fs.writeFileSync(path.join(workDir, "package.json"), '{ "private": true }\n');

  // npm's own packages only declare support for recent patches of each line, so
  // strict engines cannot hold on the exact minimum version.
  const isMinimum = engines.node === `>=${process.versions.node}`;
  run("npm", [
    "install",
    "--no-audit",
    "--no-fund",
    `--engine-strict=${!isMinimum}`,
    tarball,
  ]);

  const packageDir = path.join(workDir, "node_modules", "nativescript");
  const { version } = JSON.parse(
    fs.readFileSync(path.join(packageDir, "package.json"), "utf8")
  );
  const output = run(process.execPath, [
    path.join(packageDir, "bin", "tns"),
    "--version",
  ]);

  if (!output.split(/\r?\n/).includes(version)) {
    throw new Error(`Expected the CLI to report version ${version}.`);
  }
  if (output.includes(`Node.js ${process.versions.node}`)) {
    throw new Error("The CLI warns about a Node.js version it must support.");
  }
  console.log(`nativescript@${version} works on Node.js ${process.version}`);
} finally {
  fs.rmSync(workDir, { recursive: true, force: true });
}
