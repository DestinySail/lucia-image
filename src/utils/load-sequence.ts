interface LoadEntry {
  kind: "replace" | "append";
  generation: number;
}

export function createLoadSequence() {
  let seq = 0;
  let generation = 0;
  let activeReplaceSeq = 0;
  const inFlight = new Map<number, LoadEntry>();

  function begin(kind: "replace" | "append"): number {
    seq += 1;
    if (kind === "replace") {
      generation += 1;
      activeReplaceSeq = seq;
    }
    inFlight.set(seq, { kind, generation });
    return seq;
  }

  function isCurrent(id: number): boolean {
    const entry = inFlight.get(id);
    if (!entry) return false;
    if (entry.kind === "replace") {
      return id === activeReplaceSeq && entry.generation === generation;
    }
    return entry.generation === generation;
  }

  function finish(id: number): boolean {
    inFlight.delete(id);
    for (const entry of inFlight.values()) {
      if (entry.generation === generation) return true;
    }
    return false;
  }

  return {
    beginReplace: () => begin("replace"),
    beginAppend: () => begin("append"),
    isCurrent,
    finish,
  };
}
