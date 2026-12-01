// ตัวกรองคำต้องห้ามแบบทนต่อการพิมพ์เลี่ยง
//
// รองรับการเลี่ยงแบบที่พบบ่อย:
//   - ใช้ตัวอักษรหน้าตาคล้ายกัน      เฬว → เลว, ศัส → สัส, ณ → น
//   - เปลี่ยน/แทรกวรรณยุกต์           เล่ว, เหี่ย, เชี้ย
//   - ลากตัวอักษรซ้ำ                  เลววว, ควยยย
//   - แทรกช่องว่าง/สัญลักษณ์          เ ล ว, ค.ว.ย, f-u-c-k
//   - leet speak / ตัวอักษรเต็มความกว้าง  n1gga, sh1t, ｆｕｃｋ
//   - อักขระล่องหน (zero-width)        ค​วย
//
// คำแต่ละคำจะถูก compile เป็น regex 2 แบบ:
//   plain  — ไม่อนุญาตตัวคั่น ใช้จับคำที่ติดอยู่ในประโยค (ภาษาไทยไม่มีเว้นวรรค)
//   spaced — อนุญาตตัวคั่นระหว่างตัวอักษร แต่ตัวถัดไปหลังคำต้องไม่ใช่ตัวอักษร
//            (กัน false positive เช่น "ทะเล วันนี้" ไม่ถูกตีเป็น "เลว")
import { getCustomBannedWords, getBannedWordsVersion } from '../database.js';

const TONES = '่-๋';          // ่ ้ ๊ ๋
const MARKS = '็-๎';          // ็ ่ ้ ๊ ๋ ์ ํ ๎ (ยอมให้แทรกระหว่างตัวอักษรได้)
const THAI_CONSONANT = /[ก-ฮ]/;
// สระ/วรรณยุกต์ที่ต้องตามหลังพยัญชนะ — ถ้าพยัญชนะตัวสุดท้ายของคำถูกตามด้วยสิ่งเหล่านี้
// แปลว่ามันเป็นต้นพยางค์ถัดไป ไม่ใช่ท้ายคำ เช่น "ทะเล|วัน" ไม่ใช่ "เลว"
const FOLLOWING_VOWEL = '[\\u0E30-\\u0E3A\\u0E47-\\u0E4E]';

// ตัวอักษรไทยที่หน้าตา/เสียงใกล้กันและถูกใช้พิมพ์เลี่ยงบ่อย
const THAI_EQUIV = {
    'ล': 'ลฬ', 'ฬ': 'ฬล',
    'ส': 'สศษ', 'ศ': 'ศสษ', 'ษ': 'ษสศ',
    'ด': 'ดฎ', 'ฎ': 'ฎด',
    'ต': 'ตฏ', 'ฏ': 'ฏต',
    'ท': 'ทธฑ', 'ธ': 'ธทฑ', 'ฑ': 'ฑทธ',
    'น': 'นณ', 'ณ': 'ณน',
    'ย': 'ยญ', 'ญ': 'ญย',
    'ค': 'คฆ', 'ฆ': 'ฆค',
    'พ': 'พภ', 'ภ': 'ภพ',
    'ช': 'ชฌ', 'ฌ': 'ฌช',
};

