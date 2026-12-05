#!/usr/bin/env node
/**
 * Provision the single owner account against a running dev server.
 *
 * Usage:
 *   1. `npm run dev` (in another terminal)
 *   2. `npm run seed:owner`
 *
 * Reads OWNER_EMAIL / OWNER_USERNAME / OWNER_PASSWORD / BOOTSTRAP_SECRET /
 * API_BASE from the environment or from .dev.vars (loaded automatically
 * when present).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadDevVars() {
  try {
    const text = readFileSync(resolve(process.cwd(), ".dev.vars"), "utf8");
    const out = {};
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && m[2] && !line.trim().startsWith("#")) out[m[1]] = m[2];
    }
    return out;
  } catch {
    return {};
  }
}

const vars = { ...loadDevVars(), ...process.env };
const base = vars.API_BASE ?? "http://localhost:5173";
const email = vars.OWNER_EMAIL;
const username = vars.OWNER_USERNAME ?? "owner";
const password = vars.OWNER_PASSWORD ?? "meowmeow-owner-2026";
const secret = vars.BOOTSTRAP_SECRET;

if (!email || !secret) {
  console.error("OWNER_EMAIL and BOOTSTRAP_SECRET are required (see .dev.vars).");
  process.exit(1);
}

const res = await fetch(`${base}/api/bootstrap`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-bootstrap-secret": secret,
  },
  body: JSON.stringify({ email, username, password }),
});

const text = await res.text();
if (res.ok) {
  console.log(`Owner provisioned — username: ${username} (password: ${password})`);
  console.log("Sign in at " + base);
} else {
  console.error(`Bootstrap failed (${res.status}): ${text}`);
  process.exit(1);
}
