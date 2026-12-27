const NAMES = {
    CREATE_INSTANT_INVITE: 0, KICK_MEMBERS: 1, BAN_MEMBERS: 2, ADMINISTRATOR: 3, MANAGE_CHANNELS: 4, MANAGE_GUILD: 5,
    ADD_REACTIONS: 6, VIEW_AUDIT_LOG: 7, PRIORITY_SPEAKER: 8, STREAM: 9, VIEW_CHANNEL: 10, SEND_MESSAGES: 11,
    SEND_TTS_MESSAGES: 12, MANAGE_MESSAGES: 13, EMBED_LINKS: 14, ATTACH_FILES: 15, READ_MESSAGE_HISTORY: 16,
    MENTION_EVERYONE: 17, USE_EXTERNAL_EMOJIS: 18, VIEW_GUILD_INSIGHTS: 19, CONNECT: 20, SPEAK: 21, MUTE_MEMBERS: 22,
    DEAFEN_MEMBERS: 23, MOVE_MEMBERS: 24, USE_VAD: 25, CHANGE_NICKNAME: 26, MANAGE_NICKNAMES: 27, MANAGE_ROLES: 28,
    MANAGE_WEBHOOKS: 29, MANAGE_GUILD_EXPRESSIONS: 30, USE_APPLICATION_COMMANDS: 31, REQUEST_TO_SPEAK: 32,
    MANAGE_EVENTS: 33, MANAGE_THREADS: 34, CREATE_PUBLIC_THREADS: 35, CREATE_PRIVATE_THREADS: 36,
    USE_EXTERNAL_STICKERS: 37, SEND_MESSAGES_IN_THREADS: 38, USE_EMBEDDED_ACTIVITIES: 39, MODERATE_MEMBERS: 40,
    USE_SOUNDBOARD: 42, CREATE_GUILD_EXPRESSIONS: 43, CREATE_EVENTS: 44, USE_EXTERNAL_SOUNDS: 45,
    SEND_VOICE_MESSAGES: 46, SEND_POLLS: 49, USE_EXTERNAL_APPS: 50, PIN_MESSAGES: 51, BYPASS_SLOWMODE: 52
};
export const PERMISSION_NAMES = Object.keys(NAMES);

export function toBits(names = []) {
    return names.reduce((all, n) => {
        if (!(n in NAMES)) throw new Error(`Unknown permission "${n}". Known: ${PERMISSION_NAMES.join(", ")}`);
        return all | (1n << BigInt(NAMES[n]));
    }, 0n);
}

export const toNames = bits => PERMISSION_NAMES.filter(n => BigInt(bits) & (1n << BigInt(NAMES[n])));

/** Later lists win over earlier ones, permission by permission. */
export function mergeOverwrites(...lists) {
    const all = new Map();
    for (const o of lists.flat()) {
        const old = all.get(o.id) ?? { id: o.id, type: o.type, allow: "0", deny: "0" };
        const allow = BigInt(o.allow), deny = BigInt(o.deny);
        all.set(o.id, {
            id: o.id, type: o.type,
            allow: String((BigInt(old.allow) & ~deny) | allow),
            deny: String((BigInt(old.deny) & ~allow) | deny)
        });
    }
    return [...all.values()];
}

const key = list => list.map(o => `${o.id}:${o.allow}:${o.deny}`).sort().join();
export const sameOverwrites = (a, b) => key(a) === key(b);

/** Turns private_to / read_only / permissions into Discord overwrites, or undefined when none is given. */
export function buildOverwrites(spec, guildId, roleId) {
    if (!spec.private_to && !spec.read_only && !spec.permissions) return undefined;
    const make = (id, allow, deny) => ({ id, type: 0, allow: String(toBits(allow)), deny: String(toBits(deny)) });
    const list = [];
    if (spec.private_to) {
        list.push(make(guildId, [], ["VIEW_CHANNEL"]));
        for (const r of spec.private_to) list.push(make(roleId(r), ["VIEW_CHANNEL"], []));
    }
    if (spec.read_only) {
        const talk = ["SEND_MESSAGES", "SEND_MESSAGES_IN_THREADS", "CREATE_PUBLIC_THREADS", "CREATE_PRIVATE_THREADS"];
        list.push(make(guildId, [], talk));
        for (const r of spec.writable_by ?? []) list.push(make(roleId(r), talk, []));
    }
    for (const p of spec.permissions ?? []) list.push(make(roleId(p.role), p.allow, p.deny));
    return mergeOverwrites(list);
}
