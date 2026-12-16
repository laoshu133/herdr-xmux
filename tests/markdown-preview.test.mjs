import assert from "node:assert/strict";
import test from "node:test";
import { markdownBlocks } from "../mods/xmux-files/files/model.js";

test("SKILL metadata preserves fields, nested values and multiline descriptions", () => {
  const yaml = "name: update-model-policies\ndescription: |\n  第一行\n  第二行\ntags:\n  - model";
  const source = "\uFEFF---\n" + yaml + "\n---\n# 更新模型策略";
  assert.deepEqual(markdownBlocks(source.replaceAll("\n", "\r\n"), "/"), [
    { type: "metadata", text: yaml }, { type: "text", text: "# 更新模型策略" },
  ]);
});

test("metadata stays literal while body images and diagrams still render", () => {
  const yaml = "description: |\n  ~~~mermaid\n  graph TD\n  ~~~";
  const body = "![alt](example.png)\n~~~mermaid\ngraph TD\n~~~";
  assert.deepEqual(markdownBlocks("---\n" + yaml + "\n...\n" + body, "/docs"), [
    { type: "metadata", text: yaml },
    { type: "image", alt: "alt", path: "/docs/example.png" },
    { type: "mermaid", text: "graph TD" },
  ]);
});

test("unclosed metadata and normal Markdown separators remain text", () => {
  for (const text of ["---\nname: example", "---\nHeading\n---", "# Title\n---\nname: example\n---"]) {
    assert.deepEqual(markdownBlocks(text, "/"), [{ type: "text", text }]);
  }
});
