// Runs the built action twice against the S3 server on port 5000: restore, build, save,
// then restore into an empty target directory. Only the project itself may compile again.
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "rust-cache-"));
const project = join(dir, "project");
cpSync(join(root, "tests"), project, { recursive: true, filter: (path) => !path.endsWith("/target") });

const endpoint = "http://127.0.0.1:5000";
await fetch(`${endpoint}/cache`, { method: "PUT" });

const env = {
  ...process.env,
  CARGO_HOME: join(dir, "cargo"),
  RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(process.env.HOME, ".rustup"),
  GITHUB_WORKSPACE: project,
  GITHUB_REPOSITORY: "test/test",
  GITHUB_REF: "refs/heads/master",
  GITHUB_JOB: "test",
  RUNNER_TEMP: dir,
  // Without these files, the action prints its state and outputs instead
  GITHUB_STATE: "",
  GITHUB_ENV: "",
  GITHUB_OUTPUT: "",
  RUNS_ON_S3_BUCKET_CACHE: "cache",
  RUNS_ON_S3_BUCKET_ENDPOINT: endpoint,
  RUNS_ON_S3_FORCE_PATH_STYLE: "true",
  AWS_ACCESS_KEY_ID: "test",
  AWS_SECRET_ACCESS_KEY: "test",
  AWS_REGION: "us-east-1",
  "INPUT_PREFIX-KEY": "v0-rust",
  "INPUT_ADD-JOB-ID-KEY": "true",
  "INPUT_ADD-RUST-ENVIRONMENT-HASH-KEY": "true",
  "INPUT_CACHE-TARGETS": "true",
  "INPUT_CACHE-BIN": "true",
  "INPUT_SAVE-IF": "true",
  "INPUT_CACHE-PROVIDER": "github", // S3 must be picked from the bucket variable
  "INPUT_CMD-FORMAT": "{0}",
};

function run(command, args, extraEnv = {}) {
  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd: project,
    env: { ...env, ...extraEnv },
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  const output = stdout + stderr;
  assert.equal(status, 0, output);
  assert.doesNotMatch(output, /^::(error|warning)/m);
  return output;
}

const restore = () => run("node", [join(root, "dist/restore/index.js")]);
const compiled = () => run("cargo", ["check"]).match(/^ *(Compiling|Checking) .*/gm);

const state = {};
for (const [, name, value] of restore().matchAll(/^::save-state name=(.*?)::(.*)$/gm)) {
  state[`STATE_${name}`] = value.replace(/%0D/g, "\r").replace(/%0A/g, "\n").replace(/%25/g, "%");
}
const first = compiled();
run("node", [join(root, "dist/save/index.js")], state);
rmSync(join(project, "target"), { recursive: true });

assert.match(restore(), /full match: true/);
const second = compiled();
rmSync(dir, { recursive: true });
console.log(`Compiled ${first.length} crates without a cache, ${second.length} with it`);
assert.equal(second.length, 1, second.join("\n"));
