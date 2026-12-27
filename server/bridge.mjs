// Talks to the ServerMCP plugin inside Discord over its local named pipe.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

const infoFile = () => process.env.CSD_INFO_FILE ?? join(
    process.env.APPDATA ?? join(homedir(), ".config"), "Vencord", "server-mcp.json");

const OFFLINE = "Discord is not reachable. Open Discord and check that the ServerMCP plugin is on (User Settings > Vencord > Plugins).";

// Proves to the plugin that this is still the process the user allowed. Only kept in memory.
export const client = { key: randomBytes(32).toString("hex"), name: "Unknown app" };

export function call(payload) {
    let info;
    try {
        info = JSON.parse(readFileSync(infoFile(), "utf8"));
    } catch {
        return Promise.reject(new Error(OFFLINE));
    }
    return new Promise((resolve, reject) => {
        const req = http.request({
            socketPath: info.pipe, method: "POST", path: "/", agent: false,
            headers: { Authorization: `Bearer ${info.token}`, "Content-Type": "application/json" }
        }, res => {
            const chunks = [];
            res.on("data", c => chunks.push(c));
            res.on("error", reject);
            res.on("end", () => {
                try {
                    resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
                } catch {
                    reject(new Error("Unreadable answer from Discord."));
                }
            });
        });
        req.on("error", e => reject(new Error(["ENOENT", "ECONNREFUSED"].includes(e.code)
            ? OFFLINE
            : `Connection to Discord was lost (${e.code ?? e.message}). Check the server before you retry.`)));
        req.end(JSON.stringify({ ...payload, client }));
    });
}

function flatten(errors, path = "") {
    if (!errors || typeof errors !== "object") return [];
    if (Array.isArray(errors._errors)) return errors._errors.map(e => `${path || "request"}: ${e.message}`);
    return Object.entries(errors).flatMap(([k, v]) => flatten(v, path ? `${path}.${k}` : k));
}

export async function rest(method, path, body, query) {
    const res = await call({ op: "rest", method, path, body, query });
    if (res.ok) return res.body;
    const details = flatten(res.body?.errors).join("; ");
    const captcha = res.body?.captcha_key ? " Discord wants a captcha: the user has to do this step in Discord." : "";
    const err = new Error(`${res.error}${details ? ` (${details})` : ""}${captcha} [${method} ${path.replace(/(\/webhooks\/\d+\/)[^/]+/, "$1...")}, ${res.status || "refused"}]`);
    err.status = res.status;
    throw err;
}

export async function remove(paths) {
    const res = await call({ op: "delete", paths });
    if (!res.ok) throw new Error(res.error);
    return res.body;
}
