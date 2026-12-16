import assert from "node:assert/strict";
import test from "node:test";
import { menuAgents, resolveAgy } from "../mods/xmux-new-menu/agents.js";

const agy = { key: "antigravity", run: ["agy"], installed: false };
const codex = { key: "codex", installed: true };
const openCode = { key: "opencode", installed: true };

test("hidden agents never appear as shortcuts or suggestions", () => {
  for (const installed of [true, false]) {
    const hidden = ["opencode", "cursor", "copilot", "amp", "crush", "goose", "hermes", "omp", "pig"].map(key => ({ key, installed }));
    assert.deepEqual(menuAgents([...hidden, codex], false, 0), { installed: [codex], choices: [codex] });
  }
});

test("zero to two visible installs get one random suggestion without a shortcut", () => {
  const claude = { key: "claude", installed: false };
  const pair = [codex, { key: "pi", installed: true }];
  for (const installed of [[], [codex], pair]) {
    const agents = [openCode, ...installed, claude, agy];
    assert.deepEqual(menuAgents(agents, false, 0), { installed, choices: [...installed, claude] });
    assert.deepEqual(menuAgents(agents, false, 0.99).choices, [...installed, agy]);
    assert.deepEqual(menuAgents(agents, true, 0).choices, installed);
  }
});

test("three or more visible installs suppress suggestions", () => {
  const installed = [codex, { key: "pi", installed: true }, { ...agy, installed: true }];
  for (const list of [installed, [...installed, { key: "kimi", installed: true }]]) {
    assert.deepEqual(menuAgents([...list, { key: "claude", installed: false }], false, 0).choices, list);
  }
});

test("agy uses the target machine's executable and keeps its shortcut order", async () => {
  let target;
  const agents = await resolveAgy([codex, openCode, agy], "remote", async (_, args, options) => {
    target = options.on;
    return { code: 0, stdout: "/home/user/.local/bin/agy\n" };
  });
  assert.equal(target, "remote");
  assert.deepEqual(menuAgents(agents, false, 0).installed, [codex, { ...agy, installed: true, run: ["/home/user/.local/bin/agy"] }]);
});

test("a failed agy probe leaves the original list usable", async () => {
  const agents = [codex, agy];
  assert.equal(await resolveAgy(agents, null, async () => { throw Error("timeout"); }), agents);
});
