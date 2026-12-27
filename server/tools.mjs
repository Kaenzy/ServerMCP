import { call, remove, rest } from "./bridge.mjs";
import { applyLayout, Paused, channelBody, color, Guild, roleBody, summary } from "./guild.mjs";
import { image } from "./images.mjs";
import { mergeOverwrites, PERMISSION_NAMES } from "./permissions.mjs";

const str = description => ({ type: "string", description });
const bool = description => ({ type: "boolean", description });
const int = description => ({ type: "integer", description });
const arr = (items, description) => ({ type: "array", items, description });
const obj = (properties, required = [], description) => ({ type: "object", properties, required, additionalProperties: false, ...(description && { description }) });
const oneOf = (values, description) => ({ type: "string", enum: values, description });

const server = str("Server ID or exact name");
const permList = description => arr({ type: "string" }, description);
const access = {
    private_to: arr({ type: "string" }, "Only these roles can see it"),
    read_only: bool("Members can read but not write"),
    writable_by: arr({ type: "string" }, "With read_only: roles that may still write"),
    permissions: arr(obj({ role: str("Role name, or @everyone"), allow: permList("Permission names"), deny: permList("Permission names") }, ["role"]), "Exact rules, applied on top of the options above")
};
const channelProps = {
    topic: str("Description at the top of the channel; for forums the post guidelines"),
    slowmode: int("Seconds between messages"), nsfw: bool("Age restricted"),
    user_limit: int("Voice only"), bitrate_kbps: int("Voice only, 8 to 96 without boosts"),
    tags: arr(obj({ name: str("Up to 20 characters"), emoji: str("Unicode emoji"), moderated: bool("Only moderators can apply it") }, ["name"]), "Forum tags"),
    default_reaction: str("Forum: unicode emoji")
};
const channel = obj({ name: str("Channel name, emoji allowed"), type: oneOf(["text", "voice", "announcement", "stage", "forum", "media"], "Default text"), ...channelProps, ...access }, ["name"]);
const role = obj({
    name: str("Role name. Use @everyone to set the base permissions of all members"), color: str("Like #5865F2"),
    hoist: bool("Show members with this role separately"), mentionable: bool("Anyone can ping it"),
    permissions: permList(`Complete list for this role: ${PERMISSION_NAMES.join(", ")}`)
}, ["name"]);
const embed = obj({
    title: str(""), description: str("Markdown, up to 4096 characters"), url: str(""), color: str("Like #5865F2"),
    fields: arr(obj({ name: str(""), value: str(""), inline: bool("") }, ["name", "value"])),
    image_url: str("Large picture"), thumbnail_url: str("Small picture"), footer: str("")
});

async function guildId(ref) {
    if (/^\d{15,21}$/.test(ref)) return ref;
    const res = await call({ op: "status" });
    if (!res.ok) throw new Error(res.error);
    const hits = res.body.owned_servers.filter(s => s.name.toLowerCase() === ref.toLowerCase());
    if (hits.length === 1) return hits[0].id;
    throw new Error(hits.length ? `Several servers are called "${ref}". Use the ID.` : `The user owns no server called "${ref}".`);
}
const load = async ref => Guild.load(await guildId(ref));

const embedBody = e => ({
    title: e.title, description: e.description, url: e.url,
    ...(e.color && { color: color(e.color) }), fields: e.fields,
    ...(e.image_url && { image: { url: e.image_url } }),
    ...(e.thumbnail_url && { thumbnail: { url: e.thumbnail_url } }),
    ...(e.footer && { footer: { text: e.footer } })
});

const webhooks = channelId => rest("GET", `/channels/${channelId}/webhooks`);

const snowflake = (() => {
    let n = 0n;
    return () => String(((BigInt(Date.now()) - 1420070400000n) << 22n) + n++);
})();
const emojiFields = e => {
    const custom = /^<a?:(\w+):(\d+)>$/.exec(e ?? "");
    return custom ? { emoji_id: custom[2], emoji_name: custom[1] } : { emoji_id: null, emoji_name: e ?? null };
};

