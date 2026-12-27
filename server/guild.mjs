import { rest } from "./bridge.mjs";
import { buildOverwrites, mergeOverwrites, sameOverwrites, toBits, toNames } from "./permissions.mjs";

export const TYPES = { text: 0, voice: 2, category: 4, announcement: 5, stage: 13, forum: 15, media: 16 };
const typeName = t => Object.keys(TYPES).find(k => TYPES[k] === t) ?? `type ${t}`;
const isVoice = t => t === 2 || t === 13;
const norm = s => s.normalize("NFC").trim().toLowerCase().replace(/\s+/g, "-");
const byPosition = (a, b) => a.position - b.position;

export class Guild {
    constructor(id) { this.id = id; }

    static async load(id) {
        const g = new Guild(id);
        [g.info, g.roles, g.channels] = await Promise.all([
            rest("GET", `/guilds/${id}`), rest("GET", `/guilds/${id}/roles`), rest("GET", `/guilds/${id}/channels`)
        ]);
        return g;
    }

    role(ref) {
        if (ref === "@everyone" || ref === "everyone" || ref === this.id) return this.roles.find(r => r.id === this.id);
        return pick(this.roles, ref, "role", r => r.id !== this.id);
    }

    /** Accepts an ID, "name" or "Category/name". */
    channel(ref) {
        const direct = this.channels.find(c => c.id === ref);
        if (direct) return direct;
        const name = String(ref).replace(/^#/, "");
        const exact = this.channels.filter(c => norm(c.name) === norm(name));
        if (exact.length) return pick(this.channels, name, "channel");
        const slash = name.indexOf("/");
        if (slash > 0) {
            const parent = pick(this.channels, name.slice(0, slash), "category", c => c.type === 4);
            return pick(this.channels, name.slice(slash + 1), "channel", c => c.parent_id === parent.id);
        }
        return pick(this.channels, name, "channel");
    }

    overwrites(spec) { return buildOverwrites(spec, this.id, r => this.role(r).id); }
}

function pick(list, ref, what, filter = () => true) {
    const byId = list.find(x => x.id === ref && filter(x));
    if (byId) return byId;
    const found = list.filter(x => filter(x) && norm(x.name) === norm(String(ref)));
    if (found.length === 1) return found[0];
    if (!found.length) throw new Error(`There is no ${what} "${ref}".`);
    throw new Error(`"${ref}" matches several: ${found.map(f => f.id).join(", ")}. Use the ID${what === "channel" ? ' or "Category/name"' : ""}.`);
}

export const color = c => {
    if (!/^#?[0-9a-f]{6}$/i.test(c)) throw new Error(`"${c}" is not a colour like #5865F2.`);
    return parseInt(c.replace("#", ""), 16);
};

export function summary(g) {
    const roleName = id => g.roles.find(r => r.id === id)?.name ?? `member ${id}`;
    const channelName = id => id && (g.channels.find(c => c.id === id)?.name ?? id);
    const show = c => ({
        id: c.id, name: c.name, type: typeName(c.type),
        ...(c.topic && { topic: c.topic }),
        ...(c.nsfw && { nsfw: true }),
        ...(c.rate_limit_per_user && { slowmode: c.rate_limit_per_user }),
        ...(c.user_limit && { user_limit: c.user_limit }),
        ...(c.available_tags?.length && { tags: c.available_tags.map(t => t.name) }),
        ...(c.permission_overwrites?.length && {
            permissions: c.permission_overwrites.map(o => ({ role: roleName(o.id), allow: toNames(o.allow), deny: toNames(o.deny) }))
        })
    });
    const children = id => g.channels.filter(c => c.type !== 4 && (c.parent_id ?? null) === id)
        .sort((a, b) => isVoice(a.type) - isVoice(b.type) || byPosition(a, b)).map(show);
    const i = g.info;
    return {
        id: g.id, name: i.name, description: i.description,
        has_icon: !!i.icon, boost_level: i.premium_tier, community: i.features.includes("COMMUNITY"),
        verification_level: i.verification_level, explicit_content_filter: i.explicit_content_filter,
        default_notifications: i.default_message_notifications ? "mentions" : "all",
        system_channel: channelName(i.system_channel_id), rules_channel: channelName(i.rules_channel_id),
        updates_channel: channelName(i.public_updates_channel_id), afk_channel: channelName(i.afk_channel_id),
        roles_top_to_bottom: [...g.roles].sort((a, b) => -byPosition(a, b)).map(r => ({
            id: r.id, name: r.name, color: `#${r.color.toString(16).padStart(6, "0")}`, hoist: r.hoist,
            mentionable: r.mentionable, ...(r.managed && { managed_by_bot: true }), permissions: toNames(r.permissions)
        })),
        channels_without_category: children(null),
        categories: g.channels.filter(c => c.type === 4).sort(byPosition).map(c => ({ ...show(c), channels: children(c.id) }))
    };
}

export function roleBody(spec) {
    return {
        ...(spec.name !== undefined && { name: spec.name }),
        ...(spec.color !== undefined && { color: color(spec.color) }),
        ...(spec.hoist !== undefined && { hoist: spec.hoist }),
        ...(spec.mentionable !== undefined && { mentionable: spec.mentionable }),
        ...(spec.permissions !== undefined && { permissions: String(toBits(spec.permissions)) })
    };
}

export function channelBody(spec, type, current) {
    const body = {
        ...(spec.topic !== undefined && { topic: spec.topic }),
        ...(spec.nsfw !== undefined && { nsfw: spec.nsfw }),
        ...(spec.slowmode !== undefined && { rate_limit_per_user: spec.slowmode })
    };
    if (isVoice(type)) {
        if (spec.user_limit !== undefined) body.user_limit = spec.user_limit;
        if (spec.bitrate_kbps !== undefined) body.bitrate = spec.bitrate_kbps * 1000;
    }
    if (type === 15 || type === 16) {
        if (spec.tags) body.available_tags = spec.tags.map(t => {
            const tag = typeof t === "string" ? { name: t } : t;
            const old = current?.available_tags?.find(o => o.name === tag.name);
            return { ...(old && { id: old.id }), name: tag.name, moderated: !!tag.moderated, emoji_id: null, emoji_name: tag.emoji ?? old?.emoji_name ?? null };
        });
        if (spec.default_reaction) body.default_reaction_emoji = { emoji_id: null, emoji_name: spec.default_reaction };
    }
    return body;
}

/** Many AI apps cut a tool off after 60 seconds, so long plans are done in several calls. */
export class Paused extends Error {
    constructor(log) {
        super("Not finished yet");
        this.log = log;
    }
}

const differs = (current, body) => Object.keys(body).some(k => k === "permission_overwrites"
    ? !sameOverwrites(current[k] ?? [], body[k])
    : k === "available_tags"
        ? JSON.stringify(body[k].map(t => [t.name, t.emoji_name, t.moderated])) !== JSON.stringify((current[k] ?? []).map(t => [t.name, t.emoji_name, t.moderated]))
        : k === "default_reaction_emoji" ? current[k]?.emoji_name !== body[k].emoji_name
            : (current[k] ?? null) !== (body[k] === "" ? null : body[k] ?? null));

/** Puts the listed IDs into the slots they already occupy, in the wanted order; everything else stays put. */
export function reorder(current, wanted) {
    const set = new Set(wanted);
    const next = [...wanted];
    return current.map(id => set.has(id) ? next.shift() : id);
}

/**
 * Creates or updates roles, categories and channels so the server matches the plan.
 * Matches by name, never deletes. Safe to run again after an error.
 */
export async function applyLayout(g, plan, dryRun = false, maxMs = Number(process.env.SERVER_MCP_MAX_MS ?? 40_000)) {
    const log = [];
    const started = Date.now();
    const community = g.info.features.includes("COMMUNITY");
    let fake = 0;
    const act = async (text, fn, stub) => {
        if (!dryRun && Date.now() - started >= maxMs) throw new Paused(log);
        log.push(text);
        if (dryRun) return stub && { id: `new-${++fake}`, position: 0, ...stub };
        try {
            return await fn();
        } catch (e) {
            e.message += `\n\nStopped here. Done before the error:\n${log.slice(0, -1).join("\n") || "nothing"}\nFix the plan and apply it again: finished parts are skipped.`;
            throw e;
        }
    };

    // Check the whole plan before anything is changed
    const seenRoles = new Set();
    for (const r of plan.roles ?? []) {
        roleBody(r);
        if (seenRoles.has(norm(r.name))) throw new Error(`Role "${r.name}" is listed twice.`);
        seenRoles.add(norm(r.name));
    }
    const known = r => {
        if (!seenRoles.has(norm(r))) g.role(r);
        return "0";
    };
    const groups = [...(plan.channels?.length ? [{ name: null, channels: plan.channels }] : []), ...(plan.categories ?? [])];
    for (const cat of groups) {
        buildOverwrites(cat, g.id, known);
        for (const c of cat.channels ?? []) {
            const type = TYPES[c.type ?? "text"];
            if (type === undefined || type === 4) throw new Error(`Channel "${c.name}" has the unknown type "${c.type}".`);
            if ([5, 13].includes(type) && !community)
                throw new Error(`"${c.name}": ${c.type} channels need Community. Turn it on first with edit_server.`);
            buildOverwrites(c, g.id, known);
            channelBody(c, type);
        }
    }

    // Roles
    const roleIds = [];
    for (const spec of plan.roles ?? []) {
        const body = roleBody(spec);
        const everyone = /^@?everyone$/.test(spec.name);
        if (everyone) delete body.name;
        const old = everyone ? g.role("@everyone") : g.roles.find(r => !r.managed && r.id !== g.id && norm(r.name) === norm(spec.name));
        let role = old;
        if (!old) {
            role = await act(`+ role ${spec.name}`, () => rest("POST", `/guilds/${g.id}/roles`, { permissions: "0", ...body }), { name: spec.name, permissions: "0" });
            g.roles.push(role);
        } else if (differs(old, body)) {
            const res = await act(`~ role ${spec.name}`, () => rest("PATCH", `/guilds/${g.id}/roles/${old.id}`, body));
            Object.assign(old, res);
        }
        if (!everyone) roleIds.push(role.id);
    }
    if (roleIds.length > 1) {
        if (!dryRun) g.roles = await rest("GET", `/guilds/${g.id}/roles`);
        const current = g.roles.filter(r => r.id !== g.id)
            .sort((a, b) => b.position - a.position || (BigInt(a.id.replace(/\D/g, "")) < BigInt(b.id.replace(/\D/g, "")) ? -1 : 1)).map(r => r.id);
        const next = reorder(current, roleIds);
        if (next.join() !== current.join())
            await act("~ role order", () => rest("PATCH", `/guilds/${g.id}/roles`, next.map((id, i) => ({ id, position: next.length - i }))));
    }

    // Categories and channels
    const used = new Set();
    const catIds = [], channelOrder = [];
    const claim = (name, test) => {
        const found = g.channels.find(c => !used.has(c.id) && norm(c.name) === norm(name) && test(c));
        if (found) used.add(found.id);
        return found;
    };
    const reserved = new Map();
    // Channels that already sit in the right category get first pick, so same-named ones are not mixed up
    for (const cat of groups) {
        const parent = cat.name === null ? null : claim(cat.name, c => c.type === 4);
        reserved.set(cat, parent);
        for (const c of cat.channels ?? []) {
            if (cat.name !== null && !parent) continue;
            const hit = claim(c.name, x => x.type === TYPES[c.type ?? "text"] && (x.parent_id ?? null) === (parent?.id ?? null));
            if (hit) reserved.set(c, hit);
        }
    }

    for (const cat of groups) {
        let parent = null, before = [], catPerms = [];
        if (cat.name !== null) {
            const wanted = g.overwrites(cat);
            parent = reserved.get(cat);
            if (!parent) {
                parent = await act(`+ category ${cat.name}`, () => rest("POST", `/guilds/${g.id}/channels`,
                    { name: cat.name, type: 4, permission_overwrites: wanted ?? [] }), { name: cat.name, type: 4, permission_overwrites: wanted ?? [] });
                g.channels.push(parent);
                used.add(parent.id);
                before = catPerms = wanted ?? [];
            } else {
                before = parent.permission_overwrites ?? [];
                catPerms = wanted ?? before;
                if (!sameOverwrites(before, catPerms)) {
                    await act(`~ category ${cat.name} (permissions)`, () => rest("PATCH", `/channels/${parent.id}`, { permission_overwrites: catPerms }));
                    parent.permission_overwrites = catPerms;
                }
            }
            catIds.push(parent.id);
        }

        const listed = new Set();
        for (const spec of cat.channels ?? []) {
            const type = TYPES[spec.type ?? "text"];
            const own = g.overwrites(spec);
            const full = mergeOverwrites(catPerms, own ?? []);
            const where = `${typeName(type)} ${cat.name ? `${cat.name}/` : ""}${spec.name}`;
            const old = reserved.get(spec) ?? claim(spec.name, c => c.type === type);
            const body = channelBody(spec, type, old);
            if (!old) {
                const create = { name: spec.name, type, parent_id: parent?.id ?? null, permission_overwrites: full, ...body };
                const made = await act(`+ ${where}`, () => rest("POST", `/guilds/${g.id}/channels`, create), create);
                g.channels.push(made);
                used.add(made.id);
                listed.add(made.id);
                channelOrder.push(made.id);
                continue;
            }
            const moved = (old.parent_id ?? null) !== (parent?.id ?? null);
            if (moved) body.parent_id = parent?.id ?? null;
            // Follow the category if the plan sets permissions, the channel moves, or it was in sync until now
            if (own || moved || (parent && sameOverwrites(old.permission_overwrites ?? [], before))) body.permission_overwrites = full;
            if (differs(old, body)) {
                await act(`~ ${where}`, () => rest("PATCH", `/channels/${old.id}`, body));
                Object.assign(old, body);
            }
            listed.add(old.id);
            channelOrder.push(old.id);
        }

        // Channels the plan does not mention still have to follow a category that changed, e.g. became private
        if (parent && !sameOverwrites(before, catPerms)) for (const c of g.channels) {
            if (c.parent_id !== parent.id || listed.has(c.id) || !sameOverwrites(c.permission_overwrites ?? [], before)) continue;
            await act(`~ ${typeName(c.type)} ${cat.name}/${c.name} (permissions follow category)`,
                () => rest("PATCH", `/channels/${c.id}`, { permission_overwrites: catPerms }));
            c.permission_overwrites = catPerms;
        }
    }

    // Order: categories and channels are separate lists for Discord
    if (!dryRun && (catIds.length || channelOrder.length)) g.channels = await rest("GET", `/guilds/${g.id}/channels`);
    const moves = [];
    for (const [ids, test] of [[catIds, c => c.type === 4], [channelOrder, c => c.type !== 4]]) {
        if (ids.length < 2) continue;
        const current = g.channels.filter(test).sort(byPosition).map(c => c.id);
        const next = reorder(current, ids);
        if (next.join() !== current.join()) moves.push(...next.map((id, position) => ({ id, position })));
    }
    if (moves.length) await act("~ channel order", () => rest("PATCH", `/guilds/${g.id}/channels`, moves));
    return log;
}
