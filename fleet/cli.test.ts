import { expect, test } from "bun:test";
import { parseConfig, validateRole } from "./cli.ts";
import { HcError, type Rpc } from "./hc.ts";
import { deliver } from "./messages.ts";

test("role files contain one to ten lines", async () => {
  for (const role of ["lead", "builder", "reviewer", "critic"]) {
    const file = Bun.file(new URL(`../roles/${role}.md`, import.meta.url));
    expect(validateRole(await file.text())).toBeTruthy();
  }
  expect(() => validateRole("   ")).toThrow();
  expect(() => validateRole("Line\n".repeat(11))).toThrow();
});

test("config validates every role against the sample agents", () => {
  const sample = {
    agents: { sample: { start: "sample", readOnly: "sample --read-only" } },
    roles: { lead: "sample", builder: "sample", reviewer: "sample", critic: "sample" },
    builders: 3,
    stalledMinutes: 15,
  };
  expect(parseConfig(sample)).toEqual(sample);
  expect(() => parseConfig({ ...sample, roles: { ...sample.roles, critic: "unknown" } })).toThrow();
  expect(() => parseConfig({ ...sample, builders: 0 })).toThrow();
});

test.each([
  { status: { state: "blocked" }, records: {} },
  { status: null, records: { question: { state: "blocked" } } },
])("an agent with an open question gets no text or keys (%j)", async (question) => {
  const methods: string[] = [];
  const rpc: Rpc = async <T>(method: string) => {
    methods.push(method);
    return { state: "live", ...question } as T;
  };
  expect(await deliver(rpc, { to: "t1", text: "Say hello", first: true }, "t1")).toBe(false);
  expect(methods).toEqual(["terminal.get"]);
});

test("send waits for the question to clear and skips Enter if a question opens again", async () => {
  const methods: string[] = [];
  const statuses = [
    { status: { state: "blocked" } },
    { status: { state: "idle" }, turn: 1 },
    { status: { state: "idle" }, turn: 1, records: { question: { state: "blocked" } } },
  ];
  const rpc: Rpc = async <T>(method: string) => {
    methods.push(method);
    return { state: "live", ...(method === "terminal.get" ? statuses.shift() : {}) } as T;
  };
  const first = { to: "t1", text: "Say hello", first: true };
  expect(await deliver(rpc, first, "t1")).toBe(false);
  expect(await deliver(rpc, first, "t1", { pause: async () => {} })).toBe(false);
  expect(methods).toEqual(["terminal.get", "terminal.get", "terminal.send", "terminal.get"]);
});

test("a startup refusal triggers a fresh status check before retry", async () => {
  const methods: string[] = [];
  const rpc: Rpc = async <T>(method: string) => {
    methods.push(method);
    if (methods.length === 2) throw new HcError("its output has not settled", "unavailable");
    if (method === "terminal.send") return { started: true } as T;
    return {
      state: "live",
      status: { state: methods.length < 5 ? "idle" : "working" },
    } as T;
  };
  const first = { to: "t1", text: "Say hello", first: true };
  expect(await deliver(rpc, first, "t1")).toBe(false);
  expect(await deliver(rpc, first, "t1")).toBe(true);
  expect(methods).toEqual(["terminal.get", "terminal.send", "terminal.get", "terminal.send"]);
});
