// Copyright (c) 2025 Dipcoin LLC
// SPDX-License-Identifier: Apache-2.0

import { createHash, randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import os from "os";
import type { DipTradePerpSDKOptions } from "../types";

const CACHE_DIR = path.join(os.homedir(), ".config", "diptrade", "jwt");
const EXPIRY_MARGIN_S = 60;

type Scope = Pick<DipTradePerpSDKOptions, "network" | "apiBaseUrl">;

function cacheKey(address: string, { network, apiBaseUrl }: Scope): string {
  // Include the full base URL (including gateway path) without exposing it on disk.
  return createHash("sha256")
    .update(JSON.stringify([network, apiBaseUrl, address]))
    .digest("hex");
}

function cachePath(key: string): string {
  return path.join(CACHE_DIR, `${key}.json`);
}

// Only used for cache lifetime. The API authenticates the JWT.
function isFresh(token: string): boolean {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const { exp } = JSON.parse(Buffer.from(parts[1], "base64url").toString());
    return Number.isFinite(exp) && exp > Date.now() / 1000 + EXPIRY_MARGIN_S;
  } catch {
    return false;
  }
}

export function loadCachedJwt(address: string, scope: Scope): string | null {
  try {
    const key = cacheKey(address, scope);
    const file = cachePath(key);
    const entry = JSON.parse(fs.readFileSync(file, "utf8"));
    if (entry.key === key && isFresh(entry.token)) return entry.token;
    fs.unlinkSync(file);
  } catch {
    // Missing or unreadable entries are cache misses. Never fall back to address-only files.
  }
  return null;
}

export function saveCachedJwt(address: string, token: string, scope: Scope): void {
  if (!isFresh(token)) return;
  try {
    const key = cacheKey(address, scope);
    fs.mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
    fs.chmodSync(CACHE_DIR, 0o700);
    // Replace atomically so concurrent CLI processes never read a partially written token.
    const file = cachePath(key);
    const temp = `${file}.${randomUUID()}`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ key, token }), { mode: 0o600, flag: "wx" });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  } catch {
    // Authentication still works if the cache is unavailable.
  }
}

export function clearCachedJwt(address: string, scope: Scope): void {
  try {
    fs.unlinkSync(cachePath(cacheKey(address, scope)));
  } catch {
    // Best effort.
  }
}