// leet speak → ตัวอักษร (ใช้กับข้อความเวอร์ชันละตินเท่านั้น)
const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', '$': 's' };

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ─── รายการคำในตัว ──────────────────────────────────────────────────────────
// boundary (สำหรับคำภาษาอังกฤษ): 'both' = ต้องเป็นคำเดี่ยว, 'left' = ขึ้นต้นคำ (จับ bitches ได้),
//                                'none' = จับทุกที่ (motherfucker)
// notFollowedBy: regex source ของสิ่งที่ห้ามตามหลัง (กันคำปกติ เช่น หีบ)
const BUILTIN_WORDS = [
    // ── คำหยาบ (ไทย) ──
    ...['ควย', 'ขวย', 'สัส', 'เหี้ย', 'เย็ด', 'เชี่ย', 'เลว', 'ระยำ', 'ชิบหาย', 'ฉิบหาย', 'ส้นตีน', 'จัญไร',
        'ไอ้สัด', 'ไอ้เวร', 'อีเวร', 'ไอ้ควาย', 'อีควาย', 'ไอ้สัตว์', 'อีสัตว์', 'ไอ้สถุน', 'อีสถุน',
        'อีดอก', 'อีดอกทอง', 'อีกะหรี่', 'ร่าน', 'หน้าหี', 'พ่อมึงตาย', 'แม่มึงตาย']
        .map(w => ({ word: w, type: 'profanity' })),
    { word: 'หี', type: 'profanity', notFollowedBy: 'บ' },   // ไม่จับ "หีบ"

    // ── คำหยาบ (อังกฤษ) ──
    { word: 'fuck', type: 'profanity', boundary: 'none' },
    { word: 'shit', type: 'profanity', boundary: 'left', notFollowedBy: 'ake' },   // ไม่จับ shitake (เห็ด)
    { word: 'bitch', type: 'profanity', boundary: 'left' },
    { word: 'asshole', type: 'profanity', boundary: 'none' },
    { word: 'cunt', type: 'profanity', boundary: 'left' },
    { word: 'whore', type: 'profanity', boundary: 'left' },
    { word: 'slut', type: 'profanity', boundary: 'left' },

    // ── เหยียดสีผิว / เชื้อชาติ (ไทย) ──
    ...['นิโกร', 'ไอ้มืด', 'อีมืด', 'ไอ้ดำ', 'อีดำ', 'ไอ้หน้าดำ', 'อีหน้าดำ', 'ไอ้ผิวดำ', 'อีผิวดำ',
        'ไอ้แขก', 'อีแขก', 'ไอ้ลาว', 'อีลาว', 'ไอ้เขมร', 'อีเขมร', 'ไอ้พม่า', 'อีพม่า',
        'ไอ้เจ๊ก', 'อีเจ๊ก', 'ไอ้ญวน', 'อีญวน']
        .map(w => ({ word: w, type: 'hate' })),

    // ── เหยียดเพศ / เพศสภาพ (ไทย) ──
    ...['ไอ้ตุ๊ด', 'อีตุ๊ด', 'ตุ๊ดเน่า', 'ไอ้กะเทย', 'อีกะเทย', 'กะเทยควาย', 'ไอ้เกย์', 'อีเกย์', 'ไอ้เก้ง',
        'หน้าตัวเมีย', 'ไอ้ตัวเมีย', 'อีตัว', 'ผู้หญิงโง่', 'ผู้หญิงชั้นต่ำ', 'ผู้หญิงมีไว้']
        .map(w => ({ word: w, type: 'hate' })),

    // ── เหยียดอายุ (ไทย) ──
    // ไม่แบน "แก่" เดี่ยวๆ เพราะเป็นส่วนของคำปกติจำนวนมาก (ให้แก่, แก่น, แก่กว่า, มอบแก่)
    ...['ไอ้แก่', 'อีแก่', 'ตาแก่', 'ยายแก่', 'ลุงแก่', 'ป้าแก่', 'ไอ้เฒ่า', 'อีเฒ่า', 'ตาเฒ่า', 'ยายเฒ่า',
        'อายุเยอะ', 'แก่หนังเหนียว', 'แก่ไม่รู้จักตาย', 'แก่ไม่ยอมตาย', 'แก่ไม่ตายสักที', 'แก่หงำเหงือก',
        'แก่กะโหลกกะลา', 'แก่เกินแกง', 'แก่จนเหี่ยว', 'หนังเหี่ยว', 'คนแก่ขี้บ่น', 'แก่แล้วโง่', 'แก่ตัณหากลับ']
        .map(w => ({ word: w, type: 'ageism', strictTone: true })),
    // ── เหยียดอายุ (อังกฤษ) ──
    { word: 'boomer', type: 'ageism', boundary: 'both' },   // ไม่จับ boomerang
    { word: 'old fart', type: 'ageism', boundary: 'both' },
    { word: 'old hag', type: 'ageism', boundary: 'both' },
    { word: 'geezer', type: 'ageism', boundary: 'left' },

    // ── เหยียดสีผิว / เชื้อชาติ / เพศ (อังกฤษ) ──
    { word: 'nigger', type: 'hate', boundary: 'left' },
    { word: 'nigga', type: 'hate', boundary: 'left' },
    { word: 'negro', type: 'hate', boundary: 'both' },
    { word: 'chink', type: 'hate', boundary: 'both' },
    { word: 'gook', type: 'hate', boundary: 'both' },
    { word: 'spic', type: 'hate', boundary: 'both' },
    { word: 'wetback', type: 'hate', boundary: 'left' },
    { word: 'kike', type: 'hate', boundary: 'both' },
    { word: 'coon', type: 'hate', boundary: 'both' },
    { word: 'faggot', type: 'hate', boundary: 'left' },
    { word: 'fag', type: 'hate', boundary: 'both' },
    { word: 'tranny', type: 'hate', boundary: 'left' },
    { word: 'dyke', type: 'hate', boundary: 'both' },
];

