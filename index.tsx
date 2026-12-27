/*
 * ServerMCP, a Vencord userplugin
 * Copyright (c) 2026 Kaenzy
 * SPDX-License-Identifier: MIT-0
 */

import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { Alerts, ChannelStore, GuildRoleStore, GuildStore, RestAPI, UserStore } from "@webpack/common";

import { checkBody, matchRule, type Method } from "./guard";

const Native = VencordNative.pluginHelpers.ServerMCP as PluginNative<typeof import("./native")>;
const logger = new Logger("ServerMCP");

const settings = definePluginSettings({
    confirmConnect: {
        type: OptionType.BOOLEAN,
        displayName: "Ask before an app connects",
        description: "Keep this on. It stops other programs on your PC from changing your servers.",
        default: true
    },
    confirmDeletes: {
        type: OptionType.BOOLEAN,
        displayName: "Ask before deleting",
        description: "Shows you a list of what will be deleted.",
        default: true
    },
    speed: {
        type: OptionType.SELECT,
        displayName: "Speed",
        description: "Slower is safer for your account.",
        options: [
            { label: "Fast (0.5 seconds per change)", value: 500 },
            { label: "Normal (1 second per change)", value: 1000, default: true },
            { label: "Careful (2 seconds per change)", value: 2000 }
        ]
    }
});

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// Things made in this session, in case Discord's own stores have not caught up yet
const createdGuilds = new Set<string>();
const channelGuilds = new Map<string, string>();
const webhookGuilds = new Map<string, string>();

let session = 0;
let writeQueue: Promise<unknown> = Promise.resolve();

class Refused extends Error { }

function assertOwned(guildId: string | undefined | null): string {
    const me = UserStore.getCurrentUser()?.id;
    if (guildId && (createdGuilds.has(guildId) || (me && GuildStore.getGuild(guildId)?.ownerId === me))) return guildId;
    throw new Refused("Only servers that the user owns can be used.");
}

async function send(method: Method, url: string, body?: any, query?: any) {
    const fn = { GET: "get", POST: "post", PATCH: "patch", PUT: "put", DELETE: "del" }[method] as "get";
    for (let attempt = 0; ; attempt++) {
        try {
            const res = url.startsWith("/webhooks/")
                ? await Native.sendWebhook(method, url, body)
                : await RestAPI[fn]({ url, body, query, rejectWithError: false } as any);
            if (!res.ok) throw res;
            return { ok: true, status: res.status, body: res.body };
        } catch (e: any) {
            const retryAfter = Number(e?.body?.retry_after);
            if (e?.status === 429 && attempt < 4 && retryAfter <= 60) {
                await sleep(retryAfter * 1000 + 500);
                continue;
            }
            return { ok: false, status: e?.status ?? 0, body: e?.body ?? null, error: e?.body?.message ?? e?.message ?? "Request failed" };
        }
    }
}

/** Changes run one at a time with a pause after each. */
function sendWrite(method: Method, url: string, body?: any, query?: any) {
    const run = writeQueue.then(async () => {
        const res = await send(method, url, body, query);
        await sleep(settings.store.speed + Math.random() * 250);
        return res;
    });
    writeQueue = run.catch(() => { });
    return run;
}

async function guildOfChannel(id: string) {
    let guildId = channelGuilds.get(id) ?? ChannelStore.getChannel(id)?.guild_id;
    if (!guildId) {
        const res = await send("GET", `/channels/${id}`);
        guildId = res.ok ? res.body.guild_id : undefined;
    }
    return assertOwned(guildId);
}

async function authorize(method: Method, path: string) {
    const match = matchRule(method, path);
    if (!match) throw new Refused(`${method} ${path} is not something this plugin allows.`);
    if (match.scope === "guild") return assertOwned(match.id);
    if (match.scope === "channel") return guildOfChannel(match.id);
    return assertOwned(webhookGuilds.get(match.id));
}

