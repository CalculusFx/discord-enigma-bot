import { DATA_DIR } from './database.js';
import { writeFileSync, readFileSync, existsSync, renameSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FILE = join(DATA_DIR, 'role-approvals.json');

function load() {
    try {
        if (existsSync(FILE)) return JSON.parse(readFileSync(FILE, 'utf8'));
    } catch {}
    return {};
}

function save(data) {
    try {
        writeFileSync(`${FILE}.tmp`, JSON.stringify(data, null, 2));
        renameSync(`${FILE}.tmp`, FILE);
    } catch (err) {
        console.error('[RoleApproval] Failed to save pending requests:', err?.message || err);
    }
}

// requestId -> { roleName, roleColor, roleHoist, roleMentionable, rolePermissions, requesterId, requesterTag, guildId }
export const pending = new Map(Object.entries(load()));

export function addRequest(requestId, data) {
    pending.set(requestId, data);
    save(Object.fromEntries(pending));
}

export function removeRequest(requestId) {
    pending.delete(requestId);
    save(Object.fromEntries(pending));
}
