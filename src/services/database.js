import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync, copyFileSync, unlinkSync } from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ที่เก็บข้อมูล: ตั้ง DATA_DIR ให้ชี้ไปที่ Railway Volume (เช่น /data) เพื่อให้ข้อมูลไม่หายตอนรีสตาร์ท/deploy
// (ถ้าไม่ตั้ง จะใช้โฟลเดอร์ data/ ในโปรเจกต์ ซึ่งบน Railway จะถูกรีเซ็ตทุกครั้งที่ container เริ่มใหม่ —
//  ทำให้ประวัติการละเมิดหาย และตัวนับ "ครั้งที่" กลับไปเป็น 1 เสมอ)
const bundledDataDir = join(__dirname, '../../data');
export const DATA_DIR = process.env.DATA_DIR || bundledDataDir;
export const IS_PERSISTENT_DATA_DIR = Boolean(process.env.DATA_DIR);
const dataDir = DATA_DIR;
if (!existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true });
}

// ครั้งแรกที่ใช้ volume ใหม่ (ยังว่าง) ให้คัดลอกข้อมูลเดิมจาก data/ ในโปรเจกต์ไปตั้งต้น
if (dataDir !== bundledDataDir) {
    for (const f of ['database.json', 'role-approvals.json', 'chat-state.json']) {
        const src = join(bundledDataDir, f);
        const dst = join(dataDir, f);
        if (!existsSync(dst) && existsSync(src)) {
            try { copyFileSync(src, dst); console.log(`[DB] Seeded ${f} into ${dataDir}`); } catch {}
        }
    }
}

const dbPath = join(dataDir, 'database.json');

function createDefaultDatabase() {
    return {
        learnedPatterns: [],
        moderationLogs: [],
        adminLogs: [],
        blockedDomains: [],
        globalSettings: {},
        guildSettings: {},
        moderationWhitelist: [],
        customBannedWords: []
    };
}

// เติม key ที่ขาดหายไป (เช่นไฟล์ database.json รุ่นเก่าที่ไม่มี adminLogs/globalSettings)
// ไม่งั้นฟังก์ชันอย่าง addAdminLog() จะ throw "Cannot read properties of undefined"
function withDefaults(data) {
    const defaults = createDefaultDatabase();
    const out = (data && typeof data === 'object' && !Array.isArray(data)) ? data : {};
    for (const [key, value] of Object.entries(defaults)) {
        const isArr = Array.isArray(value);
        if (isArr ? !Array.isArray(out[key]) : (typeof out[key] !== 'object' || out[key] === null || Array.isArray(out[key]))) {
            out[key] = value;
        }
    }
    return out;
}

function loadDatabase() {
    if (existsSync(dbPath)) {
        try {
            const data = JSON.parse(readFileSync(dbPath, 'utf8'));
            console.log('[DB] ✅ Loaded existing database from:', dbPath);
            return withDefaults(data);
        } catch (err) {
            // ห้ามเขียนทับไฟล์ที่เสียทันที — สำรองไว้ก่อน ไม่งั้นข้อมูลทั้งหมดจะหายถาวร
            const backup = `${dbPath}.corrupt-${Date.now()}`;
            try { copyFileSync(dbPath, backup); } catch {}
            console.error(`[DB] ⚠️ Failed to parse database (${err?.message || err}); backed up to ${backup} and starting fresh`);
            return createDefaultDatabase();
        }
    }
    console.log('[DB] 🆕 No database found, creating new at:', dbPath);
    return createDefaultDatabase();
}