// ─── normalize ข้อความ ──────────────────────────────────────────────────────
const INVISIBLE = /[­​-‏⁠-⁤﻿]/g;

function thaiText(content) {
    return String(content)
        .normalize('NFC')
        .replace(INVISIBLE, '')
        .replace(/ํา/g, 'ำ')   // ํ + า → ำ
        .replace(/เ[\s.]*เ/g, 'แ')            // เเ (สระเอสองตัว) → แ ซึ่งคนชอบพิมพ์แทน/ใช้เลี่ยง
        .toLowerCase();
}

function latinText(content) {
    // NFKC แปลงตัวอักษรเต็มความกว้าง/ตัวเอียงพิเศษ (ｆｕｃｋ, 𝐟𝐮𝐜𝐤) เป็นตัวปกติ
    return String(content)
        .normalize('NFKC')
        .replace(INVISIBLE, '')
        .toLowerCase()
        .replace(/[0134578@$]/g, ch => LEET[ch] || ch);
}

// ─── compile ────────────────────────────────────────────────────────────────
function compileThai(word, notFollowedBy, strictTone = false) {
    const chars = Array.from(word.normalize('NFC').replace(/เเ/g, 'แ'));
    const startsWithPrefix = word.startsWith('ไอ้');
    const parts = chars.map((ch, i) => {
        if (/[่-๋]/.test(ch)) {
            // วรรณยุกต์ของคำ: ยอมให้เปลี่ยนเป็นวรรณยุกต์อื่นได้ แต่ห้ามหาย (กัน "เชี่ย" ไปจับ "เชียงใหม่")
            // ยกเว้น "ไอ้" ที่คนมักพิมพ์ "ไอ" เฉยๆ
            if (startsWithPrefix && i === 2) return `[${TONES}]?`;
            // strictTone: ต้องเป็นวรรณยุกต์ตัวเดิม (กัน "ตาแก่" ไปจับ "ตาแก้ว")
            return strictTone ? esc(ch) : `[${TONES}]`;
        }
        const cls = THAI_EQUIV[ch] ? `[${THAI_EQUIV[ch]}]` : esc(ch);
        return THAI_CONSONANT.test(ch) ? `${cls}+` : cls;   // พยัญชนะลากซ้ำได้ (เลววว)
    });
    let tail = notFollowedBy ? `(?!${notFollowedBy})` : '';
    if (THAI_CONSONANT.test(chars[chars.length - 1])) tail += `(?!${FOLLOWING_VOWEL})`;
    return {
        plain: new RegExp(parts.join(`[${MARKS}]*`) + tail, 'u'),
        spaced: new RegExp(parts.join('[^\\p{L}]*') + `(?![\\p{L}\\p{M}])` + tail, 'u'),
    };
}

