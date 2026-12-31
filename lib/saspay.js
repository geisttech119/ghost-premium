/**
 * Adaptateur SasPay — paiement direct (push USSD/mobile money), pas de lien de paiement.
 * L’URL de base et la forme exacte des champs dépendent du compte SasPay ; à confirmer
 * avec la documentation du compte si les noms de champs diffèrent. La clé secrète est
 * envoyée en Bearer, ce qui est la convention la plus courante chez les agrégateurs
 * ouest-africains de ce type.
 */
import axios from 'axios';

const BASE = (process.env.SASPAY_API_URL || 'https://api.saspay.co/v1').replace(/\/+$/, '');
const KEY = process.env.SASPAY_API_KEY || '';

const client = axios.create({
    baseURL: BASE,
    timeout: 15000,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }
});

/** Démarre une collecte : SasPay choisit le réseau mobile money selon le numéro/pays. */
export async function createCollection({ amount, currency, phone, reference, callbackUrl }) {
    const { data } = await client.post('/collections', {
        amount, currency, phone, reference,
        ...(callbackUrl ? { callback_url: callbackUrl } : {})
    });
    return data;
}

/** Relit le statut d’une collecte par sa référence (utilisé en secours du webhook). */
export async function getCollection(reference) {
    const { data } = await client.get(`/collections/${encodeURIComponent(reference)}`);
    return data;
}

export const configured = Boolean(KEY);
