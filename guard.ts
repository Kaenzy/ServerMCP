/*
 * ServerMCP, a Vencord userplugin
 * Copyright (c) 2026 Kaenzy
 * SPDX-License-Identifier: MIT-0
 */

// Everything an AI app may do. A request that matches no rule here is refused.
// Not here on purpose: DMs, friends, account settings, members, bans, deleting a server, transferring it.

export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
type Scope = "guild" | "channel" | "webhook";

const ID = "(\\d{15,21})";
const rule = (scope: Scope, methods: string, path: string) => ({
    scope,
    methods: methods.split(" "),
    path: new RegExp(`^${path.replaceAll(":id", ID)}$`)
});

const RULES = [
    rule("guild", "GET PATCH", "/guilds/:id"),
    rule("guild", "GET POST PATCH", "/guilds/:id/channels"),
    rule("guild", "GET POST PATCH", "/guilds/:id/roles"),
    rule("guild", "PATCH DELETE", "/guilds/:id/roles/:id"),
    rule("guild", "GET POST", "/guilds/:id/emojis"),
    rule("guild", "PATCH DELETE", "/guilds/:id/emojis/:id"),
    rule("guild", "GET POST", "/guilds/:id/auto-moderation/rules"),
    rule("guild", "PATCH DELETE", "/guilds/:id/auto-moderation/rules/:id"),
    rule("guild", "GET PUT", "/guilds/:id/onboarding"),
    rule("guild", "GET PATCH", "/guilds/:id/welcome-screen"),
    rule("guild", "GET PATCH", "/guilds/:id/member-verification"),
    rule("channel", "GET PATCH DELETE", "/channels/:id"),
    rule("channel", "PUT", "/channels/:id/permissions/:id"),
    rule("channel", "GET POST", "/channels/:id/messages"),
    rule("channel", "PATCH DELETE", "/channels/:id/messages/:id"),
    rule("channel", "PUT", "/channels/:id/messages/pins/:id"),
    rule("channel", "POST", "/channels/:id/threads"),
    rule("channel", "POST", "/channels/:id/invites"),
    rule("channel", "GET POST", "/channels/:id/webhooks"),
    rule("webhook", "POST PATCH", "/webhooks/:id/[\\w-]+"),
    rule("webhook", "PATCH", "/webhooks/:id/[\\w-]+/messages/:id"),
];

export function matchRule(method: string, path: string): { scope: Scope; id: string; } | null {
    for (const r of RULES) {
        const m = r.methods.includes(method) && r.path.exec(path);
        if (m) return { scope: r.scope, id: m[1] };
    }
    return null;
}

// Rights that would hand the server to every member if @everyone had them
const DANGEROUS = [1, 2, 3, 4, 5, 13, 17, 28, 29, 30, 34, 40].reduce((all, bit) => all | (1n << BigInt(bit)), 0n);

/** Returns a reason to refuse the body, or null. */
export function checkBody(method: string, path: string, guildId: string | undefined, body: any): string | null {
    if (body == null) return null;
    if (/^\/guilds\/\d+$/.test(path) && ("owner_id" in body || "mfa_level" in body))
        return "Changing the owner or the 2FA requirement is not allowed. The user has to do that in Discord.";

    const danger = (bits: unknown) => {
        try {
            return (BigInt(bits as string ?? 0) & DANGEROUS) !== 0n;
        } catch {
            return true;
        }
    };
    const refuse = "This would give @everyone moderator or admin rights.";
    if (guildId && path === `/guilds/${guildId}/roles/${guildId}` && danger(body.permissions)) return refuse;
    if (guildId && path.endsWith(`/permissions/${guildId}`) && danger(body.allow)) return refuse;
    if (Array.isArray(body.permission_overwrites)
        && body.permission_overwrites.some((o: any) => o?.id === guildId && danger(o.allow))) return refuse;
    return null;
}
