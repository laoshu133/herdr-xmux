import { readState } from "./folds.js";

// A manual read/unread choice applies to one completed turn on this client.
// Do not write herdr.seen: other clients may already have seen a newer turn.
export class ReadMarks {
  constructor(storage) {
    this.storage = storage;
    this.entries = readState(storage, "read-marks", {});
  }

  save() {
    this.storage.setItem("read-marks", JSON.stringify(this.entries));
  }

  clear(address) {
    if (!this.entries[address]) return;
    delete this.entries[address];
    this.save();
  }

  status(address, status, turn, selected) {
    const mark = this.entries[address];
    if (!mark) return status;
    if (mark.turn !== turn || !["idle", "done"].includes(status) ||
        (mark.unread && selected && this.selected !== address)) {
      this.clear(address);
      return status;
    }
    return mark.unread ? "done" : "idle";
  }
}
