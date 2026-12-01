import crypto from 'crypto';
import config from '../config.js';

// เทียบรหัสผ่านแบบ timing-safe (กันการเดารหัสจากเวลาที่ใช้ตอบ)
export function checkAdminPassword(input) {
    const expected = Buffer.from(String(config.admin?.password ?? ''), 'utf8');
    const given = Buffer.from(String(input ?? ''), 'utf8');
    if (expected.length === 0 || given.length !== expected.length) return false;
    return crypto.timingSafeEqual(expected, given);
}
