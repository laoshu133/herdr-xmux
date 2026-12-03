import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readRemoteState, remoteAction, remoteArgs } from "../mods/xmux-changes/git/remotes.js";

test("Changes publishes, pushes, and pulls the branch shown in the action bar", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "xmux-changes-remotes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = (cwd, args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (result.error) throw result.error;
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const ok = (cwd, ...args) => {
    const result = run(cwd, args);
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  const local = join(dir, "local");
  const remote = join(dir, "remote.git");
  const mirror = join(dir, "other.git");
  const peer = join(dir, "peer");
  ok(dir, "init", "--bare", "-b", "main", remote);
  ok(dir, "init", "--bare", "-b", "main", mirror);
  ok(dir, "init", "-b", "main", local);
  const commit = (cwd, message) =>
    ok(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.com",
      "commit", "--allow-empty", "-m", message);
  commit(local, "Initial commit");
  ok(local, "remote", "add", "origin", remote);
  ok(local, "remote", "add", "fork", mirror);
  const git = (args) => run(local, args);
  const state = () => readRemoteState(git, "main");
  const status = (ahead, behind, upstream = "origin/main") =>
    ({ oid: ok(local, "rev-parse", "HEAD"), ahead, behind, upstream });

  const unpublished = await state();
  assert.deepEqual(unpublished.remotes, ["fork", "origin"]);
  assert.equal((await remoteAction(git, unpublished, status(0, 0, null))).kind, "publish");
  ok(local, ...remoteArgs("publish", unpublished, unpublished, "origin"));
  assert.equal(ok(local, "rev-parse", "--abbrev-ref", "@{u}"), "origin/main");

  commit(local, "Local change");
  const ahead = await state();
  assert.equal((await remoteAction(git, ahead, status(1, 0))).label, "Push ↑1");
  ok(local, ...remoteArgs("push", ahead, ahead));
  assert.equal(ok(remote, "rev-parse", "main"), ahead.oid);
  assert.equal(await remoteAction(git, await state(), status(0, 0)), null);

  ok(local, "config", "branch.main.pushRemote", "fork");
  ok(local, "config", "remote.fork.push", "refs/heads/main:refs/heads/preview");
  const alternate = await state();
  assert.equal((await remoteAction(git, alternate, status(0, 0))).tip, "Push to fork/preview");
  assert.throws(() => remoteArgs("push", ahead, alternate), /remote branch changed/);
  ok(local, ...remoteArgs("push", alternate, alternate));
  assert.equal(ok(mirror, "rev-parse", "preview"), alternate.oid);
  ok(local, "config", "--unset", "branch.main.pushRemote");

  ok(dir, "clone", remote, peer);
  commit(peer, "Remote change");
  ok(peer, "push", "origin", "main");
  ok(local, "fetch", "origin");
  const behind = await state();
  assert.equal((await remoteAction(git, behind, status(0, 1))).label, "Pull ↓1");
  assert.equal((await remoteAction(git, behind, status(1, 1))).kind, undefined);
  ok(local, ...remoteArgs("pull", behind, behind));
  assert.equal(ok(local, "rev-parse", "HEAD"), ok(peer, "rev-parse", "HEAD"));
  assert.throws(() => remoteArgs("pull", behind, { ...behind, oid: "different" }), /branch or commit changed/);
});
