// Retain the original per-kind keys and array format, including null for local.
export function readState(storage, key, fallback) {
  try {
    const value = JSON.parse(storage.getItem(key) ?? "null");
    if (value && typeof value === "object" && Array.isArray(value) === Array.isArray(fallback)) return value;
  } catch {}
  return fallback;
}

export class Folds {
  constructor(storage, kind) {
    this.storage = storage;
    this.key = kind + ".folded";
    this.ids = new Set(readState(storage, this.key, []).filter(id =>
      typeof id === "string" || (kind === "machines" && id === null)));
  }

  has(id) {
    return this.ids.has(id);
  }

  prune(keep) {
    const size = this.ids.size;
    for (const id of this.ids) if (!keep(id)) this.ids.delete(id);
    if (size !== this.ids.size) this.save();
  }

  save() {
    this.storage.setItem(this.key, JSON.stringify([...this.ids]));
  }

  expand(id) {
    if (this.ids.delete(id)) this.save();
  }

  toggle(id, targets = [id]) {
    this.set(targets, !this.ids.has(id));
  }

  set(targets, folded) {
    for (const target of targets) {
      if (folded) this.ids.add(target);
      else this.ids.delete(target);
    }
    this.save();
  }
}

export class SpaceFolds extends Folds {
  constructor(storage) {
    super(storage, "spaces");
  }

  // Keep manual folds on redraw and restart. An explicit reveal can
  // target the same pane again after the user has scrolled away.
  follow(key, space, force = false) {
    const changed = force || (this.lastFocus && this.lastFocus !== key);
    if (key) this.lastFocus = key;
    if (!changed || !key && !force) return false;
    if (space) this.expand(space);
    return true;
  }
}

export function needsAttention(items, trees) {
  const blocked = item => item.status === "blocked" || item.status === "error";
  return items.some(({ a }) => a && (blocked(a) || trees.get(a.address)?.some(child => blocked(child.t))));
}
