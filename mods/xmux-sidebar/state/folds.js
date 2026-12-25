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

  // A redraw or restart must not undo an explicit fold of the active space.
  follow(tab, space) {
    if (!tab || !space) return;
    if (this.tab && this.tab !== tab && this.ids.delete(space)) this.save();
    this.tab = tab;
  }
}

export function needsAttention(items, trees) {
  const blocked = item => item.status === "blocked" || item.status === "error";
  return items.some(({ a }) => a && (blocked(a) || trees.get(a.address)?.some(child => blocked(child.t))));
}