async function rest({ method, path, body, query }: { method: Method; path: string; body?: any; query?: any; }) {
    if (method === "DELETE") throw new Refused("Use the delete operation.");

    if (method === "POST" && path === "/guilds") {
        const res = await sendWrite(method, path, body);
        if (res.ok) createdGuilds.add(res.body.id);
        return res;
    }

    const guildId = await authorize(method, path);
    const problem = checkBody(method, path, guildId, body);
    if (problem) throw new Refused(problem);

    const isMessage = /^\/channels\/\d+\/(messages(\/\d+)?|threads)$/.test(path) || /^\/webhooks\/\d+\/[\w-]+\/messages\//.test(path)
        || (method === "POST" && path.startsWith("/webhooks/"));
    if (isMessage && method !== "GET") {
        // Never ping anyone
        const quiet = { allowed_mentions: { parse: [] } };
        body = { ...body, ...quiet, ...(body?.message && { message: { ...body.message, ...quiet } }) };
    }

    const res = method === "GET" ? await send(method, path, undefined, query) : await sendWrite(method, path, body, query);
    if (!res.ok) return res;

    if (/^\/guilds\/\d+\/channels$/.test(path))
        for (const c of [res.body].flat()) if (c?.id) channelGuilds.set(c.id, guildId);

    if (path.endsWith("/webhooks")) {
        // Only the user's own webhooks, not those of bots or other people
        const me = UserStore.getCurrentUser().id;
        const mine = [res.body].flat().filter(w => w?.token && w.user?.id === me);
        for (const w of mine) webhookGuilds.set(w.id, guildId);
        if (method === "GET") res.body = mine;
    }

    // Other people's messages never reach the AI app
    if (method === "GET" && path.endsWith("/messages")) {
        const me = UserStore.getCurrentUser().id;
        res.body = res.body.filter((m: any) => m.author?.id === me || webhookGuilds.has(m.webhook_id));
    }
    return res;
}

async function describe(path: string, guildId: string) {
    const [, kind, parent, sub, id] = path.split("/");
    if (kind === "channels" && !sub) {
        const c = ChannelStore.getChannel(parent) ?? (await send("GET", path)).body;
        return c?.type === 4 ? `Category "${c.name}"` : `Channel #${c?.name ?? parent} with all its messages`;
    }
    if (sub === "roles") {
        const name = GuildRoleStore.getRole(guildId, id)?.name
            ?? (await send("GET", `/guilds/${guildId}/roles`)).body?.find?.((r: any) => r.id === id)?.name;
        return `Role "${name ?? id}"`;
    }
    if (sub === "emojis") {
        const list = (await send("GET", `/guilds/${guildId}/emojis`)).body;
        return `Emoji :${list?.find?.((e: any) => e.id === id)?.name ?? id}:`;
    }
    if (sub === "messages") return `A message in #${ChannelStore.getChannel(parent)?.name ?? parent} (ID ${id})`;
    return `AutoMod rule (ID ${path.split("/").pop()})`;
}

function confirm(serverName: string, lines: string[]) {
    return new Promise<boolean>(resolve => {
        const timer = setTimeout(() => resolve(false), 4 * 60_000);
        const done = (ok: boolean) => {
            clearTimeout(timer);
            resolve(ok);
        };
        Alerts.show({
            title: `Your AI app wants to delete ${lines.length} item${lines.length === 1 ? "" : "s"}`,
            body: (
                <div>
                    <p>In your server <b>{serverName}</b>. This cannot be undone.</p>
                    <ul style={{ maxHeight: 300, overflow: "auto", listStyle: "disc", paddingLeft: 20, marginTop: 8 }}>
                        {lines.map((l, i) => <li key={i}>{l}</li>)}
                    </ul>
                </div>
            ),
            confirmText: "Delete",
            cancelText: "Keep",
            onConfirm: () => done(true),
            onCancel: () => done(false),
            onCloseCallback: () => setTimeout(() => done(false), 200)
        });
    });
}

async function deleteMany({ paths }: { paths: string[]; }) {
    if (!Array.isArray(paths) || !paths.length || paths.length > 200) throw new Refused("Give 1 to 200 items.");

    const guilds = new Set<string>();
    const lines: string[] = [];
    for (const path of paths) {
        const guildId = await authorize("DELETE", path);
        guilds.add(guildId);
        lines.push(await describe(path, guildId));
    }
    if (guilds.size !== 1) throw new Refused("Delete from one server at a time.");

    if (settings.store.confirmDeletes) {
        const [guildId] = guilds;
        if (!await confirm(GuildStore.getGuild(guildId)?.name ?? guildId, lines))
            throw new Refused("The user did not confirm the deletion in Discord. Nothing was deleted.");
    }

    const results: any[] = [];
    for (let i = 0; i < paths.length; i++) {
        const res = await sendWrite("DELETE", paths[i]);
        results.push({ item: lines[i], ok: res.ok, error: (res as any).error });
    }
    return { ok: true, status: 200, body: results };
}