function compileLatin(word, boundary = 'both', notFollowedBy = null) {
    // แปลงคำผ่าน normalize เดียวกับข้อความ (เช่น bet365 → bete6s ทั้งสองฝั่ง) แล้วตัดช่องว่างออก
    const chars = Array.from(latinText(word)).filter(c => !/\s/.test(c));
    if (!chars.some(c => /[a-z]/.test(c))) return null;
    const parts = chars.map(c => (/[a-z]/.test(c) ? `${esc(c)}+` : esc(c)));
    const left = boundary === 'none' ? '' : '(?<![a-z])';
    const right = (boundary === 'both' ? '(?![a-z])' : '') + (notFollowedBy ? `(?!${notFollowedBy})` : '');
    return {
        plain: new RegExp(left + parts.join('') + right, 'u'),
        spaced: new RegExp(left + parts.join('[^\\p{L}]*') + right, 'u'),
    };
}

function compileEntry(entry) {
    const word = String(entry.word || '').trim().toLowerCase();
    if (!word) return null;
    try {
        const isThai = /[฀-๿]/.test(word);
        const rx = isThai ? compileThai(word, entry.notFollowedBy, entry.strictTone) : compileLatin(word, entry.boundary || 'left', entry.notFollowedBy);
        if (!rx) return null;
        return { ...entry, word, isThai, ...rx };
    } catch (err) {
        console.warn('[WordFilter] cannot compile word:', word, err?.message);
        return null;
    }
}

const BUILTIN_COMPILED = BUILTIN_WORDS.map(compileEntry).filter(Boolean);

let customCache = { version: -1, list: [] };
function customCompiled() {
    const version = getBannedWordsVersion();
    if (customCache.version !== version) {
        customCache = {
            version,
            list: getCustomBannedWords().map(w => compileEntry({ word: w.word, type: w.type || 'profanity', boundary: 'left', custom: true, id: w.id })).filter(Boolean),
        };
    }
    return customCache.list;
}

const REASONS = {
    profanity: 'คำหยาบคายไม่อนุญาต',
    hate: 'เนื้อหาเหยียดเพศ/เชื้อชาติ/สีผิวไม่อนุญาต',
    ageism: 'คำเหยียดอายุไม่อนุญาต',
    gambling: 'เนื้อหาเกี่ยวกับการพนันไม่อนุญาต',
    scam: 'ข้อความดูเหมือนจะเป็นการหลอกลวง',
    illegal: 'เนื้อหาเกี่ยวกับสิ่งผิดกฎหมายไม่อนุญาต',
};

/**
 * ตรวจข้อความกับคำต้องห้าม (ในตัว + ที่ผู้ดูแลเพิ่มผ่าน /banword)
 * @returns {null | { isViolation: true, type, pattern, reason, evasion }}
 */
export function checkBannedWords(content) {
    if (!content) return null;
    const th = thaiText(content);
    const la = latinText(content);

    for (const e of [...customCompiled(), ...BUILTIN_COMPILED]) {
        const text = e.isThai ? th : la;
        let evasion = false;
        let hit = e.plain.test(text);
        if (!hit && e.spaced.test(text)) { hit = true; evasion = true; }
        if (hit) {
            const base = REASONS[e.type] || 'เนื้อหาไม่เหมาะสม';
            return {
                isViolation: true,
                type: e.type,
                pattern: e.word,
                reason: evasion ? `${base} (พิมพ์เลี่ยง)` : base,
                evasion,
                custom: Boolean(e.custom),
            };
        }
    }
    return null;
}

export function getBuiltinWordCount() {
    return BUILTIN_COMPILED.length;
}
