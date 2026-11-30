import { execFile } from "node:child_process";
import { readlinkSync } from "node:fs";

/**
 * Which process is listening on the port an address is served on.
 *
 * For one question: when versioncam finds the app already answering and uses
 * it, is that this project's server? Outside CI another project's dev server
 * can hold the port the config names, `3000` above all, and a clip recorded
 * against it fails with "Nothing matched", or passes against the wrong page.
 * Nothing in an HTTP answer says which folder the server runs in. The process
 * that holds the port does.
 *
 * Best effort and quick: one or two small commands the system already has,
 * each with a short timeout, and null for anything it cannot tell. Only the
 * command's name and its folder are read, never its arguments, which can hold
 * a token or a password.
 */

export type PortHolder = {
  pid: number;
  /** The executable's name as the system lists it: `node`, `python3.12`. */
  command: string;
  /** Its working directory, or null where the platform does not say. */
  cwd: string | null;
};

/** Long enough for a busy machine, short enough not to be noticed. */
const LOOKUP_MS = 2_000;

/**
 * Hosts whose server runs on this machine. Anything else is served from
 * somewhere no local process can be asked about.
 */
function isLocal(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host === "::" ||
    /^127\./.test(host)
  );
}

function portOf(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

/** The holder of `url`'s port, or null when it cannot be told. */
export async function portHolder(address: string): Promise<PortHolder | null> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (!isLocal(url.hostname)) return null;
  const port = portOf(url);
  try {
    return process.platform === "win32"
      ? await onWindows(port)
      : await onUnix(port);
  } catch {
    return null;
  }
}

/**
 * lsof on macOS, where it is always there, and on most Linux desktops. A
 * container or a slim image may lack it, and `ss` from iproute2 answers there.
 */
async function onUnix(port: number): Promise<PortHolder | null> {
  const listed = await run("lsof", [
    "-nP",
    `-iTCP:${port}`,
    "-sTCP:LISTEN",
    "-Fpc",
  ]);
  const found =
    listed !== null
      ? parseLsof(listed)
      : process.platform === "linux"
        ? parseSs((await run("ss", ["-ltnpH", `sport = :${port}`])) ?? "")
        : null;
  if (!found) return null;
  return { ...found, cwd: await cwdOf(found.pid) };
}

/**
 * Linux keeps it in /proc, readable for a process of the same user. macOS
 * has no /proc, and lsof reads it there.
 */
async function cwdOf(pid: number): Promise<string | null> {
  if (process.platform === "linux") {
    try {
      return readlinkSync(`/proc/${pid}/cwd`);
    } catch {
      return null;
    }
  }
  const out = await run("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
  return out === null ? null : parseLsofCwd(out);
}

/**
 * netstat for the pid and tasklist for its name. Windows lets no other
 * process read a process's working directory without opening its memory, so
 * the folder is left out there.
 */
async function onWindows(port: number): Promise<PortHolder | null> {
  const listed = await run("netstat", ["-ano", "-p", "TCP"]);
  const listedV6 = await run("netstat", ["-ano", "-p", "TCPv6"]);
  const pid = parseNetstat(`${listed ?? ""}\n${listedV6 ?? ""}`, port);
  if (pid === null) return null;
  const tasks = await run("tasklist", [
    "/FI",
    `PID eq ${pid}`,
    "/FO",
    "CSV",
    "/NH",
  ]);
  return {
    pid,
    command: (tasks !== null && parseTasklist(tasks)) || "unknown",
    cwd: null,
  };
}

/**
 * A command's standard output, or null when it is missing, fails, finds
 * nothing (lsof exits 1 for that) or takes too long.
 */
function run(command: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { timeout: LOOKUP_MS, windowsHide: true, encoding: "utf8" },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });
}

/**
 * `lsof -F pc`: a `p<pid>` line opens each process, `c<name>` follows it, and
 * `f<fd>` lines (which lsof adds whatever is asked) are skipped. The first
 * process is the one: a server listening on both IPv4 and IPv6 is still one
 * process, and two different processes on one port is rare enough that
 * naming the first is the useful answer.
 */
export function parseLsof(
  out: string,
): { pid: number; command: string } | null {
  let pid: number | null = null;
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith("p")) {
      if (pid !== null) break;
      pid = Number(line.slice(1));
    } else if (line.startsWith("c") && pid !== null) {
      return { pid, command: line.slice(1) };
    }
  }
  return pid !== null && pid > 0 ? { pid, command: "unknown" } : null;
}

/** `lsof -d cwd -F n`: the `n` line is the path. */
export function parseLsofCwd(out: string): string | null {
  const line = out.split(/\r?\n/).find((l) => l.startsWith("n"));
  return line ? line.slice(1) : null;
}

/**
 * `ss -ltnpH`: `users:(("node",pid=4242,fd=21))` at the end of the line. ss
 * shows it only for processes the user may look at, which are the ones that
 * matter here.
 */
export function parseSs(out: string): { pid: number; command: string } | null {
  const match = /users:\(\("([^"]*)",pid=(\d+)/.exec(out);
  return match ? { pid: Number(match[2]), command: match[1] } : null;
}

/**
 * `netstat -ano`: `TCP  0.0.0.0:3000  0.0.0.0:0  LISTENING  4242`, or with
 * `[::]:3000` for IPv6. The state is a word, and netstat translates words
 * into the machine's language, so a listening row is told by its foreign
 * address instead: port 0, which only a socket that listens has.
 */
export function parseNetstat(out: string, port: number): number | null {
  for (const line of out.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5 || cols[0].toUpperCase() !== "TCP") continue;
    const [, local, foreign, , pid] = cols;
    if (!local.endsWith(`:${port}`) || !/:0$/.test(foreign)) continue;
    const n = Number(pid);
    if (n > 0) return n;
  }
  return null;
}

/** `tasklist /FO CSV /NH`: `"node.exe","4242","Console","1","50,000 K"`. */
export function parseTasklist(out: string): string | null {
  const match = /^"([^"]+)"/m.exec(out.trim());
  return match ? match[1] : null;
}
