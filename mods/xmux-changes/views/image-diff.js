import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, settings, theme } from "herdr";
import { readPreviewImage } from "../shared/preview-cache.js";
import { openFilePreview } from "../shared/file-preview.js";
import { TextButton } from "./ui.js";

const ABSENT = "File absent in this version";
const PATCH = "This patch does not include the image bytes.";

// The working tree, index and Git objects are distinct sources, even while
// the user is viewing a staged or historical change in the current checkout.
export function imageVersions(scope, file, path, commit) {
  const blob = (revision, name = path) => ({ revision: `${revision}:${name}`, name });
  const beforePath = file.previousPath ?? path;
  switch (scope) {
    case "unstaged": return [file.fresh ? null : blob(""), file.unstagedStatus === "D" ? null : { path }];
    case "staged": return [file.stagedStatus === "A" ? null : blob("HEAD"), file.stagedStatus === "D" ? null : blob("")];
    case "conflict": return [blob(":2"), blob(":3")];
    case "committed": return [blob(commit.base, beforePath), blob("HEAD")];
    case "commit": return [blob(`${commit.hash}^1`, beforePath), blob(commit.hash)];
    case "patch": return [
      file.added ? null : file.before ? {
        ...blob(file.before, beforePath),
        ...(file.mergeBase && file.after ? { mergeWith: file.after, base: file.before } : {}),
      } : { message: PATCH },
      file.removed ? null : file.after ? blob(file.after) : { message: PATCH },
    ];
    default: return [null, null];
  }
}

const isObjectID = (id) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id);

async function readVersion(source, { on, root }, previous) {
  if (!source || source.message) return { message: source?.message ?? ABSENT };
  try {
    if (source.path) return await readPreviewImage({ path: `${root}/${source.path}`, on }, previous);
    const options = { cwd: root, on, timeout: 5000 };
    let revision = source.revision;
    if (source.mergeWith) {
      const hashes = [source.base, source.mergeWith];
      if (!hashes.every(isObjectID)) return { message: "The PR base image is unavailable." };
      const merge = await exec("git", ["merge-base", ...hashes], options);
      const base = merge.stdout.trim();
      if (merge.code !== 0 || !isObjectID(base)) return { message: "The PR merge base is unavailable in this checkout." };
      revision = `${base}:${source.name}`;
    }
    const result = await exec("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", revision], options);
    if (result.code === 1) return { message: ABSENT };
    const oid = result.stdout.trim();
    if (result.code !== 0 || !isObjectID(oid)) return { message: "Cannot resolve the Git image version." };
    return await readPreviewImage({ on, root, oid, name: source.name }, previous);
  } catch (error) {
    return { message: error.code === "missing" && source.path ? ABSENT : error.message ?? String(error) };
  }
}

export function readImageDiff({ scope, file, path, commit, root, on, previous = [] }) {
  const versions = imageVersions(scope, file, path, commit);
  return Promise.all(versions.map((source, index) => readVersion(source, { root, on }, previous[index])));
}

function column(value, width, t) {
  if (!value?.path) return div().p(12).text_color(t.dim).child(value?.message ?? "Loading image…");
  const scale = Math.min(1, Math.max(1, (width ?? 240) - 20) / value.width);
  return image(value.path).w(value.width * scale).h(value.height * scale).flex_none();
}

export function imageDiffActions({ file, space }, refresh) {
  return [
    TextButton({ id: "image-diff-refresh", label: "Refresh", onClick: refresh }),
    TextButton({ id: "image-diff-files", label: "Open in Files",
      onClick: () => openFilePreview(file, space) }),
  ];
}

export function imageComparison(sides, widths) {
  const t = theme();
  return h_flex().flex_1().min_h(0).items_stretch().children([0, 1].map((index) =>
      v_flex().id(`image-diff-${index}`).flex_1().min_w(0).min_h(0).overflow_y_scroll().p(10)
        .items_center().when(index === 1, (el) => el.border_l(1).border_color(t.border))
        .on_size_change((size, cx) => {
          const width = Math.round(size.width / (settings().zoom || 1));
          if (width === widths[index]) return;
          widths[index] = width;
          cx.notify();
        })
        .child(column(sides?.[index], widths[index], t))));
}
