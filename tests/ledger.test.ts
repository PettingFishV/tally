import { describe, test, expect } from "claude-code/testing";
import { Ledger } from "../core/ledger.ts";
import type { UsageRow } from "../core/types.ts";

const row = (requestId: string, output: number, synthetic = false): UsageRow => ({
  requestId,
  sessionId: "s1",
  ts: 1,
  model: "m",
  tokens: { input: 1, output, cacheRead: 0, cw5m: 0, cw1h: 0 },
  fast: false,
  sidechain: false,
  synthetic,
  thinkingChars: 0,
  replyChars: 0,
  tools: [],
});

describe("ledger", () => {
  test("larger output replaces", () => {
    const l = new Ledger();
    expect(l.offer(row("r", 10), "a", false)).toBe("new");
    expect(l.offer(row("r", 50), "a", false)).toBe("replace");
    expect([...l.rows()].map((r) => r.tokens.output)).toEqual([50]);
  });
  test("later main file is a dup and ownership stays", () => {
    const l = new Ledger();
    l.offer(row("r", 10), "a", false);
    expect(l.offer(row("r", 10), "b", false)).toBe("dup");
    expect(l.owner("r")).toBe("a");
  });
  test("larger output from another main file replaces the row, owner stays", () => {
    const l = new Ledger();
    l.offer(row("r", 10), "a", false);
    expect(l.offer(row("r", 20), "b", false)).toBe("replace");
    expect(l.owner("r")).toBe("a");
  });
  test("subagent file takes ownership from a main file", () => {
    const l = new Ledger();
    l.offer(row("r", 10), "main", false);
    expect(l.offer(row("r", 10), "sub", true)).toBe("replace");
    expect(l.owner("r")).toBe("sub");
    expect([...l.rows()].length).toBe(1);
  });
  test("main file does not take ownership from a subagent", () => {
    const l = new Ledger();
    l.offer(row("r", 10), "sub", true);
    expect(l.offer(row("r", 10), "main", false)).toBe("dup");
    expect(l.owner("r")).toBe("sub");
  });
  test("a larger main row replacing a subagent-owned row keeps sidechain, agentType and agentId", () => {
    const l = new Ledger();
    l.offer({ ...row("r", 10), sidechain: true, agentType: "Explore", agentId: "agent-a1" }, "sub", true);
    expect(l.offer(row("r", 50), "main", false)).toBe("replace");
    const kept = l.get("r")!;
    expect(kept.tokens.output).toBe(50);
    expect(kept.sidechain).toBe(true);
    expect(kept.agentType).toBe("Explore");
    expect(kept.agentId).toBe("agent-a1");
    expect(l.owner("r")).toBe("sub");
  });
  test("a larger main row over a main-owned row stays main", () => {
    const l = new Ledger();
    l.offer(row("r", 10), "a", false);
    l.offer(row("r", 50), "b", false);
    expect(l.get("r")!.sidechain).toBe(false);
    expect("agentType" in l.get("r")!).toBe(false);
  });
  test("synthetic rows are registered", () => {
    const l = new Ledger();
    expect(l.offer(row("r", 0, true), "a", false)).toBe("new");
    expect([...l.rows()][0].synthetic).toBe(true);
    expect(l.owner("nope")).toBe(undefined);
  });
  // Claude Code writes one line per content block, each repeating the request's usage.
  const block = (over: Partial<UsageRow>): UsageRow => ({ ...row("r", 10), ...over });
  const tool = (id: string) => ({ name: "Bash", inputChars: 1, id });
  test("later lines of a request add their tools and characters", () => {
    const l = new Ledger();
    l.offer(block({ thinkingChars: 7 }), "a", false);
    expect(l.offer(block({ replyChars: 5 }), "a", false)).toBe("replace");
    expect(l.offer(block({ tools: [tool("t1")] }), "a", false)).toBe("replace");
    expect(l.offer(block({ tools: [tool("t2")] }), "a", false)).toBe("replace");
    const kept = l.get("r")!;
    expect(kept.tools.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect([kept.thinkingChars, kept.replyChars, kept.tokens.output]).toEqual([7, 5, 10]);
  });
  test("a larger later line keeps what earlier lines added", () => {
    const l = new Ledger();
    l.offer(block({ thinkingChars: 7, tools: [tool("t1")] }), "a", false);
    l.offer({ ...block({ replyChars: 5, tools: [tool("t2")] }), tokens: { input: 1, output: 50, cacheRead: 0, cw5m: 0, cw1h: 0 } }, "a", false);
    const kept = l.get("r")!;
    expect(kept.tools.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect([kept.thinkingChars, kept.replyChars, kept.tokens.output]).toEqual([7, 5, 50]);
  });
  test("a copy of the request in another file adds nothing twice", () => {
    const l = new Ledger();
    const lines = () => [block({ thinkingChars: 7 }), block({ replyChars: 5 }), block({ tools: [tool("t1")] })];
    for (const r of lines()) l.offer(r, "a", false);
    for (const r of lines()) expect(l.offer(r, "b", false)).toBe("dup");
    for (const r of lines()) l.offer(r, "sub", true);
    const kept = l.get("r")!;
    expect(kept.tools.map((t) => t.id)).toEqual(["t1"]);
    expect([kept.thinkingChars, kept.replyChars]).toEqual([7, 5]);
    expect(l.owner("r")).toBe("sub");
  });
  test("a row from the index takes the rest of its request from its own session's file", () => {
    const l = new Ledger();
    l.offer(block({ replyChars: 5, tools: [tool("t1")] }), "", false);
    expect(l.offer(block({ sessionId: "s2", replyChars: 5 }), "fork", false)).toBe("dup");
    expect(l.offer(block({ thinkingChars: 3 }), "a", false)).toBe("replace");
    expect(l.offer(block({ thinkingChars: 3 }), "b", false)).toBe("dup");
    expect([l.get("r")!.thinkingChars, l.get("r")!.replyChars]).toEqual([3, 5]);
  });
  test("rows can be iterated twice", () => {
    const l = new Ledger();
    l.offer(row("r", 10), "a", false);
    const rs = l.rows();
    expect([...rs].length).toBe(1);
    expect([...rs].length).toBe(1);
  });
  test("larger subagent output replaces the row and takes ownership", () => {
    const l = new Ledger();
    l.offer(row("r", 10), "main", false);
    expect(l.offer(row("r", 40), "sub", true)).toBe("replace");
    expect(l.owner("r")).toBe("sub");
    expect([...l.rows()][0].tokens.output).toBe(40);
  });
  test("first subagent keeps ownership over a later subagent", () => {
    const l = new Ledger();
    l.offer(row("r", 10), "sub1", true);
    expect(l.offer(row("r", 10), "sub2", true)).toBe("dup");
    expect(l.offer(row("r", 30), "sub2", true)).toBe("replace");
    expect(l.owner("r")).toBe("sub1");
  });
});

describe("ledger get", () => {
  test("returns the kept row or undefined", () => {
    const l = new Ledger();
    expect(l.get("r")).toBeUndefined();
    const r = row("r", 10);
    l.offer(r, "a", false);
    expect(l.get("r")).toBe(r);
  });
});