// Each running MCP server has its own random key that is never written to disk. Another program on this
// PC can read the pipe's token file, but not this key, so it always causes a popup of its own.
const approved = new Set<string>();
const denied = new Set<string>();
let asking: { key: string; answer: Promise<boolean | null>; } | undefined;
let quietUntil = 0;

function askConnect(key: string, name: string) {
    return new Promise<boolean | null>(resolve => {
        const timer = setTimeout(() => resolve(null), 2 * 60_000);
        let answered = false;
        const done = (ok: boolean) => {
            if (answered) return;
            answered = true;
            clearTimeout(timer);
            if (ok) approved.add(key);
            else {
                denied.add(key);
                quietUntil = Date.now() + 30_000;
            }
            resolve(ok);
        };
        Alerts.show({
            title: "Allow an app to manage your servers?",
            body: (
                <div>
                    <p>An app that calls itself <b>{name}</b> wants to read and change the servers you own.</p>
                    <p style={{ marginTop: 8 }}>Only allow this if you just asked your AI app to do something in Discord. If you did not, press Deny.</p>
                </div>
            ),
            confirmText: "Allow",
            cancelText: "Deny",
            onConfirm: () => done(true),
            onCancel: () => done(false),
            onCloseCallback: () => setTimeout(() => done(false), 200)
        });
    });
}

async function assertApproved(client: any) {
    const key = client?.key;
    if (typeof key !== "string" || key.length < 32) throw new Refused("This MCP server is outdated. Start a new session in the AI app.");
    if (!settings.store.confirmConnect || approved.has(key)) return;
    if (denied.has(key)) throw new Refused("The user denied this app in Discord. Do not retry. The user can start a new session to be asked again.");
    if (asking && asking.key !== key) throw new Refused("Another app is waiting for the user's answer in Discord. Try again later.");
    if (!asking) {
        if (Date.now() < quietUntil) throw new Refused("The user just denied an app. Try again in 30 seconds.");
        const name = String(client.name ?? "").replace(/[^\w .()-]/g, "").trim().slice(0, 40) || "Unknown app";
        asking = { key, answer: askConnect(key, name).finally(() => asking = undefined) };
    }
    const ok = await asking.answer;
    if (ok === null) throw new Refused("The user has not answered the popup in Discord yet. Tell them to press Allow there, then try again.");
    if (!ok) throw new Refused("The user denied this app in Discord. Do not retry.");
}

async function handle(payload: any) {
    if (!UserStore.getCurrentUser()) throw new Refused("Discord is still loading or nobody is logged in.");
    await assertApproved(payload?.client);
    switch (payload?.op) {
        case "status": {
            const me = UserStore.getCurrentUser();
            return {
                ok: true, status: 200, body: {
                    user: me.username,
                    owned_servers: Object.values(GuildStore.getGuilds())
                        .filter(g => g.ownerId === me.id)
                        .map(g => ({ id: g.id, name: g.name }))
                }
            };
        }
        case "rest": return rest(payload);
        case "delete": return deleteMany(payload);
        default: throw new Refused("Unknown operation");
    }
}

async function loop(mySession: number) {
    try {
        await Native.start();
    } catch (e) {
        logger.error("Could not start the bridge", e);
        return;
    }
    while (mySession === session) {
        const req = await Native.next();
        if (!req) continue;
        handle(req.payload)
            .catch(e => {
                if (!(e instanceof Refused)) logger.error(e);
                return { ok: false, status: 0, error: String(e?.message ?? e) };
            })
            .then(res => Native.respond(req.id, res));
    }
}

export default definePlugin({
    name: "ServerMCP",
    description: "Let your AI app design the Discord servers you own. Works with any MCP app.",
    authors: [{ name: "Kaenzy", id: 504354731741806592n }],
    settings,
    enabledByDefault: true,

    start() {
        loop(++session);
    },

    stop() {
        session++;
        Native.stop();
    }
});