export const TOOLS = [
    {
        name: "status",
        description: "Check the connection to Discord and list the servers the user owns. Only those can be changed.",
        inputSchema: obj({}), readOnly: true,
        async run() {
            const res = await call({ op: "status" });
            if (!res.ok) throw new Error(res.error);
            return res.body;
        }
    },
    {
        name: "get_server",
        description: "Read a server's full setup: settings, roles with permissions, categories and channels. Do this before changing an existing server.",
        inputSchema: obj({ server }, ["server"]), readOnly: true,
        run: async a => summary(await load(a.server))
    },
    {
        name: "create_server",
        description: "Create a new server owned by the user. It starts empty apart from what Discord adds. Then use apply_layout. Discord may ask the user for a captcha.",
        inputSchema: obj({ name: str("2 to 100 characters"), icon_path: str("Local PNG, JPEG, GIF or WebP, ideally 512x512") }, ["name"]),
        async run(a) {
            const g = await rest("POST", "/guilds", { name: a.name, icon: a.icon_path ? await image(a.icon_path) : null, channels: [], system_channel_id: null });
            return summary(await Guild.load(g.id));
        }
    },
    {
        name: "edit_server",
        description: "Change server settings. Community (needed for announcement and stage channels, welcome screen, onboarding, rules screening) needs rules_channel and updates_channel to exist first; verification and content filter are raised to the required minimum.",
        inputSchema: obj({
            server, name: str("New name"), description: str("Needs Community"),
            icon_path: str("Local image"), banner_path: str("Local image, needs boost level 2"), splash_path: str("Local invite background, needs boost level 1"),
            verification_level: oneOf(["none", "low", "medium", "high", "highest"], "low: verified email, medium: 5 minutes on Discord, high: 10 minutes in the server, highest: phone"),
            content_filter: oneOf(["off", "members_without_roles", "everyone"], "Scan media"),
            default_notifications: oneOf(["all", "mentions"], "mentions is best for larger servers"),
            system_channel: str("Channel for join messages, or empty text for none"),
            afk_channel: str("Voice channel"), afk_minutes: int("1, 5, 15, 30 or 60"),
            community: bool("Turn Community on or off"), rules_channel: str("Channel"), updates_channel: str("Private staff channel for Discord notices"),
            preferred_locale: str("Like en-US, de, ru")
        }, ["server"]),
        async run(a) {
            const g = await load(a.server);
            const id = ref => ref === "" ? null : g.channel(ref).id;
            const b = {};
            if (a.name) b.name = a.name;
            if (a.description !== undefined) b.description = a.description;
            for (const k of ["icon", "banner", "splash"]) if (a[`${k}_path`]) b[k] = await image(a[`${k}_path`]);
            if (a.verification_level) b.verification_level = ["none", "low", "medium", "high", "highest"].indexOf(a.verification_level);
            if (a.content_filter) b.explicit_content_filter = ["off", "members_without_roles", "everyone"].indexOf(a.content_filter);
            if (a.default_notifications) b.default_message_notifications = a.default_notifications === "all" ? 0 : 1;
            if (a.system_channel !== undefined) b.system_channel_id = id(a.system_channel);
            if (a.afk_channel !== undefined) b.afk_channel_id = id(a.afk_channel);
            if (a.afk_minutes) b.afk_timeout = a.afk_minutes * 60;
            if (a.rules_channel !== undefined) b.rules_channel_id = id(a.rules_channel);
            if (a.updates_channel !== undefined) b.public_updates_channel_id = id(a.updates_channel);
            if (a.preferred_locale) b.preferred_locale = a.preferred_locale;
            if (a.community !== undefined) {
                const rest = g.info.features.filter(f => f !== "COMMUNITY");
                b.features = a.community ? [...rest, "COMMUNITY"] : rest;
                if (a.community) {
                    b.rules_channel_id ??= g.info.rules_channel_id;
                    b.public_updates_channel_id ??= g.info.public_updates_channel_id;
                    if (!b.rules_channel_id || !b.public_updates_channel_id) throw new Error("Community needs rules_channel and updates_channel.");
                    b.verification_level = Math.max(1, b.verification_level ?? g.info.verification_level);
                    b.explicit_content_filter = 2;
                }
            }
            if (!Object.keys(b).length) throw new Error("Nothing to change.");
            await rest("PATCH", `/guilds/${g.id}`, b);
            return `Changed: ${Object.keys(b).join(", ")}`;
        }
    },
    {
        name: "apply_layout",
        description: "Build or update roles, categories and channels in one go. Matches existing ones by name, only changes what differs, never deletes. List roles from highest to lowest and channels in display order. Channels inherit their category's permissions. Permission options you give replace that item's old ones. About 1 to 1.5 seconds per change; a big plan stops after 40 seconds and asks you to call again with the same plan. Use dry_run to preview changes to a server that is already in use.",
        inputSchema: obj({
            server, dry_run: bool("Only list what would change"), roles: arr(role), channels: arr(channel, "Channels above all categories"),
            categories: arr(obj({ name: str("Category name"), ...access, channels: arr(channel) }, ["name"]))
        }, ["server"]),
        async run(a) {
            let log;
            try {
                log = await applyLayout(await load(a.server), a, a.dry_run);
            } catch (e) {
                if (!(e instanceof Paused)) throw e;
                return `NOT FINISHED YET. Call apply_layout again now with exactly the same plan to continue.\nDone so far:\n${e.log.join("\n")}`;
            }
            return log.length ? `${a.dry_run ? "Would do" : "Done"}:\n${log.join("\n")}` : "Everything already matches the plan.";
        }
    },
    {
        name: "edit_channel",
        description: "Change, rename or move one channel or category. Permission options replace its old ones (merged over its category's).",
        inputSchema: obj({ server, channel: str('ID, name or "Category/name"'), new_name: str(""), category: str("Move here; empty text for no category"), sync_permissions: bool("Copy the category's permissions"), ...channelProps, ...access }, ["server", "channel"]),
        async run(a) {
            const g = await load(a.server);
            const c = g.channel(a.channel);
            const b = channelBody(a, c.type, c);
            if (a.new_name) b.name = a.new_name;
            if (a.category !== undefined) b.parent_id = a.category === "" ? null : g.channel(a.category).id;
            const parent = g.channels.find(x => x.id === (b.parent_id === undefined ? c.parent_id : b.parent_id));
            const own = g.overwrites(a);
            if (own || a.sync_permissions) b.permission_overwrites = mergeOverwrites(parent?.permission_overwrites ?? [], own ?? []);
            if (!Object.keys(b).length) throw new Error("Nothing to change.");
            await rest("PATCH", `/channels/${c.id}`, b);
            return `Changed ${c.name}: ${Object.keys(b).join(", ")}`;
        }
    },
    {
        name: "edit_role",
        description: "Change or rename one role. permissions replaces the complete list.",
        inputSchema: obj({ server, role: str("ID or name"), new_name: str(""), color: role.properties.color, hoist: role.properties.hoist, mentionable: role.properties.mentionable, permissions: role.properties.permissions }, ["server", "role"]),
        async run(a) {
            const g = await load(a.server);
            const r = g.role(a.role);
            await rest("PATCH", `/guilds/${g.id}/roles/${r.id}`, roleBody({ ...a, name: a.new_name }));
            return `Changed role ${r.name}`;
        }
    },
    {
        name: "delete_items",
        description: "Delete channels, categories, roles, emojis, AutoMod rules or messages. The user sees one list in Discord and has to confirm it there within 4 minutes, so tell them to look at Discord. Put everything in one call. Deleting a category keeps its channels.",
        inputSchema: obj({
            server, channels: arr({ type: "string" }, 'IDs, names or "Category/name", also for categories'), roles: arr({ type: "string" }), emojis: arr({ type: "string" }),
            automod_rules: arr({ type: "string" }, "Names or IDs"), messages: arr(obj({ channel: str(""), message_id: str("") }, ["channel", "message_id"]))
        }, ["server"]), destructive: true,
        async run(a) {
            const g = await load(a.server);
            const find = (list, ref, what) => {
                const hits = list.filter(x => x.id === ref || x.name === ref);
                if (hits.length !== 1) throw new Error(`${hits.length ? "Several" : "No"} ${what} "${ref}".`);
                return hits[0].id;
            };
            const paths = [
                ...(a.channels ?? []).map(c => `/channels/${g.channel(c).id}`),
                ...(a.roles ?? []).map(r => `/guilds/${g.id}/roles/${g.role(r).id}`),
                ...(a.messages ?? []).map(m => `/channels/${g.channel(m.channel).id}/messages/${m.message_id}`)
            ];
            if (a.emojis?.length) {
                const list = await rest("GET", `/guilds/${g.id}/emojis`);
                paths.push(...a.emojis.map(e => `/guilds/${g.id}/emojis/${find(list, e, "emoji")}`));
            }
            if (a.automod_rules?.length) {
                const list = await rest("GET", `/guilds/${g.id}/auto-moderation/rules`);
                paths.push(...a.automod_rules.map(r => `/guilds/${g.id}/auto-moderation/rules/${find(list, r, "AutoMod rule")}`));
            }
            return remove([...new Set(paths)]);
        }
    },
    {
        name: "send_message",
        description: "Post in a channel, such as rules or a welcome text. By default it is sent as the user (markdown, no embeds). With webhook_name it is posted through a channel webhook with its own name and picture and can have embeds, which looks best for rules and info. In a forum channel, thread_name is needed. Never pings anyone. Link channels as <#ID>.",
        inputSchema: obj({
            server, channel: str('ID, name or "Category/name"'), content: str("Up to 2000 characters"),
            webhook_name: str("Sender name. May not contain 'discord' or 'clyde'"), webhook_avatar_path: str("Local image, used when the webhook is first made"),
            embeds: arr(embed, "Up to 10, webhook only"), thread_name: str("Forum post title"), pin: bool("Pin it")
        }, ["server", "channel"]),
        async run(a) {
            const g = await load(a.server);
            const c = g.channel(a.channel);
            const forum = c.type === 15 || c.type === 16;
            if (forum && !a.thread_name) throw new Error("A forum post needs thread_name.");
            if (a.embeds?.length && !a.webhook_name) throw new Error("Embeds need webhook_name.");
            if (!a.content && !a.embeds?.length) throw new Error("The message is empty.");
            let m;
            if (a.webhook_name) {
                let w = (await webhooks(c.id)).find(x => x.name === a.webhook_name);
                w ??= await rest("POST", `/channels/${c.id}/webhooks`, { name: a.webhook_name, avatar: a.webhook_avatar_path ? await image(a.webhook_avatar_path) : null });
                m = await rest("POST", `/webhooks/${w.id}/${w.token}`,
                    { content: a.content, embeds: a.embeds?.map(embedBody), ...(forum && { thread_name: a.thread_name }) }, { wait: true });
            } else if (forum) {
                m = await rest("POST", `/channels/${c.id}/threads`, { name: a.thread_name, message: { content: a.content } });
            } else {
                m = await rest("POST", `/channels/${c.id}/messages`, { content: a.content });
            }
            if (a.pin && !forum) await rest("PUT", `/channels/${c.id}/messages/pins/${m.id}`);
            return `Posted in ${c.name}, message ID ${m.id}`;
        }
    },
    {
        name: "list_own_messages",
        description: "Find messages the user or their webhooks posted among the latest 100 in a channel, to edit or delete them. Other people's messages are not shown.",
        inputSchema: obj({ server, channel: str("") }, ["server", "channel"]), readOnly: true,
        async run(a) {
            const c = (await load(a.server)).channel(a.channel);
            await webhooks(c.id);
            const list = await rest("GET", `/channels/${c.id}/messages`, undefined, { limit: 100 });
            return list.map(m => ({ id: m.id, by: m.author.username, webhook: !!m.webhook_id, content: m.content, embeds: m.embeds.map(e => ({ title: e.title, description: e.description })) }));
        }
    },
    {
        name: "edit_message",
        description: "Replace the text or embeds of a message found with list_own_messages.",
        inputSchema: obj({ server, channel: str(""), message_id: str(""), content: str(""), embeds: arr(embed) }, ["server", "channel", "message_id"]),
        async run(a) {
            const c = (await load(a.server)).channel(a.channel);
            const hooks = await webhooks(c.id);
            const m = (await rest("GET", `/channels/${c.id}/messages`, undefined, { limit: 100 })).find(x => x.id === a.message_id);
            if (!m) throw new Error("That is not one of the user's own messages among the latest 100.");
            const w = hooks.find(x => x.id === m.webhook_id);
            if (a.embeds && !w) throw new Error("Only webhook messages can have embeds.");
            await rest("PATCH", w ? `/webhooks/${w.id}/${w.token}/messages/${m.id}` : `/channels/${c.id}/messages/${m.id}`,
                { ...(a.content !== undefined && { content: a.content }), ...(a.embeds && { embeds: a.embeds.map(embedBody) }) });
            return "Edited";
        }
    },
    {
        name: "edit_webhook",
        description: "Change the name or picture of a webhook the user made in a channel. Messages it already posted keep the old look.",
        inputSchema: obj({ server, channel: str('ID, name or "Category/name"'), webhook_name: str("Current name"), new_name: str("May not contain 'discord' or 'clyde'"), avatar_path: str("Local image") }, ["server", "channel", "webhook_name"]),
        async run(a) {
            const c = (await load(a.server)).channel(a.channel);
            const list = await webhooks(c.id);
            const w = list.find(x => x.name === a.webhook_name);
            if (!w) throw new Error(`The user has no webhook "${a.webhook_name}" in ${c.name}. ${list.length ? `There: ${list.map(x => x.name).join(", ")}` : "There are none."}`);
            if (!a.new_name && !a.avatar_path) throw new Error("Nothing to change.");
            await rest("PATCH", `/webhooks/${w.id}/${w.token}`, { ...(a.new_name && { name: a.new_name }), ...(a.avatar_path && { avatar: await image(a.avatar_path) }) });
            return `Changed webhook ${a.new_name ?? a.webhook_name}`;
        }
    },
    {
        name: "set_rules_screening",
        description: "Rules that new members must accept before they can talk. Needs Community.",
        inputSchema: obj({ server, enabled: bool("Default true"), description: str("Up to 300 characters"), rules: arr({ type: "string" }, "1 to 16 rules, up to 300 characters each") }, ["server", "rules"]),
        async run(a) {
            await rest("PATCH", `/guilds/${await guildId(a.server)}/member-verification`, {
                enabled: a.enabled ?? true, description: a.description ?? null,
                form_fields: [{ field_type: "TERMS", label: "Read and agree to the server rules", required: true, values: a.rules }]
            });
            return "Rules screening saved";
        }
    },
    {
        name: "set_welcome_screen",
        description: "Welcome screen with up to 5 suggested channels. Needs Community.",
        inputSchema: obj({
            server, enabled: bool("Default true"), description: str("Up to 140 characters"),
            channels: arr(obj({ channel: str(""), description: str("Up to 50 characters"), emoji: str("Unicode emoji or <:name:id>") }, ["channel", "description"]))
        }, ["server", "channels"]),
        async run(a) {
            const g = await load(a.server);
            await rest("PATCH", `/guilds/${g.id}/welcome-screen`, {
                enabled: a.enabled ?? true, description: a.description ?? null,
                welcome_channels: a.channels.map(c => ({ channel_id: g.channel(c.channel).id, description: c.description, ...emojiFields(c.emoji) }))
            });
            return "Welcome screen saved";
        }
    },
    {
        name: "set_onboarding",
        description: "Questions for new members that hand out roles and channels, so self-roles work without a bot. Replaces the current onboarding. Needs Community; Discord usually wants at least 7 default channels, 5 of them writable for @everyone.",
        inputSchema: obj({
            server, enabled: bool("Default true"), default_channels: arr({ type: "string" }, "Everyone gets these"),
            questions: arr(obj({
                title: str(""), single_select: bool("Only one answer"), required: bool("Must be answered"), before_joining: bool("Default true; false shows it only in Channels & Roles"),
                options: arr(obj({ title: str(""), description: str(""), emoji: str(""), roles: arr({ type: "string" }), channels: arr({ type: "string" }) }, ["title"]))
            }, ["title", "options"]))
        }, ["server", "default_channels", "questions"]),
        async run(a) {
            const g = await load(a.server);
            await rest("PUT", `/guilds/${g.id}/onboarding`, {
                enabled: a.enabled ?? true, mode: 0,
                default_channel_ids: a.default_channels.map(c => g.channel(c).id),
                prompts: a.questions.map(q => ({
                    id: snowflake(), type: 0, title: q.title, single_select: !!q.single_select, required: !!q.required, in_onboarding: q.before_joining ?? true,
                    options: q.options.map(o => ({
                        id: snowflake(), title: o.title, description: o.description ?? null, ...emojiFields(o.emoji), emoji_animated: false,
                        role_ids: (o.roles ?? []).map(r => g.role(r).id), channel_ids: (o.channels ?? []).map(c => g.channel(c).id)
                    }))
                }))
            });
            return "Onboarding saved";
        }
    },
    {
        name: "set_automod",
        description: "Create or update (by name) a built-in AutoMod rule that enforces the rules without a bot. Discord allows only one spam, one preset and one mention rule per server.",
        inputSchema: obj({
            server, name: str("Rule name"), enabled: bool("Default true"), trigger: oneOf(["keywords", "spam", "preset", "mention_spam"]),
            keywords: arr({ type: "string" }, "* at the ends is a wildcard, e.g. *discord.gg/*"), regex: arr({ type: "string" }, "Rust regex, up to 10"),
            allow_list: arr({ type: "string" }, "Exceptions"), presets: arr(oneOf(["profanity", "sexual_content", "slurs"])),
            mention_limit: int("1 to 50"), alert_channel: str("Send an alert here"), block_message: str("Shown to the sender, up to 150 characters"),
            timeout_seconds: int("Also time the member out (keywords and mention_spam only)"), exempt_roles: arr({ type: "string" }), exempt_channels: arr({ type: "string" })
        }, ["server", "name", "trigger"]),
        async run(a) {
            const g = await load(a.server);
            const trigger_type = { keywords: 1, spam: 3, preset: 4, mention_spam: 5 }[a.trigger];
            const trigger_metadata = {
                keywords: { keyword_filter: a.keywords ?? [], regex_patterns: a.regex ?? [], allow_list: a.allow_list ?? [] }, spam: {},
                preset: { presets: (a.presets ?? ["profanity", "sexual_content", "slurs"]).map(p => ["profanity", "sexual_content", "slurs"].indexOf(p) + 1), allow_list: a.allow_list ?? [] },
                mention_spam: { mention_total_limit: a.mention_limit ?? 8, mention_raid_protection_enabled: true }
            }[a.trigger];
            const body = {
                name: a.name, enabled: a.enabled ?? true, event_type: 1, trigger_metadata,
                actions: [
                    { type: 1, metadata: a.block_message ? { custom_message: a.block_message } : {} },
                    ...(a.alert_channel ? [{ type: 2, metadata: { channel_id: g.channel(a.alert_channel).id } }] : []),
                    ...(a.timeout_seconds ? [{ type: 3, metadata: { duration_seconds: a.timeout_seconds } }] : [])
                ],
                exempt_roles: (a.exempt_roles ?? []).map(r => g.role(r).id), exempt_channels: (a.exempt_channels ?? []).map(c => g.channel(c).id)
            };
            const base = `/guilds/${g.id}/auto-moderation/rules`;
            const old = (await rest("GET", base)).find(r => r.name === a.name);
            if (old && old.trigger_type !== trigger_type) throw new Error(`"${a.name}" already exists with another trigger. Use another name.`);
            await (old ? rest("PATCH", `${base}/${old.id}`, body) : rest("POST", base, { ...body, trigger_type }));
            return `AutoMod rule ${old ? "updated" : "created"}`;
        }
    },
    {
        name: "add_emoji",
        description: "Upload a custom emoji. Use it in texts as the returned code.",
        inputSchema: obj({ server, name: str("Letters, numbers and _"), image_path: str("Local image up to 256 KB, ideally 128x128") }, ["server", "name", "image_path"]),
        async run(a) {
            const e = await rest("POST", `/guilds/${await guildId(a.server)}/emojis`, { name: a.name, image: await image(a.image_path, 256 * 1024), roles: [] });
            return `<${e.animated ? "a" : ""}:${e.name}:${e.id}>`;
        }
    },
    {
        name: "create_invite",
        description: "Create an invite link. Only when the user asks for one.",
        inputSchema: obj({ server, channel: str(""), max_age_hours: int("0 never expires, default 168"), max_uses: int("0 is unlimited") }, ["server", "channel"]),
        async run(a) {
            const c = (await load(a.server)).channel(a.channel);
            const i = await rest("POST", `/channels/${c.id}/invites`, { max_age: (a.max_age_hours ?? 168) * 3600, max_uses: a.max_uses ?? 0, temporary: false });
            return `https://discord.gg/${i.code}`;
        }
    }
];
