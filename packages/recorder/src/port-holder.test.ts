import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseLsof,
  parseLsofCwd,
  parseNetstat,
  parseSs,
  parseTasklist,
  portHolder,
} from "./port-holder.js";

const WINDOWS = process.platform === "win32";

describe("reading what the system lists", () => {
  it("takes the first process lsof lists, and its name", () => {
    // What macOS prints for `lsof -nP -iTCP:3000 -sTCP:LISTEN -Fpc`: an `f`
    // line for each socket, two of them for a server on IPv4 and IPv6.
    expect(parseLsof("p23583\ncnode\nf13\nf14\n")).toEqual({
      pid: 23583,
      command: "node",
    });
    expect(parseLsof("p1\ncAdobe Desktop Service\nf17\np2\ncother\n")).toEqual({
      pid: 1,
      command: "Adobe Desktop Service",
    });
    expect(parseLsof("")).toBeNull();
  });

  it("reads the folder from lsof's cwd line", () => {
    expect(parseLsofCwd("p23583\nfcwd\nn/Users/someone/other-app\n")).toBe(
      "/Users/someone/other-app",
    );
    expect(parseLsofCwd("")).toBeNull();
  });

  it("reads the process from ss", () => {
    expect(
      parseSs(
        'LISTEN 0 511 *:3000 *:* users:(("next-server (v1",pid=4242,fd=21))\n',
      ),
    ).toEqual({ pid: 4242, command: "next-server (v1" });
    // A process of another user: ss lists the socket and not who holds it.
    expect(parseSs("LISTEN 0 511 *:3000 *:*\n")).toBeNull();
  });

  it("finds the listening row in netstat by its foreign port 0, in any language", () => {
    const out = [
      "",
      "Active Connections",
      "",
      "  Proto  Local Address          Foreign Address        State           PID",
      "  TCP    127.0.0.1:3000         127.0.0.1:52011        ESTABLISHED     9",
      "  TCP    0.0.0.0:30000          0.0.0.0:0              LISTENING       7",
      "  TCP    0.0.0.0:3000           0.0.0.0:0              ABHÖREN         4242",
      "  TCP    [::]:3000              [::]:0                 LISTENING       4242",
    ].join("\r\n");
    expect(parseNetstat(out, 3000)).toBe(4242);
    expect(parseNetstat(out, 5174)).toBeNull();
  });

  it("reads the image name from tasklist's CSV", () => {
    expect(
      parseTasklist('"node.exe","4242","Console","1","50,000 K"\r\n'),
    ).toBe("node.exe");
    // What tasklist prints when the filter matches nothing, in English.
    expect(
      parseTasklist("INFO: No tasks are running which match the criteria."),
    ).toBeNull();
  });
});

describe("portHolder", () => {
  const children: ChildProcess[] = [];
  afterEach(() => {
    for (const child of children.splice(0)) child.kill();
  });

  async function freePort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((done) => server.close(() => done()));
    return port;
  }

  /** A server in a process and a folder of its own, as another project's is. */
  async function serveFrom(dir: string, port: number): Promise<ChildProcess> {
    const child = spawn(
      process.execPath,
      [
        "-e",
        `require('http').createServer((q, s) => s.end('ok'))` +
          `.listen(${port}, '127.0.0.1', () => console.log('up'))`,
      ],
      { cwd: dir, stdio: ["ignore", "pipe", "inherit"] },
    );
    children.push(child);
    await new Promise<void>((ready) => child.stdout!.once("data", ready));
    return child;
  }

  it("names the process listening on the port, and its folder where the system says", async () => {
    const dir = mkdtempSync(join(tmpdir(), "versioncam-holder-"));
    const port = await freePort();
    const child = await serveFrom(dir, port);

    const holder = await portHolder(`http://127.0.0.1:${port}/some/page`);

    expect(holder?.pid).toBe(child.pid);
    expect(holder?.command).toMatch(/node/i);
    // Windows does not let one process read another's folder.
    expect(holder?.cwd).toBe(WINDOWS ? null : realpathSync(dir));
  }, 20_000);

  it("finds it by localhost too", async () => {
    const dir = mkdtempSync(join(tmpdir(), "versioncam-holder-"));
    const port = await freePort();
    const child = await serveFrom(dir, port);
    expect((await portHolder(`http://localhost:${port}`))?.pid).toBe(child.pid);
  }, 20_000);

  it("says nothing for a port nobody listens on, or a host on another machine", async () => {
    expect(await portHolder(`http://127.0.0.1:${await freePort()}`)).toBeNull();
    expect(await portHolder("https://example.com")).toBeNull();
    expect(await portHolder("not a url")).toBeNull();
  });
});
