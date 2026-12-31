import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type Rpc = <T>(method: string, params: Record<string, unknown>) => Promise<T>;

export class HcError extends Error {
  constructor(message: string, readonly kind?: string) {
    super(message);
  }
}

export class HcConnectionError extends Error {}

export type Notification = { method: string; params?: Record<string, unknown> };

export function connect(quiet = false, onNotification?: (event: Notification) => void, timeout = 90_000) {
  const child = spawn("hc", ["connect"], { env: process.env, stdio: ["pipe", "pipe", quiet ? "ignore" : "inherit"] });
  const lines = createInterface({ input: child.stdout });
  let nextId = 0;
  let failure: Error | undefined;
  const { promise: closed, resolve: onClose } = Promise.withResolvers<Error>();
  const pending = new Map<number, {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  function fail(error: Error) {
    failure ??= new HcConnectionError(error.message);
    onClose(failure);
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(failure);
    }
    pending.clear();
  }

  child.on("error", fail);
  child.stdin.on("error", fail);
  child.on("close", () => fail(new Error("Herdr Core closed the connection.")));
  lines.on("line", (line) => {
    try {
      const { id, result, error, method, params } = JSON.parse(line);
      if (typeof method === "string" && id === undefined) {
        onNotification?.({ method, params });
        return;
      }
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      clearTimeout(request.timer);
      if (error) request.reject(new HcError(error.data?.message ?? error.message, error.data?.kind));
      else request.resolve(result);
    } catch {
      fail(new Error("Herdr Core returned an invalid RPC response."));
    }
  });

  const call: Rpc = <T>(method: string, params: Record<string, unknown>) =>
    new Promise<T>((resolve, reject) => {
      if (failure) return reject(failure);
      const id = ++nextId;
      const message = JSON.stringify({ jsonrpc: "2.0", id, method, params });
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new HcConnectionError(`Herdr Core timed out on ${method}.`));
      }, timeout);
      pending.set(id, { resolve: (result) => resolve(result as T), reject, timer });
      child.stdin.write(message + "\n");
    });

  return {
    call,
    closed,
    close() {
      fail(new Error("The RPC client closed the connection."));
      lines.close();
      child.stdin.end();
      child.kill();
    },
  };
}
