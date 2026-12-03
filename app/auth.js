/**
 * Owner-Only Password Gate Client (`PBKDF2-SHA256` + `HMAC-SHA256` via Supabase `novnc-save-vault` v2).
 * Ensures ONLY the website owner can view the UI, wake Render/Codespaces, open `/websockify`, or access saves.
 */

import { NOVNC_VAULT_URL } from "./novnc.js";

export const OWNER_TOKEN_STORAGE_KEY = "antix-webvm:owner-auth-token:v1";

export function getStoredOwnerToken(storage = globalThis.localStorage) {
    try {
        return (storage?.getItem?.(OWNER_TOKEN_STORAGE_KEY) || "").trim();
    } catch {
        return "";
    }
}

export function setStoredOwnerToken(token, storage = globalThis.localStorage) {
    try {
        if (token) {
            storage?.setItem?.(OWNER_TOKEN_STORAGE_KEY, String(token).trim());
        } else {
            storage?.removeItem?.(OWNER_TOKEN_STORAGE_KEY);
        }
    } catch {
        /* ignore */
    }
}

export function clearOwnerToken(storage = globalThis.localStorage) {
    setStoredOwnerToken("", storage);
}

export async function fetchOwnerAuthStatus({
    token = getStoredOwnerToken(),
    vaultUrl = NOVNC_VAULT_URL,
    fetchImpl = globalThis.fetch,
} = {}) {
    const doFetch = (...args) => fetchImpl(...args);
    const headers = { Accept: "application/json" };
    if (token) headers["X-Owner-Token"] = token;
    const res = await doFetch(`${vaultUrl}/auth-status`, {
        method: "GET",
        headers,
        cache: "no-store",
    });
    if (!res.ok) {
        throw new Error(`Auth check failed (HTTP ${res.status})`);
    }
    return await res.json();
}

export async function setupOwnerPassword(
    password,
    {
        vaultUrl = NOVNC_VAULT_URL,
        fetchImpl = globalThis.fetch,
        storage = globalThis.localStorage,
    } = {},
) {
    const doFetch = (...args) => fetchImpl(...args);
    const res = await doFetch(`${vaultUrl}/auth-setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `Setup failed (HTTP ${res.status})`);
    }
    if (data.token) setStoredOwnerToken(data.token, storage);
    return data;
}

export async function loginOwnerPassword(
    password,
    {
        vaultUrl = NOVNC_VAULT_URL,
        fetchImpl = globalThis.fetch,
        storage = globalThis.localStorage,
    } = {},
) {
    const doFetch = (...args) => fetchImpl(...args);
    const res = await doFetch(`${vaultUrl}/auth-login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "Incorrect owner password.");
    }
    if (data.token) setStoredOwnerToken(data.token, storage);
    return data;
}

export async function changeOwnerPassword(
    currentPassword,
    newPassword,
    {
        vaultUrl = NOVNC_VAULT_URL,
        fetchImpl = globalThis.fetch,
        storage = globalThis.localStorage,
    } = {},
) {
    const doFetch = (...args) => fetchImpl(...args);
    const token = getStoredOwnerToken(storage);
    const headers = { "Content-Type": "application/json" };
    if (token) headers["X-Owner-Token"] = token;
    const res = await doFetch(`${vaultUrl}/auth-change`, {
        method: "POST",
        headers,
        body: JSON.stringify({ currentPassword, newPassword }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "Failed to update password.");
    }
    if (data.token) setStoredOwnerToken(data.token, storage);
    return data;
}
