/**
 * Adaptateur SasPay (docs.saspay.me) — paiement mobile money poussé directement sur le
 * téléphone du client (« softpay »), sans lien de paiement. Champs et comportement
 * confirmés via le client officiel Laravel (simonet85/laravel-saspay) :
 *  - POST /payments/softpay { amount, currency, country, network?, description, customer }
 *    → { id, status, ... }
 *  - GET  /payments/{id}/verify/ → statut à jour (pending|processing|paid|failed|cancelled|expired)
 *  - l’environnement (sandbox/live) est déterminé par l’URL de base, jamais par le préfixe
 *    de la clé (un sk_live_ pointé vers le sandbox ne fait rien, un sk_test_ pointé vers le
 *    live déplace de vrais fonds) : SASPAY_API_URL doit donc être la vraie URL de production.
 * Le champ "network" n’étant pas documenté publiquement pour nous, il est omis par défaut :
 * si le compte l’exige, SasPay renverra une erreur de validation explicite (visible dans les
 * logs du service), et il suffira de renseigner SASPAY_NETWORK.
 */
import axios from 'axios';

const BASE = (process.env.SASPAY_API_URL || 'https://api.saspay.me/v1').replace(/\/+$/, '');
const KEY = process.env.SASPAY_API_KEY || '';
const NETWORK = process.env.SASPAY_NETWORK || '';

// Indicatifs téléphoniques courants d’Afrique de l’Ouest/Centrale → code pays ISO 3166-1 alpha-2.
const DIAL_TO_ISO = {
    227: 'NE', 229: 'BJ', 221: 'SN', 223: 'ML', 225: 'CI', 226: 'BF', 228: 'TG',
    224: 'GN', 220: 'GM', 245: 'GW', 222: 'MR', 233: 'GH', 234: 'NG', 237: 'CM',
    235: 'TD', 241: 'GA', 242: 'CG', 243: 'CD'
};
export function countryFromPhone(digits) {
    for (const len of [3]) {
        const code = digits.slice(0, len);
        if (DIAL_TO_ISO[code]) return DIAL_TO_ISO[code];
    }
    return undefined;
}

const client = axios.create({
    baseURL: BASE,
    timeout: 15000,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }
});

/** Démarre un paiement mobile money poussé sur le téléphone du client. */
export async function createSoftpay({ amount, currency, phone, country, description }) {
    const { data } = await client.post('/payments/softpay', {
        amount: String(amount), currency, country: country || undefined,
        ...(NETWORK ? { network: NETWORK } : {}),
        description,
        customer: { phone: phone.startsWith('+') ? phone : `+${phone}` }
    });
    return data; // { id, status, ... }
}

/** Relit le statut à jour d’un paiement par son identifiant SasPay (utilisé en secours du webhook). */
export async function verifyPayment(id) {
    const { data } = await client.get(`/payments/${encodeURIComponent(id)}/verify/`);
    return data;
}

export const configured = Boolean(KEY);
