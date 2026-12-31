/**
 * Un token d’accès = un lien de connexion. Créé après paiement SasPay ou code d’équipe,
 * il porte ensuite le numéro Pluton saisi par la personne et sert une fois à relier un
 * numéro WhatsApp (voir /api/link dans tenants.js). Il expire tout seul après 24h.
 */
import crypto from 'crypto';
import * as saspay from './saspay.js';

const DAY = 24 * 60 * 60 * 1000;
const PRICE = Number(process.env.ACCESS_PRICE || 500);
const CURRENCY = process.env.ACCESS_CURRENCY || 'XOF';
const CODES = String(process.env.TEAM_CODES || process.env.TEAM_CODE || '')
    .split(',').map(s => s.trim()).filter(Boolean);

const sessions = new Map(); // token -> { createdAt, paid, via, reference, plutonNumber, usedBy }
const hits = new Map();

const newToken = () => crypto.randomBytes(18).toString('hex');
const sweep = () => { const now = Date.now(); for (const [k, v] of sessions) if (now - v.createdAt > DAY) sessions.delete(k); };
setInterval(sweep, 10 * 60 * 1000);

function limited(ip, max = 8) {
    const now = Date.now();
    const list = (hits.get(ip) || []).filter(x => now - x < 3600000);
    list.push(now);
    hits.set(ip, list);
    return list.length > max;
}

export function getSession(token) {
    const s = sessions.get(String(token || ''));
    if (!s) return null;
    if (Date.now() - s.createdAt > DAY) { sessions.delete(token); return null; }
    return s;
}

export function redeemCode(code) {
    if (!CODES.length) return { ok: false, error: 'Aucun code d’équipe n’est configuré pour le moment.' };
    if (!CODES.includes(String(code || '').trim())) return { ok: false, error: 'Code invalide.' };
    const token = newToken();
    sessions.set(token, { createdAt: Date.now(), paid: true, via: 'code', plutonNumber: '', usedBy: null });
    return { ok: true, token };
}

export async function startPayment({ phone, country }) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) return { ok: false, error: 'Numéro de paiement invalide : indicatif du pays, sans + ni espaces.' };
    if (!saspay.configured) return { ok: false, error: 'Le paiement n’est pas configuré pour le moment. Utilise un code d’équipe.' };
    const token = newToken();
    const reference = `acc_${crypto.randomBytes(8).toString('hex')}`;
    sessions.set(token, { createdAt: Date.now(), paid: false, via: 'pay', reference, plutonNumber: '', usedBy: null });
    try {
        const self = process.env.RENDER_EXTERNAL_URL || '';
        const res = await saspay.createCollection({
            amount: PRICE, currency: CURRENCY, phone: digits, reference,
            callbackUrl: self ? `${self}/api/pay/webhook` : undefined
        });
        return { ok: true, token, reference, instructions: res?.message || res?.instructions || 'Valide le paiement sur ton téléphone pour continuer.' };
    } catch {
        sessions.delete(token);
        return { ok: false, error: 'Le paiement n’a pas pu être démarré. Réessaie dans un instant.' };
    }
}

export function markPaidByReference(reference) {
    for (const s of sessions.values()) if (s.reference === reference) { s.paid = true; return true; }
    return false;
}

export async function checkPayment(token) {
    const s = getSession(token);
    if (!s) return { ok: false, error: 'Session introuvable ou expirée.' };
    if (!s.paid && s.reference) {
        try {
            const res = await saspay.getCollection(s.reference);
            const status = String(res?.status || '').toLowerCase();
            if (['success', 'successful', 'completed', 'paid'].includes(status)) s.paid = true;
        } catch { /* on retentera au prochain sondage */ }
    }
    return { ok: true, paid: Boolean(s.paid) };
}

export function setPluton(token, number, ip) {
    const s = getSession(token);
    if (!s) return { ok: false, error: 'Ce lien a expiré ou est invalide.' };
    if (!s.paid) return { ok: false, error: 'Accès non confirmé.' };
    if (limited(`pl:${ip}`, 20)) return { ok: false, error: 'Trop d’essais. Réessaie dans une heure.' };
    const digits = String(number || '').replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) return { ok: false, error: 'Numéro Pluton invalide : indicatif du pays, sans + ni espaces.' };
    s.plutonNumber = digits;
    return { ok: true };
}

export function consumeForLink(token) {
    const s = getSession(token);
    if (!s) return { ok: false, error: 'Ce lien a expiré ou est invalide.' };
    if (!s.paid) return { ok: false, error: 'Accès non confirmé.' };
    if (!s.plutonNumber) return { ok: false, error: 'Numéro Pluton manquant.' };
    return { ok: true, plutonNumber: s.plutonNumber };
}

export function mountAccessRoutes(app, express) {
    app.use('/api/pay', express.json({ limit: '2kb' }));
    app.use('/api/code', express.json({ limit: '1kb' }));
    app.use('/api/pluton', express.json({ limit: '1kb' }));
    app.use('/api/session', express.json({ limit: '1kb' }));

    app.get('/api/access/price', (req, res) => res.json({ amount: PRICE, currency: CURRENCY }));

    app.post('/api/code', (req, res) => {
        if (limited(req.ip)) return res.status(429).json({ error: 'Trop d’essais. Réessaie dans une heure.' });
        const r = redeemCode(req.body?.code);
        if (!r.ok) return res.status(403).json(r);
        res.json(r);
    });

    app.post('/api/pay', async (req, res) => {
        if (limited(req.ip)) return res.status(429).json({ error: 'Trop d’essais. Réessaie dans une heure.' });
        const r = await startPayment({ phone: req.body?.phone, country: req.body?.country });
        if (!r.ok) return res.status(400).json(r);
        res.json(r);
    });

    app.get('/api/pay/status', async (req, res) => {
        const r = await checkPayment(req.query.token);
        if (!r.ok) return res.status(404).json(r);
        res.json(r);
    });

    // Callback SasPay : la forme exacte des champs dépend du compte, on reste permissif.
    app.post('/api/pay/webhook', express.json({ limit: '10kb' }), (req, res) => {
        const body = req.body || {};
        const status = String(body.status || body.event || '').toLowerCase();
        const reference = body.reference || body.external_reference || body.merchant_reference;
        if (reference && ['success', 'successful', 'completed', 'paid'].includes(status)) markPaidByReference(reference);
        res.json({ ok: true });
    });

    app.post('/api/pluton', (req, res) => {
        const r = setPluton(req.body?.token, req.body?.number, req.ip);
        if (!r.ok) return res.status(400).json(r);
        res.json(r);
    });

    app.get('/api/session', (req, res) => {
        const s = getSession(req.query.token);
        if (!s) return res.json({ valid: false });
        res.json({ valid: true, paid: Boolean(s.paid), hasPluton: Boolean(s.plutonNumber), used: Boolean(s.usedBy) });
    });
}

export function markUsed(token, tenantId) {
    const s = sessions.get(token);
    if (s) s.usedBy = tenantId;
}