// เขียนแบบ atomic (เขียนไฟล์ชั่วคราวแล้ว rename) เพื่อไม่ให้ไฟล์เสียถ้า process ถูก kill กลางคันระหว่างเขียน
function saveDatabase(db) {
    const tmp = `${dbPath}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(db, null, 2));
        renameSync(tmp, dbPath);
    } catch (err) {
        console.error('[DB] ❌ Failed to save database:', err?.message || err);
    }
}

// id ถัดไป = id สูงสุด + 1 (ใช้ length + 1 ไม่ได้ เพราะหลังลบ/ตัด log เก่าทิ้ง id จะซ้ำกัน)
function nextId(arr) {
    let max = 0;
    for (const item of arr) {
        const n = Number(item?.id);
        if (Number.isFinite(n) && n > max) max = n;
    }
    return max + 1;
}

let db = loadDatabase();

export function initDatabase() {
    db = loadDatabase();
    saveDatabase(db);
    console.log('✅ Database initialized');
}

export function getLearnedPatterns(type = null, minConfidence = 0.4) {
    // Return learned patterns filtered by a configurable confidence threshold.
    // Callers may pass minConfidence=0 to retrieve all stored patterns.
    const minConf = Number(minConfidence) || 0;
    if (type) {
        return db.learnedPatterns.filter(p => p.type === type && Number(p.confidence || 0) >= minConf);
    }
    return db.learnedPatterns.filter(p => Number(p.confidence || 0) >= minConf);
}

export function listLearnedPatterns(limit = 100) {
    return db.learnedPatterns.slice(-limit).reverse();
}

export function getLearnedPatternById(id) {
    return db.learnedPatterns.find(p => p.id === Number(id)) || null;
}

export function removeLearnedPattern(id) {
    const idx = db.learnedPatterns.findIndex(p => p.id === Number(id));
    if (idx === -1) return false;
    db.learnedPatterns.splice(idx, 1);
    saveDatabase(db);
    return true;
}

export function updateLearnedPatternConfidence(id, confidence) {
    const existing = db.learnedPatterns.find(p => p.id === Number(id));
    if (!existing) return null;
    existing.confidence = Math.max(0, Math.min(1, Number(confidence)));
    existing.updatedAt = new Date().toISOString();
    saveDatabase(db);
    return existing;
}

export function addLearnedPattern(pattern, type, confidence = 0.5) {
    const existing = db.learnedPatterns.find(p => p.pattern === pattern && p.type === type);
    
    if (existing) {
        existing.confidence = Math.min(existing.confidence + 0.1, 1.0);
        existing.updatedAt = new Date().toISOString();
    } else {
        db.learnedPatterns.push({
            id: nextId(db.learnedPatterns),
            pattern,
            type,
            confidence,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });
    }
    
    saveDatabase(db);
}

export function logModeration(data) {
    const now = new Date();
    db.moderationLogs.push({
        id: nextId(db.moderationLogs),
        userId: data.userId,
        userTag: data.userTag,
        username: data.username,
        guildId: data.guildId,
        guildName: data.guildName,
        channelId: data.channelId,
        channelName: data.channelName,
        content: data.content,
        violationType: data.violationType,
        reason: data.reason,
        actionTaken: data.actionTaken,
        timestamp: now.toISOString(),
        date: now.toLocaleDateString('th-TH', { year: 'numeric', month: 'long', day: 'numeric' }),
        time: now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    });
    
    // Keep only last 1000 logs to prevent database from growing too large
    if (db.moderationLogs.length > 1000) {
        db.moderationLogs = db.moderationLogs.slice(-1000);
    }
    
    saveDatabase(db);
}

export function getModerationLogs(limit = 50) {
    return db.moderationLogs.slice(-limit).reverse();
}

export function addAdminLog(entry) {
    const now = new Date();
    db.adminLogs.push({
        id: nextId(db.adminLogs),
        action: entry.action,
        performedBy: entry.performedBy || null,
        details: entry.details || null,
        timestamp: now.toISOString(),
        date: now.toLocaleDateString('th-TH'),
        time: now.toLocaleTimeString('th-TH')
    });
    // keep latest 500
    if (db.adminLogs.length > 500) db.adminLogs = db.adminLogs.slice(-500);
    saveDatabase(db);
}

export function getAdminLogs(limit = 50) {
    return db.adminLogs.slice(-limit).reverse();
}

export function getModerationLogsByUser(userId, limit = 20) {
    return db.moderationLogs
        .filter(log => log.userId === userId)
        .slice(-limit)
        .reverse();
}

export function addBlockedDomain(domain, category, addedBy = null) {
    const existing = db.blockedDomains.find(d => d.domain === domain);
    if (!existing) {
        db.blockedDomains.push({
            id: nextId(db.blockedDomains),
            domain,
            category,
            addedBy,
            createdAt: new Date().toISOString()
        });
        saveDatabase(db);
    }
}

export function getBlockedDomains() {
    return db.blockedDomains;
}

export function getGlobalSettings() {
    return db.globalSettings || {};
}

export function setGlobalSetting(key, value) {
    db.globalSettings = db.globalSettings || {};
    db.globalSettings[key] = value;
    saveDatabase(db);
}

export function getModerationProvider() {
    return db.globalSettings?.moderationProvider || null;
}

export function setModerationProvider(provider) {
    setGlobalSetting('moderationProvider', provider);
}

export function getGuildSettings(guildId) {
    return db.guildSettings[guildId];
}

export function updateGuildSettings(guildId, settings) {
    db.guildSettings[guildId] = {
        ...db.guildSettings[guildId],
    tts_enabled: settings.ttsEnabled ? 1 : 0,
    moderation_enabled: settings.moderationEnabled ? 1 : 0,
    // per-guild toggle to enable/disable repetition enforcement
    moderation_repetition: (typeof settings.repetitionEnabled !== 'undefined') ? (settings.repetitionEnabled ? 1 : 0) : db.guildSettings[guildId]?.moderation_repetition,
    log_channel_id: settings.logChannelId,
    tts_language: settings.ttsLanguage,
        updated_at: new Date().toISOString()
    };
    saveDatabase(db);
}

// คืนค่า false เฉพาะเมื่อ guild นั้นปิด moderation ไว้ชัดเจนผ่าน /settings moderation
export function isGuildModerationEnabled(guildId) {
    if (!guildId) return true;
    const v = db.guildSettings[guildId]?.moderation_enabled;
    return !(v === 0 || v === false);
}

// โหมดเฝ้ายาม: ล็อกบอทไว้ห้องเสียงเดียว ต่อ guild
export function getGuardMode(guildId) {
    if (!guildId) return { enabled: false, channelId: null };
    const s = db.guildSettings[guildId]?.guardMode;
    return s || { enabled: false, channelId: null, enabledBy: null, enabledAt: null };
}

export function setGuardMode(guildId, guardMode) {
    if (!guildId) return null;
    db.guildSettings[guildId] = db.guildSettings[guildId] || {};
    db.guildSettings[guildId].guardMode = guardMode;
    saveDatabase(db);
    return db.guildSettings[guildId].guardMode;
}

export function isAnyGuardModeActive() {
    return Object.values(db.guildSettings || {}).some(s => s?.guardMode?.enabled);
}

export function getGuildModerationProvider(guildId) {
    return db.guildSettings[guildId]?.moderationProvider || null;
}

export function setGuildModerationProvider(guildId, provider) {
    db.guildSettings[guildId] = db.guildSettings[guildId] || {};
    db.guildSettings[guildId].moderationProvider = provider;
    saveDatabase(db);
}

// Per-guild TTS helpers
export function getGuildTTSSettings(guildId) {
    if (!guildId) return null;
    db.guildSettings[guildId] = db.guildSettings[guildId] || {};
    // default structure
    const s = db.guildSettings[guildId];
    return {
        enabled: s.tts_enabled === undefined ? true : (s.tts_enabled === 1 || s.tts_enabled === true),
        language: s.tts_language || null,
        disabledChannels: s.tts_disabled_channels || [] // array of channel ids
    };
}

export function setGuildTTSSettings(guildId, settings) {
    if (!guildId) return null;
    db.guildSettings[guildId] = db.guildSettings[guildId] || {};
    if (typeof settings.enabled !== 'undefined') db.guildSettings[guildId].tts_enabled = settings.enabled ? 1 : 0;
    if (typeof settings.language !== 'undefined') db.guildSettings[guildId].tts_language = settings.language;
    if (Array.isArray(settings.disabledChannels)) db.guildSettings[guildId].tts_disabled_channels = settings.disabledChannels;
    db.guildSettings[guildId].updated_at = new Date().toISOString();
    saveDatabase(db);
    return getGuildTTSSettings(guildId);
}

export function isTtsEnabledForChannel(guildId, channelId) {
    const s = getGuildTTSSettings(guildId) || {};
    if (s.enabled === false) return false;
    const disabled = Array.isArray(s.disabledChannels) ? s.disabledChannels : s.tts_disabled_channels || [];
    if (disabled && disabled.includes(String(channelId))) return false;
    return true;
}

// Moderation whitelist helpers
export function getModerationWhitelist() {
    return db.moderationWhitelist || [];
}

export function addModerationWhitelistItem(item) {
    if (!db.moderationWhitelist) db.moderationWhitelist = [];
    const existing = db.moderationWhitelist.find(i => i.item === item);
    if (existing) return existing;
    const entry = { id: nextId(db.moderationWhitelist), item, createdAt: new Date().toISOString() };
    db.moderationWhitelist.push(entry);
    saveDatabase(db);
    return entry;
}

export function removeModerationWhitelistItem(id) {
    if (!db.moderationWhitelist) db.moderationWhitelist = [];
    const idx = db.moderationWhitelist.findIndex(p => p.id === Number(id));
    if (idx === -1) return false;
    db.moderationWhitelist.splice(idx, 1);
    saveDatabase(db);
    return true;
}

// Per-guild moderation whitelist helpers (stored under guildSettings[guildId].moderationWhitelist)
export function getGuildModerationWhitelist(guildId) {
    if (!guildId) return [];
    return db.guildSettings[guildId]?.moderationWhitelist || [];
}

export function addGuildModerationWhitelistItem(guildId, item) {
    if (!guildId) return null;
    db.guildSettings[guildId] = db.guildSettings[guildId] || {};
    if (!db.guildSettings[guildId].moderationWhitelist) db.guildSettings[guildId].moderationWhitelist = [];
    const existing = db.guildSettings[guildId].moderationWhitelist.find(i => i.item === item);
    if (existing) return existing;
    const entry = { id: nextId(db.guildSettings[guildId].moderationWhitelist), item, createdAt: new Date().toISOString() };
    db.guildSettings[guildId].moderationWhitelist.push(entry);
    saveDatabase(db);
    return entry;
}

export function removeGuildModerationWhitelistItem(guildId, id) {
    if (!guildId) return false;
    const arr = db.guildSettings[guildId]?.moderationWhitelist || [];
    const idx = arr.findIndex(p => p.id === Number(id));
    if (idx === -1) return false;
    arr.splice(idx, 1);
    db.guildSettings[guildId].moderationWhitelist = arr;
    saveDatabase(db);
    return true;
}

// คำต้องห้ามที่ผู้ดูแลเพิ่มเองผ่าน /banword
let bannedWordsVersion = 0;
export function getBannedWordsVersion() { return bannedWordsVersion; }

export function getCustomBannedWords() {
    return db.customBannedWords || [];
}

export function addCustomBannedWord(word, type = 'profanity', addedBy = null) {
    if (!db.customBannedWords) db.customBannedWords = [];
    const normalized = String(word).trim().toLowerCase();
    const existing = db.customBannedWords.find(w => w.word === normalized);
    if (existing) return { entry: existing, created: false };
    const entry = { id: nextId(db.customBannedWords), word: normalized, type, addedBy, createdAt: new Date().toISOString() };
    db.customBannedWords.push(entry);
    bannedWordsVersion++;
    saveDatabase(db);
    return { entry, created: true };
}

export function removeCustomBannedWord(idOrWord) {
    if (!db.customBannedWords) return null;
    const key = String(idOrWord).trim().toLowerCase();
    const idx = db.customBannedWords.findIndex(w => String(w.id) === key || w.word === key);
    if (idx === -1) return null;
    const [removed] = db.customBannedWords.splice(idx, 1);
    bannedWordsVersion++;
    saveDatabase(db);
    return removed;
}

// ใช้โดย /selfcheck: ทดสอบว่าเขียนไฟล์ในโฟลเดอร์ข้อมูลได้จริง
export function checkDataWritable() {
    const probe = join(dataDir, `.write-test-${process.pid}`);
    try {
        writeFileSync(probe, 'ok');
        unlinkSync(probe);
        return { ok: true, dir: dataDir, persistent: IS_PERSISTENT_DATA_DIR };
    } catch (err) {
        return { ok: false, dir: dataDir, persistent: IS_PERSISTENT_DATA_DIR, error: err?.message || String(err) };
    }
}

export default db;
