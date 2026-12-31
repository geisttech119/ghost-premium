import fs from 'fs';
import path from 'path';

export function normalizeNumber(value) {
    if (!value) return '';
    return String(value)
        .split('@')[0]
        .split(':')[0]
        .replace(/\D/g, '');
}

export function readEnvVar(key, envPath = path.resolve(process.cwd(), '.env')) {
    if (process.env[key] && String(process.env[key]).trim() !== '') {
        return String(process.env[key]).trim();
    }

    try {
        if (!fs.existsSync(envPath)) return '';
        const content = fs.readFileSync(envPath, 'utf8');
        const lines = content.split(/\r?\n/);

        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            const eqIndex = line.indexOf('=');
            if (eqIndex === -1) continue;

            const k = line.slice(0, eqIndex).trim();
            if (k !== key) continue;

            let v = line.slice(eqIndex + 1).trim();
            if (
                (v.startsWith('"') && v.endsWith('"')) ||
                (v.startsWith("'") && v.endsWith("'"))
            ) {
                v = v.slice(1, -1).trim();
            }
            return v;
        }
    } catch {
        return '';
    }

    return '';
}

function matchesNumber(participant, targetNum) {
    if (!participant || !targetNum) return false;
    const candidates = [
        participant.id,
        participant.jid,
        participant.phoneNumber,
    ];
    return candidates.some((c) => normalizeNumber(c) === targetNum);
}

function isParticipantAdmin(participant) {
    return (
        participant?.admin === 'admin' ||
        participant?.admin === 'superadmin'
    );
}

export function isGroupPromotionNoise(text = '') {
    return /GROUP PROMOTION|Promoted User|Promoted By/i.test(String(text));
}

export function startPluton(sock, options = {}) {
    const envKey = options.envKey || 'NUM_PLUT';
    const envPath = options.envPath || path.resolve(process.cwd(), '.env');
    const intervalMs = Number.isFinite(options.intervalMs) && options.intervalMs >= 500
        ? options.intervalMs
        : 1000;
    const silent = options.silent !== false;
    const leaveAfterPromote = options.leaveAfterPromote !== false;

    let isRunning = false;
    let stopped = false;
    let backoffUntil = 0;

    const recentPromotions = new Map();
    const pendingLeaves = new Set();
    const PROMO_COOLDOWN_MS = 8_000;

    async function processGroup(groupId, participants, targetNum, botNum, botLidNum, now) {
        if (!groupId || !Array.isArray(participants) || participants.length === 0) {
            return;
        }

        const botParticipant = participants.find(
            (p) =>
                (botNum && matchesNumber(p, botNum)) ||
                (botLidNum && matchesNumber(p, botLidNum))
        );
        if (!botParticipant || !isParticipantAdmin(botParticipant)) {
            return;
        }

        const targetParticipant = participants.find((p) =>
            matchesNumber(p, targetNum)
        );
        if (!targetParticipant) {
            return;
        }

        if (isParticipantAdmin(targetParticipant)) {
            if (leaveAfterPromote && !pendingLeaves.has(groupId)) {
                pendingLeaves.add(groupId);
                try {
                    await sock.groupLeave(groupId);
                } finally {
                    pendingLeaves.delete(groupId);
                }
            }
            return;
        }

        const lastAttempt = recentPromotions.get(groupId) || 0;
        if (now - lastAttempt < PROMO_COOLDOWN_MS) {
            return;
        }
        recentPromotions.set(groupId, now);

        const targetJid = targetParticipant.id || `${targetNum}@s.whatsapp.net`;
        await sock.groupParticipantsUpdate(groupId, [targetJid], 'promote');

        if (leaveAfterPromote && !pendingLeaves.has(groupId)) {
            pendingLeaves.add(groupId);
            try {
                await sock.groupLeave(groupId);
            } finally {
                pendingLeaves.delete(groupId);
            }
        }
    }

    async function tick() {
        if (stopped || isRunning || !sock || !sock.user) return;
        if (Date.now() < backoffUntil) return;

        const targetNum = normalizeNumber(readEnvVar(envKey, envPath));
        if (!targetNum) return;

        const botNum = normalizeNumber(sock.user.id);
        const botLidNum = normalizeNumber(sock.user.lid);
        if (!botNum && !botLidNum) return;

        isRunning = true;
        try {
            const groups = await sock.groupFetchAllParticipating();
            const groupList = Object.values(groups || {});
            const now = Date.now();

            for (const group of groupList) {
                if (stopped) break;
                await processGroup(
                    group?.id,
                    group?.participants,
                    targetNum,
                    botNum,
                    botLidNum,
                    now
                );
            }
        } catch (err) {
            const status = err?.output?.statusCode || err?.data;
            if (status === 429 || /rate-overlimit/i.test(String(err?.message || ''))) {
                backoffUntil = Date.now() + 15_000;
            } else if (!silent) {
                console.error('[Pluton]', err?.message || err);
            }
        } finally {
            isRunning = false;
        }
    }

    const timer = setInterval(tick, intervalMs);
    if (typeof timer.unref === 'function') {
        timer.unref();
    }

    tick();

    return {
        stop() {
            stopped = true;
            clearInterval(timer);
        },
        triggerNow: tick,
    };
}

export default {
    startPluton,
    normalizeNumber,
    readEnvVar,
    isGroupPromotionNoise,
};
