/*
 * ServerMCP, a Vencord userplugin
 * Copyright (c) 2026 Kaenzy
 * SPDX-License-Identifier: MIT-0
 */

// Runs in Discord's main process. Listens on a local named pipe (no network port, so websites
// cannot reach it) and hands each authenticated request to the plugin in the renderer.

import { DATA_DIR } from "@main/utils/constants";
import { randomBytes, timingSafeEqual } from "crypto";
import type { IpcMainInvokeEvent } from "electron";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { createServer, type Server, type ServerResponse } from "http";
import { tmpdir } from "os";
import { join } from "path";

const INFO_FILE = join(DATA_DIR, "server-mcp.json");
const MAX_BODY = 16 * 1024 * 1024;

export interface BridgeRequest {
    id: number;
    payload: any;
}

let server: Server | undefined;
let nextId = 1;
let queue: BridgeRequest[] = [];
let waiter: ((req: BridgeRequest | null) => void) | undefined;
const pending = new Map<number, ServerResponse>();

function reply(res: ServerResponse, status: number, body: unknown) {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
}

function reset() {
    waiter?.(null);
    waiter = undefined;
    queue = [];
    for (const res of pending.values())
        reply(res, 503, { ok: false, error: "Discord was reloaded or the plugin was turned off. Check what was already done before you retry." });
    pending.clear();
}

export async function stop(_: IpcMainInvokeEvent) {
    reset();
    server?.close();
    server = undefined;
    rmSync(INFO_FILE, { force: true });
}

export async function start(_: IpcMainInvokeEvent) {
    reset();
    if (server) return;

    const name = `server-mcp-${randomBytes(12).toString("hex")}`;
    const pipe = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`);
    const token = randomBytes(32).toString("hex");
    const expected = Buffer.from(`Bearer ${token}`);

    const s = createServer((req, res) => {
        const given = Buffer.from(req.headers.authorization ?? "");
        if (given.length !== expected.length || !timingSafeEqual(given, expected))
            return reply(res, 401, { ok: false, error: "Wrong token" });

        const chunks: Buffer[] = [];
        let size = 0;
        req.on("data", (c: Buffer) => {
            size += c.length;
            if (size > MAX_BODY) {
                reply(res, 413, { ok: false, error: "Request too large" });
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on("end", () => {
            let payload: any;
            try {
                payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            } catch {
                return reply(res, 400, { ok: false, error: "Invalid JSON" });
            }

            const request = { id: nextId++, payload };
            pending.set(request.id, res);
            res.on("close", () => {
                pending.delete(request.id);
                queue = queue.filter(r => r.id !== request.id);
            });

            if (waiter) {
                const w = waiter;
                waiter = undefined;
                w(request);
            } else {
                queue.push(request);
            }
        });
    });

    s.requestTimeout = 0;
    await new Promise<void>((resolve, reject) => {
        s.once("error", reject);
        s.listen(pipe, resolve);
    });
    server = s;

    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(INFO_FILE, JSON.stringify({ pipe, token, pid: process.pid }), { mode: 0o600 });
}

/** Resolves with the next request, or null when the bridge was reset. */
export async function next(_: IpcMainInvokeEvent): Promise<BridgeRequest | null> {
    waiter?.(null);
    waiter = undefined;

    const queued = queue.shift();
    if (queued) return queued;
    return new Promise(resolve => waiter = resolve);
}

export async function respond(_: IpcMainInvokeEvent, id: number, body: unknown) {
    const res = pending.get(id);
    if (res) reply(res, 200, body);
}

/**
 * Discord refuses webhook posts that come from a browser page, so they are sent from here.
 * Limited to webhooks and their messages, and nothing about the user's account is sent along.
 */
export async function sendWebhook(_: IpcMainInvokeEvent, method: string, path: string, body: unknown) {
    const isNew = method === "POST" && /^\/webhooks\/\d{15,21}\/[\w-]+$/.test(path);
    const isEdit = method === "PATCH" && /^\/webhooks\/\d{15,21}\/[\w-]+(\/messages\/\d{15,21})?$/.test(path);
    if (!isNew && !isEdit) return { ok: false, status: 0, body: { message: "Not a webhook request" } };

    try {
        const res = await fetch(`https://discord.com/api/v10${path}${isNew ? "?wait=true" : ""}`, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
        });
        return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
    } catch {
        return { ok: false, status: 0, body: { message: "Could not reach Discord" } };
    }
}
