import type { UsageRow } from "./types.ts";

type Entry = { row: UsageRow; file: string; isSub: boolean };

// One row per requestId: keeps the largest output; a subagent file takes ownership from a main file.
// A request is written as one line per content block, each repeating its usage: every line's tools are joined
// by id, and characters are summed over the owning file only, since a copied transcript repeats the lines.
export class Ledger {
  private map = new Map<string, Entry>();

  offer(row: UsageRow, fileKey: string, isSub: boolean): "new" | "replace" | "dup" {
    const cur = this.map.get(row.requestId);
    if (!cur) {
      this.map.set(row.requestId, { row, file: fileKey, isSub });
      return "new";
    }
    const larger = row.tokens.output > cur.row.tokens.output;
    const takeOwner = isSub && !cur.isSub && fileKey !== cur.file;
    // A row loaded from the index has no file: the first line of the same conversation claims it.
    const adopt = cur.file === "" && row.sessionId === cur.row.sessionId && row.agentId === cur.row.agentId;
    const own = fileKey === cur.file || adopt;
    const prev = cur.row;
    const have = new Set(prev.tools.map((t) => t.id));
    const fresh = row.tools.filter((t) => (t.id === undefined ? own : !have.has(t.id)));
    const adds = fresh.length > 0 || (own && row.thinkingChars + row.replyChars > 0);
    if (!larger && !takeOwner && !adds) return "dup";
    const from = takeOwner ? row : prev;
    const thinkingChars = from.thinkingChars + (own && !takeOwner ? row.thinkingChars : 0);
    const replyChars = from.replyChars + (own && !takeOwner ? row.replyChars : 0);
    const tools = fresh.length > 0 ? [...prev.tools, ...fresh] : prev.tools;
    if (adopt) cur.file = fileKey;
    if (larger) {
      // Ownership follows the sub-agent file: a larger main-file row inherits its sidechain flag and type.
      if (cur.isSub && !isSub) {
        row.sidechain = true;
        if (cur.row.agentType !== undefined) row.agentType = cur.row.agentType;
        if (cur.row.agentId !== undefined) row.agentId = cur.row.agentId;
      }
      cur.row = row;
    }
    Object.assign(cur.row, { thinkingChars, replyChars, tools });
    if (takeOwner) {
      cur.file = fileKey;
      cur.isSub = true;
    }
    return "replace";
  }

  owner(requestId: string): string | undefined {
    return this.map.get(requestId)?.file;
  }

  get(requestId: string): UsageRow | undefined {
    return this.map.get(requestId)?.row;
  }

  rows(): UsageRow[] {
    return Array.from(this.map.values(), (e) => e.row);
  }
}
