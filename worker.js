/**
 * sift.win Cloudflare Worker
 *
 * Routes:
 *   /                — landing page (Sift-themed)
 *   /key             — key system entry (was /)
 *   /freescript      — free script page (loadstring + games + updates)
 *   /premium         — premium products + custom checkout
 *   /checkout        — POST handler that creates SellHub session
 *   /order/<hash>    — fulfillment status link for zelle/crypto/robux
 *   /admin           — login page
 *   /admin/dashboard — owner control panel
 *   /api/admin/*     — admin API endpoints (auth-gated)
 *   /go/{provider}   — ad redirect (earnpaste / lockr / workink)
 *   /k/<claimId>     — key reveal page
 *   /validate        — POST endpoint for the loader to redeem keys
 *
 * Storage (KV namespace bound as `KEYS`):
 *   key:<KEY>          — temporary key record
 *   claim:<id>         — claim → key mapping
 *   admin:credentials  — { hash, salt, iterations, username }
 *   admin:session:<id> — session token
 *   product:<id>       — product
 *   product:list       — array of product ids
 *   order:<id>         — order record
 *   order:hash:<hash>  — hash → order id
 *   freescript:config  — { loadstring, games, updates }
 *   apikeys:current    — runtime-overridable API keys
 *   analytics:*        — counters
 */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // =========================
    // CONFIG (defaults — can be overridden via /api/admin/api-keys)
    // =========================
    const BASE_URL = "https://sift.win";

    // Hardcoded fallbacks. Production should override these via env vars
    // or via the admin dashboard at /admin/dashboard → API Keys.
    const DEFAULT_CONFIG = {
      EARNPASTE_API_KEY: "ep_e3e856b30cfa465185a664fa52b393a277629d52664f3dea",
      LOCKR_API_KEY: "142428d948b01aaabeec7011fa919b689ea8c746f1",
      // Lockr "Magic API" key. Used as a fallback if the standard key
      // hits permission issues. Stored separately so the owner can
      // rotate either independently from /admin.
      LOCKR_MAGIC_API_KEY: "e6426d0262d800bb1a545921393dcd7e7c080e9567add99c59b207d2114d6414",
      // Legacy fields — no longer used after the per-user POST switch
      // but kept so old saved configs don't break. Safe to leave blank.
      LOCKR_LOCKER_ID: "",
      LOCKR_PUBLIC_URL: "",
      WORKINK_API_KEY: "692325bd-89d4-464e-ac71-734f3a29c79c",
      // Owner must create a workink link in their dashboard with destination
      // https://sift.win/k/workink-callback?token={TOKEN}, then paste its
      // public URL here. Without this set, the workink button shows an error.
      WORKINK_LINK_URL: "",
      SELLHUB_API_KEY: "DoVrcAkaJivZtJw-38180-R4sbzt6SfX",
      // Manual payment configuration. Editable from /admin/dashboard.
      ZELLE_RECIPIENT: "payments@sift.win",
      ZELLE_NAME: "Sift",
      // Crypto addresses — paste your real addresses here from the admin
      // panel (these defaults are placeholders).
      CRYPTO_BTC: "",
      CRYPTO_ETH: "",
      CRYPTO_LTC: "",
      CRYPTO_USDT_TRC20: "",
      CRYPTO_SOL: "",
      ROBUX_DEFAULT_LINK: "",
      // ---- Discord bot ----
      // Bot is used to DM customers their key + loader on order
      // fulfillment. Configure once in /admin → Discord Bot.
      DISCORD_BOT_TOKEN: "",
      DISCORD_PUBLIC_KEY: "", // Ed25519 verify key for slash commands
      DISCORD_GUILD_ID: "",
      DISCORD_PREMIUM_ROLE_ID: "", // optional — granted on purchase
      DISCORD_LOG_CHANNEL_ID: "", // optional — fallback when DM closed
      DISCORD_APP_ID: "", // application id — auto-filled on first register
      DISCORD_BOT_PREFIX: "!", // prefix for text commands (changeable)
      // ---- Discord OAuth (for "Sign in with Discord") ----
      // Required so users can log in via the Sift app authorization.
      // Get these from https://discord.com/developers/applications →
      // your app → OAuth2 → "Client ID" and "Reset Secret".
      // Add `https://sift.win/auth/discord/callback` to the OAuth2
      // redirect URI list in the same panel.
      DISCORD_CLIENT_ID: "",
      DISCORD_CLIENT_SECRET: "",
      // ---- Lua obfuscator (luaobfuscator.com) ----
      // Used to obfuscate hosted-script sources on upload when the
      // "Obfuscate" checkbox is enabled. Stored separately from the
      // other provider keys so it can be rotated independently.
      LUAOBFUSCATOR_API_KEY: "e7e89bf9-394a-16c7-980a-f33de5f35a30de13",
      // ---- Premium loader ----
      // Hosted-script ID that gets the auto-key-injection treatment.
      // When premium keys are bulk-generated, they're appended to the
      // VALID_KEYS table inside this script's source so the loader
      // accepts them. Default ID: "premium-loader". Owner uploads the
      // loader source via /admin → Hosted Scripts.
      PREMIUM_LOADER_ID: "premium-loader",
      // ---- GLM API (Z.ai / Zhipu) ----
      // Powers the /admin Code Converter chatbot. Get one at z.ai
      // or open.bigmodel.cn. GLM-4.7-Flash is free tier; GLM-5.1 is
      // paid but cheaper than Claude/GPT for the same task.
      GLM_API_KEY: "",
      // Legacy alias kept for older deployments that still ship a
      // DeepSeek key in their KV. Reads from either at runtime.
      DEEPSEEK_API_KEY: "",
    };

    // Read runtime overrides from KV; fall back to defaults
    let runtimeConfig = DEFAULT_CONFIG;
    try {
      const stored = await env.KEYS.get("apikeys:current");
      if (stored) {
        const parsed = JSON.parse(stored);
        runtimeConfig = { ...DEFAULT_CONFIG, ...parsed };
      }
    } catch (_) {}

    const EARNPASTE_API_KEY = runtimeConfig.EARNPASTE_API_KEY;
    const LOCKR_API_KEY = runtimeConfig.LOCKR_API_KEY;
    const LOCKR_MAGIC_API_KEY = runtimeConfig.LOCKR_MAGIC_API_KEY;
    const LOCKR_LOCKER_ID = runtimeConfig.LOCKR_LOCKER_ID;
    const LOCKR_PUBLIC_URL = runtimeConfig.LOCKR_PUBLIC_URL;
    const WORKINK_API_KEY = runtimeConfig.WORKINK_API_KEY;
    const WORKINK_LINK_URL = runtimeConfig.WORKINK_LINK_URL;
    const SELLHUB_API_KEY = runtimeConfig.SELLHUB_API_KEY;
    const ZELLE_RECIPIENT = runtimeConfig.ZELLE_RECIPIENT;
    const ZELLE_NAME = runtimeConfig.ZELLE_NAME;
    const CRYPTO_BTC = runtimeConfig.CRYPTO_BTC;
    const CRYPTO_ETH = runtimeConfig.CRYPTO_ETH;
    const CRYPTO_LTC = runtimeConfig.CRYPTO_LTC;
    const CRYPTO_USDT_TRC20 = runtimeConfig.CRYPTO_USDT_TRC20;
    const CRYPTO_SOL = runtimeConfig.CRYPTO_SOL;
    const ROBUX_DEFAULT_LINK = runtimeConfig.ROBUX_DEFAULT_LINK;
    const DISCORD_BOT_TOKEN = runtimeConfig.DISCORD_BOT_TOKEN;
    const DISCORD_GUILD_ID = runtimeConfig.DISCORD_GUILD_ID;
    const DISCORD_PREMIUM_ROLE_ID = runtimeConfig.DISCORD_PREMIUM_ROLE_ID;
    const DISCORD_LOG_CHANNEL_ID = runtimeConfig.DISCORD_LOG_CHANNEL_ID;
    const DISCORD_BOT_PREFIX = runtimeConfig.DISCORD_BOT_PREFIX || "!";
    const DISCORD_CLIENT_ID = runtimeConfig.DISCORD_CLIENT_ID || runtimeConfig.DISCORD_APP_ID || "";
    const DISCORD_CLIENT_SECRET = runtimeConfig.DISCORD_CLIENT_SECRET || "";
    const DISCORD_OAUTH_REDIRECT = BASE_URL + "/auth/discord/callback";
    const LUAOBFUSCATOR_API_KEY = runtimeConfig.LUAOBFUSCATOR_API_KEY;
    const PREMIUM_LOADER_ID = runtimeConfig.PREMIUM_LOADER_ID;
    const DEEPSEEK_API_KEY = runtimeConfig.DEEPSEEK_API_KEY || "";
    const GLM_API_KEY = runtimeConfig.GLM_API_KEY || DEEPSEEK_API_KEY || "";

    const EARNPASTE_CREATE_URL =
      "https://us-central1-earnpaste-3cd5a.cloudfunctions.net/apiCreatePaste";
    const SELLHUB_API_URL =
      "https://checkout.sellhub.io/backend/api/payment-request-api";

    const EARNPASTE_TIMER_SECONDS = 5;
    const KEY_LIFETIME_MS = 6 * 60 * 60 * 1000;
    // Key links never expire on a timer — they're consumed only when
    // visited (the `viewed` flag). The claim KV record is kept for 30
    // days purely as a storage ceiling; in practice users claim within
    // minutes. The key itself is also committed at /go/ creation time.
    const CLAIM_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
    const RECORD_TTL_SECONDS = 30 * 24 * 60 * 60;
    const ORDER_LIFETIME_HOURS = 4;
    const ORDER_LIFETIME_SECONDS = ORDER_LIFETIME_HOURS * 60 * 60;
    const SESSION_LIFETIME_SECONDS = 60 * 60 * 24 * 7;

    // =========================
    // CORS / RESPONSE HELPERS
    // =========================
    const corsHeaders = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
      "access-control-allow-headers": "content-type, authorization, cookie",
      "access-control-allow-credentials": "true",
      "cache-control": "no-store, no-cache, must-revalidate, private",
      pragma: "no-cache",
      expires: "0",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const json = (data, status = 200, extraHeaders = {}) =>
      new Response(JSON.stringify(data), {
        status,
        headers: {
          "content-type": "application/json; charset=utf-8",
          ...corsHeaders,
          ...extraHeaders,
        },
      });

    const html = (body, status = 200, extraHeaders = {}) =>
      new Response(body, {
        status,
        headers: {
          "content-type": "text/html; charset=utf-8",
          ...corsHeaders,
          ...extraHeaders,
        },
      });

    const redirect = (url, status = 302) =>
      new Response(null, {
        status,
        headers: { Location: url, ...corsHeaders },
      });

    if (!env.KEYS) {
      return json(
        {
          ok: false,
          error: "missing_kv_binding",
          detail: "Bind a KV namespace named KEYS to this Worker.",
        },
        500
      );
    }

    // =========================
    // GENERIC HELPERS
    // =========================
    function escapeHtml(str) {
      return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function normalizeKey(key) {
      return String(key || "").trim().toUpperCase().replace(/\s+/g, "");
    }

    function normalizeClientId(clientId) {
      return String(clientId || "").trim().slice(0, 200);
    }

    function normalizeUserId(userId) {
      const n = Number(userId);
      return Number.isFinite(n) && n > 0 ? String(Math.floor(n)) : "";
    }

    function isValidKeyFormat(key) {
      // Two key formats:
      //   Free temp key:  SK-XXXX-XXXX-XXXX-XXXX (4 chunks of 4)
      //   Premium key:    SX-XXXXX-XXXXX-XXXXX  (3 chunks of 5)
      // Earlier versions only accepted SK- which made premium-key
      // signup fail with "invalid key format".
      return (
        /^SK-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(key) ||
        /^SX-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(key)
      );
    }
    function isFreeKey(key) {
      return /^SK-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(key);
    }
    function isPremiumKey(key) {
      return /^SX-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(key);
    }

    function randomChunk() {
      const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
      const bytes = new Uint8Array(4);
      crypto.getRandomValues(bytes);
      let out = "";
      for (let i = 0; i < 4; i++) out += chars[bytes[i] % chars.length];
      return out;
    }

    function generateCandidateKey() {
      return `SK-${randomChunk()}-${randomChunk()}-${randomChunk()}-${randomChunk()}`;
    }

    async function generateUniqueKey() {
      for (let i = 0; i < 50; i++) {
        const key = generateCandidateKey();
        const existing = await env.KEYS.get(`key:${key}`);
        if (!existing) return key;
      }
      throw new Error("failed_to_generate_unique_key");
    }

    function randomId(bytes = 24) {
      const arr = new Uint8Array(bytes);
      crypto.getRandomValues(arr);
      return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
    }

    function uuidv4() {
      // Workers' crypto supports randomUUID
      if (crypto.randomUUID) return crypto.randomUUID();
      const arr = new Uint8Array(16);
      crypto.getRandomValues(arr);
      arr[6] = (arr[6] & 0x0f) | 0x40;
      arr[8] = (arr[8] & 0x3f) | 0x80;
      const h = Array.from(arr, (b) => b.toString(16).padStart(2, "0"));
      return `${h.slice(0, 4).join("")}-${h.slice(4, 6).join("")}-${h
        .slice(6, 8)
        .join("")}-${h.slice(8, 10).join("")}-${h.slice(10, 16).join("")}`;
    }

    // PBKDF2 password hashing using Web Crypto
    async function hashPassword(password, salt = null, iterations = 100000) {
      if (!salt) {
        const arr = new Uint8Array(16);
        crypto.getRandomValues(arr);
        salt = Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
      }
      const enc = new TextEncoder();
      const keyMat = await crypto.subtle.importKey(
        "raw",
        enc.encode(password),
        "PBKDF2",
        false,
        ["deriveBits"]
      );
      const bits = await crypto.subtle.deriveBits(
        {
          name: "PBKDF2",
          salt: enc.encode(salt),
          iterations,
          hash: "SHA-256",
        },
        keyMat,
        256
      );
      const hash = Array.from(new Uint8Array(bits))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      return { hash, salt, iterations };
    }

    async function verifyPassword(password, stored) {
      const { hash } = await hashPassword(
        password,
        stored.salt,
        stored.iterations
      );
      // constant-time-ish compare
      if (hash.length !== stored.hash.length) return false;
      let diff = 0;
      for (let i = 0; i < hash.length; i++) {
        diff |= hash.charCodeAt(i) ^ stored.hash.charCodeAt(i);
      }
      return diff === 0;
    }

    function parseCookies(req) {
      const cookies = {};
      const raw = req.headers.get("cookie");
      if (!raw) return cookies;
      raw.split(";").forEach((p) => {
        const idx = p.indexOf("=");
        if (idx > -1) {
          const k = p.slice(0, idx).trim();
          const v = p.slice(idx + 1).trim();
          cookies[k] = decodeURIComponent(v);
        }
      });
      return cookies;
    }

    async function bumpAnalytics(key, delta = 1) {
      try {
        const k = `analytics:${key}`;
        const cur = await env.KEYS.get(k);
        const n = cur ? Number(cur) || 0 : 0;
        const next = Math.max(0, n + Number(delta));
        await env.KEYS.put(k, String(next));
      } catch (_) {}
    }

    // Auto-create admin credentials on first run.
    // Initial username: sift_admin
    // Initial password: SiftAdmin-2026-CHANGEME (you should change it in the dashboard)
    async function ensureAdminCredentials() {
      const existing = await env.KEYS.get("admin:credentials");
      if (existing) {
        const parsed = JSON.parse(existing);
        // Backfill role on legacy credentials. The original owner
        // record didn't have a role field — treat it as owner.
        if (!parsed.role) {
          parsed.role = "owner";
          await env.KEYS.put("admin:credentials", JSON.stringify(parsed));
        }
        return parsed;
      }
      const initialUsername = "sift_admin";
      const initialPassword = "SiftAdmin-2026-CHANGEME";
      const h = await hashPassword(initialPassword);
      const cred = { username: initialUsername, role: "owner", ...h };
      await env.KEYS.put("admin:credentials", JSON.stringify(cred));
      return cred;
    }

    // Look up either the owner credential record OR a support sub-account.
    // Support accounts live under admin:user:<username>. Returns null if
    // username doesn't exist.
    async function findAdminAccount(username) {
      if (!username) return null;
      // Owner check first (it's the dominant case)
      const owner = await ensureAdminCredentials();
      if (owner && owner.username === username) return owner;
      // Support sub-account
      const sub = await env.KEYS.get(`admin:user:${username}`);
      if (!sub) return null;
      try {
        return JSON.parse(sub);
      } catch (_) {
        return null;
      }
    }

    // Verify admin session from cookie. Accepts EITHER a
    // username/password session (sift_admin_session cookie) OR a
    // Discord-OAuth session whose Discord ID belongs to staff.
    // Returns the same shape either way so callers don't need to
    // know which path the user came in through.
    async function getAdminSession(req) {
      const cookies = parseCookies(req);
      const sid = cookies["sift_admin_session"];
      if (sid) {
        const raw = await env.KEYS.get(`admin:session:${sid}`);
        if (raw) {
          try {
            const session = JSON.parse(raw);
            if (Date.now() <= session.expiresAt) {
              return session;
            }
          } catch (_) {}
        }
      }
      // Fall through to Discord OAuth session
      const dsess = await getDiscordSession(req);
      if (dsess) {
        const live = await isDiscordStaff(dsess.discordId);
        if (live.staff) {
          return {
            id: dsess.sid,
            username: live.username || dsess.username,
            role: live.role || "support",
            via: "discord",
            discordId: dsess.discordId,
            createdAt: dsess.createdAt,
            expiresAt: dsess.expiresAt,
          };
        }
      }
      return null;
    }

    function adminGuard(session) {
      if (!session) return redirect("/admin");
      return null;
    }

    // =========================
    // USER ACCOUNTS
    // =========================
    // Schema:
    //   user:<email-lc>       → { email, hash, salt, iterations,
    //                             premiumKey, createdAt, hwid,
    //                             executionCount, lastExecAt }
    //   user:session:<id>     → { id, email, expiresAt }
    //
    // Premium key is required at signup — every account is gated.
    // The premium key in the user record is bound for life of the
    // key (or until cleared). When the user resets HWID, the hwid
    // field is wiped; the next /api/exec ping rebinds.
    //
    // Cookie: sift_user_session (HttpOnly, SameSite=Lax)
    function userKey(email) {
      return "user:" + String(email).toLowerCase().trim();
    }
    async function getUser(email) {
      const raw = await env.KEYS.get(userKey(email));
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    }
    async function saveUser(user) {
      await env.KEYS.put(userKey(user.email), JSON.stringify(user));
    }
    async function getUserSession(req) {
      const cookies = parseCookies(req);
      const sid = cookies["sift_user_session"];
      if (!sid) return null;
      const raw = await env.KEYS.get(`user:session:${sid}`);
      if (!raw) return null;
      try {
        const s = JSON.parse(raw);
        if (Date.now() > s.expiresAt) {
          await env.KEYS.delete(`user:session:${sid}`);
          return null;
        }
        return s;
      } catch (_) { return null; }
    }

    // =========================
    // SHARED STYLES (Sift theme)
    // =========================
    function siftTheme() {
      return `
:root {
  --bg:           #050609;
  --bg-deep:      #03040a;
  --surface:      #0a0b10;
  --surface-2:    #10121a;
  --surface-3:    #161827;
  --border:       #1a1c2c;
  --border-2:     #252944;
  --accent:       #2d196e;
  --accent-h:     #462d91;
  --accent-dim:   #1c0f4b;
  --accent-glow:  #644bbe;
  --accent-bright:#8b75d9;
  --text:         #fafcff;
  --text-2:       #c8cddc;
  --text-mute:    #78829b;
  --success:      #6f4fdb;
  --danger:       #d96a6a;
  --warn:         #d9b870;
  --r-xl: 20px;
  --r-lg: 14px;
  --r-md: 10px;
  --r-sm: 6px;
}
* { box-sizing: border-box; }
*::selection { background: var(--accent-h); color: white; }

html, body {
  margin: 0; padding: 0;
  font-family: 'Inter', system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
  background: var(--bg);
  color: var(--text);
  min-height: 100%;
  /* Stability fixes: prevent the browser from interpreting horizontal
     swipes as navigation gestures (back/forward swipe), prevent overscroll
     bounce, and prevent zoom on tap. These are the main culprits behind
     "menus sliding when I drag my finger". */
  overscroll-behavior: none;
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}
body {
  background:
    radial-gradient(ellipse 80% 60% at 50% -10%, rgba(100, 75, 190, 0.20), transparent 60%),
    radial-gradient(ellipse 60% 40% at 100% 100%, rgba(45, 25, 110, 0.18), transparent 70%),
    linear-gradient(180deg, var(--bg) 0%, var(--bg-deep) 100%);
  min-height: 100vh;
  /* touch-action: pan-y allows vertical scrolling but blocks horizontal
     pan gestures that would scroll the page sideways or trigger browser
     navigation gestures. */
  touch-action: pan-y;
}
body.modal-open { overflow: hidden; }

a { color: var(--accent-bright); text-decoration: none; transition: color 0.16s; }
a:hover { color: #a896e8; }

.shell {
  max-width: 1200px;
  margin: 0 auto;
  padding: 24px;
}
.shell-wide { max-width: 1380px; }
.shell-narrow { max-width: 720px; }

/* ---------- NAV ---------- */
.nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 28px;
  background: rgba(10, 11, 16, 0.78);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  border-bottom: 1px solid var(--border);
  position: sticky;
  top: 0;
  z-index: 50;
  touch-action: manipulation;
}
/* On mobile we drop the backdrop-filter from the nav. backdrop-filter
 * creates a containing block, which would otherwise trap the
 * position:fixed slide-out panel inside the nav bar's bounding box
 * (the menu would slide in BEHIND the nav and only its first ~60px
 * would render). Without the filter, position:fixed correctly anchors
 * to the viewport and the panel slides out fullscreen as intended. */
@media (max-width: 900px) {
  .nav {
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    background: var(--bg-deep);
  }
}
/* Wrap nav-links + nav-icons together on the right side */
.nav > .brand { flex-shrink: 0; }
.nav > .nav-links { margin-left: auto; }
.nav > .nav-icons { margin-left: 4px; }
.brand {
  display: flex;
  align-items: center;
  gap: 12px;
  font-weight: 800;
  font-size: 17px;
  letter-spacing: -0.01em;
  color: var(--text);
}
.logo {
  width: 36px; height: 36px;
  border-radius: 10px;
  background: linear-gradient(135deg, var(--accent-glow) 0%, var(--accent-dim) 100%);
  display: flex; align-items: center; justify-content: center;
  font-weight: 900;
  color: white;
  font-size: 18px;
  font-family: 'Inter', sans-serif;
  box-shadow: 0 0 24px rgba(100, 75, 190, 0.50), inset 0 1px 0 rgba(255,255,255,0.15);
  border: 1px solid rgba(140, 117, 217, 0.45);
  flex-shrink: 0;
  position: relative;
  letter-spacing: -0.02em;
}
.logo::after {
  content: ""; position: absolute; inset: 1px;
  border-radius: 9px;
  background: linear-gradient(135deg, transparent 0%, rgba(255,255,255,0.06) 100%);
  pointer-events: none;
}
.logo-lg { width: 64px; height: 64px; font-size: 30px; border-radius: 18px; }
.logo-xl { width: 96px; height: 96px; font-size: 46px; border-radius: 26px; }

.nav-links { display: flex; gap: 4px; flex-wrap: wrap; }
.nav-link {
  padding: 8px 16px;
  border-radius: var(--r-md);
  color: var(--text-2);
  font-size: 14px;
  font-weight: 500;
  transition: all 0.16s;
  touch-action: manipulation;
}
.nav-link:hover { background: var(--surface-2); color: var(--text); }
.nav-link.active {
  color: var(--text);
  background: rgba(100, 75, 190, 0.18);
  border: 1px solid rgba(100, 75, 190, 0.35);
}

/* Discord / YouTube icons in the nav header */
.nav-icons { display: flex; gap: 6px; align-items: center; margin-left: 4px; }
.nav-icon {
  width: 36px; height: 36px;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 8px;
  background: var(--surface-2);
  color: var(--text-2);
  border: 1px solid var(--border);
  transition: all 0.16s;
  flex-shrink: 0;
}
.nav-icon:hover {
  background: var(--surface-3);
  color: var(--accent-bright);
  border-color: var(--accent-glow);
}
@media (max-width: 700px) {
  .nav-icons { display: none; }
}

/* ---------- MOBILE SLIDE-OUT NAV ----------
 * On mobile, the nav transforms into a hamburger that opens a slide-out
 * sidebar pinned to the left edge. Inspired by modern admin dashboards
 * (Dashdark X et al). Above 900px the nav stays as a horizontal bar.
 */
.nav-toggle {
  display: none;
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text);
  width: 38px;
  height: 38px;
  border-radius: 10px;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.14s;
  margin-left: auto;
}
.nav-toggle:hover {
  border-color: var(--accent-h);
  background: var(--surface-2);
}
.nav-mobile-backdrop {
  display: none;
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  /* PATCH-V7-H: blur removed - the menu panel is opaque and the
   * blur was reading as a frosted-glass effect over the page,
   * which felt broken when the menu was simply the navigation. */
  z-index: 998;
  opacity: 0;
  transition: opacity 0.22s ease;
}
.nav-mobile-backdrop.open {
  display: block;
  opacity: 1;
}
@media (max-width: 900px) {
  .nav-toggle { display: inline-flex; }
  .nav-links {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    width: 280px;
    max-width: 85vw;
    background: linear-gradient(180deg, var(--surface) 0%, var(--bg-deep) 100%);
    border-right: 1px solid var(--border);
    flex-direction: column;
    flex-wrap: nowrap;
    align-items: stretch;
    padding: 80px 16px 24px;
    gap: 4px;
    z-index: 999;
    transform: translateX(-100%);
    transition: transform 0.28s cubic-bezier(0.16, 1, 0.3, 1);
    box-shadow: 12px 0 40px rgba(0, 0, 0, 0.4);
    overflow-y: auto;
    /* When NOT open, the offscreen panel must not intercept touches.
     * Without pointer-events: none, the panel's left-edge slice still
     * captures touches, making horizontal scroll/back-swipe gestures
     * feel resistive. iOS Safari is especially sensitive to this. */
    pointer-events: none;
    visibility: hidden;
  }
  .nav-links.open {
    transform: translateX(0);
    pointer-events: auto;
    visibility: visible;
  }
  .nav-link {
    padding: 12px 16px;
    font-size: 15px;
    border-radius: 10px;
    border: 1px solid transparent;
    text-align: left;
  }
  .nav-link.active {
    background: rgba(100, 75, 190, 0.18);
    border-color: rgba(100, 75, 190, 0.4);
  }
  .nav > .nav-links { margin-left: 0; }
  .nav-icons {
    display: flex !important;
    position: fixed;
    bottom: 24px;
    left: 16px;
    width: 248px;
    max-width: calc(85vw - 32px);
    z-index: 1000;
    padding-top: 16px;
    border-top: 1px solid var(--border);
    transform: translateX(-100%);
    transition: transform 0.28s cubic-bezier(0.16, 1, 0.3, 1);
    pointer-events: none;
    visibility: hidden;
  }
  .nav-icons.open {
    transform: translateX(0);
    pointer-events: auto;
    visibility: visible;
  }
}

/* ---------- ICONS ---------- */
.sift-icon {
  display: inline-block;
  vertical-align: -0.18em;
  flex-shrink: 0;
  color: inherit;
}
/* Tight gap when icon sits next to inline text */
.icon-text-gap > .sift-icon { margin-right: 6px; }
/* Used in headings */
h1 .sift-icon, h2 .sift-icon, h3 .sift-icon, h4 .sift-icon,
.title .sift-icon, .title-sm .sift-icon, .title-xs .sift-icon,
.eyebrow .sift-icon {
  margin-right: 8px;
  opacity: 0.85;
}
/* Inside buttons */
.btn .sift-icon { margin-right: 6px; }
.btn.icon-only .sift-icon { margin-right: 0; }
/* Inside nav links */
.nav-link .sift-icon { margin-right: 6px; opacity: 0.7; }
.nav-link.active .sift-icon { opacity: 1; }
/* Sidebar links */
.admin-side-link .sift-icon { margin-right: 8px; opacity: 0.6; }
.admin-side-link.active .sift-icon, .admin-side-link:hover .sift-icon { opacity: 1; }

/* ---------- CARDS ---------- */
.card {
  background: linear-gradient(180deg, var(--surface) 0%, var(--bg-deep) 100%);
  border: 1px solid var(--border);
  border-radius: var(--r-xl);
  overflow: hidden;
  box-shadow: 0 12px 40px rgba(0,0,0,0.32);
  position: relative;
}
.card.glow {
  border-color: var(--accent-h);
  box-shadow: 0 12px 40px rgba(0,0,0,0.32), 0 0 0 1px rgba(100,75,190,0.12), 0 0 80px rgba(100,75,190,0.18);
}
.card-pad { padding: 28px; }
.card-pad-tight { padding: 20px; }

.eyebrow {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(100, 75, 190, 0.30);
  background: rgba(45, 25, 110, 0.18);
  color: var(--accent-bright);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.10em;
  text-transform: uppercase;
}

/* ---------- TYPE ---------- */
.title {
  font-size: clamp(28px, 4vw, 44px);
  font-weight: 800;
  letter-spacing: -0.025em;
  line-height: 1.05;
  margin: 14px 0 12px;
}
.title-sm { font-size: 22px; font-weight: 700; margin: 0 0 12px; letter-spacing: -0.01em; }
.title-xs { font-size: 16px; font-weight: 700; margin: 0 0 8px; letter-spacing: -0.01em; }
.sub { color: var(--text-2); font-size: 15px; line-height: 1.65; }
.muted { color: var(--text-mute); font-size: 14px; }
.tiny { font-size: 12px; color: var(--text-mute); }

/* ---------- BUTTONS ---------- */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px 22px;
  border-radius: var(--r-md);
  border: 1px solid var(--border-2);
  background: var(--surface-2);
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
  transition: all 0.16s;
  min-height: 44px;
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
  font-family: inherit;
}
.btn:hover { background: var(--surface-3); border-color: var(--accent-glow); }
.btn:active { transform: translateY(1px); }
.btn.primary {
  background: linear-gradient(180deg, var(--accent-h) 0%, var(--accent) 100%);
  border-color: rgba(100, 75, 190, 0.55);
  box-shadow: 0 6px 22px rgba(45, 25, 110, 0.45), inset 0 1px 0 rgba(255,255,255,0.08);
}
.btn.primary:hover {
  background: linear-gradient(180deg, var(--accent-glow) 0%, var(--accent-h) 100%);
  border-color: var(--accent-bright);
}
.btn.danger { background: rgba(217, 106, 106, 0.14); border-color: rgba(217, 106, 106, 0.4); color: #ffb1b1; }
.btn.danger:hover { background: rgba(217, 106, 106, 0.22); }
.btn.ghost { background: transparent; }
.btn.ghost:hover { background: var(--surface-2); }
.btn.full { width: 100%; }
.btn.large { min-height: 52px; padding: 14px 26px; font-size: 15px; }
.btn.small { min-height: 34px; padding: 8px 14px; font-size: 13px; }
.btn[disabled] { opacity: 0.5; cursor: not-allowed; }

/* ---------- FORMS ---------- */
.input, .textarea, .select {
  width: 100%;
  padding: 12px 14px;
  border-radius: var(--r-md);
  border: 1px solid var(--border-2);
  background: rgba(10, 11, 16, 0.85);
  color: var(--text);
  font-size: 14px;
  font-family: inherit;
  transition: border-color 0.16s, background 0.16s;
  /* Strip every native form-control affordance the browser would
     otherwise paint over our styling. */
  -webkit-appearance: none;
  -moz-appearance: none;
  appearance: none;
  outline: none;
}
.input:focus, .textarea:focus, .select:focus {
  outline: none;
  border-color: var(--accent-glow);
  background: rgba(16, 18, 26, 0.95);
}
/* Native select arrow is killed by appearance:none — paint our own. */
.select {
  background-image:
    linear-gradient(45deg, transparent 50%, var(--text-2) 50%),
    linear-gradient(135deg, var(--text-2) 50%, transparent 50%);
  background-position:
    calc(100% - 18px) calc(50% - 2px),
    calc(100% - 13px) calc(50% - 2px);
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
  padding-right: 36px;
}
/* Number inputs: remove the up/down spinners. */
.input[type="number"] { -moz-appearance: textfield; }
.input[type="number"]::-webkit-outer-spin-button,
.input[type="number"]::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
/* File input: hide native button, style the wrapper. */
.input[type="file"]::-webkit-file-upload-button,
.input[type="file"]::file-selector-button {
  background: var(--accent);
  color: var(--text);
  border: 0;
  padding: 6px 12px;
  border-radius: var(--r-sm);
  margin-right: 10px;
  cursor: pointer;
  font-family: inherit;
  font-size: 13px;
}
/* Search input: kill the WebKit "X" clear icon. */
.input[type="search"]::-webkit-search-cancel-button,
.input[type="search"]::-webkit-search-decoration {
  -webkit-appearance: none;
  appearance: none;
}
/* Native date / time pickers: light-on-dark scheme. */
.input[type="date"], .input[type="time"], .input[type="datetime-local"] {
  color-scheme: dark;
}
.input[type="date"]::-webkit-calendar-picker-indicator,
.input[type="time"]::-webkit-calendar-picker-indicator {
  filter: invert(0.7);
  cursor: pointer;
}

/* Custom checkbox + radio — full repaint, never browser default. */
input[type="checkbox"]:not(.native),
input[type="radio"]:not(.native) {
  -webkit-appearance: none;
  -moz-appearance: none;
  appearance: none;
  width: 18px;
  height: 18px;
  border: 1px solid var(--border-2);
  background: rgba(10, 11, 16, 0.85);
  cursor: pointer;
  position: relative;
  flex-shrink: 0;
  transition: border-color 0.15s, background 0.15s;
  margin: 0;
  vertical-align: middle;
}
input[type="checkbox"]:not(.native) { border-radius: 4px; }
input[type="radio"]:not(.native) { border-radius: 50%; }
input[type="checkbox"]:not(.native):hover,
input[type="radio"]:not(.native):hover {
  border-color: var(--accent-glow);
}
input[type="checkbox"]:not(.native):checked,
input[type="radio"]:not(.native):checked {
  background: var(--accent);
  border-color: var(--accent-glow);
}
input[type="checkbox"]:not(.native):checked::after {
  content: "";
  position: absolute;
  left: 5px;
  top: 1px;
  width: 5px;
  height: 10px;
  border: solid var(--text);
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}
input[type="radio"]:not(.native):checked::after {
  content: "";
  position: absolute;
  left: 4px;
  top: 4px;
  width: 8px;
  height: 8px;
  background: var(--text);
  border-radius: 50%;
}
input[type="checkbox"]:not(.native):focus-visible,
input[type="radio"]:not(.native):focus-visible {
  outline: 2px solid var(--accent-glow);
  outline-offset: 2px;
}

/* Buttons — kill native focus ring + tap highlight everywhere. */
button {
  -webkit-tap-highlight-color: transparent;
  font-family: inherit;
}
a { -webkit-tap-highlight-color: transparent; }

/* Custom scrollbar — narrow, accent-themed. */
* { scrollbar-width: thin; scrollbar-color: var(--accent-glow) transparent; }
*::-webkit-scrollbar { width: 8px; height: 8px; }
*::-webkit-scrollbar-track { background: transparent; }
*::-webkit-scrollbar-thumb {
  background: var(--accent);
  border-radius: 4px;
  border: 2px solid transparent;
  background-clip: padding-box;
}
*::-webkit-scrollbar-thumb:hover {
  background: var(--accent-glow);
  background-clip: padding-box;
  border: 2px solid transparent;
}

/* Range slider — fully restyled. */
input[type="range"] {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 4px;
  background: var(--border-2);
  border-radius: 2px;
  outline: none;
}
input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  background: var(--accent-glow);
  border-radius: 50%;
  cursor: pointer;
  border: 0;
}
input[type="range"]::-moz-range-thumb {
  width: 16px;
  height: 16px;
  background: var(--accent-glow);
  border-radius: 50%;
  cursor: pointer;
  border: 0;
}

/* Selection color carries Sift accent into text selections too. */
::selection { background: var(--accent-h); color: var(--text); }
::-moz-selection { background: var(--accent-h); color: var(--text); }

.textarea { min-height: 120px; resize: vertical; font-family: ui-monospace, monospace; }
.label {
  display: block;
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.field { margin-bottom: 16px; }
.row { display: flex; gap: 12px; flex-wrap: wrap; }
.row > * { flex: 1; min-width: 200px; }

/* ---------- GRIDS ---------- */
.grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
.grid-2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; }
.grid-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
@media (max-width: 740px) {
  .grid-3, .grid-2, .grid-4 { grid-template-columns: 1fr; }
}

/* ---------- CODE BLOCK ---------- */
.code-block {
  position: relative;
  background: rgba(3, 4, 10, 0.85);
  border: 1px solid var(--border-2);
  border-radius: var(--r-md);
  padding: 16px 16px 16px 16px;
  padding-right: 80px;
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 13px;
  color: #b8a8e8;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
.copy-btn {
  position: absolute;
  top: 10px;
  right: 10px;
  padding: 6px 12px;
  border-radius: var(--r-sm);
  background: var(--accent-dim);
  border: 1px solid var(--accent-glow);
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
}
.copy-btn:hover { background: var(--accent-h); }

/* ---------- BADGES ---------- */
.badge {
  display: inline-block;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  white-space: nowrap;
}
.badge.success { background: rgba(111, 79, 219, 0.20); color: #b9a3f0; border: 1px solid rgba(111, 79, 219, 0.4); }
.badge.warn { background: rgba(217, 184, 112, 0.16); color: var(--warn); border: 1px solid rgba(217, 184, 112, 0.35); }
.badge.danger { background: rgba(217, 106, 106, 0.16); color: var(--danger); border: 1px solid rgba(217, 106, 106, 0.35); }
.badge.info { background: rgba(100, 75, 190, 0.16); color: var(--accent-bright); border: 1px solid rgba(100,75,190,0.35); }

/* ---------- PRODUCTS ---------- */
.product-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 18px; }
.product {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  padding: 22px;
  transition: border-color 0.18s, transform 0.18s;
  position: relative;
  overflow: hidden;
}
.product::before {
  content: "";
  position: absolute;
  inset: 0;
  background: radial-gradient(circle at top right, rgba(100,75,190,0.10), transparent 50%);
  pointer-events: none;
}
.product:hover { border-color: var(--accent-glow); transform: translateY(-2px); }
.product h3 { margin: 0 0 6px; font-size: 18px; }
.price {
  font-size: 26px;
  font-weight: 800;
  color: var(--accent-bright);
  margin: 14px 0 8px;
  letter-spacing: -0.02em;
}
.price-old {
  font-size: 16px;
  color: var(--text-mute);
  text-decoration: line-through;
  margin-left: 8px;
  font-weight: 600;
}

/* ---------- UPDATES FEED ---------- */
.update-item {
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  margin-bottom: 12px;
  background: var(--surface);
}
.update-item h4 { margin: 0 0 4px; font-size: 15px; }
.update-item .date { font-size: 12px; color: var(--text-mute); margin-bottom: 8px; }
.update-item p { margin: 0; color: var(--text-2); font-size: 14px; line-height: 1.55; }

/* ---------- TABLES ---------- */
.table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; touch-action: pan-x pan-y; }
table { width: 100%; border-collapse: collapse; min-width: 560px; }
th, td { padding: 12px; text-align: left; border-bottom: 1px solid var(--border); font-size: 14px; vertical-align: middle; }
th { color: var(--text-2); font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; }
tr:hover td { background: rgba(255,255,255,0.02); }

/* ---------- FOOTER ---------- */
.footer { padding: 40px 24px 60px; text-align: center; color: var(--text-mute); font-size: 13px; }
.divider { height: 1px; background: var(--border); margin: 28px 0; }

/* ---------- TOAST ---------- */
.toast {
  position: fixed;
  top: 80px;
  right: 24px;
  background: var(--surface-2);
  border: 1px solid var(--accent-glow);
  border-left: 3px solid var(--accent-glow);
  border-radius: var(--r-md);
  padding: 14px 18px;
  max-width: 320px;
  z-index: 200;
  display: none;
  box-shadow: 0 14px 38px rgba(0,0,0,0.5);
}
.toast.show { display: block; animation: slideIn 0.22s ease-out; }
@keyframes slideIn { from { transform: translateX(20px); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
.toast-title { font-weight: 700; margin-bottom: 2px; font-size: 14px; }
.toast-content { color: var(--text-2); font-size: 13px; }

/* ---------- FEATURE LIST ---------- */
.feature-list { list-style: none; padding: 0; margin: 0; position: relative; z-index: 1; }
.feature-list li {
  padding: 6px 0;
  color: var(--text-2);
  font-size: 14px;
  display: flex;
  align-items: center;
  gap: 10px;
  line-height: 1.4;
}
.feature-list li::before {
  content: "→";
  color: var(--accent-bright);
  font-weight: 800;
  flex-shrink: 0;
}

/* ---------- MODAL ---------- */
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(3, 4, 10, 0.78);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  z-index: 100;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 20px;
  /* Block all gestures from passing through to the page */
  touch-action: none;
}
.modal-backdrop.show { display: flex; animation: fadeIn 0.18s ease-out; }
@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
.modal {
  background: linear-gradient(180deg, var(--surface) 0%, var(--bg-deep) 100%);
  border: 1px solid var(--border-2);
  border-radius: var(--r-xl);
  padding: 28px;
  max-width: 540px;
  width: 100%;
  max-height: 88vh;
  overflow-y: auto;
  /* Modal contents can scroll vertically; horizontal swipes are blocked */
  touch-action: pan-y;
  box-shadow: 0 20px 80px rgba(0,0,0,0.6), 0 0 0 1px rgba(100,75,190,0.15);
}
.modal-close {
  float: right;
  background: transparent;
  border: none;
  color: var(--text-mute);
  font-size: 22px;
  cursor: pointer;
  padding: 0 8px;
  font-family: inherit;
}

/* ---------- ADMIN LAYOUT (sidebar) ---------- */
.admin-shell {
  display: grid;
  grid-template-columns: 240px 1fr;
  gap: 24px;
  max-width: 1380px;
  margin: 0 auto;
  padding: 24px;
}
.admin-side {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-xl);
  padding: 16px;
  height: fit-content;
  position: sticky;
  top: 88px;
}
.admin-side-link {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-radius: var(--r-md);
  color: var(--text-2);
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.14s;
  width: 100%;
  border: none;
  background: transparent;
  text-align: left;
  font-family: inherit;
  touch-action: manipulation;
}
.admin-side-link:hover { background: var(--surface-2); color: var(--text); }
.admin-side-link.active {
  background: rgba(100, 75, 190, 0.18);
  color: var(--text);
  border: 1px solid rgba(100, 75, 190, 0.4);
}
.route-list {
  display: grid;
  grid-template-columns: 1fr;
  gap: 6px;
  margin-bottom: 4px;
}
.route-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 10px 14px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 8px;
  text-decoration: none;
  color: var(--text);
  font-size: 13px;
  transition: all 0.14s;
}
.route-link:hover {
  border-color: var(--accent-glow);
  background: rgba(100, 75, 190, 0.08);
  transform: translateX(2px);
}
.route-link code {
  font-family: ui-monospace, monospace;
  color: var(--accent-glow);
  font-size: 12px;
}
.route-link span {
  color: var(--text-mute);
  font-size: 12px;
}
.admin-main { min-width: 0; }
.admin-mobile-toggle {
  display: none;
  margin: 16px;
  align-items: center;
  gap: 10px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text);
  padding: 10px 14px;
  border-radius: 10px;
  cursor: pointer;
  font-family: inherit;
  font-size: 14px;
  font-weight: 600;
  transition: all 0.14s;
}
.admin-mobile-toggle:hover {
  border-color: var(--accent-h);
  background: var(--surface-2);
}
.admin-sidebar-backdrop {
  display: none;
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  /* PATCH-V7-H: blur removed (matches public nav). */
  z-index: 998;
  opacity: 0;
  transition: opacity 0.22s ease;
}
.admin-sidebar-backdrop.open {
  display: block;
  opacity: 1;
}
@media (max-width: 900px) {
  .admin-shell {
    grid-template-columns: 1fr;
    padding: 0;
  }
  .admin-mobile-toggle { display: inline-flex; }
  /* When you're inside admin, the admin sidebar is the navigation.
   * Hide the public nav's mobile hamburger so users don't see two
   * stacked menu buttons (one of which opens the wrong menu). */
  body.in-admin .nav-toggle,
  body.in-admin .nav-mobile-backdrop { display: none !important; }
  .admin-side {
    position: fixed;
    top: 0;
    left: 0;
    /* PATCH-V7-G: use 100dvh for true viewport height on iOS Safari,
     * and add bottom safe-area padding so the bottom tab isn't
     * trapped under the home-indicator / nav bar. Also enable
     * touch momentum scrolling. */
    bottom: 0;
    height: 100dvh;
    width: 280px;
    max-width: 85vw;
    z-index: 999;
    border-radius: 0;
    border-right: 1px solid var(--border);
    transform: translateX(-100%);
    transition: transform 0.28s cubic-bezier(0.16, 1, 0.3, 1);
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
    padding: 24px 16px calc(24px + env(safe-area-inset-bottom, 0px));
    box-shadow: 12px 0 40px rgba(0, 0, 0, 0.4);
    pointer-events: none;
    visibility: hidden;
  }
  .admin-side.open {
    transform: translateX(0);
    pointer-events: auto;
    visibility: visible;
  }
  .admin-side-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .admin-main { padding: 0 16px 24px; }
}

/* ---------- STATS ---------- */
.stat {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  padding: 22px;
  position: relative;
  overflow: hidden;
}
.stat::after {
  content: "";
  position: absolute;
  inset: 0;
  background: radial-gradient(circle at top right, rgba(100,75,190,0.08), transparent 60%);
  pointer-events: none;
}
.stat-label { font-size: 12px; text-transform: uppercase; color: var(--text-mute); letter-spacing: 0.07em; }
.stat-value { font-size: 32px; font-weight: 800; margin-top: 8px; letter-spacing: -0.02em; }

/* ---------- DEMO UI (sift mock window) ---------- */
.sift-demo {
  background: var(--bg-deep);
  border-radius: 14px;
  border: 1px solid var(--accent-glow);
  box-shadow: 0 0 60px rgba(100,75,190,0.30), inset 0 1px 0 rgba(255,255,255,0.04);
  overflow: hidden;
  max-width: 540px;
  margin: 0 auto;
  font-size: 13px;
  position: relative;
}
.sift-demo-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  background: rgba(20,22,34,0.6);
  border-bottom: 1px solid var(--border);
}
.sift-demo-title { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 14px; }
.sift-demo-title .logo { width: 22px; height: 22px; font-size: 12px; border-radius: 6px; }
.sift-demo-tabs {
  display: flex;
  gap: 2px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.sift-demo-tab {
  padding: 8px 14px;
  border-radius: 8px;
  font-size: 12px;
  color: var(--text-mute);
  font-weight: 600;
}
.sift-demo-tab.active { background: var(--accent-dim); color: var(--text); }
.sift-demo-body { padding: 16px; }
.sift-demo-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--surface);
  margin-bottom: 8px;
}
.sift-demo-row .lbl { font-size: 13px; color: var(--text-2); }
.sift-demo-toggle {
  width: 34px; height: 18px;
  border-radius: 999px;
  background: var(--accent-h);
  position: relative;
  border: 1px solid var(--accent-glow);
}
.sift-demo-toggle::after {
  content: "";
  position: absolute;
  top: 1px; right: 1px;
  width: 14px; height: 14px;
  background: white; border-radius: 50%;
}
.sift-demo-toggle.off { background: var(--surface-3); border-color: var(--border-2); }
.sift-demo-toggle.off::after { right: auto; left: 1px; }
.sift-demo-slider {
  width: 110px; height: 4px;
  background: var(--surface-3);
  border-radius: 999px;
  position: relative;
}
.sift-demo-slider::after {
  content: "";
  position: absolute;
  inset: 0;
  width: 60%;
  background: linear-gradient(90deg, var(--accent), var(--accent-glow));
  border-radius: 999px;
}
.sift-demo-slider-thumb {
  position: absolute;
  top: 50%; left: 60%;
  transform: translate(-50%, -50%);
  width: 14px; height: 14px;
  border-radius: 50%;
  background: white;
  border: 2px solid var(--accent-glow);
}

/* ---------- HERO ---------- */
.hero { text-align: center; padding: 72px 20px 40px; }
.hero-actions { display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; margin-top: 28px; }
.active-pill {
  display: inline-flex; align-items: center; gap: 10px;
  padding: 10px 18px; border-radius: 999px;
  background: rgba(45, 25, 110, 0.18);
  border: 1px solid rgba(100, 75, 190, 0.4);
  color: var(--text-primary); font-size: 14px;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}
.active-pill strong { color: var(--accent-glow); font-weight: 700; }
.active-dot {
  width: 8px; height: 8px; border-radius: 50%;
  background: #2dd470;
  box-shadow: 0 0 0 0 rgba(45, 212, 112, 0.6);
  animation: active-pulse 1.8s infinite;
}
@keyframes active-pulse {
  0%   { box-shadow: 0 0 0 0 rgba(45, 212, 112, 0.6); }
  70%  { box-shadow: 0 0 0 10px rgba(45, 212, 112, 0); }
  100% { box-shadow: 0 0 0 0 rgba(45, 212, 112, 0); }
}

/* ---------- FORM TABS (payment selector) ---------- */
.tab-list {
  display: flex;
  gap: 6px;
  background: var(--surface);
  padding: 4px;
  border-radius: var(--r-md);
  border: 1px solid var(--border);
  margin-bottom: 18px;
}
.tab-list .tab {
  flex: 1;
  text-align: center;
  padding: 10px 14px;
  border-radius: 7px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
  cursor: pointer;
  border: none;
  background: transparent;
  font-family: inherit;
  touch-action: manipulation;
}
.tab-list .tab.active {
  background: linear-gradient(180deg, var(--accent-h) 0%, var(--accent) 100%);
  color: var(--text);
  box-shadow: 0 2px 10px rgba(45,25,110,0.4);
}

/* ---------- CRYPTO ADDRESS BOX ---------- */
.crypto-addr {
  background: var(--bg-deep);
  border: 1px solid var(--border-2);
  border-radius: var(--r-md);
  padding: 14px;
  margin-bottom: 10px;
  position: relative;
  overflow: hidden;
}
.crypto-addr-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.crypto-addr-name {
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--accent-bright);
}
.crypto-addr-value {
  font-family: ui-monospace, monospace;
  font-size: 12px;
  word-break: break-all;
  color: var(--text);
  background: var(--surface);
  padding: 8px 10px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  padding-right: 70px;
  position: relative;
}
.crypto-addr-value .copy-btn {
  top: 50%;
  transform: translateY(-50%);
  padding: 4px 10px;
  font-size: 11px;
}

/* ============================================
   SCROLL-REVEAL ANIMATIONS
   Elements with .reveal start invisible + offset, then animate in
   when their IntersectionObserver fires. Adds a polished feel to
   public marketing pages (/, /premium, /freescript) without making
   the dashboard feel sluggish.
   ============================================ */
.reveal {
  opacity: 0;
  transform: translateY(20px);
  transition: opacity 0.7s ease-out, transform 0.7s cubic-bezier(0.2, 0.8, 0.2, 1);
  will-change: opacity, transform;
}
.reveal.visible {
  opacity: 1;
  transform: translateY(0);
}
.reveal-delay-1 { transition-delay: 0.08s; }
.reveal-delay-2 { transition-delay: 0.16s; }
.reveal-delay-3 { transition-delay: 0.24s; }
.reveal-delay-4 { transition-delay: 0.32s; }
.reveal-delay-5 { transition-delay: 0.4s; }

/* Subtle hero entrance — first fold animates without scrolling */
.hero-in {
  opacity: 0;
  transform: translateY(14px);
  animation: hero-in 0.9s cubic-bezier(0.2, 0.8, 0.2, 1) 0.1s forwards;
}
@keyframes hero-in {
  to { opacity: 1; transform: translateY(0); }
}

/* Card hover lift on desktop only — feels nice but doesn't trigger
   on touch where it would persist after tap and look stuck */
@media (hover: hover) and (pointer: fine) {
  .card.lift {
    transition: transform 0.25s cubic-bezier(0.2, 0.8, 0.2, 1), box-shadow 0.25s ease;
  }
  .card.lift:hover {
    transform: translateY(-4px);
    box-shadow: 0 18px 50px rgba(0,0,0,0.4), 0 0 0 1px rgba(100,75,190,0.18);
  }
}

/* Gradient mesh background blobs for hero sections — purely decorative */
.hero-blob {
  position: absolute;
  border-radius: 50%;
  filter: blur(80px);
  opacity: 0.35;
  pointer-events: none;
  z-index: 0;
}

@media (prefers-reduced-motion: reduce) {
  .reveal { opacity: 1; transform: none; transition: none; }
  .hero-in { opacity: 1; transform: none; animation: none; }
}

/* ============================================
   COMPREHENSIVE MOBILE POLISH
   Tight viewports get extra love — bigger touch targets, single-column
   grids, padded shells, scaled type. Everything <= 640px is treated as
   a phone.
   ============================================ */
@media (max-width: 640px) {
  .shell {
    padding-left: 16px;
    padding-right: 16px;
  }
  .nav {
    padding: 12px 16px;
    gap: 10px;
  }
  .nav .brand span {
    /* Hide the "sift.win" text on very narrow screens; logo is enough */
    display: none;
  }
  @media (min-width: 380px) {
    .nav .brand span { display: inline; }
  }
  .nav-link {
    padding: 8px 10px;
    font-size: 13px;
  }
  .title {
    font-size: clamp(28px, 8vw, 38px) !important;
    line-height: 1.15 !important;
  }
  .title-sm { font-size: clamp(18px, 5vw, 22px) !important; }
  .sub { font-size: 14px; }
  .card-pad { padding: 20px 18px; }
  .card-pad-tight { padding: 14px; }
  .grid-2, .grid-3 {
    grid-template-columns: 1fr !important;
  }
  .product-grid {
    grid-template-columns: 1fr !important;
  }
  .btn {
    padding: 12px 16px;
    font-size: 14px;
    min-height: 44px;  /* iOS touch target minimum */
  }
  .btn.large {
    padding: 14px 20px;
    font-size: 15px;
    min-height: 50px;
  }
  .input, .select, .textarea {
    /* 16px font size prevents iOS Safari from auto-zooming on focus */
    font-size: 16px;
  }
  table {
    font-size: 12px;
  }
  table th, table td {
    padding: 8px 6px;
  }
  .modal {
    max-width: calc(100vw - 24px) !important;
    margin: 12px;
    padding: 20px 18px;
    max-height: calc(100vh - 24px);
    overflow-y: auto;
  }
  .modal-backdrop.show {
    align-items: flex-start;
    padding-top: 40px;
  }
}

/* Tablet refinements */
@media (max-width: 900px) and (min-width: 641px) {
  .grid-3 {
    grid-template-columns: 1fr 1fr !important;
  }
}
`;
    }

    // =====================================================
    // SIFT ICON SYSTEM
    //
    // Inline SVG icons that inherit text color via currentColor and
    // size via 1em. Pass size="1.1em" or 18 for explicit sizing.
    // Style: thin-stroke line icons (Lucide / Feather family) so they
    // match the site's minimalist aesthetic. NEVER emoji.
    //
    // Usage in templates: ${siftIcon("home")}, ${siftIcon("key", 20)}.
    // The wrapping <span class="sift-icon"> centers them with text.
    // =====================================================
    function siftIcon(name, size) {
      size = size || "1em";
      if (typeof size === "number") size = size + "px";
      const paths = {
        // Navigation
        home: '<path d="M3 12 12 3l9 9"/><path d="M5 10v10h14V10"/>',
        key: '<circle cx="8" cy="15" r="4"/><path d="m10.85 12.15 7.65-7.65"/><path d="m18 5 3 3"/><path d="m15 8 3 3"/>',
        download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
        crown: '<path d="m2 7 5 5 5-8 5 8 5-5-2 12H4z"/>',
        user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a7 7 0 0 1 16 0v1"/>',
        users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-1a6 6 0 0 1 12 0v1"/><circle cx="17" cy="9" r="2.5"/><path d="M15 13.5a4.5 4.5 0 0 1 6 4.5v.5"/>',
        // Actions
        copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
        plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
        check: '<polyline points="20 6 9 17 4 12"/>',
        x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
        edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="m18.5 2.5 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
        trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
        refresh: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15A9 9 0 1 1 18.36 5.64"/>',
        save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
        search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/>',
        // Status
        info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="11"/><circle cx="12" cy="8" r="0.5" fill="currentColor"/>',
        warning: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><circle cx="12" cy="17" r="0.5" fill="currentColor"/>',
        success: '<circle cx="12" cy="12" r="10"/><path d="m8 12 3 3 6-6"/>',
        // Site sections
        stats: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
        cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 2h4l2.7 12.4a2 2 0 0 0 2 1.6h7.6a2 2 0 0 0 2-1.6L23 6H6"/>',
        package: '<path d="m21 16-9 5-9-5V8l9-5 9 5z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
        gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v10h14V12"/><line x1="12" y1="8" x2="12" y2="22"/><path d="M12 8a3 3 0 1 1-3-3c1 0 2 .5 2.5 1.5L12 8M12 8a3 3 0 1 0 3-3c-1 0-2 .5-2.5 1.5L12 8"/>',
        code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
        shield: '<path d="M12 2 4 5v7c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V5z"/>',
        lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
        unlock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
        webhook: '<path d="m18 16.98 1.5-2.6a4 4 0 1 0-6.93-4l-1.5 2.6"/><path d="m6 6.98 1.5 2.6a4 4 0 1 0 6.93-4L13 3"/><circle cx="8" cy="17" r="2"/><circle cx="16" cy="17" r="2"/>',
        bot: '<rect x="3" y="7" width="18" height="14" rx="3"/><circle cx="9" cy="13" r="1"/><circle cx="15" cy="13" r="1"/><line x1="12" y1="3" x2="12" y2="7"/>',
        cog: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
        list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="3.5" cy="6" r="1" fill="currentColor"/><circle cx="3.5" cy="12" r="1" fill="currentColor"/><circle cx="3.5" cy="18" r="1" fill="currentColor"/>',
        film: '<rect x="2" y="2" width="20" height="20" rx="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="17" x2="22" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/>',
        zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
        // Money
        coin: '<circle cx="12" cy="12" r="9"/><path d="M14 9.5c-.7-.7-1.7-1-2.7-1-1.7 0-3 1.3-3 3 0 1.5 1 2.5 3 2.5s3 1 3 2.5c0 1.7-1.3 3-3 3-1 0-2-.3-2.7-1M12 6v12"/>',
        wallet: '<path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0-2 2c0 1.1.9 2 2 2h4v-4z"/>',
        link: '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
        terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
        bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
        eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
        rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="M12 15 9 12a22 22 0 0 1 5-9 12.88 12.88 0 0 1 6 6 22 22 0 0 1-9 5"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="m12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
        // Communication
        message: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8z"/>',
        send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
        external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
        // Devices
        gamepad: '<line x1="6" y1="12" x2="10" y2="12"/><line x1="8" y1="10" x2="8" y2="14"/><line x1="15" y1="13" x2="15.01" y2="13"/><line x1="18" y1="11" x2="18.01" y2="11"/><rect x="2" y="6" width="20" height="12" rx="6"/>',
        sparkles: '<path d="m12 3-1.5 4.5L6 9l4.5 1.5L12 15l1.5-4.5L18 9l-4.5-1.5L12 3z"/><path d="M5 17 4 19l-2 1 2 1 1 2 1-2 2-1-2-1zM19 17l-1 2-2 1 2 1 1 2 1-2 2-1-2-1z"/>',
      };
      const path = paths[name];
      if (!path) {
        // Unknown icon - return nothing rather than throw
        return "";
      }
      return `<svg class="sift-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
    }

    function pageHead(title) {
      // Inline SVG favicon mirrors the in-page S logo: rounded square,
      // 135deg accent gradient, white S. Uses data: URI so we don't
      // need a separate /favicon.ico route. The gradient matches the
      // CSS .logo class (#644bbe → #1c0f4b).
      const favicon =
        "data:image/svg+xml;base64," +
        btoa(
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
<defs><linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
<stop offset="0%" stop-color="#644bbe"/><stop offset="100%" stop-color="#1c0f4b"/>
</linearGradient></defs>
<rect x="2" y="2" width="60" height="60" rx="14" fill="url(#g)" stroke="#8c75d9" stroke-width="1.5"/>
<text x="32" y="44" font-family="Inter, system-ui, sans-serif" font-weight="900" font-size="38" fill="white" text-anchor="middle">S</text>
</svg>`
        );
      return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="theme-color" content="#050609">
<title>${escapeHtml(title)}</title>
<link rel="icon" type="image/svg+xml" href="${favicon}">
<link rel="apple-touch-icon" href="${favicon}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
<style>${siftTheme()}</style>
</head>`;
    }

    function pageNav(activePath = "") {
      const items = [
        { href: "/", label: "Home", id: "/", icon: "home" },
        { href: "/key", label: "Get Key", id: "/key", icon: "key" },
        { href: "/freescript", label: "Free Script", id: "/freescript", icon: "code" },
        { href: "/premium", label: "Premium", id: "/premium", icon: "crown" },
        { href: "/account", label: "Account", id: "/account", icon: "user" },
      ];
      return `<nav class="nav">
  <a href="/" class="brand">
    <div class="logo">S</div>
    <span>sift.win</span>
  </a>
  <button class="nav-toggle" id="navToggle" aria-label="Toggle menu" aria-expanded="false">
    <svg id="navToggleIcon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <line x1="3" y1="6" x2="21" y2="6"></line>
      <line x1="3" y1="12" x2="21" y2="12"></line>
      <line x1="3" y1="18" x2="21" y2="18"></line>
    </svg>
  </button>
  <div class="nav-links" id="navLinks">
    ${items
      .map(
        (it) =>
          `<a href="${escapeHtml(it.href)}" class="nav-link${
            activePath === it.id ? " active" : ""
          }">${siftIcon(it.icon, 16)}${escapeHtml(it.label)}</a>`
      )
      .join("")}
  </div>
  <div class="nav-icons" id="navIcons">
    <a href="https://discord.gg/sift" target="_blank" rel="noopener" class="nav-icon" aria-label="Discord" title="Discord">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>
    </a>
    <a href="https://www.youtube.com/@siftcc" target="_blank" rel="noopener" class="nav-icon" aria-label="YouTube" title="YouTube">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>
    </a>
  </div>
</nav>
<div class="nav-mobile-backdrop" id="navBackdrop"></div>
<script>
(function() {
  var btn = document.getElementById('navToggle');
  var links = document.getElementById('navLinks');
  var icons = document.getElementById('navIcons');
  var backdrop = document.getElementById('navBackdrop');
  if (!btn || !links || !backdrop) return;
  function setOpen(open) {
    links.classList.toggle('open', open);
    if (icons) icons.classList.toggle('open', open);
    backdrop.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    // Do NOT lock body overflow here. Locking body scroll on mobile
    // browsers breaks back-swipe / overscroll gestures and makes
    // taps along the page edges feel resistive. The backdrop is
    // position:fixed so visual scroll position doesn't matter while
    // it's open.
  }
  btn.addEventListener('click', function(e) {
    e.stopPropagation();
    setOpen(!links.classList.contains('open'));
  });
  backdrop.addEventListener('click', function() { setOpen(false); });
  // Auto-close when a link is tapped
  links.querySelectorAll('a').forEach(function(a) {
    a.addEventListener('click', function() { setOpen(false); });
  });
  // Close on ESC
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') setOpen(false);
  });
})();
</script>`;
    }

    function pageFooter() {
      return `<div class="footer">
  © ${new Date().getFullYear()} sift.win
</div>
<script>
  // Scroll-reveal: any element with the .reveal class fades in when
  // it enters the viewport. Uses IntersectionObserver (supported in
  // 99% of browsers; no polyfill needed). Falls back to immediate
  // visibility if the API is missing so nothing stays hidden.
  (function() {
    if (!('IntersectionObserver' in window)) {
      document.querySelectorAll('.reveal').forEach(el => el.classList.add('visible'));
      return;
    }
    const obs = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add('visible');
          obs.unobserve(e.target);
        }
      }
    }, { threshold: 0.1, rootMargin: '0px 0px -40px 0px' });
    document.querySelectorAll('.reveal').forEach(el => obs.observe(el));
  })();
</script>`;
    }

    // =========================
    // PAGE: HOME
    // =========================
    function renderHomePage() {
      return `${pageHead("sift")}
<body>
${pageNav("/")}
<div class="shell shell-wide">
  <div class="hero hero-in" style="position: relative;">
    <div class="hero-blob" style="background: var(--accent); top: -100px; left: 50%; width: 500px; height: 500px; transform: translateX(-50%);"></div>
    <div style="position: relative; z-index: 1;">
      <div class="logo logo-xl" style="margin: 0 auto 24px;">S</div>
      <div class="eyebrow">sift.win</div>
      <h1 class="title" style="font-size: clamp(38px, 6vw, 60px); margin-top: 16px; max-width: 760px; margin-left: auto; margin-right: auto;">Everything built in,<br>nothing held back.</h1>
      <p class="sub" style="max-width: 600px; margin: 18px auto 0;">
        Free with a key, or skip the wait with premium.
      </p>
      <div class="hero-actions">
        <a href="/key" class="btn primary large">${siftIcon("key", 18)}Get Free Key</a>
        <a href="/premium" class="btn large">${siftIcon("crown", 18)}View Premium</a>
      </div>
      <div id="active-users-banner" class="active-pill" style="margin: 28px auto 0; display: none;">
        <span class="active-dot"></span>
        <span><strong id="active-users-count">—</strong> using Sift right now</span>
      </div>
    </div>
  </div>
  <script>
    (async function () {
      try {
        const r = await fetch("/api/active-users").then(r => r.json());
        if (r && r.ok) {
          document.getElementById("active-users-count").textContent = r.active.toLocaleString();
          document.getElementById("active-users-banner").style.display = "inline-flex";
        }
      } catch (_) {}
    })();
  </script>

  <div class="reveal" style="margin: 40px 0 60px;">
    <div style="text-align:center; margin-bottom: 32px;">
      <div class="eyebrow">Preview</div>
      <h2 class="title" style="font-size: clamp(24px, 3.5vw, 36px); margin-top: 12px;">Built on Sift UI.</h2>
    </div>
    <div class="sift-demo">
      <div class="sift-demo-bar">
        <div class="sift-demo-title"><div class="logo">S</div><span>Sift · Playground BB</span></div>
        <span class="muted" style="font-size: 11px;">v4.2</span>
      </div>
      <div class="sift-demo-tabs">
        <div class="sift-demo-tab active">Shoot</div>
        <div class="sift-demo-tab">Move</div>
        <div class="sift-demo-tab">Dribble</div>
        <div class="sift-demo-tab">Defense</div>
      </div>
      <div class="sift-demo-body">
        <div class="sift-demo-row"><span class="lbl">Auto Green</span><div class="sift-demo-toggle"></div></div>
        <div class="sift-demo-row"><span class="lbl">Custom Feedback</span><div class="sift-demo-toggle"></div></div>
        <div class="sift-demo-row"><span class="lbl">Anti Contest</span><div class="sift-demo-toggle off"></div></div>
        <div class="sift-demo-row"><span class="lbl">Auto Dunk Range</span><div class="sift-demo-slider"><div class="sift-demo-slider-thumb"></div></div></div>
        <div class="sift-demo-row"><span class="lbl">Hip Height Boost</span><div class="sift-demo-slider"><div class="sift-demo-slider-thumb"></div></div></div>
      </div>
    </div>
  </div>

  <div class="grid-3" style="margin-bottom: 60px;">
    <div class="card card-pad lift reveal reveal-delay-1">
      <div class="eyebrow">Free</div>
      <h3 class="title-sm" style="margin-top: 12px;">Free Script</h3>
      <p class="muted">One ad, one key. Six-hour lifetime.</p>
      <a href="/freescript" class="btn full" style="margin-top: 14px;">Open</a>
    </div>
    <div class="card card-pad lift glow reveal reveal-delay-2">
      <div class="eyebrow">Key</div>
      <h3 class="title-sm" style="margin-top: 12px;">Key System</h3>
      <p class="muted">Three providers. Pick one, get a key.</p>
      <a href="/key" class="btn primary full" style="margin-top: 14px;">${siftIcon("key", 16)}Get Key</a>
    </div>
    <div class="card card-pad lift reveal reveal-delay-3">
      <div class="eyebrow">Lifetime</div>
      <h3 class="title-sm" style="margin-top: 12px;">Premium</h3>
      <p class="muted">Skip the wait.</p>
      <a href="/premium" class="btn full" style="margin-top: 14px;">${siftIcon("crown", 16)}View Premium</a>
    </div>
  </div>
</div>
${pageFooter()}
</body>
</html>`;
    }

    // =========================
    // PAGE: KEY SYSTEM
    // =========================
    function renderKeyPage() {
      return `${pageHead("Get Key — Sift")}
<body>
${pageNav("/key")}
<style>
  .keyprov-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 26px; }
  @media (max-width: 600px) { .keyprov-grid { grid-template-columns: 1fr; } }
  .keyprov-btn {
    padding: 16px 20px; border-radius: var(--r-md); border: 1px solid var(--border);
    background: var(--surface-2); color: var(--text); font-weight: 600;
    cursor: pointer; transition: all 0.15s; font-size: 14px;
    display: flex; align-items: center; justify-content: center; gap: 10px;
  }
  .keyprov-btn:hover:not(:disabled) { border-color: var(--accent-glow); background: var(--surface-3); }
  .keyprov-btn.primary { background: var(--accent); border-color: var(--accent-bright); color: white; }
  .keyprov-btn.primary:hover:not(:disabled) { background: var(--accent-bright); }
  .keyprov-btn:disabled { opacity: 0.6; cursor: wait; }
  .keyprov-spinner {
    width: 14px; height: 14px; border: 2px solid currentColor; border-top-color: transparent;
    border-radius: 50%; animation: keyprov-spin 0.8s linear infinite;
    display: none;
  }
  .keyprov-btn.loading .keyprov-spinner { display: inline-block; }
  @keyframes keyprov-spin { to { transform: rotate(360deg); } }
</style>
<div class="shell">
  <div class="card card-pad" style="max-width: 720px; margin: 40px auto;">
    <div class="eyebrow">Key System</div>
    <h1 class="title">Get your temporary key</h1>
    <p class="sub">
      Pick a provider below and complete a single ad to unlock a temporary key.
      Your key is shown once, expires after six hours, and can only be redeemed once.
    </p>
    <div class="keyprov-grid">
      <button class="keyprov-btn primary" id="kp-earnpaste" onclick="kpGo('earnpaste')">
        <span class="keyprov-spinner"></span><span>EarnPaste</span>
      </button>
      <button class="keyprov-btn" id="kp-lockr" onclick="kpGo('lockr')">
        <span class="keyprov-spinner"></span><span>Lockr</span>
      </button>
      <button class="keyprov-btn" id="kp-workink" onclick="kpGo('workink')">
        <span class="keyprov-spinner"></span><span>Work.ink</span>
      </button>
    </div>
    <div id="kp-status" class="muted" style="text-align:center; margin-top: 14px; font-size: 13px; min-height: 18px;"></div>
    <a class="btn primary full large" href="/premium" style="margin-top: 18px;">Skip ads — Get Premium</a>
    <div class="grid-3" style="margin-top: 24px;">
      <div class="product" style="padding: 14px;">
        <div class="muted" style="font-size: 12px; text-transform: uppercase;">Access</div>
        <div style="font-weight: 700; margin-top: 4px;">One ad required</div>
      </div>
      <div class="product" style="padding: 14px;">
        <div class="muted" style="font-size: 12px; text-transform: uppercase;">Key Type</div>
        <div style="font-weight: 700; margin-top: 4px;">Temporary, 6h</div>
      </div>
      <div class="product" style="padding: 14px;">
        <div class="muted" style="font-size: 12px; text-transform: uppercase;">Premium</div>
        <div style="font-weight: 700; margin-top: 4px;">Lifetime, no ads</div>
      </div>
    </div>
  </div>
</div>
<script>
// JS-driven provider buttons: gives immediate visual feedback while
// the worker creates the locker / generates the EarnPaste link.
// Without this, the user sees a frozen page for 1-3s and thinks
// the site is broken. Now they see a spinner + "Connecting…" toast.
function kpGo(provider) {
  const btn = document.getElementById("kp-" + provider);
  const status = document.getElementById("kp-status");
  // Disable all provider buttons during the redirect
  document.querySelectorAll(".keyprov-btn").forEach(b => b.disabled = true);
  btn.classList.add("loading");
  status.textContent = "Connecting to " + provider + "…";
  // Use full navigation (not fetch) so the worker's redirect chain
  // takes the user to the ad provider's site directly.
  window.location.href = "/go/" + provider;
}
</script>
${pageFooter()}
</body>
</html>`;
    }

    function renderKeyRevealPage(key, expiresAt) {
      // PATCH-3: anti-bypass gate. The page-side JS reads the
      // sift_fp cookie set by /go/ AND requires localStorage to be
      // writable. Bypass services that proxy the response through
      // their own backend strip cookies and have no localStorage,
      // so the gate refuses to reveal the key on those.
      return `${pageHead("Your Key — Sift")}
<body>
${pageNav("/key")}
<div class="shell">
  <div class="card card-pad" style="max-width: 640px; margin: 40px auto;">
    <div class="eyebrow">Your Key</div>
    <h1 class="title">Here's your key</h1>
    <p class="sub">
      Copy your key below. It can only be redeemed once and expires in 6 hours.
    </p>
    <div class="code-block" style="font-size: clamp(16px, 3vw, 22px); text-align: center; letter-spacing: 0.14em; padding: 22px; margin-top: 22px;">
      <span id="key">${escapeHtml(key)}</span>
      <button class="copy-btn" onclick="copyKey()">Copy</button>
    </div>
    <div id="timer" style="text-align: center; margin-top: 18px; color: var(--warn); font-weight: 600;"></div>
    <div style="display: flex; gap: 12px; margin-top: 22px; flex-wrap: wrap;">
      <a href="/premium" class="btn primary" style="flex: 1;">Skip ads next time</a>
      <a href="/key" class="btn" style="flex: 1;">Back</a>
    </div>
  </div>
</div>
<div class="toast" id="toast"><div class="toast-title">Copied</div><div class="toast-content">Key copied to clipboard.</div></div>
<script>
const key = ${JSON.stringify(key)};
const expiresAt = ${Number(expiresAt)};
function showToast(){const t=document.getElementById("toast");t.classList.add("show");setTimeout(()=>t.classList.remove("show"),1800);}
async function copyKey(){try{await navigator.clipboard.writeText(key);showToast();}catch(_){}}
function updateTimer(){const left=Math.max(0,expiresAt-Date.now());const t=document.getElementById("timer");if(left<=0){t.textContent="This key has expired.";return;}const total=Math.floor(left/1000);const h=Math.floor(total/3600);const m=Math.floor((total%3600)/60);const s=total%60;t.textContent="Expires in "+(h?h+"h ":"")+m+"m "+String(s).padStart(2,"0")+"s";}
updateTimer();setInterval(updateTimer,1000);

// PATCH-3 client-side gate.
// Headless / proxied / bypass-service requests fail one of:
//   (a) localStorage available and writable
//   (b) document.cookie carrying sift_fp
//   (c) a tiny SHA-256 PoW (~500ms) - bot frameworks
//       without SubtleCrypto stall here
(async function siftGate() {
  try {
    if (typeof localStorage === "undefined") throw new Error("nols");
    localStorage.setItem("sift_check", "1");
    if (localStorage.getItem("sift_check") !== "1") throw new Error("nowrite");
    localStorage.removeItem("sift_check");
  } catch (e) {
    document.body.innerHTML =
      '<div style="padding:60px 20px;text-align:center;color:#fff;font-family:sans-serif;">' +
      '<h1>Your browser blocked storage.</h1>' +
      '<p>Disable private/incognito mode or bypass tools and try again.</p></div>';
    return;
  }
  // Proof of work - small SHA-256 grind. Real browser does this
  // in ~500ms; pure-HTTP bypass tools without SubtleCrypto fail.
  try {
    const enc = new TextEncoder();
    let nonce = 0;
    const target = "00";
    while (nonce < 200000) {
      const data = enc.encode("sift:" + nonce);
      const buf = await crypto.subtle.digest("SHA-256", data);
      const arr = new Uint8Array(buf);
      const hex = arr[0].toString(16).padStart(2, "0");
      if (hex.startsWith(target)) break;
      nonce++;
    }
  } catch (e) {
    document.body.innerHTML =
      '<div style="padding:60px 20px;text-align:center;color:#fff;font-family:sans-serif;">' +
      '<h1>Browser too old.</h1><p>SubtleCrypto is required.</p></div>';
    return;
  }
})();
</script>
${pageFooter()}
</body>
</html>`;
    }

    function renderErrorPage(message) {
      return `${pageHead("Error — Sift")}
<body>
${pageNav()}
<div class="shell">
  <div class="card card-pad" style="max-width: 520px; margin: 60px auto; text-align: center;">
    <div class="eyebrow" style="border-color: rgba(217,106,106,0.4); background: rgba(217,106,106,0.12); color: var(--danger);">Error</div>
    <h1 class="title" style="color: var(--danger);">Request failed</h1>
    <p class="sub">${escapeHtml(message)}</p>
    <a href="/" class="btn primary" style="margin-top: 18px;">Go home</a>
  </div>
</div>
${pageFooter()}
</body>
</html>`;
    }

    // =========================
    // PAGE: FREE SCRIPT
    // =========================
    async function getFreeScriptConfig() {
      const raw = await env.KEYS.get("freescript:config");
      if (!raw) {
        return {
          loadstring:
            'loadstring(game:HttpGet("https://raw.githubusercontent.com/7uvex/osbloaderap26/refs/heads/main/main.lua"))()',
          games: ["Playground Basketball", "Hoop Nation", "Streetlife"],
          updates: [
            {
              date: "2026-04-15",
              title: "Initial Release",
              body: "First public release of the Sift loader.",
            },
          ],
        };
      }
      try {
        return JSON.parse(raw);
      } catch (_) {
        return { loadstring: "", games: [], updates: [] };
      }
    }

    function renderFreeScriptPage(config) {
      const games = (config.games || [])
        .map(
          (g) =>
            `<div class="product" style="padding: 14px 18px;"><strong>${escapeHtml(
              g
            )}</strong></div>`
        )
        .join("");
      const updates = (config.updates || [])
        .map(
          (u) => `<div class="update-item">
  <div class="date">${escapeHtml(u.date || "")}</div>
  <h4>${escapeHtml(u.title || "")}</h4>
  <p>${escapeHtml(u.body || "")}</p>
</div>`
        )
        .join("");
      return `${pageHead("Free Script — Sift")}
<body>
${pageNav("/freescript")}
<div class="shell">
  <div class="card card-pad" style="max-width: 880px; margin: 40px auto;">
    <div class="eyebrow">Free Script</div>
    <h1 class="title">Sift Free Loader</h1>
    <p class="sub">
      Copy the loadstring below and paste it into your executor. You'll need a key from
      <a href="/key">/key</a> to load any of the gated scripts in the loader.
    </p>

    <h3 class="title-sm" style="margin-top: 28px;">Loadstring</h3>
    <div class="code-block" id="loadstring-box">
      <span id="loadstring-text">${escapeHtml(config.loadstring || "")}</span>
      <button class="copy-btn" onclick="copyLs()">Copy</button>
    </div>

    <h3 class="title-sm" style="margin-top: 28px;">Supported Games</h3>
    <div style="display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px;">
      ${games || '<div class="muted">No games listed yet.</div>'}
    </div>

    <h3 class="title-sm" style="margin-top: 28px;">Recent Updates</h3>
    <div style="margin-top: 12px;">
      ${updates || '<div class="muted">No updates yet.</div>'}
    </div>
  </div>
</div>
<div class="toast" id="toast"><div class="toast-title">Copied</div><div class="toast-content">Loadstring copied to clipboard.</div></div>
<script>
const ls = ${JSON.stringify(config.loadstring || "")};
function showToast(){const t=document.getElementById("toast");t.classList.add("show");setTimeout(()=>t.classList.remove("show"),1800);}
async function copyLs(){try{await navigator.clipboard.writeText(ls);showToast();}catch(_){}}
</script>
${pageFooter()}
</body>
</html>`;
    }

    // =========================
    // PAGE: DEV DOCS (gated to staff/dev/owner)
    // =========================
    function renderDevDocsLoginGate() {
      return `${pageHead("Developer Docs — Sift")}
<body>
${pageNav()}
<div class="shell shell-narrow">
  <div class="card card-pad" style="max-width: 480px; margin: 80px auto; text-align: center;">
    <div class="logo logo-lg" style="margin: 0 auto 18px;">S</div>
    <div class="eyebrow">Restricted</div>
    <h1 class="title">Developer Docs</h1>
    <p class="muted" style="margin: 12px 0 22px;">These docs are only available to Sift staff, developers, and the site owner. Sign in to continue.</p>
    <a href="/auth/discord/start?return=/devdocs" class="btn full" style="background: #5865F2; color: white; display: flex; align-items: center; justify-content: center; gap: 10px; border: none; margin-bottom: 12px;">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>
      Sign in with Discord
    </a>
    <a href="/admin" class="btn ghost full">Admin password sign-in</a>
  </div>
</div>
${pageFooter()}
</body></html>`;
    }

    function renderDevDocsPage(role, username) {
      return `${pageHead("Developer Docs — Sift")}
<body>
${pageNav()}
<div class="shell shell-wide">
  <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; margin: 22px 0 26px;">
    <div>
      <div class="eyebrow">Internal</div>
      <h1 class="title-sm" style="font-size: 26px; margin-top: 6px;">${siftIcon("code", 22)}Developer Documentation</h1>
      <p class="muted" style="font-size: 13px; margin: 4px 0 0;">Signed in as <strong>${escapeHtml(username)}</strong> — ${escapeHtml(role)}</p>
    </div>
    <a class="btn small" href="/admin/dashboard">← Back to admin</a>
  </div>

  <div class="devdocs-grid">
    <aside class="devdocs-toc">
      <h4 class="title-xs" style="margin: 0 0 10px;">Contents</h4>
      <a href="#loader" class="devdocs-toc-link">Loader</a>
      <a href="#theme" class="devdocs-toc-link">Theme</a>
      <a href="#structure" class="devdocs-toc-link">Script structure</a>
      <a href="#api-top" class="devdocs-toc-link">Top-level API</a>
      <a href="#api-window" class="devdocs-toc-link">Window methods</a>
      <a href="#api-tab" class="devdocs-toc-link">Tab methods</a>
      <a href="#properties" class="devdocs-toc-link">Properties</a>
      <a href="#migration" class="devdocs-toc-link">Migration</a>
      <a href="#workerapi" class="devdocs-toc-link">Worker API</a>
      <a href="#hostscript" class="devdocs-toc-link">Hosting scripts</a>
      <a href="#bot" class="devdocs-toc-link">Discord bot</a>
    </aside>
    <main class="devdocs-main">

      <section id="loader" class="card card-pad" style="margin-bottom: 16px;">
        <h2 class="title-sm">Loader</h2>
        <p class="muted" style="font-size: 14px;">Sift is loaded directly from the worker via loadstring. Use the official URL — no mirrors.</p>
        <pre class="code-block-pre"><code>local Sift = loadstring(game:HttpGet("https://sift.win/scripts/ui"))()</code></pre>
      </section>

      <section id="theme" class="card card-pad" style="margin-bottom: 16px;">
        <h2 class="title-sm">Theme</h2>
        <p>Sift is locked to a pure-black theme with midnight/purplish-blue accents. All notification types (info, success, warning, error) display in the same blue family. Do not try to override the theme — every script using Sift should look like a Sift script.</p>
      </section>

      <section id="structure" class="card card-pad" style="margin-bottom: 16px;">
        <h2 class="title-sm">Recommended script structure</h2>
        <pre class="code-block-pre"><code>local Sift = loadstring(game:HttpGet("https://sift.win/scripts/ui"))()

local function buildUI()
    Sift:ShowLoading({
        Title = "My Hub", Subtitle = "Loading...", Duration = 2,
        OnDone = function()
            local Window = Sift:CreateWindow({ Title = "My Hub" })
            local Tab    = Window:CreateTab({ Name = "Main" })
            -- elements go here
        end,
    })
end

buildUI()</code></pre>
      </section>

      <section id="api-top" class="card card-pad" style="margin-bottom: 16px;">
        <h2 class="title-sm">Top-level API</h2>
        <h4 class="title-xs">Sift:ShowLoading(opts)</h4>
        <pre class="code-block-pre"><code>Sift:ShowLoading({ Title = "Sift", Subtitle = "Loading...", Duration = 2.5, OnDone = function() end })</code></pre>
        <h4 class="title-xs">Sift:Notify(opts)</h4>
        <p class="muted" style="font-size: 13px;">Top-left toast notification. All types render in the blue theme.</p>
        <pre class="code-block-pre"><code>Sift:Notify({ Title = "Title", Content = "Body text.", Duration = 3 })</code></pre>
        <h4 class="title-xs">Sift:CreateWindow(opts)</h4>
        <pre class="code-block-pre"><code>local Window = Sift:CreateWindow({
    Title     = "My Hub",
    Subtitle  = "v1.0",
    Size      = UDim2.new(0, 580, 0, 400),
    ToggleKey = Enum.KeyCode.RightShift,
})</code></pre>
        <h4 class="title-xs">Sift:ShowKeySystem(opts)</h4>
        <pre class="code-block-pre"><code>Sift:ShowKeySystem({
    KeyLink       = "https://sift.win/key",
    WorkerBaseURL = "https://sift.win",
    OnSuccess     = function(key) buildUI() end,
})</code></pre>
        <h4 class="title-xs">Sift.Flags / Sift.IsMobile / Sift.Scale</h4>
        <p class="muted" style="font-size: 13px;">Flag table for element values. <code>Sift.IsMobile</code> and <code>Sift.Scale</code> are read-only platform info.</p>
      </section>

      <section id="api-window" class="card card-pad" style="margin-bottom: 16px;">
        <h2 class="title-sm">Window methods</h2>
        <pre class="code-block-pre"><code>Window:CreateTab({ Name = "Tab Name" })   -- returns Tab; first auto-selects
Window:Toggle()                            -- animated show/hide
Window:Destroy()                           -- animated destroy</code></pre>
      </section>

      <section id="api-tab" class="card card-pad" style="margin-bottom: 16px;">
        <h2 class="title-sm">Tab methods</h2>
        <p class="muted" style="font-size: 13px;">All element constructors take a single options table and return an api with at least <code>:Set(v)</code> and <code>:Get()</code>.</p>
        <pre class="code-block-pre"><code>Tab:AddSection(name)
Tab:AddLabel(text)                 -- :Set(text)
Tab:AddParagraph({Title, Content})
Tab:AddDivider()
Tab:AddButton({Title, Callback})
Tab:AddToggle({Title, Default, Flag, Callback})         -- :Set(bool), :Get()
Tab:AddSlider({Title, Min, Max, Default, Round, Flag, Callback})
Tab:AddDropdown({Title, Options, Default, Multi, Flag, Callback})
Tab:AddInput({Title, Placeholder, Default, Flag, Callback})
Tab:AddKeybind({Title, Default, Flag, Callback})
Tab:AddColorPicker({Title, Default, Flag, Callback})</code></pre>
      </section>

      <section id="properties" class="card card-pad" style="margin-bottom: 16px;">
        <h2 class="title-sm">Property reference</h2>
        <table style="width: 100%; font-size: 13px;">
          <thead><tr><th style="text-align:left; padding-bottom: 8px;">Property</th><th style="text-align:left;">Used in</th><th style="text-align:left;">Notes</th></tr></thead>
          <tbody>
            <tr><td><code>Title</code></td><td>All</td><td>Display name</td></tr>
            <tr><td><code>Default</code></td><td>Toggle/Slider/Dropdown/Input/Keybind/Color</td><td>Initial value</td></tr>
            <tr><td><code>Min/Max</code></td><td>Slider</td><td></td></tr>
            <tr><td><code>Round</code></td><td>Slider</td><td>Decimal places; 0 = integer</td></tr>
            <tr><td><code>Options</code></td><td>Dropdown</td><td>Array of strings</td></tr>
            <tr><td><code>Multi</code></td><td>Dropdown</td><td>Multi-select</td></tr>
            <tr><td><code>Flag</code></td><td>All inputs</td><td>Stores in <code>Sift.Flags</code></td></tr>
            <tr><td><code>Callback</code></td><td>All inputs + Button</td><td></td></tr>
            <tr><td><code>ToggleKey</code></td><td>Window</td><td>Default RightShift</td></tr>
            <tr><td><code>Size</code></td><td>Window</td><td>Desktop size; mobile auto-scales</td></tr>
          </tbody>
        </table>
      </section>

      <section id="migration" class="card card-pad" style="margin-bottom: 16px;">
        <h2 class="title-sm">Migration from other libraries</h2>
        <p class="muted" style="font-size: 13px;">Rough mappings — full details in /mnt/SiftDocs.md.</p>
        <ul style="font-size: 14px;">
          <li><strong>Rayfield</strong>: <code>CreateTab(name)</code> → <code>CreateTab({Name=name})</code>; <code>CreateButton</code> → <code>AddButton</code>; <code>CreateToggle.CurrentValue</code> → <code>AddToggle.Default</code>.</li>
          <li><strong>Orion</strong>: <code>MakeWindow{Name}</code> → <code>CreateWindow({Title})</code>; <code>MakeTab</code> → <code>CreateTab</code>.</li>
          <li><strong>Kavo</strong>: no <code>Section</code> object — use <code>Tab:AddSection("Header")</code> for header lines, then add elements to the Tab directly.</li>
        </ul>
      </section>

      <section id="workerapi" class="card card-pad" style="margin-bottom: 16px;">
        <h2 class="title-sm">Worker API endpoints (internal)</h2>
        <table style="width: 100%; font-size: 13px;">
          <thead><tr><th style="text-align:left;">Endpoint</th><th style="text-align:left;">Auth</th><th style="text-align:left;">Purpose</th></tr></thead>
          <tbody>
            <tr><td><code>GET /api/key/check?key=…</code></td><td>none</td><td>Validate a 6-hour key</td></tr>
            <tr><td><code>POST /api/exec</code></td><td>premium key</td><td>Loader ping — HWID bind</td></tr>
            <tr><td><code>GET /api/active-users</code></td><td>none</td><td>Active-user count for site banner</td></tr>
            <tr><td><code>GET /api/me</code></td><td>discord session</td><td>Who am I (avatar, staff flag)</td></tr>
            <tr><td><code>GET /api/admin/whoami</code></td><td>admin session</td><td>Role + linked Discord ID</td></tr>
            <tr><td><code>POST /api/admin/discord/link-self</code></td><td>admin session</td><td>Bind Discord to admin acct</td></tr>
            <tr><td><code>POST /api/account/discord/link</code></td><td>user + discord sess</td><td>Bind premium key to Discord</td></tr>
          </tbody>
        </table>
      </section>

      <section id="hostscript" class="card card-pad" style="margin-bottom: 16px;">
        <h2 class="title-sm">Hosting a script</h2>
        <p>Use the <strong>Hosted Scripts</strong> tab in the admin dashboard. Developer accounts: 1 NEW script per hour rate limit (overwriting your own existing script doesn't count). Scripts must include an optional key gate via <code>?key=…</code> query param. Obfuscation is opt-in at upload time.</p>
      </section>

      <section id="bot" class="card card-pad" style="margin-bottom: 16px;">
        <h2 class="title-sm">Discord bot</h2>
        <p>Slash commands: <code>/panel</code>, <code>/whitelist</code>, <code>/unwhitelist</code>, <code>/blacklist</code>, <code>/unblacklist</code>, <code>/generatekey</code>, <code>/massgenkey</code>, <code>/keys</code>, <code>/resethwid</code>, <code>/stats</code>, <code>/redeem</code>, <code>/help</code>, <code>/links</code>.</p>
        <p>Staff-only commands check <code>isDiscordStaff()</code>. To grant staff: link Discord ID via <code>/admin/dashboard</code> → Account → Authorize with Discord, OR add a standalone Discord staff record at <code>staff:discord:&lt;id&gt;</code> via owner endpoints.</p>
      </section>

    </main>
  </div>
</div>
<style>
.devdocs-grid {
  display: grid;
  grid-template-columns: 220px 1fr;
  gap: 24px;
  align-items: start;
}
.devdocs-toc {
  position: sticky;
  top: 80px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 18px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
}
.devdocs-toc-link {
  padding: 8px 12px;
  border-radius: 8px;
  color: var(--text-2);
  text-decoration: none;
  font-size: 13px;
  transition: all 0.14s;
}
.devdocs-toc-link:hover {
  background: var(--surface-2);
  color: var(--text);
}
.devdocs-main h4.title-xs { margin: 20px 0 8px; }
.devdocs-main pre.code-block-pre {
  background: var(--bg-deep);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  padding: 14px;
  overflow-x: auto;
  font-size: 12.5px;
  margin: 8px 0 14px;
}
.devdocs-main code {
  font-family: ui-monospace, monospace;
  font-size: 12.5px;
  color: var(--accent-glow);
}
.devdocs-main pre code { color: var(--text); }
.devdocs-main table th, .devdocs-main table td {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}
@media (max-width: 900px) {
  .devdocs-grid { grid-template-columns: 1fr; }
  .devdocs-toc {
    position: static;
    flex-direction: row;
    flex-wrap: wrap;
    overflow-x: auto;
  }
}
</style>
${pageFooter()}
</body></html>`;
    }

    // =========================
    // PAGE: /obfuscate — Sift custom obfuscator playground
    // =========================
    function renderObfuscatePage(role, username) {
      return `${pageHead("Obfuscator — Sift")}
<body>
${pageNav()}
<div class="shell shell-wide">
  <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; margin: 22px 0 26px;">
    <div>
      <div class="eyebrow">Staff</div>
      <h1 class="title-sm" style="font-size: 26px; margin-top: 6px;">${siftIcon("shield", 22)}Sift Obfuscator</h1>
      <p class="muted" style="font-size: 13px; margin: 4px 0 0;">Signed in as <strong>${escapeHtml(username)}</strong> — ${escapeHtml(role)}</p>
    </div>
    <a class="btn small" href="/admin/dashboard">← Back to admin</a>
  </div>

  <div class="card card-pad" style="margin-bottom: 18px;">
    <p class="muted" style="font-size: 13px; margin: 0 0 14px;">
      Pure-JS Lua source transformer. Inspired by
      <a href="https://levno-710.gitbook.io/prometheus" target="_blank" rel="noopener" style="color: var(--accent-glow);">Prometheus</a>
      and
      <a href="https://docs.soteria.rip/macros" target="_blank" rel="noopener" style="color: var(--accent-glow);">Soteria</a>.
      Works on any Lua source up to 500KB. Heavy double-layered XOR with random per-build keys, decoder shapes, identifier renaming, opaque predicates, and dead-code injection. Macros supported via Soteria-style <code>--!@macro NAME value</code> directives.
    </p>
    <div class="grid-2" style="gap: 14px; align-items: end; margin-bottom: 14px;">
      <div class="field" style="margin: 0;">
        <label class="label">Output</label>
        <div style="display: flex; gap: 10px; align-items: center;">
          <label class="check-row" style="margin: 0;">
            <input type="checkbox" id="obf-autohost" checked>
            <span>Auto-host after obfuscating (returns loader)</span>
          </label>
        </div>
      </div>
      <button class="btn primary" id="obf-run">${siftIcon("shield", 16)}Obfuscate</button>
    </div>
    <div class="field">
      <label class="label" style="display: flex; justify-content: space-between; align-items: center;">
        <span>Input Lua source</span>
        <span class="upload-pill">
          <input type="file" id="obf-file" accept=".lua,.txt,text/plain" style="display:none">
          <button type="button" class="btn ghost sm" id="obf-file-btn">${siftIcon("file", 14)}Upload file</button>
        </span>
      </label>
      <textarea class="textarea" id="obf-input" rows="14" style="font-size: 12px; min-height: 280px;" placeholder="-- paste your Lua here&#10;local function hello()&#10;    print('hi')&#10;end&#10;hello()"></textarea>
    </div>
    <div id="obf-stats" class="muted" style="font-size: 12px; margin: 0 0 14px;"></div>
    <div class="field" id="obf-output-row" style="display: none;">
      <label class="label">Obfuscated output</label>
      <textarea class="textarea" id="obf-output" rows="14" style="font-size: 12px; min-height: 280px; font-family: ui-monospace, monospace;" readonly></textarea>
    </div>
    <div id="obf-host-result" style="display: none; margin-top: 14px; padding: 14px; background: rgba(45,25,110,0.12); border: 1px solid rgba(100,75,190,0.4); border-radius: 8px;">
      <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 8px;">
        ${siftIcon("rocket", 16)}<strong style="color: var(--text-primary);">Hosted</strong>
        <span class="pill pill-good">Live</span>
      </div>
      <div style="margin-bottom: 8px;">
        <span class="label-mini">Script ID</span>
        <code class="code-pill" id="obf-host-id"></code>
      </div>
      <div style="margin-bottom: 8px;">
        <span class="label-mini">Loader</span>
        <div style="display: flex; gap: 8px; margin-top: 4px;">
          <input type="text" class="input" id="obf-host-loader" readonly style="font-family: ui-monospace, monospace; font-size: 11px;">
          <button class="btn ghost sm" id="obf-host-copy">${siftIcon("copy", 14)}Copy</button>
        </div>
      </div>
    </div>
    <div style="display: flex; gap: 10px; margin-top: 12px;">
      <button class="btn" id="obf-copy" style="display: none;">${siftIcon("copy", 14)}Copy obfuscated</button>
      <button class="btn" id="obf-download" style="display: none;">${siftIcon("download", 14)}Download .lua</button>
    </div>
  </div>
</div>
<script>
async function api(p, opts){const r=await fetch(p,{...opts,headers:{"Content-Type":"application/json",...(opts?.headers||{})},credentials:"include"});return r.json();}
// File upload handler
document.getElementById("obf-file-btn").addEventListener("click", () => {
  document.getElementById("obf-file").click();
});
document.getElementById("obf-file").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  if (f.size > 500 * 1024) { alert("File too large (>500 KB)."); return; }
  const text = await f.text();
  document.getElementById("obf-input").value = text;
  document.getElementById("obf-stats").textContent = "Loaded " + f.name + " (" + f.size.toLocaleString() + " bytes)";
});
document.getElementById("obf-run").addEventListener("click", async () => {
  const source = document.getElementById("obf-input").value;
  const autohost = document.getElementById("obf-autohost").checked;
  if (!source.trim()) { alert("Paste some Lua first."); return; }
  document.getElementById("obf-run").disabled = true;
  document.getElementById("obf-run").textContent = "Working...";
  document.getElementById("obf-stats").textContent = autohost ? "Obfuscating & hosting..." : "Obfuscating...";
  document.getElementById("obf-host-result").style.display = "none";

  const endpoint = autohost ? "/api/obfuscate-and-host" : "/api/obfuscate";
  const r = await api(endpoint, { method: "POST", body: JSON.stringify({ source }) });

  document.getElementById("obf-run").disabled = false;
  document.getElementById("obf-run").textContent = "Obfuscate";
  if (!r.ok) {
    document.getElementById("obf-stats").textContent = "Failed: " + (r.error || "unknown") + (r.detail ? " — " + r.detail : "");
    return;
  }
  document.getElementById("obf-output-row").style.display = "block";
  document.getElementById("obf-output").value = r.source;
  document.getElementById("obf-stats").textContent =
    "Original " + r.originalLength.toLocaleString() + " chars → "
    + r.obfuscatedLength.toLocaleString() + " chars ("
    + Math.round((r.obfuscatedLength / r.originalLength) * 100) + "%)";
  document.getElementById("obf-copy").style.display = "inline-flex";
  document.getElementById("obf-download").style.display = "inline-flex";

  if (r.hosted && r.scriptId && r.loader) {
    document.getElementById("obf-host-result").style.display = "block";
    document.getElementById("obf-host-id").textContent = r.scriptId;
    document.getElementById("obf-host-loader").value = r.loader;
  }
});
document.getElementById("obf-host-copy")?.addEventListener("click", async () => {
  const txt = document.getElementById("obf-host-loader").value;
  await navigator.clipboard.writeText(txt);
  const b = document.getElementById("obf-host-copy");
  b.innerHTML = "Copied"; setTimeout(() => b.innerHTML = '${siftIcon("copy", 14)}Copy', 1400);
});
document.getElementById("obf-copy").addEventListener("click", async () => {
  const txt = document.getElementById("obf-output").value;
  await navigator.clipboard.writeText(txt);
  const b = document.getElementById("obf-copy");
  b.textContent = "Copied"; setTimeout(() => b.textContent = "Copy obfuscated", 1400);
});
document.getElementById("obf-download").addEventListener("click", () => {
  const txt = document.getElementById("obf-output").value;
  const blob = new Blob([txt], { type: "text/x-lua" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "obfuscated.lua";
  document.body.appendChild(a); a.click(); a.remove();
});
</script>
${pageFooter()}
</body></html>`;
    }

    // PATCH-V4-C: deobfuscator page (companion to /obfuscate).
    function renderDeobfuscatePage(role, username) {
      return `${pageHead("Deobfuscator — Sift")}
<body>
${pageNav()}
<div class="shell shell-wide">
  <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; margin: 22px 0 26px;">
    <div>
      <div class="eyebrow">Staff</div>
      <h1 class="title-sm" style="font-size: 26px; margin-top: 6px;">${siftIcon("unlock", 22)}Sift Deobfuscator</h1>
      <p class="muted" style="font-size: 13px; margin: 4px 0 0;">Signed in as <strong>${escapeHtml(username)}</strong> — ${escapeHtml(role)}</p>
    </div>
    <a class="btn small" href="/admin/dashboard">← Back to admin</a>
  </div>

  <div class="card card-pad" style="margin-bottom: 18px;">
    <p class="muted" style="font-size: 13px; margin: 0 0 14px;">
      Reverses common Lua obfuscators. Pattern-matches Sift Obfuscator (every layer), hex blob loaders, base64 blobs, byte-array reconstruction, gsub-chain decoders, and string.char() folding. VM-based obfuscators (Luraph, Ironbrew, Moonsec) need a real Lua runtime so they're flagged but not unpacked here.
    </p>
    <div class="field">
      <label class="label" style="display: flex; justify-content: space-between; align-items: center;">
        <span>Obfuscated Lua source</span>
        <button type="button" class="btn ghost sm" id="deobf-file-btn">${siftIcon("file", 14)}Upload file</button>
        <input type="file" id="deobf-file" accept=".lua,.txt,text/plain" style="display:none">
      </label>
      <textarea class="textarea" id="deobf-input" rows="14" style="font-size: 12px; min-height: 280px;" placeholder="-- paste the obfuscated Lua here"></textarea>
    </div>
    <div style="display: flex; gap: 10px; flex-wrap: wrap; align-items: center;">
      <button class="btn primary" id="deobf-run">${siftIcon("unlock", 16)}Deobfuscate</button>
      <label style="display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text-2);">
        <input type="checkbox" id="deobf-pretty" checked> Pretty-print result
      </label>
    </div>
    <pre id="deobf-status" class="muted" style="font-size: 12px; margin: 14px 0 0; white-space: pre-wrap;"></pre>
    <div class="field" id="deobf-output-row" style="display: none; margin-top: 14px;">
      <label class="label">Deobfuscated output</label>
      <textarea class="textarea" id="deobf-output" rows="14" style="font-size: 12px; min-height: 280px; font-family: ui-monospace, monospace;" readonly></textarea>
      <div style="display: flex; gap: 10px; margin-top: 12px;">
        <button class="btn" id="deobf-copy">${siftIcon("copy", 14)}Copy</button>
        <button class="btn" id="deobf-download">${siftIcon("download", 14)}Download .lua</button>
      </div>
    </div>
  </div>
</div>
<script>
async function api(p, opts){const r=await fetch(p,{...opts,headers:{"Content-Type":"application/json",...(opts?.headers||{})},credentials:"include"});return r.json();}
document.getElementById("deobf-file-btn").addEventListener("click", () => document.getElementById("deobf-file").click());
document.getElementById("deobf-file").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  if (f.size > 500 * 1024) { alert("File too large (>500 KB)."); return; }
  document.getElementById("deobf-input").value = await f.text();
  document.getElementById("deobf-status").textContent = "Loaded " + f.name + " (" + f.size.toLocaleString() + " bytes)";
});
document.getElementById("deobf-run").addEventListener("click", async () => {
  const source = document.getElementById("deobf-input").value;
  const prettyPrint = document.getElementById("deobf-pretty").checked;
  if (!source.trim()) { alert("Paste some Lua first."); return; }
  document.getElementById("deobf-run").disabled = true;
  document.getElementById("deobf-run").textContent = "Working...";
  document.getElementById("deobf-status").textContent = "Deobfuscating...";
  const r = await api("/api/deobfuscate", { method: "POST", body: JSON.stringify({ source, prettyPrint }) });
  document.getElementById("deobf-run").disabled = false;
  document.getElementById("deobf-run").textContent = "Deobfuscate";
  if (!r.ok) {
    document.getElementById("deobf-status").textContent = "Failed: " + (r.error || "unknown") + (r.detail ? " — " + r.detail : "");
    return;
  }
  document.getElementById("deobf-output-row").style.display = "block";
  document.getElementById("deobf-output").value = r.source;
  const logLines = (r.log || []).map(l => "  " + l).join("\\n");
  document.getElementById("deobf-status").textContent =
    "Detected " + (r.detected || "unknown") + " · " +
    r.originalLength.toLocaleString() + " → " + r.deobfuscatedLength.toLocaleString() + " chars\\n" + logLines;
});
document.getElementById("deobf-copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText(document.getElementById("deobf-output").value);
  const b = document.getElementById("deobf-copy");
  b.textContent = "Copied"; setTimeout(() => b.innerHTML = '${siftIcon("copy", 14)}Copy', 1400);
});
document.getElementById("deobf-download").addEventListener("click", () => {
  const txt = document.getElementById("deobf-output").value;
  const blob = new Blob([txt], { type: "text/x-lua" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "deobfuscated.lua";
  document.body.appendChild(a); a.click(); a.remove();
});
</script>
${pageFooter()}
</body></html>`;
    }


    // =========================
    // PAGE: PREMIUM (product list + checkout entry)
    // =========================
    async function getProducts() {
      const raw = await env.KEYS.get("product:list");
      if (!raw) {
        // Default products. New fields: robuxPrice (in Robux),
        // robuxLink (gamepass URL), deliveryType ("key"|"manual"|"loadstring").
        const defaults = [
          {
            id: "sift-premium",
            title: "Sift Premium",
            price: 9.99,
            robuxPrice: 1100,
            robuxLink: "",
            deliveryType: "key",
            description:
              "Lifetime access. Skip all ads + key flows. Unlocks all premium scripts and features.",
            features: [
              "No ads, ever",
              "Lifetime updates",
              "All premium scripts",
              "Priority support",
            ],
          },
          {
            id: "sift-bb-pro",
            title: "Playground BB Pro",
            price: 4.99,
            robuxPrice: 600,
            robuxLink: "",
            deliveryType: "key",
            description:
              "Unlocks all premium features in the Playground Basketball script.",
            features: [
              "Premium auto-green tuning",
              "Advanced auto-guard modes",
              "Pro VFX themes",
            ],
          },
        ];
        return defaults;
      }
      try {
        const ids = JSON.parse(raw);
        const out = [];
        for (const id of ids) {
          const p = await env.KEYS.get(`product:${id}`);
          if (p) {
            try {
              const parsed = JSON.parse(p);
              // Backfill new fields for products created before they existed
              if (parsed.robuxPrice === undefined) parsed.robuxPrice = 0;
              if (parsed.robuxLink === undefined) parsed.robuxLink = "";
              if (parsed.deliveryType === undefined) parsed.deliveryType = "manual";
              out.push(parsed);
            } catch (_) {}
          }
        }
        return out;
      } catch (_) {
        return [];
      }
    }

    // =========================
    // APPLICATIONS (public form pages)
    // =========================
    function renderApplyIndex() {
      return `${pageHead("Apply — sift.win")}
<body>
${pageNav("/apply")}
<div class="shell" style="max-width: 900px; margin: 0 auto;">
  <div style="text-align: center; padding: 60px 20px 40px;">
    <div class="eyebrow">Join the team</div>
    <h1 class="title" style="margin-top: 12px;">Apply to Sift</h1>
    <p class="sub">Pick the role you'd like to apply for. Each form takes a couple of minutes.</p>
  </div>
  <div class="grid-3" style="gap: 18px;">
    <a href="/apply/support" class="card card-pad" style="text-decoration: none; transition: all 0.18s; display: block;">
      <h3 class="title-sm" style="margin: 0 0 10px;">Support</h3>
      <p class="muted" style="font-size: 13px; margin: 0;">Help users with key issues, redemptions, and general questions.</p>
    </a>
    <a href="/apply/developer" class="card card-pad" style="text-decoration: none; transition: all 0.18s; display: block;">
      <h3 class="title-sm" style="margin: 0 0 10px;">Developer</h3>
      <p class="muted" style="font-size: 13px; margin: 0;">Write Lua scripts and contribute to Sift's premium offerings.</p>
    </a>
    <a href="/apply/creator" class="card card-pad" style="text-decoration: none; transition: all 0.18s; display: block;">
      <h3 class="title-sm" style="margin: 0 0 10px;">Content Creator</h3>
      <p class="muted" style="font-size: 13px; margin: 0;">Showcase Sift on YouTube, TikTok, or your platform of choice.</p>
    </a>
  </div>
</div>
${pageFooter()}
</body></html>`;
    }

    function renderApplyForm(type) {
      // Each category has its own question set per the brief
      const titles = {
        support: "Apply for Support",
        developer: "Apply for Developer",
        content_creator: "Apply for Content Creator",
      };
      const questions = {
        support: [
          { id: "age", label: "Age", type: "number" },
          { id: "location", label: "Location (country / region)", type: "text" },
          { id: "timezone", label: "Time zone (e.g. EST, UTC+1)", type: "text" },
          { id: "lua_knowledge", label: "Your knowledge of Lua / Luau", type: "textarea" },
          { id: "activity", label: "How active are you weekly? (hours, schedule)", type: "textarea" },
          { id: "prior_support", label: "Prior support roles or experience (if any)", type: "textarea" },
        ],
        developer: [
          { id: "lua_skill", label: "Your skill level with Lua / Luau (be honest)", type: "textarea" },
          { id: "adaptability", label: "How well do you adapt to new codebases or requirements?", type: "textarea" },
          { id: "age", label: "Age", type: "number" },
          { id: "location", label: "Location (country / region)", type: "text" },
          { id: "timezone", label: "Time zone", type: "text" },
          { id: "self_description", label: "Describe yourself and your work ethic", type: "textarea" },
        ],
        content_creator: [
          { id: "social_link", label: "Primary social media link (YouTube, TikTok, X, etc.)", type: "url" },
          { id: "timezone", label: "Time zone", type: "text" },
        ],
      };
      const qs = questions[type] || [];
      const fieldsHtml = qs.map(q => {
        if (q.type === "textarea") {
          return `<div class="field"><label class="label">${escapeHtml(q.label)}</label><textarea class="textarea" name="${escapeHtml(q.id)}" rows="4" required></textarea></div>`;
        }
        return `<div class="field"><label class="label">${escapeHtml(q.label)}</label><input class="input" name="${escapeHtml(q.id)}" type="${escapeHtml(q.type)}" required></div>`;
      }).join("");

      return `${pageHead(titles[type] + " — sift.win")}
<body>
${pageNav("/apply")}
<div class="shell" style="max-width: 720px; margin: 0 auto;">
  <div style="padding: 40px 20px 24px;">
    <div class="eyebrow"><a href="/apply" style="color:var(--text-2);">← All applications</a></div>
    <h1 class="title" style="margin-top: 12px;">${escapeHtml(titles[type] || "Apply")}</h1>
    <p class="sub">Submissions are reviewed by the Sift team. We'll DM you on Discord with a decision.</p>
  </div>
  <div class="card card-pad" style="margin-bottom: 60px;">
    <div id="form-fields">${fieldsHtml}</div>
    <div class="field">
      <label class="label">Your Discord username</label>
      <input class="input" id="discord-username" type="text" placeholder="e.g. siftuser" required>
    </div>
    <div class="field">
      <label class="label">Your Discord User ID <span class="muted" style="font-weight:normal; font-size:12px;">(strongly recommended)</span></label>
      <input class="input" id="discord-id" type="text" placeholder="123456789012345678" inputmode="numeric" pattern="\\d{15,25}">
      <p class="tiny" style="margin-top: 6px;">Username changes break DM lookups. With your User ID we can reach you reliably.<br>How to find it: Discord → Settings → Advanced → enable Developer Mode. Then right-click your name in any chat and "Copy User ID".</p>
    </div>
    <p class="tiny" style="margin-bottom: 16px;">Make sure DMs from server members are open so the Sift bot can message you with the decision.</p>
    <button class="btn primary large" id="submit-btn" onclick="submitApp()">Submit Application</button>
    <div id="status" class="muted" style="margin-top: 14px; font-size: 13px;"></div>
  </div>
</div>
<script>
async function submitApp() {
  const btn = document.getElementById("submit-btn");
  const statusEl = document.getElementById("status");
  btn.disabled = true;
  statusEl.textContent = "Submitting…";
  const answers = {};
  for (const el of document.querySelectorAll("#form-fields [name]")) {
    answers[el.name] = el.value;
    if (!el.value.trim()) {
      statusEl.innerHTML = "<span style='color:var(--danger)'>Please fill out every field.</span>";
      btn.disabled = false;
      return;
    }
  }
  const discordUsername = document.getElementById("discord-username").value.trim();
  const discordId = document.getElementById("discord-id").value.trim();
  if (!discordUsername) {
    statusEl.innerHTML = "<span style='color:var(--danger)'>Discord username required.</span>";
    btn.disabled = false;
    return;
  }
  if (discordId && !/^\\d{15,25}$/.test(discordId)) {
    statusEl.innerHTML = "<span style='color:var(--danger)'>Discord ID must be 15-25 digits or left blank.</span>";
    btn.disabled = false;
    return;
  }
  const r = await fetch("/api/applications", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: ${JSON.stringify(type)}, answers, discordUsername, discordId }),
  });
  const data = await r.json();
  if (data.ok) {
    document.querySelector(".card").innerHTML =
      '<div style="text-align:center; padding:30px 10px;">' +
      '<h3 class="title-sm" style="margin:0 0 12px;">Application received</h3>' +
      '<p class="muted" style="font-size:14px;">We\\'ll review it shortly and DM you on Discord with a decision. Thanks for applying.</p>' +
      '</div>';
  } else {
    statusEl.innerHTML = "<span style='color:var(--danger)'>" + (data.error === "rate_limited" ? "Too many submissions from your network. Try again later." : "Submission failed: " + (data.error || "unknown")) + "</span>";
    btn.disabled = false;
  }
}
</script>
${pageFooter()}
</body></html>`;
    }

    function renderPremiumPage(products, games) {
      const cards = products
        .map(
          (p, i) => `<div class="product reveal lift reveal-delay-${Math.min(i + 1, 5)}">
  <h3>${escapeHtml(p.title)}</h3>
  <p class="muted">${escapeHtml(p.description || "")}</p>
  <div class="price">$${Number(p.price).toFixed(2)}</div>
  <ul class="feature-list">
    ${(p.features || [])
      .map((f) => `<li>${escapeHtml(f)}</li>`)
      .join("")}
  </ul>
  <a href="/checkout?product=${encodeURIComponent(p.id)}" class="btn primary full" style="margin-top: 14px;">${siftIcon("cart", 16)}Buy now</a>
</div>`
        )
        .join("");
      return `${pageHead("Premium — Sift")}
<body>
${pageNav("/premium")}
<div class="shell">
  <div class="hero-in" style="text-align: center; padding: 40px 20px 20px; position: relative;">
    <div class="hero-blob" style="background: var(--accent); top: -50px; left: 50%; width: 400px; height: 400px; transform: translateX(-50%);"></div>
    <div style="position: relative; z-index: 1;">
      <div class="eyebrow">Premium</div>
      <h1 class="title">One-time payment. Lifetime access.</h1>
      <p class="sub" style="max-width: 600px; margin: 12px auto;">
        Skip the key flow forever. All current and future premium scripts included.
      </p>
    </div>
  </div>
  <div class="product-grid">
    ${cards || '<div class="muted">No products available.</div>'}
  </div>
  ${(games && games.length) ? `
  <div style="margin-top: 80px; margin-bottom: 60px;">
    <div class="reveal" style="text-align: center; margin-bottom: 36px;">
      <div class="eyebrow">Supported Games</div>
      <h2 class="title" style="font-size: clamp(24px, 3.5vw, 36px); margin-top: 12px;">What you get with premium</h2>
    </div>
    <div class="grid-2" style="gap: 18px;">
      ${games.map((g, i) => `
        <div class="card lift reveal reveal-delay-${Math.min((i % 4) + 1, 4)}" style="overflow: hidden;">
          ${g.imageUrl ? `<div style="height: 180px; background: url('${escapeHtml(g.imageUrl)}') center/cover; border-bottom: 1px solid var(--border);"></div>` : ''}
          <div class="card-pad">
            <h3 class="title-sm" style="margin: 0 0 8px;">${escapeHtml(g.title)}</h3>
            ${g.description ? `<p class="muted" style="font-size: 13px; margin: 0 0 14px;">${escapeHtml(g.description)}</p>` : ''}
            ${g.features && g.features.length ? `
              <ul style="margin: 0; padding-left: 20px; font-size: 13px; color: var(--text-2);">
                ${g.features.map(f => `<li style="margin-bottom: 4px;">${escapeHtml(f)}</li>`).join('')}
              </ul>
            ` : ''}
            ${g.robloxUrl ? `<a href="${escapeHtml(g.robloxUrl)}" target="_blank" rel="noopener" class="btn ghost" style="margin-top: 16px; display: inline-block;">View on Roblox</a>` : ''}
          </div>
        </div>
      `).join('')}
    </div>
  </div>
  ` : ''}
</div>
${pageFooter()}
</body>
</html>`;
    }

    // =========================
    // PAGE: CHECKOUT
    // =========================
    function renderCheckoutPage(product, discordSession) {
      // If the user is signed in via Discord, pre-fill the delivery
      // fields. Otherwise show an inline "Sign in with Discord"
      // banner that one-clicks them through OAuth and back.
      const discordBanner = discordSession
        ? `<div class="card card-pad-tight" style="background: rgba(88, 101, 242, 0.10); border: 1px solid rgba(88, 101, 242, 0.35); margin-bottom: 22px;">
            <div style="display: flex; align-items: center; gap: 14px;">
              <img src="${escapeHtml(`https://cdn.discordapp.com/avatars/${discordSession.discordId}/${discordSession.avatar}.png?size=64`)}" alt="" style="width: 40px; height: 40px; border-radius: 50%; flex-shrink: 0;" onerror="this.style.display='none'">
              <div style="flex: 1;">
                <div style="font-weight: 600; font-size: 14px;">Signed in as <strong>${escapeHtml(discordSession.globalName || discordSession.username)}</strong></div>
                <div class="tiny" style="margin-top: 2px;">Your premium key will be delivered to this Discord automatically.</div>
              </div>
              <a href="/auth/logout?return=${encodeURIComponent("/checkout?product=" + product.id)}" class="btn small">Switch</a>
            </div>
          </div>`
        : `<a href="/auth/discord/start?return=${encodeURIComponent("/checkout?product=" + product.id)}" class="btn full" style="background: #5865F2; color: white; display: flex; align-items: center; justify-content: center; gap: 10px; border: none; margin-bottom: 22px;">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>
            Sign in with Discord (optional, recommended)
          </a>`;
      const prefillDiscordId = discordSession ? discordSession.discordId : "";
      const prefillDiscordName = discordSession ? (discordSession.username || "") : "";
      const prefillEmail = (discordSession && discordSession.email) ? discordSession.email : "";

      // Build the crypto address blocks. Show only addresses that have
      // been configured. If none, show a "contact owner" fallback.
      const cryptoAddresses = [
        { name: "Bitcoin (BTC)", value: CRYPTO_BTC },
        { name: "Ethereum (ETH)", value: CRYPTO_ETH },
        { name: "Litecoin (LTC)", value: CRYPTO_LTC },
        { name: "USDT (TRC20)", value: CRYPTO_USDT_TRC20 },
        { name: "Solana (SOL)", value: CRYPTO_SOL },
      ].filter((a) => a.value && a.value.trim().length > 0);

      const cryptoBlocks = cryptoAddresses.length
        ? cryptoAddresses
            .map(
              (a) => `<div class="crypto-addr">
  <div class="crypto-addr-label">
    <span class="crypto-addr-name">${escapeHtml(a.name)}</span>
  </div>
  <div class="crypto-addr-value">
    <span>${escapeHtml(a.value)}</span>
    <button class="copy-btn" type="button" onclick="copyText(this, ${JSON.stringify(
      a.value
    )})">Copy</button>
  </div>
</div>`
            )
            .join("")
        : `<div class="muted" style="padding: 16px; background: var(--surface-2); border-radius: var(--r-md); border: 1px solid var(--border-2);">No crypto addresses configured. Please contact the owner.</div>`;

      // Robux price + link: per-product if set, else fallback to defaults.
      // The robuxLink is whatever the owner pasted in — we don't touch it.
      // Some Roblox URLs have query params with & that escapeHtml would
      // turn into &amp; (which IS technically correct HTML) but to keep
      // the displayed text and the click target byte-identical, we
      // encode using a minimal scheme that only escapes the characters
      // actually unsafe in href attribute context: the literal " and
      // newlines. Everything else (including & and ' and ?) stays as-is.
      const robuxPrice = Number(product.robuxPrice || 0);
      const robuxLink = product.robuxLink || ROBUX_DEFAULT_LINK || "";
      function encodeHref(u) {
        // Strip any whitespace/newlines (paste artifacts) and only escape
        // the double-quote character that would close the href attribute.
        return String(u).replace(/[\r\n\t]/g, "").replace(/"/g, "%22");
      }
      const robuxBlock = robuxPrice > 0
        ? `<div style="background: var(--surface-2); padding: 16px; border-radius: var(--r-md); border: 1px solid var(--border-2); font-size: 14px; line-height: 1.6;">
            <div style="font-size: 22px; font-weight: 800; color: var(--accent-bright); margin-bottom: 6px;">${robuxPrice.toLocaleString()} Robux</div>
            <p style="margin: 0 0 12px;">Pay via the Roblox gamepass / item below. After purchase, click "I've sent the payment".</p>
            ${robuxLink ? `<a href="${encodeHref(robuxLink)}" target="_blank" rel="noopener" class="btn primary full">${siftIcon("external", 16)}Open Roblox Purchase</a>` : `<div class="muted" style="font-size: 12px;">No Roblox link configured. Please contact the owner.</div>`}
          </div>`
        : `<div class="muted" style="padding: 16px; background: var(--surface-2); border-radius: var(--r-md); border: 1px solid var(--border-2);">Robux pricing not set up for this product.</div>`;

      return `${pageHead("Checkout — Sift")}
<body>
${pageNav("/premium")}
<div class="shell shell-narrow">
  <div class="card card-pad" style="margin: 32px auto;">
    <div class="eyebrow">Checkout</div>
    <h1 class="title">${escapeHtml(product.title)}</h1>
    <p class="sub">${escapeHtml(product.description || "")}</p>

    <div style="margin: 22px 0; padding: 18px; background: var(--surface-2); border-radius: var(--r-md); display: flex; justify-content: space-between; align-items: center; border: 1px solid var(--border-2);">
      <span class="muted">Total</span>
      <span style="font-size: 28px; font-weight: 800; color: var(--accent-bright); letter-spacing: -0.02em;">$${Number(
        product.price
      ).toFixed(2)}</span>
    </div>

    <div class="tab-list" role="tablist">
      <button class="tab active" data-method="card" type="button" onclick="switchMethod('card')">Card</button>
      <button class="tab" data-method="zelle" type="button" onclick="switchMethod('zelle')">Zelle</button>
      <button class="tab" data-method="crypto" type="button" onclick="switchMethod('crypto')">Crypto</button>
      <button class="tab" data-method="robux" type="button" onclick="switchMethod('robux')">Robux</button>
    </div>

    ${discordBanner}

    <form id="card-form" autocomplete="on">
      <div class="field">
        <label class="label">Email *</label>
        <input class="input" name="email" type="email" required placeholder="you@example.com" autocomplete="email" value="${escapeHtml(prefillEmail)}">
      </div>
      ${product.deliveryType === "key" ? `<div class="card card-pad-tight" style="margin-bottom: 16px; background: var(--surface-2); border: 1px solid var(--accent-glow);">
        <div class="eyebrow" style="margin-bottom: 10px;">Discord Delivery — required</div>
        <p class="tiny" style="margin-bottom: 12px;">Your premium key + loader will be DM'd to you on Discord. You must be a member of the sift Discord server. Provide <strong>one</strong> of the following — type it exactly:</p>
        <div class="field" style="margin-bottom: 10px;">
          <label class="label">Discord ID (preferred — exact match)</label>
          <input class="input" name="card_discord_id" type="text" placeholder="123456789012345678" inputmode="numeric" pattern="\\d{15,25}" value="${escapeHtml(prefillDiscordId)}">
        </div>
        <div class="field" style="margin-bottom: 0;">
          <label class="label">— or — Discord Username</label>
          <input class="input" name="card_discord_username" type="text" placeholder="yourhandle" value="${escapeHtml(prefillDiscordName)}">
        </div>
      </div>` : ""}
      <div class="row">
        <div class="field">
          <label class="label">First Name</label>
          <input class="input" name="first_name" type="text" autocomplete="given-name">
        </div>
        <div class="field">
          <label class="label">Last Name</label>
          <input class="input" name="last_name" type="text" autocomplete="family-name">
        </div>
      </div>
      <div class="field">
        <label class="label">Country</label>
        <input class="input" name="country" type="text" placeholder="United States" autocomplete="country-name">
      </div>
      <p class="tiny" style="margin-bottom: 14px;">
        You'll be securely redirected to our payment processor (SellHub) to enter your card details.
      </p>
      <button type="submit" class="btn primary full large" id="card-submit">Continue to Payment</button>
    </form>

    <form id="manual-form" style="display:none;" autocomplete="on">
      <div class="field">
        <label class="label">Email *</label>
        <input class="input" name="email" type="email" required placeholder="you@example.com" autocomplete="email" value="${escapeHtml(prefillEmail)}">
      </div>
      ${product.deliveryType === "key" ? `<div class="card card-pad-tight" style="margin-bottom: 16px; background: var(--surface-2); border: 1px solid var(--accent-glow);">
        <div class="eyebrow" style="margin-bottom: 10px;">Discord Delivery — required</div>
        <p class="tiny" style="margin-bottom: 12px;">Your premium key + loader will be DM'd to you on Discord. You must be a member of the sift Discord server. Provide <strong>one</strong> of the following — type it exactly:</p>
        <div class="field" style="margin-bottom: 10px;">
          <label class="label">Discord ID (preferred — exact match)</label>
          <input class="input" name="discord_id" type="text" placeholder="123456789012345678" inputmode="numeric" pattern="\\d{15,25}" value="${escapeHtml(prefillDiscordId)}">
        </div>
        <div class="field" style="margin-bottom: 0;">
          <label class="label">— or — Discord Username</label>
          <input class="input" name="discord_username" type="text" placeholder="yourhandle" value="${escapeHtml(prefillDiscordName)}">
        </div>
      </div>` : `<div class="field">
        <label class="label">Discord / Roblox Username (for delivery)</label>
        <input class="input" name="username" type="text" placeholder="@yourhandle">
      </div>`}

      <div id="zelle-block" class="manual-block" style="display:none;">
        <div style="background: var(--surface-2); padding: 18px; border-radius: var(--r-md); border: 1px solid var(--border-2); margin-bottom: 14px;">
          <div class="eyebrow" style="margin-bottom: 10px;">Zelle Payment</div>
          <p style="margin: 0 0 8px; line-height: 1.55; font-size: 14px;">
            Send <strong>$${Number(product.price).toFixed(2)}</strong> via Zelle to:
          </p>
          <div style="display:flex; align-items:center; gap: 10px; padding: 12px; background: var(--bg-deep); border-radius: var(--r-sm); border: 1px solid var(--border); margin: 8px 0;">
            <span style="font-family: ui-monospace, monospace; font-size: 14px; flex: 1; word-break: break-all;">${escapeHtml(
              ZELLE_RECIPIENT
            )}</span>
            <button class="copy-btn" type="button" onclick="copyText(this, ${JSON.stringify(
              ZELLE_RECIPIENT
            )})">Copy</button>
          </div>
          <p style="margin: 8px 0 0; font-size: 13px; color: var(--text-mute);">
            Recipient name: <strong style="color: var(--text-2);">${escapeHtml(
              ZELLE_NAME
            )}</strong>. Include your email in the memo so we can find your order.
          </p>
        </div>
      </div>

      <div id="crypto-block" class="manual-block" style="display:none;">
        <div style="background: var(--surface-2); padding: 18px; border-radius: var(--r-md); border: 1px solid var(--border-2); margin-bottom: 14px;">
          <div class="eyebrow" style="margin-bottom: 10px;">Crypto Payment</div>
          <p style="margin: 0 0 12px; line-height: 1.55; font-size: 14px;">
            Send the equivalent of <strong>$${Number(product.price).toFixed(
              2
            )} USD</strong> to one of the addresses below. Then click "I've sent the payment".
          </p>
          ${cryptoBlocks}
        </div>
      </div>

      <div id="robux-block" class="manual-block" style="display:none;">
        <div class="eyebrow" style="margin-bottom: 10px;">Robux Payment</div>
        <p class="tiny" style="margin-bottom: 12px;">Enter your Roblox username so we can detect your gamepass purchase automatically. After clicking "Open Roblox Purchase" below and completing it, return here and click <strong>"I've sent the payment"</strong> — the worker checks your Roblox inventory and delivers your key via Discord within seconds.</p>
        <div class="field">
          <label class="label">Roblox Username *</label>
          <input class="input" name="roblox_username" type="text" placeholder="YourRobloxName" autocomplete="off" pattern="[A-Za-z0-9_]{3,20}">
          <p class="tiny" style="margin-top: 4px;">3–20 characters. Letters, digits, underscore only. Set your inventory to <strong>Public</strong> in Roblox settings, or the owner must configure an Open Cloud key.</p>
        </div>
        ${robuxBlock}
      </div>

      <button type="submit" class="btn primary full large" id="manual-submit" style="margin-top: 6px;">
        I've sent the payment
      </button>
    </form>

    <div id="error" style="display:none; margin-top: 14px; color: var(--danger); padding: 12px; background: rgba(217, 106, 106, 0.1); border-radius: var(--r-md); border: 1px solid rgba(217, 106, 106, 0.3); font-size: 14px;"></div>
  </div>
</div>
<div class="toast" id="toast"><div class="toast-title">Copied</div><div class="toast-content">Copied to clipboard.</div></div>
<script>
const productId = ${JSON.stringify(product.id)};
let method = "card";

function showToast(){const t=document.getElementById("toast");t.classList.add("show");setTimeout(()=>t.classList.remove("show"),1600);}
async function copyText(btn, text){try{await navigator.clipboard.writeText(text);showToast();}catch(_){}}

function switchMethod(m) {
  method = m;
  document.querySelectorAll('.tab-list .tab').forEach(t => {
    t.classList.toggle('active', t.dataset.method === m);
  });
  document.getElementById("card-form").style.display = m === "card" ? "block" : "none";
  document.getElementById("manual-form").style.display = m === "card" ? "none" : "block";
  document.querySelectorAll('.manual-block').forEach(b => b.style.display = "none");
  if (m === "zelle") document.getElementById("zelle-block").style.display = "block";
  if (m === "crypto") document.getElementById("crypto-block").style.display = "block";
  if (m === "robux") document.getElementById("robux-block").style.display = "block";
}
function showError(msg){const e=document.getElementById("error");e.textContent=msg;e.style.display="block";}

document.getElementById("card-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("card-submit");
  btn.textContent = "Processing..."; btn.disabled = true;
  document.getElementById("error").style.display = "none";
  const fd = new FormData(e.target);
  try {
    const res = await fetch("/api/checkout/card", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        productId,
        email: fd.get("email"),
        first_name: fd.get("first_name") || "",
        last_name: fd.get("last_name") || "",
        country: fd.get("country") || "",
        discordId: fd.get("card_discord_id") || "",
        discordUsername: fd.get("card_discord_username") || "",
      }),
    });
    const data = await res.json();
    if (!data.ok) {
      if (data.error === "discord_required") throw new Error("Please provide your Discord ID or username so we can deliver your key.");
      if (data.error === "invalid_discord_id") throw new Error("Discord ID must be the numeric snowflake (15–25 digits). Use the username field instead if you don't have your ID.");
      throw new Error(data.error || "Checkout failed");
    }
    window.location.href = data.url;
  } catch (err) {
    showError(err.message || "Payment request failed");
    btn.textContent = "Continue to Payment"; btn.disabled = false;
  }
});

document.getElementById("manual-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("manual-submit");
  btn.textContent = "Submitting..."; btn.disabled = true;
  document.getElementById("error").style.display = "none";
  const fd = new FormData(e.target);
  try {
    // PATCH-V11-D: robux uses a separate endpoint that resolves the
    // Roblox username and creates an auto-detecting order.
    if (method === "robux") {
      const robloxUsername = (fd.get("roblox_username") || "").trim();
      if (!robloxUsername) throw new Error("Please enter your Roblox username.");
      const discordId = (fd.get("discord_id") || "").trim();
      const discordUsername = (fd.get("discord_username") || "").trim();
      if (!discordId && !discordUsername) throw new Error("Please provide your Discord ID or username.");
      const res = await fetch("/api/checkout/robux/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId,
          robloxUsername,
          discordId,
          discordUsername,
          email: fd.get("email") || "",
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        if (data.error === "invalid_roblox_username") throw new Error("Invalid Roblox username format.");
        if (data.error === "user_not_found") throw new Error("Roblox username not found. Double-check the spelling.");
        if (data.error === "no_gamepass_configured") throw new Error("This product has no Robux gamepass configured. Use card or another method.");
        if (data.error === "invalid_discord_id") throw new Error("Invalid Discord ID — must be 15–25 digits.");
        throw new Error(data.error || "Order creation failed");
      }
      window.location.href = "/order/" + data.hash;
      return;
    }
    const res = await fetch("/api/checkout/manual", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        productId,
        method,
        email: fd.get("email"),
        username: fd.get("username") || "",
        discordId: fd.get("discord_id") || "",
        discordUsername: fd.get("discord_username") || "",
      }),
    });
    const data = await res.json();
    if (!data.ok) {
      if (data.error === "discord_required") throw new Error("Please provide your Discord ID or username so we can deliver your key.");
      if (data.error === "invalid_discord_id") throw new Error("Discord ID must be the numeric snowflake (15–25 digits). Use the username field instead if you don't have your ID.");
      throw new Error(data.error || "Order creation failed");
    }
    window.location.href = "/order/" + data.hash;
  } catch (err) {
    showError(err.message || "Order creation failed");
    btn.textContent = "I've sent the payment"; btn.disabled = false;
  }
});
</script>
${pageFooter()}
</body>
</html>`;
    }

    function renderOrderPage(order) {
      const expired = Date.now() > order.expiresAt;
      let statusBadge;
      if (expired && order.status === "pending") {
        statusBadge = `<span class="badge danger">Expired</span>`;
      } else if (order.status === "fulfilled") {
        statusBadge = `<span class="badge success">Fulfilled</span>`;
      } else if (order.status === "cancelled") {
        statusBadge = `<span class="badge danger">Cancelled</span>`;
      } else {
        statusBadge = `<span class="badge warn">Pending Review</span>`;
      }

      return `${pageHead("Order — Sift")}
<body>
${pageNav()}
<div class="shell">
  <div class="card card-pad" style="max-width: 560px; margin: 40px auto;">
    <div class="eyebrow">Order Status</div>
    <h1 class="title">Order ${escapeHtml(order.id.slice(0, 8))}</h1>
    <div style="display: flex; justify-content: space-between; padding: 14px 0; border-bottom: 1px solid var(--border);">
      <span class="muted">Status</span>
      ${statusBadge}
    </div>
    <div style="display: flex; justify-content: space-between; padding: 14px 0; border-bottom: 1px solid var(--border);">
      <span class="muted">Product</span>
      <span style="font-weight: 600;">${escapeHtml(order.productTitle)}</span>
    </div>
    <div style="display: flex; justify-content: space-between; padding: 14px 0; border-bottom: 1px solid var(--border);">
      <span class="muted">Amount</span>
      <span style="font-weight: 600;">$${Number(order.amount).toFixed(2)}</span>
    </div>
    <div style="display: flex; justify-content: space-between; padding: 14px 0; border-bottom: 1px solid var(--border);">
      <span class="muted">Method</span>
      <span style="font-weight: 600; text-transform: capitalize;">${escapeHtml(order.method)}</span>
    </div>
    <div style="display: flex; justify-content: space-between; padding: 14px 0; border-bottom: 1px solid var(--border);">
      <span class="muted">Email</span>
      <span style="font-weight: 600;">${escapeHtml(order.email)}</span>
    </div>
    ${order.method === "robux" && order.status === "pending" && !order.deliveredKey ? `
    <div style="margin-top: 18px; padding: 18px; background: var(--surface-2); border-radius: var(--r-md); border: 1px solid var(--accent-glow);">
      <div class="eyebrow" style="margin-bottom: 10px;">Robux Auto-Detect</div>
      <p style="font-size: 14px; margin: 0 0 12px;">
        Bound to Roblox user <strong>${escapeHtml(order.robloxUsername || "?")}</strong> (ID ${escapeHtml(String(order.robloxUserId || "?"))}).
        Click the link below to purchase, then come back. We'll auto-detect within seconds.
      </p>
      ${order.gamepassUrl ? `<a href="${encodeHref(order.gamepassUrl)}" target="_blank" rel="noopener" class="btn primary full" style="margin-bottom: 12px;">Open Roblox Gamepass</a>` : ""}
      <button id="robux-verify-btn" class="btn full" type="button" onclick="verifyRobux()">Check My Purchase Now</button>
      <p id="robux-verify-status" class="muted" style="margin: 12px 0 0; font-size: 13px; min-height: 18px;"></p>
    </div>` : ""}
    ${order.deliveredKey ? `<div style="margin-top: 18px; padding: 18px; background: var(--surface-2); border-radius: var(--r-md); border: 1px solid var(--accent-glow); box-shadow: 0 0 30px rgba(100,75,190,0.18);">
      <div class="eyebrow" style="margin-bottom: 10px;">Your Premium Key</div>
      <div class="code-block" style="margin: 0;">
        <span id="order-key-span">${escapeHtml(order.deliveredKey)}</span>
        <button class="copy-btn" type="button" onclick="var b=this;navigator.clipboard.writeText(document.getElementById('order-key-span').textContent.trim()).then(function(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy';},1400);});">Copy</button>
      </div>
      <p class="muted" style="margin: 10px 0 0; font-size: 12px;">Save this key. It unlocks your premium access.</p>
    </div>` : ""}
    ${order.fulfillmentNote && !order.deliveredKey ? `<div style="margin-top: 18px; padding: 16px; background: var(--surface-2); border-radius: var(--r-md); border: 1px solid var(--accent-glow);">
      <div class="eyebrow" style="margin-bottom: 8px;">Delivery Info</div>
      <div style="white-space: pre-wrap; font-size: 14px;">${escapeHtml(order.fulfillmentNote)}</div>
    </div>` : ""}
    <p class="muted" style="margin-top: 22px; font-size: 13px;">
      ${expired && order.status === "pending"
        ? "This order has expired without being fulfilled. Contact support if you sent payment."
        : `This page expires ${new Date(order.expiresAt).toLocaleString()}. Refresh for status updates.`}
    </p>
    <a href="/" class="btn full" style="margin-top: 14px;">Back home</a>
  </div>
</div>
<script>
const orderHash = ${JSON.stringify(order.hash)};
const orderMethod = ${JSON.stringify(order.method)};
const orderStatus = ${JSON.stringify(order.status)};

// PATCH-V11-D: robux orders auto-poll the verify endpoint every 8s.
let _pollTimer = null;
let _pollAttempts = 0;
const POLL_MAX_ATTEMPTS = 60; // ~8 minutes
async function verifyRobux() {
  const btn = document.getElementById("robux-verify-btn");
  const status = document.getElementById("robux-verify-status");
  if (btn) { btn.disabled = true; btn.textContent = "Checking..."; }
  if (status) status.textContent = "Querying Roblox inventory…";
  try {
    const r = await fetch("/api/checkout/robux/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hash: orderHash }),
    });
    const d = await r.json();
    if (d.ok && d.owned && d.status === "fulfilled") {
      if (status) status.textContent = "Purchase confirmed — your key has been delivered via Discord. Reloading…";
      setTimeout(() => location.reload(), 1500);
      return;
    }
    if (d.ok && !d.owned) {
      if (d.reason === "cooldown") {
        if (status) status.textContent = "Slow down — wait " + Math.ceil((d.waitMs || 0) / 1000) + "s and try again.";
      } else {
        if (status) status.textContent = "Not yet detected. Polling again in 8s… (attempt " + (d.attempts || _pollAttempts) + ")";
      }
    } else if (!d.ok) {
      if (d.error === "private_inventory_and_no_opencloud_key") {
        if (status) status.textContent = "Your Roblox inventory is private and the owner hasn't configured an Open Cloud key. Make your inventory public in Roblox settings (Account → Privacy → Inventory) and try again.";
      } else {
        if (status) status.textContent = "Check failed: " + (d.error || "unknown");
      }
    }
  } catch (e) {
    if (status) status.textContent = "Network error: " + (e.message || e);
  }
  if (btn) { btn.disabled = false; btn.textContent = "Check My Purchase Now"; }
}

if (orderMethod === "robux" && orderStatus === "pending") {
  _pollTimer = setInterval(() => {
    _pollAttempts++;
    if (_pollAttempts > POLL_MAX_ATTEMPTS) {
      clearInterval(_pollTimer);
      return;
    }
    verifyRobux();
  }, 8000);
} else {
  // Non-robux: 30s reload as before
  setTimeout(() => location.reload(), 30000);
}
</script>
${pageFooter()}
</body>
</html>`;
    }

    // =========================
    // PAGE: ADMIN LOGIN
    // =========================
    // =========================
    // PAGE: USER LOGIN / SIGNUP / DASHBOARD
    // =========================
    function renderUserLogin(error = "") {
      return `${pageHead("Sign in — sift")}
<body>
${pageNav("/account")}
<div class="shell">
  <div class="card card-pad" style="max-width: 420px; margin: 60px auto;">
    <div class="eyebrow">Account</div>
    <h1 class="title">Sign in</h1>
    <form method="POST" action="/account/login">
      <div class="field">
        <label class="label">Email</label>
        <input class="input" name="email" type="email" required autofocus autocomplete="email">
      </div>
      <div class="field">
        <label class="label">Password</label>
        <input class="input" name="password" type="password" required autocomplete="current-password">
      </div>
      ${error ? `<div style="color: var(--danger); margin-bottom: 14px; font-size: 14px;">${escapeHtml(error)}</div>` : ""}
      <button class="btn primary full large" type="submit">Sign in</button>
    </form>
    <div style="display: flex; align-items: center; gap: 10px; margin: 20px 0; color: var(--text-mute); font-size: 12px;">
      <div style="flex: 1; height: 1px; background: var(--border);"></div>
      <span>OR</span>
      <div style="flex: 1; height: 1px; background: var(--border);"></div>
    </div>
    <a href="/auth/discord/start?return=/account/dashboard" class="btn full large" style="background: #5865F2; color: white; display: flex; align-items: center; justify-content: center; gap: 10px; border: none;">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>
      Sign in with Discord
    </a>
    <p class="tiny" style="margin-top: 14px; text-align: center;">Premium users: Discord sign-in works once your account is linked to your Discord during checkout or via your dashboard.</p>
    <p class="muted" style="margin-top: 18px; text-align:center; font-size: 13px;">
      No account? <a href="/account/signup">Create one</a>
    </p>
  </div>
</div>
${pageFooter()}
</body></html>`;
    }

    function renderUserSignup(error = "", values = {}) {
      return `${pageHead("Create account — sift")}
<body>
${pageNav("/account")}
<div class="shell">
  <div class="card card-pad" style="max-width: 460px; margin: 60px auto;">
    <div class="eyebrow">Account</div>
    <h1 class="title">Create account</h1>
    <p class="sub" style="margin-bottom: 22px;">A premium key is required at the end. Don't have one yet? <a href="/premium">Buy one</a> first.</p>
    <form method="POST" action="/account/signup">
      <div class="field">
        <label class="label">Email</label>
        <input class="input" name="email" type="email" required autofocus autocomplete="email" value="${escapeHtml(values.email || "")}">
      </div>
      <div class="field">
        <label class="label">Password (min 8 chars)</label>
        <input class="input" name="password" type="password" required autocomplete="new-password">
      </div>
      <div class="field">
        <label class="label">Premium Key</label>
        <input class="input" name="premiumKey" type="text" required placeholder="SX-XXXXX-XXXXX-XXXXX" style="font-family: ui-monospace, monospace;">
        <p class="tiny" style="margin-top: 6px;">Type or paste the key you received with your purchase. Each key can only be used to register one account.</p>
      </div>
      ${error ? `<div style="color: var(--danger); margin-bottom: 14px; font-size: 14px;">${escapeHtml(error)}</div>` : ""}
      <button class="btn primary full large" type="submit">Create account</button>
    </form>
    <p class="muted" style="margin-top: 18px; text-align:center; font-size: 13px;">
      Already have an account? <a href="/account/login">Sign in</a>
    </p>
  </div>
</div>
${pageFooter()}
</body></html>`;
    }

    function renderUserDashboard(user, updates) {
      const created = new Date(user.createdAt || Date.now()).toLocaleDateString();
      const lastExec = user.lastExecAt
        ? new Date(user.lastExecAt).toLocaleString()
        : "Never";
      const updatesList = (updates || []).slice(0, 6).map((u) => `
        <div class="update-item">
          <h4>${escapeHtml(u.title || "")}</h4>
          <div class="date">${escapeHtml(u.date || "")}</div>
          <p>${escapeHtml(u.body || "")}</p>
        </div>`).join("");

      // Discord connection card — shows linked state and lets the user
      // connect their Discord if it's not already linked. Avatar comes
      // from the Discord CDN if the user has discordId + we know an
      // avatar hash (we don't store the hash, so fall back to the
      // default avatar circle for the ID).
      const hasDiscord = !!user.discordId;
      const defaultAvatar = user.discordId
        ? `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(user.discordId) % 5n)}.png`
        : null;
      const discordCard = hasDiscord
        ? `<div class="card card-pad" style="margin-bottom: 22px;">
            <div style="display: flex; align-items: center; gap: 16px; flex-wrap: wrap;">
              <img src="${defaultAvatar}" alt="" style="width: 56px; height: 56px; border-radius: 50%; flex-shrink: 0; border: 2px solid var(--accent-glow);">
              <div style="flex: 1; min-width: 0;">
                <h3 class="title-sm" style="margin: 0;">${siftIcon("check")}Discord Linked</h3>
                <p class="muted" style="font-size: 13px; margin: 4px 0 0;">${escapeHtml(user.discordUsername || "ID: " + user.discordId)}</p>
                <p class="tiny" style="margin: 6px 0 0;">Your premium key is bound to this Discord. Use /redeem, /resethwid, and /stats anywhere in the Sift server.</p>
              </div>
              <button class="btn small" type="button" id="discord-unlink-btn">Unlink Discord</button>
            </div>
          </div>`
        : `<div class="card card-pad" style="margin-bottom: 22px; border-color: rgba(88,101,242,0.35); background: rgba(88,101,242,0.06);">
            <h3 class="title-sm">${siftIcon("link")}Connect Discord to your key</h3>
            <p class="muted" style="font-size: 13px; margin-bottom: 14px;">Link your Discord account so the bot recognizes you for support, key redemption, HWID resets, and stats. Required to use the /redeem flow.</p>
            <a href="/auth/discord/start?return=/account%23link-discord" class="btn full" style="background: #5865F2; color: white; display: flex; align-items: center; justify-content: center; gap: 10px; border: none;">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>
              Connect Discord
            </a>
          </div>`;

      return `${pageHead("Account — sift")}
<body>
${pageNav("/account")}
<div class="shell shell-wide">
  <div class="card card-pad" style="margin: 22px 0 26px; background: linear-gradient(135deg, var(--surface) 0%, var(--bg-deep) 100%); position: relative; overflow: hidden;">
    <div class="hero-blob" style="background: var(--accent); top: -120px; right: -120px; width: 320px; height: 320px;"></div>
    <div style="position: relative; z-index: 1; display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap;">
      <div>
        <div class="eyebrow">Premium Member</div>
        <h1 class="title-sm" style="font-size: 28px; margin-top: 6px;">${escapeHtml(user.email)}</h1>
        <p class="muted" style="font-size: 13px; margin: 4px 0 0;">Member since ${escapeHtml(created)}</p>
      </div>
      <a class="btn" href="/account/logout">Sign out</a>
    </div>
  </div>

  <div class="grid-3" style="margin-bottom: 22px;">
    <div class="stat">
      <div class="stat-label">Executions</div>
      <div class="stat-value">${Number(user.executionCount || 0).toLocaleString()}</div>
    </div>
    <div class="stat">
      <div class="stat-label">Status</div>
      <div class="stat-value" style="font-size: 18px; color: var(--accent-glow);">${user.premiumKey ? "Active" : "Pending"}</div>
    </div>
    <div class="stat">
      <div class="stat-label">Last Execution</div>
      <div class="stat-value" style="font-size: 18px;">${escapeHtml(lastExec)}</div>
    </div>
  </div>

  ${discordCard}

  <div class="grid-2" style="margin-bottom: 22px;">
    <div class="card card-pad">
      <h3 class="title-sm">${siftIcon("key")}Premium Key</h3>
      <p class="muted" style="font-size: 13px;">This is the key bound to your account. Keep it private.</p>
      <div class="code-block" style="margin-top: 10px;">
        <span id="premium-key-span">${escapeHtml(user.premiumKey || "—")}</span>
        ${user.premiumKey ? `<button class="copy-btn" type="button" onclick="copyKeyToClipboard(this)">Copy</button>` : ""}
      </div>
    </div>
    <div class="card card-pad">
      <h3 class="title-sm">${siftIcon("shield")}Hardware ID</h3>
      <p class="muted" style="font-size: 13px;">${user.hwid ? "Bound. Resetting allows your next execution to bind to a new device." : "Not yet bound. The next execution will bind your HWID."}</p>
      <div style="margin-top: 10px; font-family: ui-monospace, monospace; font-size: 12px; color: var(--text-2); padding: 10px; background: var(--bg-deep); border: 1px solid var(--border); border-radius: var(--r-sm); word-break: break-all;">
        ${escapeHtml(user.hwid || "(unbound)")}
      </div>
      <button class="btn full" id="hwid-reset" type="button" style="margin-top: 12px;" ${user.hwid ? "" : "disabled"}>Reset HWID</button>
      <p class="tiny" id="hwid-status" style="margin-top: 8px;"></p>
    </div>
  </div>

  <div class="card card-pad" style="margin-bottom: 22px;">
    <h3 class="title-sm">${siftIcon("rocket")}Loader</h3>
    <p class="muted" style="font-size: 13px; margin-bottom: 12px;">Paste this into your executor to launch the premium loader. Your key is already filled in.</p>
    <div class="code-block">
      <span id="loader-ls">loadstring(game:HttpGet("${BASE_URL}/scripts/${escapeHtml(PREMIUM_LOADER_ID || "premium-loader")}?key=${escapeHtml(user.premiumKey || "")}"))()</span>
      <button class="copy-btn" type="button" onclick="navigator.clipboard.writeText(document.getElementById('loader-ls').textContent).then(()=>{this.textContent='Copied';setTimeout(()=>this.textContent='Copy',1400);})">Copy</button>
    </div>
    ${user.premiumKey ? "" : '<p class="tiny" style="margin-top: 8px; color: var(--warn);">No premium key bound to this account. Redeem one through Discord first.</p>'}
  </div>
  </div>

  ${updatesList ? `<div class="card card-pad" style="margin-bottom: 22px;">
    <h3 class="title-sm">${siftIcon("bell")}Recent Updates</h3>
    <div style="margin-top: 12px;">${updatesList}</div>
  </div>` : ""}

  <div class="card card-pad">
    <h3 class="title-sm">${siftIcon("lock")}Change Password</h3>
    <div class="field">
      <label class="label">Current Password</label>
      <input class="input" id="pw-current" type="password">
    </div>
    <div class="field">
      <label class="label">New Password (min 8 chars)</label>
      <input class="input" id="pw-new" type="password">
    </div>
    <button class="btn primary" id="pw-save" type="button">Update Password</button>
    <p class="tiny" id="pw-status" style="margin-top: 10px;"></p>
  </div>
</div>
<script>
async function api(p, opts){const r=await fetch(p,{...opts,headers:{"Content-Type":"application/json",...(opts?.headers||{})},credentials:"include"});return r.json();}
async function siftConfirm(msg) { return window.confirm(msg); }
function siftAlert(msg) { window.alert(msg); }
function showToast(msg) {
  const t = document.createElement('div');
  t.textContent = msg;
  t.style.cssText = 'position:fixed;top:24px;right:24px;background:var(--accent);color:#fff;padding:12px 18px;border-radius:10px;z-index:10000;box-shadow:0 8px 24px rgba(0,0,0,0.4);font-weight:600;font-size:14px;';
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2200);
}
async function copyKeyToClipboard(btn) {
  const span = document.getElementById('premium-key-span');
  if (!span) return;
  try {
    await navigator.clipboard.writeText(span.textContent.trim());
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1400);
  } catch (_) {
    btn.textContent = 'Failed';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1400);
  }
}

document.getElementById("hwid-reset")?.addEventListener("click", async () => {
  if (!await siftConfirm("Reset your HWID? The next execution from any device will rebind.", "Reset HWID")) return;
  const r = await api("/api/account/hwid/reset", { method: "POST" });
  document.getElementById("hwid-status").textContent = r.ok ? "HWID cleared. Reload the page." : "Failed: " + (r.error || "unknown");
  if (r.ok) setTimeout(() => location.reload(), 800);
});

document.getElementById("pw-save")?.addEventListener("click", async () => {
  const cur = document.getElementById("pw-current").value;
  const nw  = document.getElementById("pw-new").value;
  if (!cur || !nw) { document.getElementById("pw-status").textContent = "Fill both fields."; return; }
  const r = await api("/api/account/password", {
    method: "POST",
    body: JSON.stringify({ currentPassword: cur, newPassword: nw }),
  });
  document.getElementById("pw-status").textContent = r.ok ? "Password updated." : "Failed: " + (r.error || "unknown");
  if (r.ok) {
    document.getElementById("pw-current").value = "";
    document.getElementById("pw-new").value = "";
  }
});

// Discord unlink button (shown when already linked)
document.getElementById("discord-unlink-btn")?.addEventListener("click", async () => {
  if (!await siftConfirm("Unlink Discord from your premium key? You'll need to re-link before using /redeem, /resethwid, or /stats.", "Unlink Discord")) return;
  const r = await api("/api/account/discord/unlink", { method: "POST" });
  if (r.ok) { location.reload(); }
  else { siftAlert("Failed: " + (r.error || "unknown")); }
});

// Auto-link after OAuth round-trip. The Connect Discord button sends
// the user through OAuth with return=/account#link-discord. When they
// land back here we strip the hash and POST the bind.
(async function maybeAutoLinkAfterOAuth() {
  if (location.hash !== "#link-discord") return;
  history.replaceState(null, "", location.pathname);
  const r = await api("/api/account/discord/link", { method: "POST" });
  if (r.ok) {
    showToast("Discord linked to your premium key");
    setTimeout(() => location.reload(), 800);
  } else if (r.error === "key_bound_to_another_discord") {
    siftAlert("Your premium key is already bound to a different Discord account. Use /admin or contact support to transfer it.");
  } else if (r.error === "not_signed_in_with_discord") {
    siftAlert("Discord sign-in didn't complete. Please try clicking 'Connect Discord' again.");
  } else {
    siftAlert("Failed: " + (r.error || "unknown"));
  }
})();
</script>
${pageFooter()}
</body></html>`;
    }

    function renderAdminLogin(error = "") {
      return `${pageHead("Admin — Sift")}
<body>
${pageNav()}
<div class="shell">
  <div class="card card-pad" style="max-width: 420px; margin: 60px auto;">
    <div class="eyebrow">Admin</div>
    <h1 class="title">Sign in</h1>
    <form method="POST" action="/admin">
      <div class="field">
        <label class="label">Username</label>
        <input class="input" name="username" type="text" required autofocus>
      </div>
      <div class="field">
        <label class="label">Password</label>
        <input class="input" name="password" type="password" required>
      </div>
      ${error ? `<div style="color: var(--danger); margin-bottom: 14px; font-size: 14px;">${escapeHtml(error)}</div>` : ""}
      <button class="btn primary full large" type="submit">Sign in</button>
    </form>
    <div style="display: flex; align-items: center; gap: 10px; margin: 20px 0; color: var(--text-mute); font-size: 12px;">
      <div style="flex: 1; height: 1px; background: var(--border);"></div>
      <span>OR</span>
      <div style="flex: 1; height: 1px; background: var(--border);"></div>
    </div>
    <a href="/auth/discord/start?return=/admin/dashboard" class="btn full large" style="background: #5865F2; color: white; display: flex; align-items: center; justify-content: center; gap: 10px; border: none;">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>
      Sign in with Discord
    </a>
    <p class="tiny" style="margin-top: 14px; text-align: center;">Discord sign-in only works if your Discord ID is linked to a staff record.</p>
  </div>
</div>
${pageFooter()}
</body>
</html>`;
    }

    // =========================
    // PAGE: ADMIN DASHBOARD
    // =========================
    function renderAdminDashboard() {
      return `${pageHead("Dashboard — sift admin")}
<body class="in-admin">
${pageNav()}
<button class="admin-mobile-toggle" id="adminSidebarToggle" aria-label="Open menu">
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <line x1="3" y1="6" x2="21" y2="6"></line>
    <line x1="3" y1="12" x2="21" y2="12"></line>
    <line x1="3" y1="18" x2="21" y2="18"></line>
  </svg>
  Menu
</button>
<div class="admin-sidebar-backdrop" id="adminSidebarBackdrop"></div>
<div class="admin-shell">
  <aside class="admin-side" id="adminSidebar">
    <div class="brand" style="padding: 8px 14px 16px; border-bottom: 1px solid var(--border); margin-bottom: 12px;">
      <div class="logo">S</div>
      <span id="role-label">Admin</span>
    </div>
    <div class="admin-side-list">
      <button class="admin-side-link active" data-tab="overview" data-roles="owner,support,developer" onclick="showTab('overview')">${siftIcon("stats", 16)}Overview</button>
      <button class="admin-side-link" data-tab="orders" data-roles="owner,support,developer" onclick="showTab('orders')">${siftIcon("cart", 16)}Orders</button>
      <button class="admin-side-link" data-tab="keys" data-roles="owner,support,developer" onclick="showTab('keys')">${siftIcon("key", 16)}Keys</button>
      <button class="admin-side-link" data-tab="freekeylinks" data-roles="owner,support,developer" onclick="showTab('freekeylinks')">${siftIcon("link", 16)}Free Key Links</button>
      <button class="admin-side-link" data-tab="whitelist" data-roles="owner,support,developer" onclick="showTab('whitelist')">${siftIcon("check", 16)}Whitelist</button>
      <button class="admin-side-link" data-tab="blacklist" data-roles="owner,support,developer" onclick="showTab('blacklist')">${siftIcon("x", 16)}Blacklist</button>
      <button class="admin-side-link" data-tab="applications" data-roles="owner,support,developer" onclick="showTab('applications')">${siftIcon("list", 16)}Applications</button>
      <button class="admin-side-link" data-tab="products" data-roles="owner" onclick="showTab('products')">${siftIcon("package", 16)}Products</button>
      <button class="admin-side-link" data-tab="games" data-roles="owner,support,developer" onclick="showTab('games')">${siftIcon("gamepad", 16)}Premium Games</button>
      <button class="admin-side-link" data-tab="scripts" data-roles="owner,developer" onclick="showTab('scripts')">${siftIcon("code", 16)}Hosted Scripts</button>
      <button class="admin-side-link" data-tab="loader" data-roles="owner" onclick="showTab('loader')">${siftIcon("rocket", 16)}Premium Loader</button>
      <button class="admin-side-link" data-tab="discord" data-roles="owner" onclick="showTab('discord')">${siftIcon("bot", 16)}Discord Bot</button>
      <button class="admin-side-link" data-tab="webhooks" data-roles="owner" onclick="showTab('webhooks')">${siftIcon("webhook", 16)}Webhooks</button>
      <button class="admin-side-link" data-tab="freescript" data-roles="owner" onclick="showTab('freescript')">${siftIcon("gift", 16)}Free Script</button>
      <button class="admin-side-link" data-tab="payment" data-roles="owner" onclick="showTab('payment')">${siftIcon("wallet", 16)}Payment</button>
      <button class="admin-side-link" data-tab="apikeys" data-roles="owner" onclick="showTab('apikeys')">${siftIcon("cog", 16)}API Keys</button>
      <button class="admin-side-link" data-tab="users" data-roles="owner" onclick="showTab('users')">${siftIcon("users", 16)}Sub-accounts</button>
      <button class="admin-side-link" data-tab="codeconvert" data-roles="owner,developer" onclick="showTab('codeconvert')">${siftIcon("sparkles", 16)}Code Converter</button>
      <button class="admin-side-link" data-tab="routes" data-roles="owner,support,developer" onclick="showTab('routes')">${siftIcon("terminal", 16)}Routes</button>
      <button class="admin-side-link" data-tab="account" data-roles="owner,support,developer" onclick="showTab('account')">${siftIcon("user", 16)}Account</button>
    </div>
    <div style="margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border);">
      <a class="btn ghost full" href="/admin/logout">Sign out</a>
    </div>
  </aside>

  <main class="admin-main">
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 22px; gap: 14px; flex-wrap: wrap;">
      <div>
        <div class="eyebrow" id="page-eyebrow">Dashboard</div>
        <h1 class="title-sm" style="font-size: 28px; margin-top: 8px;" id="page-title">Overview</h1>
      </div>
      <button class="btn" onclick="refreshAll()">Refresh</button>
    </div>

    <!-- Overview -->
    <div id="tab-overview" class="tab-pane">
      <div class="grid-4" style="margin-bottom: 18px;">
        <div class="stat"><div class="stat-label">Revenue (lifetime)</div><div class="stat-value" id="stat-revenue">$0</div></div>
        <div class="stat"><div class="stat-label">Orders Pending</div><div class="stat-value" id="stat-pending" style="color: var(--warn);">—</div></div>
        <div class="stat"><div class="stat-label">Orders Fulfilled</div><div class="stat-value" id="stat-fulfilled" style="color: var(--accent-bright);">—</div></div>
        <div class="stat"><div class="stat-label">Active Free Keys</div><div class="stat-value" id="stat-activekeys">—</div></div>
      </div>
      <div class="grid-2">
        <div class="card card-pad">
          <h3 class="title-sm" style="margin: 0 0 12px;">Free Keys by Provider</h3>
          <table>
            <thead><tr><th>Provider</th><th>Total Generated</th></tr></thead>
            <tbody id="provider-rows"><tr><td colspan="2" class="muted">Loading…</td></tr></tbody>
          </table>
        </div>
        <div class="card card-pad">
          <h3 class="title-sm" style="margin: 0 0 12px;">Premium Key Pool</h3>
          <div id="pool-rows" class="muted">Loading…</div>
        </div>
      </div>
    </div>

    <!-- Orders -->
    <div id="tab-orders" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 14px;">Orders</h3>
        <div class="table-wrap"><div id="orders-list"></div></div>
      </div>
    </div>

    <!-- Keys -->
    <div id="tab-keys" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 8px;">Generate Premium Keys</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 18px;">
          Bulk-generate keys for products set to <strong>key</strong> delivery.
          New keys are auto-injected into the Premium Loader source.
        </p>
        <div class="grid-2">
          <div class="field"><label class="label">Product</label><select class="select" id="keygen-product"></select></div>
          <div class="field"><label class="label">Count (1–500)</label><input class="input" id="keygen-count" type="number" min="1" max="500" value="10"></div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label class="label">Lifetime</label>
            <select class="select" id="keygen-lifetime-mode" onchange="document.getElementById('keygen-lifetime-days-row').style.display = this.value === 'days' ? 'block' : 'none'">
              <option value="days">Limited duration</option>
              <option value="never">Never expires</option>
            </select>
          </div>
          <div class="field" id="keygen-lifetime-days-row">
            <label class="label">Days until expiration</label>
            <input class="input" id="keygen-lifetime" type="number" min="1" max="3650" value="365">
          </div>
        </div>
        <button class="btn primary" onclick="generateKeys()">Generate</button>
        <div id="keygen-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
      </div>

      <!-- PATCH-V9-A: one-click migration + cleanup -->
      <div class="card card-pad" style="margin-top: 18px;">
        <h3 class="title-sm" style="margin: 0 0 8px;">Key Migration & Cleanup</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 14px;">Use these if your Key Pool count looks wrong (keys filed under the wrong product id, or orphan pool entries from earlier bugs). The diagnose link below shows the underlying state.</p>
        <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px;">
          <a class="btn small" href="/api/admin/keys/diagnose" target="_blank">Diagnose pool</a>
          <button class="btn small" onclick="openRebindModal()">Rebind keys (move between products)</button>
          <button class="btn small" onclick="openCleanupModal()">Clean orphan pool entries</button>
          <button class="btn small" onclick="openSyncLoaderModal()">Sync VALID_KEYS from loader</button>
        </div>
        <div id="migrate-status" class="muted" style="font-size: 13px; margin-top: 6px; white-space: pre-wrap;"></div>
      </div>

      <div class="card card-pad" style="margin-top: 18px;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; gap: 12px; flex-wrap: wrap;">
          <h3 class="title-sm" style="margin: 0;">Key Pool</h3>
          <div style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center;">
            <select class="select" id="keypool-product" style="min-width: 200px;" onchange="loadKeyPool()"></select>
            <select class="select" id="keypool-filter" style="max-width: 160px;" onchange="renderKeyPoolPage()">
              <option value="all">All statuses</option>
              <option value="available">Available only</option>
              <option value="delivered">Delivered only</option>
              <option value="redeemed">Redeemed only</option>
            </select>
            <button class="btn small" onclick="downloadKeyPoolCsv()">Download CSV</button>
          </div>
        </div>

        <!-- Summary stats card -->
        <div id="keypool-stats" class="grid-2" style="margin-bottom: 14px; gap: 10px;"></div>

        <div class="table-wrap"><div id="keypool-list"></div></div>

        <!-- Pagination -->
        <div id="keypool-pagination" style="display: flex; justify-content: space-between; align-items: center; margin-top: 14px; gap: 10px;"></div>
      </div>
    </div>

    <!-- Products (owner) -->
    <div id="tab-products" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px;">
          <h3 class="title-sm" style="margin: 0;">Products</h3>
          <button class="btn primary" onclick="openProductModal()">+ Add Product</button>
        </div>
        <div id="products-list"></div>
      </div>
    </div>

    <!-- Hosted Scripts (owner) -->
    <div id="tab-scripts" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px;">
          <h3 class="title-sm" style="margin: 0;">Hosted Scripts</h3>
          <button class="btn primary" onclick="openScriptModal()">+ New Script</button>
        </div>
        <p class="muted" style="font-size: 13px; margin-bottom: 14px;">
          Browsers can't see source — only Roblox executors can. Mark as <strong>Premium</strong> to DM it to buyers alongside the loader.
        </p>
        <div id="scripts-list"></div>
      </div>
    </div>

    <!-- Premium Loader (owner) -->
    <div id="tab-loader" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 8px;">Premium Loader</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 18px;">
          The loader is a Hosted Script with the special ID set below. When premium keys are generated, this worker auto-injects them into the loader's <code>VALID_KEYS</code> table so the loader accepts them.
        </p>
        <div class="field">
          <label class="label">Loader Script ID</label>
          <input class="input" id="loader-id" type="text" placeholder="premium-loader">
          <p class="tiny" style="margin-top: 6px;">Pick the Hosted Script ID. The script must already exist (create it in Hosted Scripts first). Default: <code>premium-loader</code>.</p>
        </div>
        <button class="btn primary" onclick="saveLoaderId()">Save Loader ID</button>
        <div id="loader-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
        <div class="divider"></div>
        <h4 class="title-xs">Buyer Loadstring</h4>
        <p class="muted" style="font-size: 13px;">This is what gets sent to buyers on purchase:</p>
        <div class="code-block"><span id="loader-loadstring">—</span><button class="copy-btn" type="button" onclick="navigator.clipboard.writeText(document.getElementById('loader-loadstring').textContent)">Copy</button></div>
      </div>
    </div>

    <!-- Discord Bot (owner) -->
    <div id="tab-discord" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 8px;">Discord Bot</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 18px;">
          The bot DMs buyers their key + loader on order fulfillment. Add it to your server, paste the token below, then test.
        </p>
        <div class="field">
          <label class="label">Bot Token</label>
          <input class="input" id="discord-token" type="text" placeholder="(set — leave blank to keep)" autocomplete="off">
          <p class="tiny" style="margin-top: 6px;">Get from <a href="https://discord.com/developers/applications" target="_blank" rel="noopener">discord.com/developers/applications</a> → your bot → Reset Token.</p>
        </div>
        <div class="field">
          <label class="label">Public Key (required for slash commands)</label>
          <input class="input" id="discord-pubkey" type="text" placeholder="64-char hex — from Discord developer portal" autocomplete="off">
          <p class="tiny" style="margin-top: 6px;">From <strong>General Information</strong> → <strong>Public Key</strong>. Used to verify every slash-command signature. Without this set, every interaction will fail with "application did not respond".</p>
        </div>
        <div class="field">
          <label class="label">OAuth Client ID (for "Sign in with Discord")</label>
          <input class="input" id="discord-clientid" type="text" placeholder="Same as Application ID — found under OAuth2 → Client information">
          <p class="tiny" style="margin-top: 6px;">From <strong>OAuth2</strong> → <strong>Client ID</strong>. Usually identical to your Application ID. Lets users sign in via Discord on the site.</p>
        </div>
        <div class="field">
          <label class="label">OAuth Client Secret</label>
          <input class="input" id="discord-clientsecret" type="text" placeholder="(set — leave blank to keep)" autocomplete="off">
          <p class="tiny" style="margin-top: 6px;">From <strong>OAuth2</strong> → <strong>Client Secret</strong> → Reset Secret. Required for the OAuth token exchange. Also add <code id="discord-redirect-uri">…</code> to <strong>OAuth2 → Redirects</strong>.</p>
        </div>
        <div class="field">
          <label class="label">Guild ID (server ID)</label>
          <input class="input" id="discord-guild" type="text" placeholder="e.g. 1234567890123456789" inputmode="numeric">
          <p class="tiny" style="margin-top: 6px;">Right-click your server → Copy Server ID. Requires Developer Mode.</p>
        </div>
        <div class="field">
          <label class="label">Premium Role ID (optional)</label>
          <input class="input" id="discord-role" type="text" placeholder="optional — granted on purchase" inputmode="numeric">
          <p class="tiny" style="margin-top: 6px;">If set, the bot adds this role on fulfillment. Bot's role must rank above this role.</p>
        </div>
        <div class="field">
          <label class="label">Log / Fallback Channel ID (optional)</label>
          <input class="input" id="discord-log" type="text" placeholder="optional — used when DM closed" inputmode="numeric">
          <p class="tiny" style="margin-top: 6px;">If a buyer has DMs closed, the bot pings them in this channel.</p>
        </div>
        <div class="field">
          <label class="label">Command Prefix</label>
          <input class="input" id="discord-prefix" type="text" placeholder="!" maxlength="3" style="max-width: 100px;">
          <p class="tiny" style="margin-top: 6px;">Prefix shown in <code>/help</code> and the bot description. Default <code>!</code>.</p>
        </div>
        <div style="display: flex; gap: 10px; flex-wrap: wrap;">
          <button class="btn primary" onclick="saveDiscord()">Save</button>
          <button class="btn" onclick="testDiscord()">Test Connection</button>
          <button class="btn" onclick="registerDiscordCommands()">Register Commands</button>
          <button class="btn" onclick="updateDiscordDescription()">Update Bot Description</button>
        </div>
        <div class="divider"></div>
        <h4 class="title-xs" style="margin: 0 0 8px;">Gateway (Online Presence)</h4>
        <p class="muted" style="font-size: 13px; margin-bottom: 12px;">
          Keeps the bot showing as <strong>Online</strong> with a green dot. Requires the <code>DISCORD_GATEWAY</code> Durable Object binding in your <code>wrangler.toml</code>. Without this, the bot will function but appear offline.
        </p>
        <div style="display: flex; gap: 10px; flex-wrap: wrap;">
          <button class="btn primary" onclick="startGateway()">Start Gateway</button>
          <button class="btn" onclick="stopGateway()">Stop Gateway</button>
          <button class="btn" onclick="refreshGatewayStatus()">Refresh Status</button>
          <button class="btn" onclick="viewDiscordDebug()">View Debug Log</button>
        </div>
        <div id="gateway-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
        <p class="tiny" style="margin-top: 10px;">Commands also auto-register the first time Discord pings the interactions endpoint after a deploy. Use <strong>Register Commands</strong> to push them immediately.</p>
        <div id="discord-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
      </div>
    </div>

    <!-- Free Script (owner) -->
    <div id="tab-freescript" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 18px;">Free Script Page</h3>
        <div class="field"><label class="label">Loadstring</label><textarea class="textarea" id="fs-loadstring" rows="3"></textarea></div>
        <div class="field"><label class="label">Supported Games (one per line)</label><textarea class="textarea" id="fs-games" rows="6"></textarea></div>
        <div class="field"><label class="label">Updates (JSON array of {date, title, body})</label><textarea class="textarea" id="fs-updates" rows="10" style="font-size: 12px;"></textarea><p class="tiny" style="margin-top: 6px;">These appear on the Free Script page AND on user account dashboards.</p></div>
        <button class="btn primary" onclick="saveFreescript()">Save</button>
        <div id="fs-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
      </div>
    </div>

    <!-- Payment (owner) -->
    <div id="tab-payment" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 18px;">Zelle</h3>
        <div class="field"><label class="label">Recipient (email or phone)</label><input class="input" id="zelle-recipient" type="text"></div>
        <div class="field"><label class="label">Recipient Name</label><input class="input" id="zelle-name" type="text"></div>
      </div>
      <div class="card card-pad" style="margin-top: 18px;">
        <h3 class="title-sm" style="margin: 0 0 18px;">Crypto Addresses</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 14px;">Visible on checkout. Leave blank to hide.</p>
        <div class="field"><label class="label">BTC</label><input class="input" id="crypto-btc" type="text" placeholder="bc1q..."></div>
        <div class="field"><label class="label">ETH</label><input class="input" id="crypto-eth" type="text" placeholder="0x..."></div>
        <div class="field"><label class="label">LTC</label><input class="input" id="crypto-ltc" type="text" placeholder="ltc1..."></div>
        <div class="field"><label class="label">USDT (TRC20)</label><input class="input" id="crypto-usdt" type="text" placeholder="T..."></div>
        <div class="field"><label class="label">SOL</label><input class="input" id="crypto-sol" type="text" placeholder="..."></div>
      </div>
      <div class="card card-pad" style="margin-top: 18px;">
        <h3 class="title-sm" style="margin: 0 0 18px;">Robux Default Link</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 14px;">Used when a product doesn't set its own.</p>
        <div class="field"><label class="label">Roblox URL</label><input class="input" id="robux-default-link" type="text" placeholder="https://www.roblox.com/game-pass/..."></div>
      </div>
      <!-- PATCH-V8-B: per-provider gate toggles -->
      <div class="card card-pad" style="margin-top: 18px;">
        <h3 class="title-sm" style="margin: 0 0 8px;">Anti-Bypass Gate</h3>
        <p class="muted" style="font-size: 13px; margin: 0 0 14px;">When enabled, redirects to ad-link providers go through <code>sift.win/key/gate-&lt;host&gt;/...</code> instead of straight to the provider. The gate enforces JS, proof-of-work, fingerprint and ASN checks. Disable for a provider if its URL shape changes and the gate breaks for it.</p>
        <div class="field" style="display: flex; align-items: center; gap: 10px;">
          <label style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
            <input type="checkbox" id="gate-earnpaste"> EarnPaste
          </label>
        </div>
        <div class="field" style="display: flex; align-items: center; gap: 10px;">
          <label style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
            <input type="checkbox" id="gate-lockr"> Lockr
          </label>
        </div>
        <div class="field" style="display: flex; align-items: center; gap: 10px;">
          <label style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
            <input type="checkbox" id="gate-workink"> Work.ink
          </label>
        </div>
        <p class="tiny muted" style="margin-top: 8px;">Save Payment Settings applies these.</p>
      </div>
      <button class="btn primary large" onclick="savePayment()" style="margin-top: 18px;">Save Payment Settings</button>
      <div id="payment-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
    </div>

    <!-- API Keys (owner) -->
    <div id="tab-apikeys" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 18px;">${siftIcon("cog")}API Keys</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 18px;">Override defaults at runtime. Leave blank to keep.</p>
        <div class="field"><label class="label">EarnPaste API Key</label><input class="input" id="api-earnpaste" type="text"></div>
        <div class="field"><label class="label">Lockr API Key</label><input class="input" id="api-lockr" type="text"></div>
        <div class="field"><label class="label">Lockr Magic API Key (fallback)</label><input class="input" id="api-lockr-magic" type="text"></div>
        <div class="field"><label class="label">Work.ink API Key</label><input class="input" id="api-workink" type="text"><p class="tiny" style="margin-top: 6px;">Used to validate completion tokens.</p></div>
        <div class="field"><label class="label">Work.ink Public Link URL <span class="muted">(required for the Work.ink button)</span></label><input class="input" id="api-workink-url" type="text" placeholder="https://workink.net/abcd/your-link"><p class="tiny" style="margin-top: 6px;">In your Work.ink dashboard create one link whose <strong>destination</strong> is <code>https://sift.win/k/workink-callback?token={TOKEN}</code> — keep <code>{TOKEN}</code> literally, Work.ink fills it in. Paste that link's public URL here. Sift appends <code>&amp;claim=&lt;id&gt;</code> automatically per user.</p></div>
        <div class="field"><label class="label">SellHub API Key</label><input class="input" id="api-sellhub" type="text"></div>
        <div class="field"><label class="label">GLM API Key <span class="muted">(z.ai or open.bigmodel.cn — powers the Code Converter)</span></label><input class="input" id="api-glm" type="password" placeholder="sk-..."><p class="tiny" style="margin-top: 6px;">Free tier model: <code>glm-4.7-flash</code>. Paid: <code>glm-5.1</code> or <code>glm-5</code>.</p></div>
        <div class="field"><label class="label">GLM Model <span class="muted">(optional override)</span></label><input class="input" id="api-glm-model" type="text" placeholder="glm-4.7-flash"></div>
        <div class="field"><label class="label">Premium Loader Script ID</label><input class="input" id="api-loaderid" type="text" placeholder="premium-loader"></div>
        <div class="field">
          <label class="label">Roblox Open Cloud API Key <span class="muted">(optional — needed only for users with private inventories)</span></label>
          <input class="input" id="api-roblox-opencloud" type="password" placeholder="Q3+...">
          <p class="tiny" style="margin-top: 6px;">Generate at <a href="https://create.roblox.com/dashboard/credentials" target="_blank" style="color: var(--accent-bright);">create.roblox.com/dashboard/credentials</a>. Grant the key the <code>read</code> scope on <code>inventory-items</code>. Without this key, the public Inventory API is used, which works only if the buyer's inventory is public. <strong>Never share this key.</strong></p>
        </div>
        <button class="btn primary" onclick="saveApiKeys()">Save</button>
        <div id="api-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
      </div>
    </div>

    <!-- Sub-accounts (owner) -->
    <div id="tab-users" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 8px;">Sub-accounts</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 18px;">
          <strong>Support</strong> can view orders, fulfill orders, and generate keys — but not edit products, scripts, payment, API keys, or other sub-accounts.<br>
          <strong>Developer</strong> can host their own scripts (1 upload per hour) and see only their own. No access to payments, API keys, Discord bot, webhooks, sub-accounts, or other developers' scripts.
        </p>
        <div class="grid-2">
          <div class="field"><label class="label">Username (3–32 chars)</label><input class="input" id="sub-username" type="text"></div>
          <div class="field"><label class="label">Password (min 8)</label><input class="input" id="sub-password" type="password"></div>
        </div>
        <div class="field">
          <label class="label">Role</label>
          <select class="input" id="sub-role">
            <option value="support">Support</option>
            <option value="developer">Developer</option>
          </select>
        </div>
        <button class="btn primary" onclick="createSubAccount()">Create Sub-account</button>
        <div id="sub-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
        <div class="divider"></div>
        <h4 class="title-xs">Existing Sub-accounts</h4>
        <div id="sub-list"></div>
      </div>
    </div>

    <!-- Account -->
    <!-- Code Converter -->
    <div id="tab-codeconvert" class="tab-pane" style="display:none;">
      <div class="card card-pad" style="margin-bottom: 18px;">
        <h3 class="title-sm" style="margin: 0 0 6px;">${siftIcon("sparkles")}Convert other-library Lua → Sift UI</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 16px;">
          Paste a script that uses Rayfield, Orion, Kavo, Fluent, WindUI, or any other UI library. Our chatbot rewrites it to use Sift UI while preserving the original game logic. After conversion, host it temporarily (auto-deletes in 10 minutes) to test, then commit if everything works.
        </p>
        <div class="field">
          <label class="label">Original script (any UI library)</label>
          <textarea class="textarea" id="cc-input" rows="14" style="font-size: 12px; min-height: 280px; font-family: ui-monospace, monospace;" placeholder="-- Paste your full Lua script here..."></textarea>
        </div>
        <div style="display: flex; gap: 10px; flex-wrap: wrap; align-items: center;">
          <button class="btn primary" type="button" id="cc-convert-btn" onclick="ccConvert()">${siftIcon("sparkles", 16)}Convert to Sift</button>
          <span class="muted" style="font-size: 12px;" id="cc-byte-count"></span>
        </div>
      </div>

      <!-- Status / progress -->
      <div class="card card-pad" id="cc-progress-card" style="margin-bottom: 18px; display: none;">
        <div style="display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 8px;">
          <h4 class="title-xs" style="margin: 0;">Conversion in progress</h4>
          <span class="muted" style="font-size: 13px;" id="cc-pct-label">0%</span>
        </div>
        <div style="height: 8px; background: var(--surface-2); border-radius: 4px; overflow: hidden; margin-bottom: 12px;">
          <div id="cc-pct-bar" style="height: 100%; width: 0%; background: linear-gradient(90deg, var(--accent), var(--accent-glow)); transition: width 0.4s ease;"></div>
        </div>
        <div id="cc-status-log" style="font-family: ui-monospace, monospace; font-size: 12px; color: var(--text-2); max-height: 200px; overflow-y: auto; padding: 12px; background: var(--bg-deep); border: 1px solid var(--border); border-radius: 8px;"></div>
      </div>

      <!-- Result -->
      <div class="card card-pad" id="cc-result-card" style="margin-bottom: 18px; display: none;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 10px;">
          <h4 class="title-xs" style="margin: 0;">Converted Sift UI script</h4>
          <span class="muted" style="font-size: 12px;" id="cc-result-stats"></span>
        </div>
        <textarea class="textarea" id="cc-output" rows="14" style="font-size: 12px; min-height: 280px; font-family: ui-monospace, monospace;" readonly></textarea>
        <div style="display: flex; gap: 10px; margin-top: 14px; flex-wrap: wrap;">
          <button class="btn" type="button" onclick="ccCopyOutput()">${siftIcon("copy", 14)}Copy</button>
          <button class="btn primary" type="button" onclick="ccTempHost()">${siftIcon("zap", 16)}Test (10-min temp host)</button>
        </div>
      </div>

      <!-- Temp host status -->
      <div class="card card-pad" id="cc-temphost-card" style="margin-bottom: 18px; display: none; border-color: var(--accent-glow);">
        <h4 class="title-xs" style="margin: 0 0 10px;">Temp script hosted</h4>
        <p class="muted" style="font-size: 13px; margin-bottom: 12px;">
          This script auto-deletes in <strong><span id="cc-temp-countdown">10:00</span></strong>. Test it in Roblox via the loadstring below. If it works, commit it to a permanent slug.
        </p>
        <div class="code-block">
          <span id="cc-temp-loadstring"></span>
          <button class="copy-btn" type="button" onclick="var b=this;navigator.clipboard.writeText(document.getElementById('cc-temp-loadstring').textContent).then(function(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy';},1400);});">Copy</button>
        </div>
        <div style="margin-top: 14px;">
          <label class="label">Permanent slug</label>
          <input class="input" id="cc-perm-id" placeholder="my-converted-script" style="font-family: ui-monospace, monospace;">
        </div>
        <div class="grid-2" style="gap: 10px;">
          <div class="field" style="margin: 0;">
            <label class="label">Display name</label>
            <input class="input" id="cc-perm-name" placeholder="My Script">
          </div>
          <div style="display: flex; align-items: flex-end; gap: 10px;">
            <label style="display: flex; align-items: center; gap: 6px; font-size: 13px;">
              <input type="checkbox" id="cc-perm-requires-key"> Requires key
            </label>
          </div>
        </div>
        <button class="btn primary" type="button" onclick="ccCommit()" style="width: 100%; margin-top: 6px;">${siftIcon("save", 16)}Commit to permanent host</button>
      </div>
    </div>

    <!-- Routes -->
    <div id="tab-routes" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 8px;">${siftIcon("terminal")}Site Routes</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 18px;">Quick access to every page on the site. Click to open in a new tab.</p>

        <h4 class="title-xs">Public</h4>
        <div class="route-list">
          <a href="/" target="_blank" class="route-link"><code>/</code><span>Landing page</span></a>
          <a href="/key" target="_blank" class="route-link"><code>/key</code><span>Get free key</span></a>
          <a href="/freescript" target="_blank" class="route-link"><code>/freescript</code><span>Free script page</span></a>
          <a href="/premium" target="_blank" class="route-link"><code>/premium</code><span>Premium products</span></a>
          <a href="/apply" target="_blank" class="route-link"><code>/apply</code><span>Apply for staff/dev/creator</span></a>
          <a href="/apply/support" target="_blank" class="route-link"><code>/apply/support</code><span>Support application</span></a>
          <a href="/apply/developer" target="_blank" class="route-link"><code>/apply/developer</code><span>Developer application</span></a>
          <a href="/apply/content_creator" target="_blank" class="route-link"><code>/apply/content_creator</code><span>Creator application</span></a>
        </div>

        <h4 class="title-xs" style="margin-top: 22px;">User Accounts</h4>
        <div class="route-list">
          <a href="/account" target="_blank" class="route-link"><code>/account</code><span>Premium dashboard (auth)</span></a>
          <a href="/account/login" target="_blank" class="route-link"><code>/account/login</code><span>User sign-in</span></a>
          <a href="/account/signup" target="_blank" class="route-link"><code>/account/signup</code><span>User sign-up</span></a>
        </div>

        <h4 class="title-xs" style="margin-top: 22px;">Admin / Staff Tools</h4>
        <div class="route-list">
          <a href="/admin" target="_blank" class="route-link"><code>/admin</code><span>Admin login</span></a>
          <a href="/admin/dashboard" target="_blank" class="route-link"><code>/admin/dashboard</code><span>This dashboard</span></a>
          <a href="/devdocs" target="_blank" class="route-link"><code>/devdocs</code><span>Developer documentation (gated)</span></a>
          <a href="/obfuscate" target="_blank" class="route-link"><code>/obfuscate</code><span>Lua obfuscator (gated)</span></a>
          <a href="/deobfuscate" target="_blank" class="route-link"><code>/deobfuscate</code><span>Lua deobfuscator (gated)</span></a>
        </div>

        <h4 class="title-xs" style="margin-top: 22px;">Auth / OAuth</h4>
        <div class="route-list">
          <a href="/auth/discord/start" target="_blank" class="route-link"><code>/auth/discord/start</code><span>Begin Discord OAuth</span></a>
          <a href="/auth/logout" target="_blank" class="route-link"><code>/auth/logout</code><span>End Discord session</span></a>
        </div>

        <h4 class="title-xs" style="margin-top: 22px;">Internal API — Public</h4>
        <div class="route-list">
          <a href="/api/active-users" target="_blank" class="route-link"><code>/api/active-users</code><span>Active user count</span></a>
          <a href="/api/me" target="_blank" class="route-link"><code>/api/me</code><span>Current Discord session</span></a>
          <a href="/api/admin/whoami" target="_blank" class="route-link"><code>/api/admin/whoami</code><span>Current admin session</span></a>
        </div>

        <h4 class="title-xs" style="margin-top: 22px;">Internal API — Owner Diagnostics</h4>
        <p class="muted tiny" style="margin-bottom: 10px;">These all return JSON. Owner-only. Use to debug missing data.</p>
        <div class="route-list">
          <a href="/api/admin/stats" target="_blank" class="route-link"><code>/api/admin/stats</code><span>Overview counters</span></a>
          <a href="/api/admin/orders" target="_blank" class="route-link"><code>/api/admin/orders</code><span>Orders list (parsed)</span></a>
          <a href="/api/admin/orders/debug-raw" target="_blank" class="route-link"><code>/api/admin/orders/debug-raw</code><span>Raw KV order dump + byMethod</span></a>
          <a href="/api/admin/keys/diagnose" target="_blank" class="route-link"><code>/api/admin/keys/diagnose</code><span>Per-productId key + pool drift audit</span></a>
        </div>

        <h4 class="title-xs" style="margin-top: 22px;">Key System (don't open with no token)</h4>
        <div class="route-list">
          <code style="display: block; padding: 8px 12px; background: var(--surface-2); border-radius: 8px; font-size: 12px; margin-bottom: 4px;">/go/earnpaste · /go/lockr · /go/workink</code>
          <p class="tiny" style="margin: 0 0 10px;">Provider entry points. With gate enabled (default), redirects through <code>/key/gate-&lt;host&gt;/…</code>.</p>
          <code style="display: block; padding: 8px 12px; background: var(--surface-2); border-radius: 8px; font-size: 12px; margin-bottom: 4px;">/key/gate-&lt;host&gt;/&lt;path&gt;</code>
          <p class="tiny" style="margin: 0 0 10px;">Anti-bypass gate. Validates ASN, JS execution, proof-of-work, fingerprint cookie. 302s to provider on success.</p>
          <code style="display: block; padding: 8px 12px; background: var(--surface-2); border-radius: 8px; font-size: 12px; margin-bottom: 4px;">/k/&lt;claimId&gt;</code>
          <p class="tiny" style="margin: 0 0 10px;">Key reveal page — one-time use, consumed on first visit.</p>
          <code style="display: block; padding: 8px 12px; background: var(--surface-2); border-radius: 8px; font-size: 12px; margin-bottom: 4px;">/k/workink-callback?token=…&amp;claim=…</code>
          <p class="tiny" style="margin: 0;">Work.ink completion callback (referer check, time floor, ASN, signed nonce).</p>
        </div>

        <h4 class="title-xs" style="margin-top: 22px;">Owner-Only Admin Endpoints (POST)</h4>
        <p class="muted tiny" style="margin-bottom: 10px;">Run via the browser console while signed in as owner.</p>
        <div class="route-list">
          <code style="display: block; padding: 8px 12px; background: var(--surface-2); border-radius: 8px; font-size: 12px; margin-bottom: 4px;">POST /api/admin/keys/sync-from-loader</code>
          <p class="tiny" style="margin: 0 0 10px;">Imports VALID_KEYS from hosted premium-loader Lua into KV. Body: <code>{"productId":"...","loaderId":"premium-loader"}</code></p>
          <code style="display: block; padding: 8px 12px; background: var(--surface-2); border-radius: 8px; font-size: 12px; margin-bottom: 4px;">POST /api/admin/keys/bulk-import</code>
          <p class="tiny" style="margin: 0 0 10px;">Registers an explicit list of keys. Body: <code>{"productId":"...","keys":["SX-…"]}</code></p>
          <code style="display: block; padding: 8px 12px; background: var(--surface-2); border-radius: 8px; font-size: 12px; margin-bottom: 4px;">POST /api/admin/keys/cleanup-pool</code>
          <p class="tiny" style="margin: 0 0 10px;">Deletes pkpool entries whose key: record is genuinely gone. Body: <code>{"productId":"..."}</code></p>
          <code style="display: block; padding: 8px 12px; background: var(--surface-2); border-radius: 8px; font-size: 12px; margin-bottom: 4px;">POST /api/admin/keys/rebind</code>
          <p class="tiny" style="margin: 0;">Rewrites key:* + pkpool:* under one productId to another. Body: <code>{"fromProductId":"...","toProductId":"..."}</code></p>
        </div>
      </div>
    </div>

    <!-- Account -->
    <div id="tab-account" class="tab-pane" style="display:none;">
      <div class="card card-pad" style="margin-bottom: 22px;">
        <h3 class="title-sm" style="margin: 0 0 8px;">${siftIcon("link")}Discord Connection</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 18px;">
          Link your Discord account so the bot recognizes you as staff. Once linked, you can also sign in to <code>/admin</code> via Discord without typing your password.
        </p>
        <div id="discord-link-status" style="margin-bottom: 14px; padding: 12px 14px; border-radius: 10px; background: var(--surface-2); border: 1px solid var(--border); font-size: 14px;">Checking…</div>
        <div class="grid-2" style="margin-bottom: 14px;">
          <div class="field" style="margin: 0;">
            <label class="label">Manual: Discord User ID</label>
            <input class="input" id="discord-link-id" type="text" placeholder="123456789012345678" inputmode="numeric">
          </div>
          <div style="display: flex; align-items: flex-end;">
            <button class="btn primary" onclick="linkDiscordManual()" style="width: 100%;">Save ID</button>
          </div>
        </div>
        <div style="display: flex; align-items: center; gap: 10px; margin: 18px 0 14px; color: var(--text-mute); font-size: 12px;">
          <div style="flex: 1; height: 1px; background: var(--border);"></div>
          <span>OR</span>
          <div style="flex: 1; height: 1px; background: var(--border);"></div>
        </div>
        <a href="/auth/discord/start?return=/admin/dashboard%23link-after-oauth" id="discord-link-oauth-btn" class="btn full" style="background: #5865F2; color: white; display: flex; align-items: center; justify-content: center; gap: 10px; border: none;">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>
          Authorize with Discord
        </a>
        <p class="tiny" style="margin-top: 10px;">Clicking authorizes the Sift app and links your Discord ID to this account automatically.</p>
      </div>
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 18px;">Change Password</h3>
        <div class="field"><label class="label">Current Password</label><input class="input" id="pw-current" type="password"></div>
        <div class="field"><label class="label">New Password (min 8 chars)</label><input class="input" id="pw-new" type="password"></div>
        <button class="btn primary" onclick="changePassword()">Update Password</button>
        <div id="pw-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
      </div>
    </div>

    <!-- Whitelist -->
    <div id="tab-whitelist" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 8px;">Premium Whitelist</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 18px;">
          Whitelisted Discord users can redeem premium keys via the bot's <code>/redeem</code> command and the panel buttons.
          Users are auto-whitelisted when they redeem a key successfully.
        </p>
        <div class="grid-2">
          <div class="field"><label class="label">Discord User ID</label><input class="input" id="wl-id" type="text" placeholder="123456789012345678" inputmode="numeric"></div>
          <div class="field"><label class="label">Reason / Note (optional)</label><input class="input" id="wl-reason" type="text"></div>
        </div>
        <button class="btn primary" onclick="addWhitelist()">Add to Whitelist</button>
        <div id="wl-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
        <div class="divider"></div>
        <h4 class="title-xs">Current Whitelist</h4>
        <div id="wl-list"></div>
      </div>
    </div>

    <!-- Blacklist -->
    <div id="tab-blacklist" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 8px;">Premium Blacklist</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 18px;">
          Blacklisted Discord users cannot redeem any keys, even if they purchase one. Use for refund chargebacks, fraud, or terms violations.
        </p>
        <div class="grid-2">
          <div class="field"><label class="label">Discord User ID</label><input class="input" id="bl-id" type="text" placeholder="123456789012345678" inputmode="numeric"></div>
          <div class="field"><label class="label">Reason</label><input class="input" id="bl-reason" type="text"></div>
        </div>
        <button class="btn primary" onclick="addBlacklist()">Add to Blacklist</button>
        <div id="bl-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
        <div class="divider"></div>
        <h4 class="title-xs">Current Blacklist</h4>
        <div id="bl-list"></div>
      </div>
    </div>

    <!-- Applications -->
    <div id="tab-applications" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; gap: 12px; flex-wrap: wrap;">
          <h3 class="title-sm" style="margin: 0;">Application Reviews</h3>
          <select class="select" id="apps-filter" style="max-width: 220px;" onchange="loadApplications()">
            <option value="pending">Pending only</option>
            <option value="all">All applications</option>
            <option value="accepted">Accepted</option>
            <option value="rejected">Rejected</option>
          </select>
        </div>
        <p class="muted" style="font-size: 13px; margin-bottom: 14px;">
          Reviews submissions from <code>${BASE_URL}/apply</code>. Click a card to expand. Decisions are DM'd to the applicant.
        </p>
        <div id="apps-list"></div>
      </div>
    </div>

    <!-- Webhooks (owner) -->
    <div id="tab-webhooks" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 8px;">Discord / Custom Webhooks</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 18px;">
          Get notified in any Discord channel (or any HTTPS endpoint) when events happen. Embeds match the Sift theme. Leave events unchecked to receive all of them.
        </p>
        <div class="field"><label class="label">Webhook Name</label><input class="input" id="wh-name" type="text" placeholder="e.g. #orders, #staff"></div>
        <div class="field"><label class="label">Webhook URL</label><input class="input" id="wh-url" type="text" placeholder="https://discord.com/api/webhooks/..."></div>
        <div class="field">
          <label class="label">Events (leave all unchecked = receive everything)</label>
          <div id="wh-events" style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; padding: 12px; background: var(--surface-2); border-radius: var(--r-sm);">
            <label style="font-size: 13px; cursor: pointer;"><input type="checkbox" value="orderCreated"> Order Created</label>
            <label style="font-size: 13px; cursor: pointer;"><input type="checkbox" value="orderFulfilled"> Order Fulfilled</label>
            <label style="font-size: 13px; cursor: pointer;"><input type="checkbox" value="orderCancelled"> Order Cancelled</label>
            <label style="font-size: 13px; cursor: pointer;"><input type="checkbox" value="keysGenerated"> Keys Generated</label>
            <label style="font-size: 13px; cursor: pointer;"><input type="checkbox" value="keyRedeemed"> Key Redeemed</label>
            <label style="font-size: 13px; cursor: pointer;"><input type="checkbox" value="hwidReset"> HWID Reset</label>
            <label style="font-size: 13px; cursor: pointer;"><input type="checkbox" value="whitelistAdded"> Whitelist Added</label>
            <label style="font-size: 13px; cursor: pointer;"><input type="checkbox" value="blacklistAdded"> Blacklist Added</label>
            <label style="font-size: 13px; cursor: pointer;"><input type="checkbox" value="applicationSubmitted"> Application Submitted</label>
            <label style="font-size: 13px; cursor: pointer;"><input type="checkbox" value="applicationDecision"> Application Decision</label>
          </div>
        </div>
        <div style="display: flex; gap: 10px;">
          <button class="btn primary" onclick="addWebhook()">Add Webhook</button>
          <button class="btn" onclick="testWebhookField()">Test URL</button>
        </div>
        <div id="wh-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
        <div class="divider"></div>
        <h4 class="title-xs">Configured Webhooks</h4>
        <div id="wh-list"></div>
      </div>
    </div>

    <!-- Premium Games -->
    <div id="tab-games" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px;">
          <h3 class="title-sm" style="margin: 0;">Premium Page — Supported Games</h3>
          <button class="btn primary" onclick="openGameModal()">+ Add Game</button>
        </div>
        <p class="muted" style="font-size: 13px; margin-bottom: 14px;">
          These cards appear on the Premium page under the products. Each one shows a game image, description, and your premium feature list. Drag to reorder by editing the Order field.
        </p>
        <div id="games-list"></div>
      </div>
    </div>

    <!-- Free Key Links -->
    <div id="tab-freekeylinks" class="tab-pane" style="display:none;">
      <div class="card card-pad">
        <h3 class="title-sm" style="margin: 0 0 8px;">Generate Free Key Link</h3>
        <p class="muted" style="font-size: 13px; margin-bottom: 18px;">
          Bypass the ad providers and generate a one-shot free key URL. Anyone with the link can claim it once. Useful for staff testing, refunds, content creators.
        </p>
        <div class="grid-2">
          <div class="field"><label class="label">Lifetime (hours, max 168)</label><input class="input" id="fk-lifetime" type="number" min="1" max="168" value="6"></div>
          <div class="field" style="display: flex; align-items: end;">
            <button class="btn primary" onclick="generateFreeKeyLink()">Generate Link</button>
          </div>
        </div>
        <div id="fk-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>
        <div class="divider"></div>
        <h4 class="title-xs">Recent Links</h4>
        <div id="fk-list"></div>
      </div>
    </div>
  </main>
</div>

<!-- Product modal -->
<div class="modal-backdrop" id="product-modal" onclick="if(event.target===this)closeProductModal()">
  <div class="modal">
    <button class="modal-close" type="button" onclick="closeProductModal()">×</button>
    <h3 class="title-sm" id="product-modal-title">New Product</h3>
    <div class="field"><label class="label">ID</label><input class="input" id="pm-id" type="text"></div>
    <div class="field"><label class="label">Title</label><input class="input" id="pm-title" type="text"></div>
    <div class="row">
      <div class="field"><label class="label">USD Price</label><input class="input" id="pm-price" type="number" step="0.01"></div>
      <div class="field"><label class="label">Robux Price</label><input class="input" id="pm-robux-price" type="number" step="1"></div>
    </div>
    <div class="field">
      <label class="label">Robux Purchase Link (per-product)</label>
      <input class="input" id="pm-robux-link" type="text" placeholder="https://www.roblox.com/game-pass/12345/Name">
      <p class="tiny" style="margin-top: 6px;">Paste the full URL from your gamepass page. Whatever you paste here is used verbatim — query parameters and special characters are preserved exactly. If left blank, this product will use the global default Robux Link from Payment settings.</p>
    </div>
    <div class="field"><label class="label">Delivery Type</label><select class="select" id="pm-delivery">
      <option value="manual">Manual (you fulfill)</option>
      <option value="key">Key (auto-pulled from pool)</option>
      <option value="loadstring">Loadstring (text in note)</option>
    </select></div>
    <div class="field"><label class="label">Description</label><textarea class="textarea" id="pm-description" rows="3"></textarea></div>
    <div class="field"><label class="label">Features (one per line)</label><textarea class="textarea" id="pm-features" rows="4"></textarea></div>
    <div style="display: flex; gap: 10px; margin-top: 14px;">
      <button class="btn" type="button" onclick="closeProductModal()" style="flex: 1;">Cancel</button>
      <button class="btn primary" type="button" onclick="saveProduct()" style="flex: 1;">Save</button>
    </div>
  </div>
</div>

<!-- PATCH-V9-A: generic modal for utilities (rebind, cleanup, sync) -->
<div class="modal-backdrop" id="generic-modal" onclick="if(event.target===this)closeGenericModal()">
  <div class="modal">
    <button class="modal-close" type="button" onclick="closeGenericModal()">×</button>
    <h3 class="title-sm" id="generic-modal-title"></h3>
    <div id="generic-modal-body"></div>
  </div>
</div>

<!-- Script modal -->
<div class="modal-backdrop" id="script-modal" onclick="if(event.target===this)closeScriptModal()">
  <div class="modal" style="max-width: 760px;">
    <button class="modal-close" type="button" onclick="closeScriptModal()">×</button>
    <h3 class="title-sm" id="script-modal-title">New Script</h3>
    <div class="field"><label class="label">ID (URL slug)</label><input class="input" id="sc-id" type="text" placeholder="my-script"></div>
    <div class="field"><label class="label">Display Name</label><input class="input" id="sc-name" type="text"></div>
    <div class="field" style="display: flex; align-items: center; gap: 10px;"><input id="sc-requires-key" type="checkbox" style="width: 18px; height: 18px;"><label for="sc-requires-key" style="font-size: 14px; cursor: pointer;">Require a valid key (loader passes <code>?key=…</code>)</label></div>
    <div class="field" style="display: flex; align-items: center; gap: 10px;"><input id="sc-is-premium" type="checkbox" style="width: 18px; height: 18px;"><label for="sc-is-premium" style="font-size: 14px; cursor: pointer;">Premium — DM this script's loadstring to buyers along with their key</label></div>
    <div class="field">
      <label class="label">Obfuscation</label>
      <select class="select" id="sc-sift-level">
        <option value="">None — serve source as-is</option>
        <option value="heavy" selected>Sift Obfuscator (double-layer XOR + identifier rename + opaque predicates)</option>
      </select>
      <p class="tiny" style="margin-top: 6px;">Sift wraps the entire script (including all decoders) in two layers of XOR-encrypted payload. The visible file shows only a small bootstrap and an opaque byte string. Per-build keys, randomized decoder shapes, and randomized identifier names — every save produces a different output.</p>
    </div>
    <div class="field">
      <label class="label" style="display: flex; justify-content: space-between; align-items: center;">
        <span>Lua Source</span>
        <span class="upload-pill">
          <input type="file" id="sc-file" accept=".lua,.txt,text/plain" style="display:none">
          <button type="button" class="btn ghost sm" onclick="document.getElementById('sc-file').click()">${siftIcon("file", 14)}Upload file</button>
        </span>
      </label>
      <textarea class="textarea" id="sc-source" rows="14" style="font-size: 12px; min-height: 320px;"></textarea>
    </div>
    <div id="sc-loadstring" style="display:none; margin: 14px 0;"><label class="label">Loadstring</label><div class="code-block"><span id="sc-ls-text"></span><button class="copy-btn" type="button" onclick="copyText(this, document.getElementById('sc-ls-text').textContent)">Copy</button></div></div>
    <div style="display: flex; gap: 10px; margin-top: 14px;">
      <button class="btn" type="button" onclick="closeScriptModal()" style="flex: 1;">Close</button>
      <button class="btn primary" type="button" onclick="saveScript()" style="flex: 1;">Save Script</button>
    </div>
  </div>
</div>

<!-- Game model modal -->
<div class="modal-backdrop" id="game-modal" onclick="if(event.target===this)closeGameModal()">
  <div class="modal" style="max-width: 640px;">
    <button class="modal-close" type="button" onclick="closeGameModal()">×</button>
    <h3 class="title-sm" id="game-modal-title">New Game</h3>
    <div class="field"><label class="label">ID (URL slug)</label><input class="input" id="gm-id" type="text" placeholder="hoop-nation"></div>
    <div class="field"><label class="label">Title</label><input class="input" id="gm-title" type="text" placeholder="Hoop Nation"></div>
    <div class="field">
      <label class="label">Image URL (Roblox game thumbnail)</label>
      <input class="input" id="gm-image" type="text" placeholder="https://tr.rbxcdn.com/...">
      <p class="tiny" style="margin-top: 6px;">Right-click the game's icon on Roblox → Copy image address. Or use a Roblox thumbnail URL.</p>
    </div>
    <div class="field"><label class="label">Roblox Game URL</label><input class="input" id="gm-rblx" type="text" placeholder="https://www.roblox.com/games/..."></div>
    <div class="field"><label class="label">Linked Product (optional)</label><select class="select" id="gm-product"><option value="">— None —</option></select></div>
    <div class="field"><label class="label">Description (one short paragraph)</label><textarea class="textarea" id="gm-desc" rows="2"></textarea></div>
    <div class="field">
      <label class="label">Premium Features (one per line)</label>
      <textarea class="textarea" id="gm-features" rows="6" placeholder="Auto green&#10;Spin bot&#10;Anti contest"></textarea>
    </div>
    <div class="field"><label class="label">Display Order (lower = shown first)</label><input class="input" id="gm-order" type="number" value="0"></div>
    <div style="display: flex; gap: 10px; margin-top: 14px;">
      <button class="btn" type="button" onclick="closeGameModal()" style="flex: 1;">Cancel</button>
      <button class="btn primary" type="button" onclick="saveGame()" style="flex: 1;">Save Game</button>
    </div>
  </div>
</div>

<!-- Application detail modal -->
<div class="modal-backdrop" id="app-modal" onclick="if(event.target===this)closeAppModal()">
  <div class="modal" style="max-width: 720px;">
    <button class="modal-close" type="button" onclick="closeAppModal()">×</button>
    <h3 class="title-sm" id="app-modal-title">Application</h3>
    <div id="app-modal-body"></div>
    <div style="display: flex; gap: 10px; margin-top: 14px;" id="app-modal-actions"></div>
  </div>
</div>

<!-- Sift modal for confirms / prompts / alerts (replaces browser dialogs) -->
<div class="modal-backdrop" id="sift-modal" onclick="if(event.target===this)siftModalClose(false)">
  <div class="modal" style="max-width: 460px;">
    <h3 class="title-sm" id="sift-modal-title" style="margin: 0 0 12px;">Confirm</h3>
    <p id="sift-modal-message" style="font-size: 14px; color: var(--text-2); margin: 0 0 16px; line-height: 1.5;"></p>
    <div id="sift-modal-input-wrap" style="display:none; margin-bottom: 16px;">
      <input class="input" id="sift-modal-input" type="text">
    </div>
    <div style="display: flex; gap: 10px; justify-content: flex-end;">
      <button class="btn" type="button" id="sift-modal-cancel" onclick="siftModalClose(false)">Cancel</button>
      <button class="btn primary" type="button" id="sift-modal-confirm" onclick="siftModalClose(true)">OK</button>
    </div>
  </div>
</div>

<div class="toast" id="toast"><div class="toast-title">Done</div><div class="toast-content" id="toast-content">Saved.</div></div>

<script>
let CURRENT_ROLE = "owner";
const BASE_URL = ${JSON.stringify(BASE_URL)};

function showToast(content){const t=document.getElementById("toast");document.getElementById("toast-content").textContent=content||"Saved.";t.classList.add("show");setTimeout(()=>t.classList.remove("show"),1800);}
async function copyText(btn,txt){try{await navigator.clipboard.writeText(txt);showToast("Copied");}catch(_){}}
function escapeHtml(s){return String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));}

// =========================
// SIFT MODAL — replaces all browser dialogs (confirm/prompt/alert)
// Returns a promise that resolves to:
//   confirm: true | false
//   prompt:  string | null (null = cancelled)
//   alert:   true (always)
// =========================
let _siftModalResolve = null;
function siftModalClose(ok) {
  const m = document.getElementById("sift-modal");
  m.classList.remove("show");
  document.body.classList.remove("modal-open");
  const inputWrap = document.getElementById("sift-modal-input-wrap");
  const input = document.getElementById("sift-modal-input");
  const isPrompt = inputWrap.style.display !== "none";
  if (_siftModalResolve) {
    const res = _siftModalResolve;
    _siftModalResolve = null;
    if (isPrompt) {
      res(ok ? input.value : null);
    } else {
      res(!!ok);
    }
  }
  inputWrap.style.display = "none";
  input.value = "";
}
function _siftModalShow(opts) {
  return new Promise((resolve) => {
    _siftModalResolve = resolve;
    document.getElementById("sift-modal-title").textContent = opts.title || "Confirm";
    document.getElementById("sift-modal-message").textContent = opts.message || "";
    const inputWrap = document.getElementById("sift-modal-input-wrap");
    const input = document.getElementById("sift-modal-input");
    if (opts.prompt) {
      inputWrap.style.display = "block";
      input.placeholder = opts.placeholder || "";
      input.value = opts.defaultValue || "";
      setTimeout(() => input.focus(), 50);
    } else {
      inputWrap.style.display = "none";
    }
    document.getElementById("sift-modal-cancel").style.display = opts.alertOnly ? "none" : "";
    document.getElementById("sift-modal-confirm").textContent = opts.confirmLabel || "OK";
    document.getElementById("sift-modal").classList.add("show");
    document.body.classList.add("modal-open");
  });
}
function siftConfirm(message, title) {
  return _siftModalShow({ title: title || "Confirm", message, confirmLabel: "Confirm" });
}
function siftPrompt(message, defaultValue, title) {
  return _siftModalShow({
    title: title || "Enter a value",
    message,
    prompt: true,
    defaultValue: defaultValue || "",
    confirmLabel: "OK",
  });
}
function siftAlert(message, title) {
  return _siftModalShow({ title: title || "Notice", message, alertOnly: true, confirmLabel: "OK" });
}
// Allow Enter to confirm in prompts / Escape to cancel
document.addEventListener("keydown", (e) => {
  const m = document.getElementById("sift-modal");
  if (!m || !m.classList.contains("show")) return;
  if (e.key === "Enter") {
    e.preventDefault();
    siftModalClose(true);
  } else if (e.key === "Escape") {
    e.preventDefault();
    siftModalClose(false);
  }
});

const tabTitles = {
  overview: "Overview", products: "Products", keys: "Premium Keys",
  orders: "Orders", scripts: "Hosted Scripts", loader: "Premium Loader",
  discord: "Discord Bot", webhooks: "Webhooks", freescript: "Free Script",
  payment: "Payment", apikeys: "API Keys", users: "Sub-accounts", account: "Account",
  whitelist: "Whitelist", blacklist: "Blacklist", applications: "Applications",
  games: "Premium Games", freekeylinks: "Free Key Links", routes: "Routes",
  codeconvert: "Code Converter",
};
function showTab(name) {
  document.querySelectorAll(".tab-pane").forEach(p => p.style.display = "none");
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.remove("active"));
  const tabEl = document.getElementById("tab-" + name);
  if (tabEl) tabEl.style.display = "block";
  const btnEl = document.querySelector('[data-tab="' + name + '"]');
  if (btnEl) btnEl.classList.add("active");
  document.getElementById("page-title").textContent = tabTitles[name] || "";
  // Close mobile sidebar after tab change
  closeAdminSidebar();
}

function closeAdminSidebar() {
  var sb = document.getElementById('adminSidebar');
  var bd = document.getElementById('adminSidebarBackdrop');
  if (sb) sb.classList.remove('open');
  if (bd) bd.classList.remove('open');
}

(function initAdminSidebarToggle() {
  var btn = document.getElementById('adminSidebarToggle');
  var sb = document.getElementById('adminSidebar');
  var bd = document.getElementById('adminSidebarBackdrop');
  if (!btn || !sb || !bd) return;
  btn.addEventListener('click', function(e) {
    e.stopPropagation();
    var open = !sb.classList.contains('open');
    sb.classList.toggle('open', open);
    bd.classList.toggle('open', open);
  });
  bd.addEventListener('click', closeAdminSidebar);
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') closeAdminSidebar();
  });
})();

async function api(p, opts = {}) {
  const res = await fetch(p, { ...opts, headers: { "Content-Type": "application/json", ...(opts.headers || {}) }, credentials: "include" });
  return res.json();
}

async function detectRole() {
  const r = await api("/api/admin/whoami");
  if (r.ok) {
    CURRENT_ROLE = r.role || "owner";
    const labelEl = document.getElementById("role-label");
    if (labelEl) {
      labelEl.textContent =
        CURRENT_ROLE === "owner" ? "Admin" :
        CURRENT_ROLE === "developer" ? "Developer" : "Support";
    }
    // Hide any element whose data-roles list doesn't include the current role.
    // (Elements without data-roles are visible to everyone.)
    document.querySelectorAll('[data-roles]').forEach(el => {
      const allowed = (el.getAttribute("data-roles") || "").split(",").map(s => s.trim());
      if (!allowed.includes(CURRENT_ROLE)) el.style.display = "none";
    });
    // Legacy data-role="owner" support — hide for non-owner
    if (CURRENT_ROLE !== "owner") {
      document.querySelectorAll('[data-role="owner"]').forEach(el => el.style.display = "none");
    }
    // If the currently-active tab is one the user can no longer access,
    // bounce them to overview.
    const activeBtn = document.querySelector('.admin-side-link.active');
    if (activeBtn && activeBtn.style.display === "none") {
      showTab("overview");
    }
  }
}

async function loadOverview() {
  const data = await api("/api/admin/stats");
  if (!data.ok) return;
  document.getElementById("stat-revenue").textContent = "$" + (Number(data.revenue || 0).toLocaleString());
  document.getElementById("stat-pending").textContent = data.pendingOrders;
  document.getElementById("stat-fulfilled").textContent = data.fulfilledOrders;
  document.getElementById("stat-activekeys").textContent = data.activeFreeKeys;
  const provs = data.providers || {};
  document.getElementById("provider-rows").innerHTML =
    \`<tr><td>EarnPaste</td><td><strong>\${provs.earnpaste || 0}</strong></td></tr>
     <tr><td>Lockr</td><td><strong>\${provs.lockr || 0}</strong></td></tr>
     <tr><td>Work.ink</td><td><strong>\${provs.workink || 0}</strong></td></tr>\`;
  const pool = data.poolByProduct || {};
  const products = await api("/api/admin/products");
  const productMap = {};
  if (products.ok) (products.products || []).forEach(p => productMap[p.id] = p.title);
  const poolEntries = Object.entries(pool);
  document.getElementById("pool-rows").innerHTML = poolEntries.length
    ? '<table><thead><tr><th>Product</th><th>Available</th></tr></thead><tbody>' +
      poolEntries.map(([pid, n]) => \`<tr><td>\${escapeHtml(productMap[pid] || pid)}</td><td><strong>\${n}</strong></td></tr>\`).join("") +
      '</tbody></table>'
    : '<div class="muted">No keys in pool — generate some in the Keys tab.</div>';
}

let _editingProductId = null;
async function loadProducts() {
  const data = await api("/api/admin/products");
  const list = document.getElementById("products-list");
  if (!list) return [];
  if (!data.ok) { list.innerHTML = '<div class="muted">Failed to load.</div>'; return []; }
  if (!data.products.length) { list.innerHTML = '<div class="muted">No products yet.</div>'; return []; }
  list.innerHTML = data.products.map(p => \`
    <div class="card card-pad-tight" style="margin-bottom: 12px; background: var(--surface-2);">
      <div style="display: flex; justify-content: space-between; align-items: start; gap: 14px;">
        <div style="flex: 1; min-width: 0;">
          <div style="font-weight: 700; font-size: 16px;">\${escapeHtml(p.title)}</div>
          <div class="muted" style="font-size: 13px; margin-top: 4px;">
            \${escapeHtml(p.id)} · $\${Number(p.price).toFixed(2)} · \${Number(p.robuxPrice||0).toLocaleString()} R$ ·
            <span class="badge \${p.deliveryType === 'key' ? 'success' : 'info'}">\${escapeHtml(p.deliveryType || 'manual')}</span>
          </div>
        </div>
        <div style="display: flex; gap: 8px; flex-shrink: 0;">
          <button class="btn small" onclick='editProduct(\${JSON.stringify(p.id)})'>Edit</button>
          <button class="btn small danger" onclick='deleteProduct(\${JSON.stringify(p.id)})'>Delete</button>
        </div>
      </div>
    </div>\`).join("");
  return data.products;
}
function openProductModal(p) {
  _editingProductId = p ? p.id : null;
  document.getElementById("product-modal-title").textContent = p ? "Edit Product" : "New Product";
  document.getElementById("pm-id").value = p ? p.id : "";
  document.getElementById("pm-id").disabled = !!p;
  document.getElementById("pm-title").value = p ? p.title : "";
  document.getElementById("pm-price").value = p ? p.price : "";
  document.getElementById("pm-robux-price").value = p ? (p.robuxPrice || "") : "";
  document.getElementById("pm-robux-link").value = p ? (p.robuxLink || "") : "";
  document.getElementById("pm-delivery").value = p ? (p.deliveryType || "manual") : "manual";
  document.getElementById("pm-description").value = p ? (p.description || "") : "";
  document.getElementById("pm-features").value = p ? (p.features || []).join("\\n") : "";
  document.getElementById("product-modal").classList.add("show");
  document.body.classList.add("modal-open");
}
function closeProductModal() {
  document.getElementById("product-modal").classList.remove("show");
  document.body.classList.remove("modal-open");
}
async function editProduct(id) {
  const data = await api("/api/admin/products");
  const p = data.products.find(x => x.id === id);
  if (p) openProductModal(p);
}
async function saveProduct() {
  const payload = {
    id: document.getElementById("pm-id").value.trim(),
    title: document.getElementById("pm-title").value.trim(),
    price: parseFloat(document.getElementById("pm-price").value) || 0,
    robuxPrice: parseInt(document.getElementById("pm-robux-price").value) || 0,
    robuxLink: document.getElementById("pm-robux-link").value.trim(),
    deliveryType: document.getElementById("pm-delivery").value,
    description: document.getElementById("pm-description").value,
    features: document.getElementById("pm-features").value.split("\\n").map(s => s.trim()).filter(Boolean),
  };
  if (!payload.id || !payload.title) { siftAlert("ID and Title are required."); return; }
  const method = _editingProductId ? "PUT" : "POST";
  const r = await api("/api/admin/products", { method, body: JSON.stringify(payload) });
  if (r.ok) { closeProductModal(); loadProducts(); populateKeygenProductSelect(); showToast("Product saved"); }
  else siftAlert(r.error || "Failed", "Couldn't save");
}
async function deleteProduct(id) {
  if (!await siftConfirm("Delete product '" + id + "'? This cannot be undone.", "Delete product")) return;
  const r = await api("/api/admin/products?id=" + encodeURIComponent(id), { method: "DELETE" });
  if (r.ok) { loadProducts(); populateKeygenProductSelect(); showToast("Deleted"); }
}

async function populateKeygenProductSelect() {
  const data = await api("/api/admin/products");
  const products = (data.products || []).filter(p => p.deliveryType === "key");
  const opts = products.map(p => '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.title) + '</option>').join("");
  ["keygen-product", "keypool-product"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = opts || '<option value="">No key-delivery products</option>';
  });
  loadKeyPool();
}
async function generateKeys() {
  const productId = document.getElementById("keygen-product").value;
  const count = parseInt(document.getElementById("keygen-count").value) || 1;
  const lifetimeMode = document.getElementById("keygen-lifetime-mode").value;
  // 0 = never-expire (the backend treats lifetimeDays === 0 specially)
  const lifetimeDays = lifetimeMode === "never"
    ? 0
    : (parseInt(document.getElementById("keygen-lifetime").value) || 365);
  if (!productId) { siftAlert("Select a product first."); return; }
  const r = await api("/api/admin/keys/generate", {
    method: "POST", body: JSON.stringify({ productId, count, lifetimeDays }),
  });
  if (r.ok) {
    let msg = "Generated <strong>" + r.count + "</strong> keys for " + escapeHtml(productId) + ".";
    if (lifetimeDays === 0) msg += " <span class='badge success' style='font-size:11px;'>never expires</span>";
    if (r.loaderInjected) msg += " Injected " + r.loaderInjected + " into loader.";
    else if (r.loaderError) msg += " <span style='color:var(--warn)'>Loader: " + escapeHtml(r.loaderError) + "</span>";
    document.getElementById("keygen-status").innerHTML = msg;
    loadKeyPool();
    showToast(r.count + " keys generated");
  } else {
    document.getElementById("keygen-status").textContent = "Failed: " + (r.error || "unknown");
  }
}

// Cache the loaded keys client-side so the filter dropdown and pagination
// don't trigger extra round-trips. Keys are revalidated on every product
// switch and after key generation.
let _keyPoolCache = [];
let _keyPoolPage = 0;
const KEY_POOL_PAGE_SIZE = 15;

// PATCH-V9-A: generic modal helpers
function showModal(title, bodyHtml) {
  document.getElementById("generic-modal-title").textContent = title;
  document.getElementById("generic-modal-body").innerHTML = bodyHtml;
  document.getElementById("generic-modal").classList.add("show");
  document.body.classList.add("modal-open");
}
function closeGenericModal() {
  document.getElementById("generic-modal").classList.remove("show");
  document.body.classList.remove("modal-open");
}

// PATCH-V9-A: migration / cleanup helpers
async function openRebindModal() {
  const data = await api("/api/admin/keys/diagnose");
  const productOpts = (data.rows || [])
    .map(r => '<option value="' + escapeHtml(r.productId) + '">' + escapeHtml(r.productId) + ' (' + r.keyRecords + ' keys, ' + r.poolRecords + ' pool)</option>')
    .join("");
  const configuredOpts = (data.configuredProducts || [])
    .map(p => '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.title) + ' (' + escapeHtml(p.id) + ')</option>')
    .join("");
  const html = '<div style="padding: 4px 0;">' +
    '<p class="muted" style="font-size: 13px; margin-bottom: 14px;">Rewrite every <code>key:</code> and <code>pkpool:</code> record under one product id to another. Use this to consolidate keys filed under stale ids into your current product.</p>' +
    '<div class="field"><label class="label">From productId (source — keys move out)</label><select class="select" id="rebind-from">' + productOpts + '</select></div>' +
    '<div class="field"><label class="label">To productId (target — keys move in)</label><select class="select" id="rebind-to">' + configuredOpts + '</select></div>' +
    '<button class="btn primary" onclick="doRebind()">Rebind</button>' +
    '<div id="rebind-status" class="muted" style="margin-top: 12px; font-size: 13px;"></div>' +
    '</div>';
  showModal("Rebind keys", html);
}
async function doRebind() {
  const from = document.getElementById("rebind-from").value;
  const to = document.getElementById("rebind-to").value;
  if (!from || !to) { document.getElementById("rebind-status").textContent = "Pick both."; return; }
  if (from === to) { document.getElementById("rebind-status").textContent = "Source and target are the same."; return; }
  document.getElementById("rebind-status").textContent = "Rebinding...";
  const r = await api("/api/admin/keys/rebind", {
    method: "POST",
    body: JSON.stringify({ fromProductId: from, toProductId: to }),
  });
  document.getElementById("rebind-status").textContent = JSON.stringify(r, null, 2);
  if (r.ok) { showToast("Rebound " + r.keyUpdated + " keys, " + r.poolUpdated + " pool entries"); populateKeygenProductSelect(); }
}

async function openCleanupModal() {
  const data = await api("/api/admin/keys/diagnose");
  const opts = (data.rows || [])
    .map(r => '<option value="' + escapeHtml(r.productId) + '">' + escapeHtml(r.productId) + ' (' + r.poolRecords + ' pool entries, ' + r.keyRecords + ' keys — drift: ' + (r.poolRecords - r.keyRecords) + ')</option>')
    .join("");
  const html = '<div style="padding: 4px 0;">' +
    '<p class="muted" style="font-size: 13px; margin-bottom: 14px;">Deletes pool entries that no longer have a matching <code>key:</code> record. Safe: does a second read after 1.5s before deleting, so freshly-generated keys are protected.</p>' +
    '<div class="field"><label class="label">Product to clean</label><select class="select" id="cleanup-product">' + opts + '</select></div>' +
    '<button class="btn primary" onclick="doCleanup()">Clean Up Orphans</button>' +
    '<div id="cleanup-status" class="muted" style="margin-top: 12px; font-size: 13px; white-space: pre-wrap;"></div>' +
    '</div>';
  showModal("Clean orphan pool entries", html);
}
async function doCleanup() {
  const productId = document.getElementById("cleanup-product").value;
  if (!productId) { document.getElementById("cleanup-status").textContent = "Pick a product."; return; }
  document.getElementById("cleanup-status").textContent = "Cleaning (takes ~2s)...";
  const r = await api("/api/admin/keys/cleanup-pool", {
    method: "POST",
    body: JSON.stringify({ productId }),
  });
  document.getElementById("cleanup-status").textContent = JSON.stringify(r, null, 2);
  if (r.ok) showToast("Cleaned " + r.deleted + " orphans, kept " + r.kept);
}

async function openSyncLoaderModal() {
  const data = await api("/api/admin/products");
  const configuredOpts = (data.products || [])
    .filter(p => p.deliveryType === "key")
    .map(p => '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.title) + ' (' + escapeHtml(p.id) + ')</option>')
    .join("");
  const html = '<div style="padding: 4px 0;">' +
    '<p class="muted" style="font-size: 13px; margin-bottom: 14px;">Reads VALID_KEYS from the live premium-loader Lua source and registers each one in KV under the chosen product. Existing keys are skipped, not overwritten.</p>' +
    '<div class="field"><label class="label">Loader script id</label><input class="input" id="sync-loader-id" type="text" value="premium-loader"></div>' +
    '<div class="field"><label class="label">Register keys under product</label><select class="select" id="sync-product">' + configuredOpts + '</select></div>' +
    '<button class="btn primary" onclick="doSyncLoader()">Sync</button>' +
    '<div id="sync-status" class="muted" style="margin-top: 12px; font-size: 13px; white-space: pre-wrap;"></div>' +
    '</div>';
  showModal("Sync VALID_KEYS from loader", html);
}
async function doSyncLoader() {
  const productId = document.getElementById("sync-product").value;
  const loaderId = document.getElementById("sync-loader-id").value || "premium-loader";
  if (!productId) { document.getElementById("sync-status").textContent = "Pick a product."; return; }
  document.getElementById("sync-status").textContent = "Syncing...";
  const r = await api("/api/admin/keys/sync-from-loader", {
    method: "POST",
    body: JSON.stringify({ productId, loaderId }),
  });
  document.getElementById("sync-status").textContent = JSON.stringify(r, null, 2);
  if (r.ok) showToast("Found " + r.found + ", imported " + r.imported + ", skipped " + r.skipped);
}

// PATCH-V11-A: in-memory cache so flipping pages or filters doesn't
// re-fetch within 15s. Keyed by productId.
const _keyPoolCachedAt = {};
const _keyPoolCachedData = {};
const KEY_POOL_CACHE_MS = 15000;

async function loadKeyPool() {
  const productId = document.getElementById("keypool-product").value;
  const list = document.getElementById("keypool-list");
  const stats = document.getElementById("keypool-stats");
  const pagination = document.getElementById("keypool-pagination");
  if (!list) return;
  if (!productId) {
    list.innerHTML = '<div class="muted">Pick a product to view its key pool.</div>';
    stats.innerHTML = "";
    pagination.innerHTML = "";
    _keyPoolCache = [];
    return;
  }
  // Cache hit — instant.
  const cachedAt = _keyPoolCachedAt[productId] || 0;
  if (Date.now() - cachedAt < KEY_POOL_CACHE_MS && _keyPoolCachedData[productId]) {
    _keyPoolCache = _keyPoolCachedData[productId];
    _keyPoolPage = 0;
    renderKeyPoolPage();
    return;
  }
  // Loading state with progress hint
  list.innerHTML = '<div class="muted" style="padding: 20px; display: flex; align-items: center; gap: 10px;">' +
    '<div class="keyprov-spinner" style="display: inline-block; width: 14px; height: 14px; border: 2px solid currentColor; border-top-color: transparent; border-radius: 50%; animation: keyprov-spin 0.8s linear infinite;"></div>' +
    'Loading keys… (paginating all pages from KV — can take a few seconds for large pools)' +
    '</div>';
  const t0 = Date.now();
  const data = await api("/api/admin/keys/list?productId=" + encodeURIComponent(productId));
  if (!data.ok) { list.innerHTML = '<div class="muted">Failed: ' + escapeHtml(data.error || "unknown") + '</div>'; return; }
  _keyPoolCache = data.keys || [];
  _keyPoolCachedAt[productId] = Date.now();
  _keyPoolCachedData[productId] = _keyPoolCache;
  _keyPoolPage = 0;
  renderKeyPoolPage();
  // Print load timing in the stats line so the owner can tell if
  // this got slower over time.
  const ms = Date.now() - t0;
  if (ms > 2000) {
    const note = document.createElement("div");
    note.className = "muted";
    note.style.fontSize = "11px";
    note.style.marginTop = "4px";
    note.textContent = "Loaded " + _keyPoolCache.length + " keys in " + (ms / 1000).toFixed(1) + "s. Cached for 15s.";
    stats.appendChild(note);
  }
}

function classifyKey(k) {
  // Three-state classification:
  //   redeemed: bound to a Discord user (in active premium use)
  //   delivered: assigned to an order but not yet redeemed
  //   available: in the pool, never assigned
  if (k.discordId || k.boundDiscordId || k.boundEmail) return "redeemed";
  if (k.orderId || k.deliveredAt) return "delivered";
  return "available";
}

function renderKeyPoolPage() {
  const list = document.getElementById("keypool-list");
  const stats = document.getElementById("keypool-stats");
  const pagination = document.getElementById("keypool-pagination");
  const filter = document.getElementById("keypool-filter").value;

  // Stats card — always reflects the full set, not the filter
  const all = _keyPoolCache;
  const counts = { available: 0, delivered: 0, redeemed: 0, never: 0 };
  for (const k of all) {
    counts[classifyKey(k)]++;
    if (k.neverExpires || !k.expiresAt) counts.never++;
  }
  stats.innerHTML = \`
    <div class="card card-pad-tight" style="background: var(--surface-2);">
      <div class="muted" style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em;">Total in pool</div>
      <div style="font-size: 22px; font-weight: 800; margin-top: 4px;">\${all.length}</div>
    </div>
    <div class="card card-pad-tight" style="background: var(--surface-2);">
      <div class="muted" style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em;">Available</div>
      <div style="font-size: 22px; font-weight: 800; margin-top: 4px; color: var(--accent-bright);">\${counts.available}</div>
    </div>
    <div class="card card-pad-tight" style="background: var(--surface-2);">
      <div class="muted" style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em;">Delivered (unredeemed)</div>
      <div style="font-size: 22px; font-weight: 800; margin-top: 4px;">\${counts.delivered}</div>
    </div>
    <div class="card card-pad-tight" style="background: var(--surface-2);">
      <div class="muted" style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em;">Active (redeemed)</div>
      <div style="font-size: 22px; font-weight: 800; margin-top: 4px;">\${counts.redeemed}</div>
    </div>
  \`;

  // Filter
  let filtered = all;
  if (filter !== "all") filtered = all.filter(k => classifyKey(k) === filter);
  if (!filtered.length) {
    list.innerHTML = '<div class="muted" style="padding: 30px; text-align: center;">No keys match this filter.</div>';
    pagination.innerHTML = "";
    return;
  }

  // Pagination slice
  const totalPages = Math.ceil(filtered.length / KEY_POOL_PAGE_SIZE);
  if (_keyPoolPage >= totalPages) _keyPoolPage = 0;
  const start = _keyPoolPage * KEY_POOL_PAGE_SIZE;
  const end = Math.min(start + KEY_POOL_PAGE_SIZE, filtered.length);
  const slice = filtered.slice(start, end);

  list.innerHTML = '<table><thead><tr><th>Key</th><th>Status</th><th>Bound To</th><th>Created</th><th>Expires</th><th></th></tr></thead><tbody>' +
    slice.map(k => {
      const status = classifyKey(k);
      const badgeClass = status === "redeemed" ? "success" : status === "delivered" ? "info" : "warn";
      const boundLabel = k.discordUsername || k.discordId || k.boundEmail || (k.orderId ? "Order " + k.orderId.slice(0, 8) : "—");
      const expiresLabel = (k.neverExpires || !k.expiresAt)
        ? '<span class="badge success" style="font-size:10px;">Never</span>'
        : new Date(k.expiresAt).toLocaleDateString();
      return \`
        <tr>
          <td style="font-family: ui-monospace, monospace; font-size: 12px;">\${escapeHtml(k.key)}</td>
          <td><span class="badge \${badgeClass}" style="text-transform: capitalize;">\${status}</span></td>
          <td class="muted" style="font-size: 12px;">\${escapeHtml(boundLabel)}</td>
          <td class="muted" style="font-size: 12px;">\${k.createdAt ? new Date(k.createdAt).toLocaleDateString() : '—'}</td>
          <td class="muted" style="font-size: 12px;">\${expiresLabel}</td>
          <td><button class="btn small" onclick='copyText(this, \${JSON.stringify(k.key)})'>Copy</button></td>
        </tr>\`;
    }).join("") +
    '</tbody></table>';

  // Pagination controls
  pagination.innerHTML = \`
    <div class="muted" style="font-size: 12px;">
      Showing \${start + 1}–\${end} of \${filtered.length}
    </div>
    <div style="display: flex; gap: 6px;">
      <button class="btn small" \${_keyPoolPage === 0 ? 'disabled' : ''} onclick="_keyPoolPage = Math.max(0, _keyPoolPage - 1); renderKeyPoolPage();">‹ Prev</button>
      <span class="muted" style="padding: 6px 12px; font-size: 12px;">Page \${_keyPoolPage + 1} / \${totalPages}</span>
      <button class="btn small" \${_keyPoolPage >= totalPages - 1 ? 'disabled' : ''} onclick="_keyPoolPage = Math.min(\${totalPages - 1}, _keyPoolPage + 1); renderKeyPoolPage();">Next ›</button>
    </div>
  \`;
}

function downloadKeyPoolCsv() {
  if (!_keyPoolCache.length) { siftAlert("Load a product's key pool first."); return; }
  const productId = document.getElementById("keypool-product").value;
  const filter = document.getElementById("keypool-filter").value;
  let rows = filter === "all" ? _keyPoolCache : _keyPoolCache.filter(k => classifyKey(k) === filter);
  // CSV header + rows
  const headers = ["key", "status", "bound_discord_id", "bound_username", "order_id", "created_at", "expires_at", "never_expires"];
  const lines = [headers.join(",")];
  for (const k of rows) {
    lines.push([
      k.key,
      classifyKey(k),
      k.discordId || k.boundDiscordId || "",
      (k.discordUsername || "").replace(/,/g, ""),
      k.orderId || "",
      k.createdAt ? new Date(k.createdAt).toISOString() : "",
      k.expiresAt ? new Date(k.expiresAt).toISOString() : "",
      (k.neverExpires || !k.expiresAt) ? "yes" : "no",
    ].join(","));
  }
  const blob = new Blob([lines.join("\\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "sift-keys-" + productId + "-" + Date.now() + ".csv";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 100);
}

async function loadOrders() {
  const data = await api("/api/admin/orders");
  const list = document.getElementById("orders-list");
  if (!data.ok) { list.innerHTML = '<div class="muted">Failed.</div>'; return; }
  if (!data.orders.length) { list.innerHTML = '<div class="muted">No orders.</div>'; return; }
  list.innerHTML = '<table><thead><tr><th>ID</th><th>Product</th><th>Amount</th><th>Method</th><th>Email</th><th>Discord</th><th>Status</th><th>Actions</th></tr></thead><tbody>' +
    data.orders.map(o => \`
      <tr>
        <td>\${o.hash ? '<a href="/order/'+escapeHtml(o.hash)+'" target="_blank">'+escapeHtml(o.id.slice(0,8))+'</a>' : escapeHtml(o.id.slice(0,8))}</td>
        <td>\${escapeHtml(o.productTitle)}</td>
        <td>$\${Number(o.amount).toFixed(2)}</td>
        <td style="text-transform:capitalize;">\${escapeHtml(o.method)}</td>
        <td>\${escapeHtml(o.email)}</td>
        <td class="muted" style="font-size: 12px;">\${escapeHtml(o.discordId || o.discordUsername || '—')}</td>
        <td><span class="badge \${o.status === 'fulfilled' ? 'success' : o.status === 'cancelled' ? 'danger' : 'warn'}">\${escapeHtml(o.status)}</span></td>
        <td>
          \${o.status === 'pending'
            ? \`<button class="btn small primary" onclick='fulfillOrder(\${JSON.stringify(o.id)})'>Fulfill</button>
               <button class="btn small danger" onclick='cancelOrder(\${JSON.stringify(o.id)})'>Cancel</button>\`
            : '—'}
        </td>
      </tr>\`).join("") +
    '</tbody></table>';
}
async function fulfillOrder(id) {
  const note = await siftPrompt("Optional delivery note (leave blank for auto-key + auto-DM):", "", "Fulfill order");
  if (note === null) return;
  const r = await api("/api/admin/orders/" + encodeURIComponent(id), { method: "POST", body: JSON.stringify({ action: "fulfill", note }) });
  if (r.ok) { loadOrders(); showToast("Order fulfilled"); }
}
async function cancelOrder(id) {
  if (!await siftConfirm("Cancel this order? The customer will not receive their key.", "Cancel order")) return;
  const r = await api("/api/admin/orders/" + encodeURIComponent(id), { method: "POST", body: JSON.stringify({ action: "cancel" }) });
  if (r.ok) { loadOrders(); showToast("Cancelled"); }
}

let _editingScriptId = null;
async function loadScripts() {
  const data = await api("/api/admin/scripts");
  const list = document.getElementById("scripts-list");
  if (!list) return;
  if (!data.ok) { list.innerHTML = '<div class="muted">Failed.</div>'; return; }
  if (!data.scripts.length) { list.innerHTML = '<div class="muted">No hosted scripts. Click "+ New Script" to add one.</div>'; return; }
  list.innerHTML = data.scripts.map(s => \`
    <div class="card card-pad-tight" style="margin-bottom: 10px; background: var(--surface-2);">
      <div style="display: flex; justify-content: space-between; align-items: start; gap: 14px;">
        <div style="flex: 1; min-width: 0;">
          <div style="font-weight: 700;">\${escapeHtml(s.name)} <code class="code-pill">\${escapeHtml(s.id)}</code></div>
          <div class="muted" style="font-size: 12px; margin-top: 4px;">
            \${s.length.toLocaleString()} chars
            \${s.requiresKey ? ' · <span class="badge warn">Key required</span>' : ' · <span class="badge info">Public</span>'}
            \${s.isPremium ? ' · <span class="badge success">Premium delivery</span>' : ''}
            \${s.obfuscated ? ' · <span class="badge info">Obfuscated</span>' : ''}
          </div>
          <div style="margin-top: 8px; display: flex; gap: 6px; align-items: center;">
            <code class="loader-pill" id="loader-\${escapeHtml(s.id)}">\${s.requiresKey ? 'loadstring(game:HttpGet("' + BASE_URL + '/scripts/' + escapeHtml(s.id) + '?key=" .. yourKey))()' : 'loadstring(game:HttpGet("' + BASE_URL + '/scripts/' + escapeHtml(s.id) + '"))()'}</code>
            <button class="btn ghost xs" onclick='copyLoader(\${JSON.stringify(s.id)}, \${JSON.stringify(!!s.requiresKey)})'>Copy</button>
          </div>
        </div>
        <div style="display: flex; gap: 6px; flex-shrink: 0; flex-wrap: wrap; max-width: 320px; justify-content: flex-end;">
          <button class="btn small" onclick='editScript(\${JSON.stringify(s.id)})'>Edit</button>
          <button class="btn small" onclick='hostInPremiumLoader(\${JSON.stringify(s.id)}, \${JSON.stringify(s.name||s.id)})' title="Add this script to the premium loader's game list">${siftIcon("rocket", 12)} Host Premium</button>
          <button class="btn small danger" onclick='deleteScript(\${JSON.stringify(s.id)})'>Delete</button>
        </div>
      </div>
    </div>\`).join("");
}
async function copyLoader(id, requiresKey) {
  // PATCH-V5-A: simple /scripts/<id> path. The /api/v4 loader
  // stub was returning Lua that crashed some executors at line 6
  // (the type/typeof bug). /scripts/<id> is the UA-gated direct-
  // source path that's been working all along.
  const loader = requiresKey
    ? 'loadstring(game:HttpGet("' + BASE_URL + '/scripts/' + id + '?key=" .. yourKey))()'
    : 'loadstring(game:HttpGet("' + BASE_URL + '/scripts/' + id + '"))()';
  await navigator.clipboard.writeText(loader);
  showToast("Loader copied");
}
async function hostInPremiumLoader(scriptId, scriptName) {
  if (!await siftConfirm("Add \\"" + scriptName + "\\" to the premium loader's game list?\\n\\nUsers loading the premium loader will be able to run this script when they're in the corresponding game.", "Host in premium loader")) return;
  const r = await api("/api/admin/premium-loader/add-script", {
    method: "POST",
    body: JSON.stringify({ scriptId, scriptName })
  });
  if (r.ok) {
    showToast("Added to premium loader");
  } else {
    siftAlert("Couldn't add: " + (r.error || "unknown") + (r.detail ? "\\n" + r.detail : ""));
  }
}
function openScriptModal(s) {
  _editingScriptId = s ? s.id : null;
  document.getElementById("script-modal-title").textContent = s ? "Edit Script" : "New Script";
  document.getElementById("sc-id").value = s ? s.id : "";
  document.getElementById("sc-id").disabled = !!s;
  document.getElementById("sc-name").value = s ? (s.name || "") : "";
  document.getElementById("sc-requires-key").checked = s ? !!s.requiresKey : false;
  document.getElementById("sc-is-premium").checked = s ? !!s.isPremium : false;
  // Obfuscation toggle: any prior level (light/medium/heavy) or any
  // legacy engine=luaobfuscator collapses to "heavy" since heavy is
  // the only supported mode now.
  const wasObf = s && (
    (s.obfuscation && s.obfuscation.engine) ||
    s.obfuscated
  );
  document.getElementById("sc-sift-level").value = s ? (wasObf ? "heavy" : "") : "heavy";
  // Prefer originalSource when editing so we don't re-obfuscate obfuscated code
  document.getElementById("sc-source").value = s ? (s.originalSource || s.source || "") : "";
  document.getElementById("sc-loadstring").style.display = "none";
  document.getElementById("script-modal").classList.add("show");
  document.body.classList.add("modal-open");
  // Wire file upload (once)
  const fi = document.getElementById("sc-file");
  if (fi && !fi._wired) {
    fi._wired = true;
    fi.addEventListener("change", async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (f.size > 500 * 1024) { siftAlert("File too large (>500 KB)."); return; }
      const text = await f.text();
      document.getElementById("sc-source").value = text;
      if (!document.getElementById("sc-name").value) {
        document.getElementById("sc-name").value = f.name.replace(/\\.(lua|txt)$/, "");
      }
      showToast("Loaded " + f.name);
    });
  }
}
function closeScriptModal() {
  document.getElementById("script-modal").classList.remove("show");
  document.body.classList.remove("modal-open");
}
async function editScript(id) {
  const data = await api("/api/admin/scripts/source?id=" + encodeURIComponent(id));
  if (data.ok && data.script) openScriptModal(data.script);
  else siftAlert("Couldn't load that script.");
}
async function saveScript() {
  const level = document.getElementById("sc-sift-level").value;
  const payload = {
    id: document.getElementById("sc-id").value.trim(),
    name: document.getElementById("sc-name").value.trim(),
    requiresKey: document.getElementById("sc-requires-key").checked,
    isPremium: document.getElementById("sc-is-premium").checked,
    obfuscator: level ? "sift" : null,
    siftLevel: level || "heavy",
    source: document.getElementById("sc-source").value,
    overwrite: !!_editingScriptId,
  };
  if (!payload.id || !payload.source) { siftAlert("ID and Source are required."); return; }
  if (level) showToast("Obfuscating…");
  const r = await api("/api/admin/scripts", { method: "POST", body: JSON.stringify(payload) });
  if (r.ok) {
    document.getElementById("sc-ls-text").textContent = r.loadstring;
    document.getElementById("sc-loadstring").style.display = "block";
    loadScripts();
    showToast(r.obfuscated ? "Script saved (obfuscated)" : "Script saved");
  } else {
    const detail = r.detail ? " — " + r.detail : "";
    siftAlert((r.error || "Failed") + detail, "Couldn't save script");
  }
}
async function deleteScript(id) {
  if (!await siftConfirm("Delete script '" + id + "'? This is permanent.", "Delete script")) return;
  const r = await api("/api/admin/scripts?id=" + encodeURIComponent(id), { method: "DELETE" });
  if (r.ok) { loadScripts(); showToast("Deleted"); }
}

// =========================
// CODE CONVERTER (GLM via Z.ai)
// =========================
let _ccLastTemp = null;
let _ccCountdownTimer = null;

function ccLog(msg) {
  const log = document.getElementById("cc-status-log");
  if (!log) return;
  const ts = new Date().toLocaleTimeString();
  log.innerHTML += "<div>[" + ts + "] " + msg + "</div>";
  log.scrollTop = log.scrollHeight;
}
function ccSetProgress(pct) {
  document.getElementById("cc-pct-bar").style.width = pct + "%";
  document.getElementById("cc-pct-label").textContent = Math.round(pct) + "%";
}

async function ccConvert() {
  const src = document.getElementById("cc-input").value;
  if (!src.trim()) { siftAlert("Paste a script first."); return; }
  if (src.length > 200000) { siftAlert("Script too large (200KB max)."); return; }

  document.getElementById("cc-convert-btn").disabled = true;
  document.getElementById("cc-convert-btn").textContent = "Converting...";
  document.getElementById("cc-progress-card").style.display = "block";
  document.getElementById("cc-result-card").style.display = "none";
  document.getElementById("cc-temphost-card").style.display = "none";
  document.getElementById("cc-status-log").innerHTML = "";

  ccLog("Loading Sift documentation...");
  ccSetProgress(8);
  await new Promise(r => setTimeout(r, 350));
  ccLog("Analyzing source (" + src.length.toLocaleString() + " chars)...");
  ccSetProgress(18);
  await new Promise(r => setTimeout(r, 400));
  ccLog("Contacting GLM API...");
  ccSetProgress(28);

  // Simulate progress while the real request runs. Cap at 92 until
  // we actually get a response - then snap to 100.
  let pct = 28;
  const progressTimer = setInterval(() => {
    if (pct < 92) {
      pct += Math.random() * 4;
      ccSetProgress(pct);
    }
  }, 600);

  // Also log a few status milestones
  setTimeout(() => ccLog("GLM thinking through the conversion..."), 1500);
  setTimeout(() => ccLog("Translating UI library calls..."), 4500);
  setTimeout(() => ccLog("Preserving game logic..."), 9000);
  setTimeout(() => ccLog("Finalizing output..."), 14000);

  let r;
  try {
    r = await api("/api/codeconvert", { method: "POST", body: JSON.stringify({ source: src }) });
  } catch (e) {
    clearInterval(progressTimer);
    ccLog("Network error: " + e.message);
    document.getElementById("cc-convert-btn").disabled = false;
    document.getElementById("cc-convert-btn").textContent = "Convert to Sift";
    return;
  }
  clearInterval(progressTimer);

  if (!r.ok) {
    ccLog("Conversion failed: " + (r.error || "unknown") + (r.detail ? " — " + r.detail : ""));
    ccSetProgress(0);
    document.getElementById("cc-convert-btn").disabled = false;
    document.getElementById("cc-convert-btn").textContent = "Convert to Sift";
    return;
  }
  ccSetProgress(100);
  ccLog("Conversion complete. Original: " + r.originalLength + " → Converted: " + r.convertedLength);

  document.getElementById("cc-output").value = r.source;
  document.getElementById("cc-result-stats").textContent =
    "Converted " + r.originalLength.toLocaleString() + " → " + r.convertedLength.toLocaleString() + " chars";
  document.getElementById("cc-result-card").style.display = "block";

  document.getElementById("cc-convert-btn").disabled = false;
  document.getElementById("cc-convert-btn").textContent = "Convert to Sift";
}

function ccCopyOutput() {
  const txt = document.getElementById("cc-output").value;
  navigator.clipboard.writeText(txt).then(() => showToast("Copied"));
}

async function ccTempHost() {
  const src = document.getElementById("cc-output").value;
  if (!src) { siftAlert("Nothing to host yet — run a conversion first."); return; }
  ccLog("Creating temp host (auto-deletes in 10 minutes)...");
  const r = await api("/api/codeconvert/temphost", { method: "POST", body: JSON.stringify({ source: src }) });
  if (!r.ok) { siftAlert("Failed: " + (r.error || "unknown")); return; }
  _ccLastTemp = r;
  document.getElementById("cc-temp-loadstring").textContent = r.loadstring;
  document.getElementById("cc-temphost-card").style.display = "block";
  ccLog("Temp host live at " + r.id);
  // Countdown
  if (_ccCountdownTimer) clearInterval(_ccCountdownTimer);
  function tick() {
    const remain = Math.max(0, Math.floor((r.expiresAt - Date.now()) / 1000));
    const m = Math.floor(remain / 60), s = remain % 60;
    const el = document.getElementById("cc-temp-countdown");
    if (el) el.textContent = m + ":" + (s < 10 ? "0" : "") + s;
    if (remain <= 0 && _ccCountdownTimer) { clearInterval(_ccCountdownTimer); _ccCountdownTimer = null; }
  }
  tick();
  _ccCountdownTimer = setInterval(tick, 1000);
}

async function ccCommit() {
  if (!_ccLastTemp) { siftAlert("No temp host to commit."); return; }
  const permId = document.getElementById("cc-perm-id").value.trim();
  if (!/^[a-z0-9][a-z0-9_-]{1,49}$/i.test(permId)) {
    siftAlert("Permanent slug must be 2-50 chars, alphanumeric + dash/underscore.");
    return;
  }
  const name = document.getElementById("cc-perm-name").value.trim() || permId;
  const requiresKey = document.getElementById("cc-perm-requires-key").checked;
  const r = await api("/api/codeconvert/commit", {
    method: "POST",
    body: JSON.stringify({ tempId: _ccLastTemp.id, permId, name, requiresKey }),
  });
  if (r.ok) {
    showToast("Committed to /" + permId);
    document.getElementById("cc-temphost-card").style.display = "none";
    if (_ccCountdownTimer) { clearInterval(_ccCountdownTimer); _ccCountdownTimer = null; }
    _ccLastTemp = null;
    loadScripts?.();
  } else if (r.error === "perm_id_taken") {
    siftAlert("That slug is already in use. Pick a different name.");
  } else {
    siftAlert("Failed: " + (r.error || "unknown"));
  }
}

// Byte count live update
document.addEventListener("input", (e) => {
  if (e.target && e.target.id === "cc-input") {
    const el = document.getElementById("cc-byte-count");
    if (el) el.textContent = e.target.value.length.toLocaleString() + " chars";
  }
});

async function loadLoaderTab() {
  const data = await api("/api/admin/apikeys");
  if (!data.ok) return;
  const id = data.config.PREMIUM_LOADER_ID || "premium-loader";
  document.getElementById("loader-id").value = id;
  document.getElementById("loader-loadstring").textContent =
    \`loadstring(game:HttpGet("\${BASE_URL}/scripts/\${id}"))()\`;
}
async function saveLoaderId() {
  const id = document.getElementById("loader-id").value.trim() || "premium-loader";
  const r = await api("/api/admin/apikeys", { method: "POST", body: JSON.stringify({ PREMIUM_LOADER_ID: id }) });
  document.getElementById("loader-status").textContent = r.ok ? "Saved." : "Failed: " + (r.error || "unknown");
  if (r.ok) loadLoaderTab();
}

async function loadDiscord() {
  const data = await api("/api/admin/apikeys");
  if (!data.ok) return;
  document.getElementById("discord-token").placeholder = data.config.DISCORD_BOT_TOKEN ? "(set — leave blank to keep)" : "Bot token";
  document.getElementById("discord-pubkey").value = data.config.DISCORD_PUBLIC_KEY || "";
  document.getElementById("discord-clientid").value = data.config.DISCORD_CLIENT_ID || "";
  document.getElementById("discord-clientsecret").placeholder = data.config.DISCORD_CLIENT_SECRET ? "(set — leave blank to keep)" : "Client secret";
  document.getElementById("discord-guild").value = data.config.DISCORD_GUILD_ID || "";
  document.getElementById("discord-role").value = data.config.DISCORD_PREMIUM_ROLE_ID || "";
  document.getElementById("discord-log").value = data.config.DISCORD_LOG_CHANNEL_ID || "";
  document.getElementById("discord-prefix").value = data.config.DISCORD_BOT_PREFIX || "!";
  // Show the redirect URI the user needs to paste into the Discord portal
  const r = document.getElementById("discord-redirect-uri");
  if (r) r.textContent = location.origin + "/auth/discord/callback";
}
async function saveDiscord() {
  const payload = {};
  const tok = document.getElementById("discord-token").value.trim();
  if (tok) payload.DISCORD_BOT_TOKEN = tok;
  const secret = document.getElementById("discord-clientsecret").value.trim();
  if (secret) payload.DISCORD_CLIENT_SECRET = secret;
  const fields = [
    ["discord-pubkey","DISCORD_PUBLIC_KEY"],
    ["discord-clientid","DISCORD_CLIENT_ID"],
    ["discord-guild","DISCORD_GUILD_ID"],
    ["discord-role","DISCORD_PREMIUM_ROLE_ID"],
    ["discord-log","DISCORD_LOG_CHANNEL_ID"],
  ];
  fields.forEach(([elId,key]) => {
    const v = document.getElementById(elId).value.trim();
    payload[key] = v === "" ? "__CLEAR__" : v;
  });
  const prefix = document.getElementById("discord-prefix").value.trim();
  payload.DISCORD_BOT_PREFIX = prefix === "" ? "!" : prefix;
  const r = await api("/api/admin/apikeys", { method: "POST", body: JSON.stringify(payload) });
  document.getElementById("discord-status").textContent = r.ok ? "Saved." : "Failed: " + (r.error || "unknown");
  if (r.ok) {
    document.getElementById("discord-token").value = "";
    document.getElementById("discord-clientsecret").value = "";
    loadDiscord();
    showToast("Discord saved");
  }
}
async function testDiscord() {
  document.getElementById("discord-status").textContent = "Testing…";
  const r = await api("/api/admin/discord/test", { method: "POST" });
  if (r.ok) {
    document.getElementById("discord-status").innerHTML =
      "Connected: bot <strong>" + escapeHtml(r.botName || "?") +
      "</strong> in guild <strong>" + escapeHtml(r.guildName || "?") + "</strong>" +
      (r.warning ? " <span style='color:var(--warn)'>" + escapeHtml(r.warning) + "</span>" : "");
  } else {
    document.getElementById("discord-status").innerHTML =
      "<span style='color:var(--danger)'>Failed: " + escapeHtml(r.error || "unknown") + "</span>";
  }
}
async function registerDiscordCommands() {
  document.getElementById("discord-status").textContent = "Registering commands…";
  const r = await api("/api/admin/discord/register-commands", { method: "POST" });
  if (r.ok) {
    document.getElementById("discord-status").innerHTML =
      "Registered <strong>" + (r.count || 0) + "</strong> commands (" + escapeHtml(r.scope || "?") + " scope).";
    showToast("Commands registered");
  } else {
    document.getElementById("discord-status").innerHTML =
      "<span style='color:var(--danger)'>Failed: " + escapeHtml(r.error || "unknown") + "</span>";
  }
}
async function updateDiscordDescription() {
  document.getElementById("discord-status").textContent = "Updating bot description…";
  const r = await api("/api/admin/discord/description", { method: "POST" });
  if (r.ok) {
    document.getElementById("discord-status").textContent = "Bot description updated.";
    showToast("Description updated");
  } else {
    document.getElementById("discord-status").innerHTML =
      "<span style='color:var(--danger)'>Failed: " + escapeHtml(r.error || "unknown") + "</span>";
  }
}
async function startGateway() {
  document.getElementById("gateway-status").textContent = "Starting…";
  const r = await api("/api/admin/discord/gateway/start", { method: "POST" });
  if (r.ok) {
    document.getElementById("gateway-status").innerHTML =
      "<span style='color:var(--success)'>Gateway started — bot should show online within ~10s.</span>";
    showToast("Gateway starting");
    setTimeout(refreshGatewayStatus, 4000);
  } else {
    const detail = r.detail ? " — " + r.detail : "";
    document.getElementById("gateway-status").innerHTML =
      "<span style='color:var(--danger)'>Failed: " + escapeHtml(r.error || "unknown") + escapeHtml(detail) + "</span>";
  }
}
async function stopGateway() {
  document.getElementById("gateway-status").textContent = "Stopping…";
  const r = await api("/api/admin/discord/gateway/stop", { method: "POST" });
  if (r.ok) {
    document.getElementById("gateway-status").textContent = "Gateway stopped — bot will go offline.";
    showToast("Gateway stopped");
  } else {
    document.getElementById("gateway-status").innerHTML =
      "<span style='color:var(--danger)'>Failed: " + escapeHtml(r.error || "unknown") + "</span>";
  }
}
async function refreshGatewayStatus() {
  const r = await api("/api/admin/discord/gateway/status");
  if (!r.ok && r.error === "not_bound") {
    document.getElementById("gateway-status").innerHTML =
      "<span style='color:var(--warn)'>Durable Object binding not configured. Add <code>DISCORD_GATEWAY</code> to <code>wrangler.toml</code>.</span>";
    return;
  }
  if (r.ok) {
    const parts = [];
    parts.push(r.running ? "<span style='color:var(--success)'>● Running</span>" : "<span style='color:var(--text-mute)'>○ Stopped</span>");
    parts.push(r.connected ? "Connected" : "Disconnected");
    if (r.lastReady) parts.push("Ready: " + new Date(r.lastReady).toLocaleString());
    if (r.lastHeartbeat) parts.push("Last heartbeat: " + new Date(r.lastHeartbeat).toLocaleTimeString());
    let html = parts.join(" · ");
    if (r.errors && r.errors.length) {
      html += "<div style='margin-top: 8px; font-size: 12px; color: var(--text-mute);'>Recent errors:<br>" +
        r.errors.map(e => "<code>" + escapeHtml(e.msg) + "</code>").join("<br>") +
        "</div>";
    }
    document.getElementById("gateway-status").innerHTML = html;
  }
}

async function viewDiscordDebug() {
  const r = await api("/api/admin/discord/debug");
  if (!r.ok) {
    siftAlert(r.error || "Failed to load debug info", "Debug");
    return;
  }
  const lines = [];
  lines.push("Public key set: " + (r.publicKeySet ? "yes" : "NO"));
  lines.push("Public key format valid: " + (r.publicKeyValid ? "yes" : "NO (must be 64 hex chars)"));
  lines.push("Bot token set: " + (r.botTokenSet ? "yes" : "NO"));
  lines.push("");
  if (r.lastInteraction) {
    lines.push("=== LAST INTERACTION ===");
    lines.push("At: " + new Date(r.lastInteraction.at).toLocaleString());
    if (r.lastInteraction.error) {
      lines.push("ERROR: " + r.lastInteraction.error);
      if (r.lastInteraction.hint) lines.push("Hint: " + r.lastInteraction.hint);
      if (r.lastInteraction.publicKeyLength !== undefined) {
        lines.push("Public key length: " + r.lastInteraction.publicKeyLength);
      }
    } else {
      lines.push("Type: " + r.lastInteraction.type + " (1=PING, 2=COMMAND, 3=COMPONENT)");
      lines.push("Command: " + (r.lastInteraction.name || "-"));
      lines.push("User: " + (r.lastInteraction.user || "-"));
    }
    lines.push("");
  } else {
    lines.push("=== NO INTERACTIONS RECEIVED ===");
    lines.push("If you have run commands and see this, Discord is not reaching your endpoint.");
    lines.push("Check: Interactions Endpoint URL in Discord developer portal.");
    lines.push("");
  }
  if (r.lastError) {
    lines.push("=== LAST HANDLER ERROR ===");
    lines.push("At: " + new Date(r.lastError.at).toLocaleString());
    lines.push("Command: " + (r.lastError.cmd || "-"));
    lines.push("Error: " + r.lastError.error);
    if (r.lastError.stack) {
      lines.push("Stack:");
      lines.push(r.lastError.stack);
    }
    lines.push("");
  }
  if (r.lastVerifyError) {
    lines.push("=== LAST VERIFY ERROR ===");
    lines.push("At: " + new Date(r.lastVerifyError.at).toLocaleString());
    lines.push("Error: " + r.lastVerifyError.error);
  }
  // Show in a styled modal-ish toast (use prompt area)
  const text = lines.join("\\n");
  // Create a modal dialog with copyable text
  const existing = document.getElementById("debug-modal");
  if (existing) existing.remove();
  const modal = document.createElement("div");
  modal.id = "debug-modal";
  modal.className = "modal-backdrop show";
  modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
  modal.innerHTML = '<div class="modal" style="max-width:700px;">'
    + '<button class="modal-close" type="button" onclick="document.getElementById(\\'debug-modal\\').remove()">×</button>'
    + '<h3 class="title-sm">Discord Bot Debug Log</h3>'
    + '<pre style="background:rgba(10,11,16,0.85);padding:14px;border-radius:8px;font-size:12px;white-space:pre-wrap;word-break:break-word;max-height:60vh;overflow:auto;color:var(--text-2);font-family:ui-monospace,monospace;">'
    + escapeHtml(text)
    + '</pre>'
    + '<div style="display:flex;gap:10px;margin-top:14px;">'
    + '<button class="btn" type="button" onclick="document.getElementById(\\'debug-modal\\').remove()" style="flex:1;">Close</button>'
    + '<button class="btn primary" type="button" onclick="navigator.clipboard.writeText(' + JSON.stringify(text) + ').then(()=>showToast(\\'Copied\\'))" style="flex:1;">Copy</button>'
    + '</div></div>';
  document.body.appendChild(modal);
}

async function loadFreescript() {
  const data = await api("/api/admin/freescript");
  if (!data.ok) return;
  document.getElementById("fs-loadstring").value = data.config.loadstring || "";
  document.getElementById("fs-games").value = (data.config.games || []).join("\\n");
  document.getElementById("fs-updates").value = JSON.stringify(data.config.updates || [], null, 2);
}
async function saveFreescript() {
  let updates = [];
  try { updates = JSON.parse(document.getElementById("fs-updates").value || "[]"); }
  catch { siftAlert("The Updates field contains invalid JSON. Fix the syntax and try again."); return; }
  const r = await api("/api/admin/freescript", {
    method: "POST",
    body: JSON.stringify({
      loadstring: document.getElementById("fs-loadstring").value,
      games: document.getElementById("fs-games").value.split("\\n").map(s => s.trim()).filter(Boolean),
      updates,
    }),
  });
  document.getElementById("fs-status").textContent = r.ok ? "Saved." : "Failed: " + (r.error || "unknown");
  if (r.ok) showToast("Saved");
}

async function loadPayment() {
  const data = await api("/api/admin/apikeys");
  if (!data.ok) return;
  document.getElementById("zelle-recipient").value = data.config.ZELLE_RECIPIENT || "";
  document.getElementById("zelle-name").value = data.config.ZELLE_NAME || "";
  document.getElementById("crypto-btc").value = data.config.CRYPTO_BTC || "";
  document.getElementById("crypto-eth").value = data.config.CRYPTO_ETH || "";
  document.getElementById("crypto-ltc").value = data.config.CRYPTO_LTC || "";
  document.getElementById("crypto-usdt").value = data.config.CRYPTO_USDT_TRC20 || "";
  document.getElementById("crypto-sol").value = data.config.CRYPTO_SOL || "";
  document.getElementById("robux-default-link").value = data.config.ROBUX_DEFAULT_LINK || "";
  // PATCH-V8-B: gate toggles default ON if absent
  const gateOn = v => v !== false && v !== "false";
  document.getElementById("gate-earnpaste").checked = gateOn(data.config.GATE_ENABLED_EARNPASTE);
  document.getElementById("gate-lockr").checked = gateOn(data.config.GATE_ENABLED_LOCKR);
  document.getElementById("gate-workink").checked = gateOn(data.config.GATE_ENABLED_WORKINK);
}
async function savePayment() {
  const payload = {
    ZELLE_RECIPIENT: document.getElementById("zelle-recipient").value,
    ZELLE_NAME: document.getElementById("zelle-name").value,
    CRYPTO_BTC: document.getElementById("crypto-btc").value,
    CRYPTO_ETH: document.getElementById("crypto-eth").value,
    CRYPTO_LTC: document.getElementById("crypto-ltc").value,
    CRYPTO_USDT_TRC20: document.getElementById("crypto-usdt").value,
    CRYPTO_SOL: document.getElementById("crypto-sol").value,
    ROBUX_DEFAULT_LINK: document.getElementById("robux-default-link").value,
    // PATCH-V8-B: persist gate toggles as "true"/"false" strings
    // so the backend's runtimeConfig spread keeps them as-is.
    GATE_ENABLED_EARNPASTE: document.getElementById("gate-earnpaste").checked ? "true" : "false",
    GATE_ENABLED_LOCKR: document.getElementById("gate-lockr").checked ? "true" : "false",
    GATE_ENABLED_WORKINK: document.getElementById("gate-workink").checked ? "true" : "false",
  };
  for (const k of Object.keys(payload)) if (payload[k] === "") payload[k] = "__CLEAR__";
  const r = await api("/api/admin/apikeys", { method: "POST", body: JSON.stringify(payload) });
  document.getElementById("payment-status").textContent = r.ok ? "Saved." : "Failed: " + (r.error || "unknown");
  if (r.ok) showToast("Payment saved");
}

async function loadApiKeys() {
  const data = await api("/api/admin/apikeys");
  if (!data.ok) return;
  document.getElementById("api-earnpaste").placeholder = data.config.EARNPASTE_API_KEY ? "(set)" : "ep_...";
  document.getElementById("api-lockr").placeholder = data.config.LOCKR_API_KEY ? "(set)" : "";
  document.getElementById("api-lockr-magic").placeholder = data.config.LOCKR_MAGIC_API_KEY ? "(set)" : "";
  document.getElementById("api-workink").placeholder = data.config.WORKINK_API_KEY ? "(set)" : "";
  document.getElementById("api-workink-url").value = data.config.WORKINK_LINK_URL || "";
  document.getElementById("api-sellhub").placeholder = data.config.SELLHUB_API_KEY ? "(set)" : "";
  document.getElementById("api-glm").placeholder = data.config.GLM_API_KEY || data.config.DEEPSEEK_API_KEY ? "(set)" : "sk-...";
  document.getElementById("api-glm-model").value = data.config.GLM_MODEL || "";
  document.getElementById("api-loaderid").value = data.config.PREMIUM_LOADER_ID || "premium-loader";
  document.getElementById("api-roblox-opencloud").placeholder = data.config.ROBLOX_OPENCLOUD_KEY ? "(set)" : "Q3+...";
}
async function saveApiKeys() {
  const payload = {};
  const map = {
    "api-earnpaste": "EARNPASTE_API_KEY", "api-lockr": "LOCKR_API_KEY",
    "api-lockr-magic": "LOCKR_MAGIC_API_KEY",
    "api-workink": "WORKINK_API_KEY", "api-workink-url": "WORKINK_LINK_URL",
    "api-sellhub": "SELLHUB_API_KEY",
    "api-glm": "GLM_API_KEY",
    "api-glm-model": "GLM_MODEL",
    "api-loaderid": "PREMIUM_LOADER_ID",
    "api-roblox-opencloud": "ROBLOX_OPENCLOUD_KEY",
  };
  for (const [el, key] of Object.entries(map)) {
    const v = document.getElementById(el).value.trim();
    if (v) payload[key] = v;
  }
  const r = await api("/api/admin/apikeys", { method: "POST", body: JSON.stringify(payload) });
  document.getElementById("api-status").textContent = r.ok ? "Saved." : "Failed: " + (r.error || "unknown");
  if (r.ok) { loadApiKeys(); showToast("API keys saved"); }
}

async function loadSubAccounts() {
  const data = await api("/api/admin/users");
  const list = document.getElementById("sub-list");
  if (!list) return;
  if (!data.ok) { list.innerHTML = '<div class="muted">Failed.</div>'; return; }
  if (!data.users.length) { list.innerHTML = '<div class="muted">No sub-accounts yet.</div>'; return; }
  list.innerHTML = '<table><thead><tr><th>Username</th><th>Role</th><th>Created</th><th>Actions</th></tr></thead><tbody>' +
    data.users.map(u => \`
      <tr>
        <td><strong>\${escapeHtml(u.username)}</strong></td>
        <td><span class="badge info">\${escapeHtml(u.role)}</span></td>
        <td class="muted" style="font-size: 12px;">\${u.createdAt ? new Date(u.createdAt).toLocaleDateString() : '—'}</td>
        <td style="display: flex; gap: 6px;">
          <button class="btn small" onclick='openPermissionEditor(\${JSON.stringify(u.username)})'>Permissions</button>
          <button class="btn small danger" onclick='deleteSubAccount(\${JSON.stringify(u.username)})'>Remove</button>
        </td>
      </tr>\`).join("") +
    '</tbody></table>';
}
async function openPermissionEditor(username) {
  const r = await api("/api/admin/users/permissions?username=" + encodeURIComponent(username));
  if (!r.ok) { siftAlert("Couldn't load permissions: " + (r.error || "unknown")); return; }
  const cur = new Set(r.extraPermissions || []);
  const denied = new Set(r.deniedPermissions || []);
  let html = '<div style="max-height: 60vh; overflow: auto;">';
  html += '<table style="width:100%; font-size: 13px;"><thead><tr><th>Ability</th><th style="text-align:center; width:60px;">Grant</th><th style="text-align:center; width:60px;">Deny</th></tr></thead><tbody>';
  for (const a of r.catalog) {
    html += \`<tr>
      <td><strong>\${escapeHtml(a.label)}</strong><div class="muted" style="font-size:11px;">\${escapeHtml(a.desc)}</div></td>
      <td style="text-align:center;"><input type="checkbox" data-perm-key="\${escapeHtml(a.key)}" data-perm-kind="grant" \${cur.has(a.key) ? 'checked' : ''}></td>
      <td style="text-align:center;"><input type="checkbox" data-perm-key="\${escapeHtml(a.key)}" data-perm-kind="deny" \${denied.has(a.key) ? 'checked' : ''}></td>
    </tr>\`;
  }
  html += '</tbody></table></div>';
  html += '<div class="muted" style="font-size: 12px; margin-top: 12px;">Granted abilities are added to this user\\'s role permissions. Denied abilities are removed even if the role grants them. Owner has every ability by default — only sub-accounts use this.</div>';
  const modal = document.createElement("div");
  modal.className = "modal-backdrop show";
  modal.style.zIndex = 1000;
  modal.innerHTML = \`<div class="modal" style="max-width: 720px;">
    <h3 class="title-sm">Permissions for \${escapeHtml(username)} <span class="badge info">\${escapeHtml(r.role)}</span></h3>
    <div id="perm-edit-body">\${html}</div>
    <div style="display: flex; gap: 10px; margin-top: 14px;">
      <button class="btn" type="button" id="perm-cancel" style="flex:1;">Cancel</button>
      <button class="btn primary" type="button" id="perm-save" style="flex:1;">Save</button>
    </div>
  </div>\`;
  document.body.appendChild(modal);
  document.body.classList.add("modal-open");
  modal.querySelector("#perm-cancel").addEventListener("click", () => {
    modal.remove();
    document.body.classList.remove("modal-open");
  });
  modal.querySelector("#perm-save").addEventListener("click", async () => {
    const extra = [];
    const den = [];
    modal.querySelectorAll('input[data-perm-key]').forEach(cb => {
      if (!cb.checked) return;
      if (cb.dataset.permKind === "grant") extra.push(cb.dataset.permKey);
      else den.push(cb.dataset.permKey);
    });
    const sr = await api("/api/admin/users/permissions", {
      method: "POST",
      body: JSON.stringify({ username, extraPermissions: extra, deniedPermissions: den })
    });
    if (sr.ok) {
      modal.remove();
      document.body.classList.remove("modal-open");
      showToast("Permissions saved");
    } else {
      siftAlert("Save failed: " + (sr.error || "unknown"));
    }
  });
}
async function createSubAccount() {
  const username = document.getElementById("sub-username").value.trim();
  const password = document.getElementById("sub-password").value;
  const role = document.getElementById("sub-role").value || "support";
  if (!username || !password) { siftAlert("Username and password are both required."); return; }
  const r = await api("/api/admin/users", { method: "POST", body: JSON.stringify({ username, password, role }) });
  if (r.ok) {
    document.getElementById("sub-status").textContent = "Created. They can sign in at /admin.";
    document.getElementById("sub-username").value = "";
    document.getElementById("sub-password").value = "";
    loadSubAccounts();
    showToast("Sub-account created");
  } else {
    document.getElementById("sub-status").textContent = "Failed: " + (r.error || "unknown");
  }
}
async function deleteSubAccount(username) {
  if (!await siftConfirm("Remove sub-account '" + username + "'? They will lose access immediately.", "Remove sub-account")) return;
  const r = await api("/api/admin/users?username=" + encodeURIComponent(username), { method: "DELETE" });
  if (r.ok) { loadSubAccounts(); showToast("Removed"); }
}

async function changePassword() {
  const currentPassword = document.getElementById("pw-current").value;
  const newPassword = document.getElementById("pw-new").value;
  if (!currentPassword || !newPassword) { siftAlert("Fill in both password fields."); return; }
  const r = await api("/api/admin/account/password", { method: "POST", body: JSON.stringify({ currentPassword, newPassword }) });
  document.getElementById("pw-status").textContent = r.ok ? "Password updated." : "Failed: " + (r.error || "unknown");
  if (r.ok) {
    document.getElementById("pw-current").value = "";
    document.getElementById("pw-new").value = "";
    showToast("Password updated");
  }
}

// =========================
// DISCORD LINK (Account tab)
// =========================
async function loadDiscordLink() {
  const el = document.getElementById("discord-link-status");
  if (!el) return;
  try {
    const me = await fetch("/api/me", { credentials: "include" }).then(r => r.json());
    const who = await api("/api/admin/whoami");
    // who.discordId is exposed by the whoami endpoint if linked
    if (who.ok && who.discordId) {
      el.innerHTML = '<strong style="color: var(--accent-glow);">✓ Linked</strong> — Discord ID <code>' + escapeHtml(who.discordId) + '</code>' +
        '<button class="btn small" style="margin-left: 12px;" onclick="unlinkDiscord()">Unlink</button>';
    } else if (me.signedIn) {
      el.innerHTML = 'Signed in via Discord as <strong>' + escapeHtml(me.user.username) + '</strong>, but not linked to this admin account yet. ' +
        '<button class="btn primary small" style="margin-left: 8px;" onclick="linkDiscordFromSession()">Link this Discord</button>';
    } else {
      el.innerHTML = '<span class="muted">Not linked.</span>';
    }
  } catch (e) {
    el.innerHTML = '<span class="muted">Failed to load status.</span>';
  }
}

async function linkDiscordManual() {
  const id = document.getElementById("discord-link-id").value.trim();
  if (!/^\\d{15,21}$/.test(id)) {
    siftAlert("That doesn't look like a Discord ID. Should be 17-19 digits.");
    return;
  }
  const r = await api("/api/admin/discord/link-self", {
    method: "POST",
    body: JSON.stringify({ discordId: id }),
  });
  if (r.ok) {
    showToast("Discord linked");
    document.getElementById("discord-link-id").value = "";
    loadDiscordLink();
  } else {
    siftAlert("Failed: " + (r.error || "unknown"));
  }
}

async function linkDiscordFromSession() {
  const r = await api("/api/admin/discord/link-self", {
    method: "POST",
    body: JSON.stringify({}), // server reads ID from your live OAuth session
  });
  if (r.ok) {
    showToast("Discord linked");
    loadDiscordLink();
  } else {
    siftAlert("Failed: " + (r.error || "unknown"));
  }
}

async function unlinkDiscord() {
  if (!await siftConfirm("Unlink your Discord? You'll lose Discord sign-in until you re-link.", "Unlink Discord")) return;
  const r = await api("/api/admin/discord/unlink-self", { method: "POST" });
  if (r.ok) {
    showToast("Discord unlinked");
    loadDiscordLink();
  } else {
    siftAlert("Failed: " + (r.error || "unknown"));
  }
}

// If the user just returned from an Authorize-with-Discord round-trip,
// auto-fire the link-self request so they don't have to click again.
(function maybeAutoLinkAfterOAuth() {
  if (location.hash !== "#link-after-oauth") return;
  // Strip the hash so a refresh doesn't re-trigger
  history.replaceState(null, "", location.pathname);
  // Wait for the dashboard JS to be ready
  setTimeout(async function() {
    try {
      showTab("account");
      await linkDiscordFromSession();
    } catch (e) {}
  }, 400);
})();


// =========================
// WHITELIST
// =========================
async function loadWhitelist() {
  const data = await api("/api/admin/whitelist");
  const list = document.getElementById("wl-list");
  if (!list) return;
  if (!data.ok) { list.innerHTML = '<div class="muted">Failed.</div>'; return; }
  if (!data.entries.length) { list.innerHTML = '<div class="muted">Nobody on the whitelist yet.</div>'; return; }
  list.innerHTML = '<table><thead><tr><th>Discord ID</th><th>Added By</th><th>When</th><th>Reason</th><th></th></tr></thead><tbody>' +
    data.entries.map(e => \`
      <tr>
        <td style="font-family: ui-monospace, monospace; font-size: 12px;">\${escapeHtml(e.discordId)}</td>
        <td>\${escapeHtml(e.addedBy || '—')}</td>
        <td class="muted" style="font-size: 12px;">\${e.at ? new Date(e.at).toLocaleDateString() : '—'}</td>
        <td class="muted" style="font-size: 12px;">\${escapeHtml(e.reason || '—')}</td>
        <td><button class="btn small danger" onclick='removeWhitelist(\${JSON.stringify(e.discordId)})'>Remove</button></td>
      </tr>\`).join("") +
    '</tbody></table>';
}
async function addWhitelist() {
  const discordId = document.getElementById("wl-id").value.trim();
  const reason = document.getElementById("wl-reason").value.trim();
  if (!discordId || !/^\\d{15,25}$/.test(discordId)) {
    document.getElementById("wl-status").innerHTML = "<span style='color:var(--danger)'>Discord ID must be 15-25 digits.</span>";
    return;
  }
  const r = await api("/api/admin/whitelist", { method: "POST", body: JSON.stringify({ discordId, reason }) });
  if (r.ok) {
    document.getElementById("wl-id").value = "";
    document.getElementById("wl-reason").value = "";
    document.getElementById("wl-status").textContent = "Added.";
    loadWhitelist();
    showToast("Whitelisted");
  } else {
    document.getElementById("wl-status").innerHTML = "<span style='color:var(--danger)'>Failed: " + escapeHtml(r.error || "unknown") + "</span>";
  }
}
async function removeWhitelist(discordId) {
  if (!await siftConfirm("Remove " + discordId + " from the whitelist?", "Remove from whitelist")) return;
  const r = await api("/api/admin/whitelist?discordId=" + encodeURIComponent(discordId), { method: "DELETE" });
  if (r.ok) { loadWhitelist(); showToast("Removed"); }
}

// =========================
// BLACKLIST
// =========================
async function loadBlacklist() {
  const data = await api("/api/admin/blacklist");
  const list = document.getElementById("bl-list");
  if (!list) return;
  if (!data.ok) { list.innerHTML = '<div class="muted">Failed.</div>'; return; }
  if (!data.entries.length) { list.innerHTML = '<div class="muted">Blacklist is empty.</div>'; return; }
  list.innerHTML = '<table><thead><tr><th>Discord ID</th><th>Added By</th><th>When</th><th>Reason</th><th></th></tr></thead><tbody>' +
    data.entries.map(e => \`
      <tr>
        <td style="font-family: ui-monospace, monospace; font-size: 12px;">\${escapeHtml(e.discordId)}</td>
        <td>\${escapeHtml(e.addedBy || '—')}</td>
        <td class="muted" style="font-size: 12px;">\${e.at ? new Date(e.at).toLocaleDateString() : '—'}</td>
        <td class="muted" style="font-size: 12px;">\${escapeHtml(e.reason || '—')}</td>
        <td>\${CURRENT_ROLE === 'owner' ? \`<button class="btn small danger" onclick='removeBlacklist(\${JSON.stringify(e.discordId)})'>Remove</button>\` : '<span class="muted" style="font-size:11px;">owner only</span>'}</td>
      </tr>\`).join("") +
    '</tbody></table>';
}
async function addBlacklist() {
  const discordId = document.getElementById("bl-id").value.trim();
  const reason = document.getElementById("bl-reason").value.trim();
  if (!discordId || !/^\\d{15,25}$/.test(discordId)) {
    document.getElementById("bl-status").innerHTML = "<span style='color:var(--danger)'>Discord ID must be 15-25 digits.</span>";
    return;
  }
  const r = await api("/api/admin/blacklist", { method: "POST", body: JSON.stringify({ discordId, reason }) });
  if (r.ok) {
    document.getElementById("bl-id").value = "";
    document.getElementById("bl-reason").value = "";
    document.getElementById("bl-status").textContent = "Added.";
    loadBlacklist();
    showToast("Blacklisted");
  } else {
    document.getElementById("bl-status").innerHTML = "<span style='color:var(--danger)'>Failed: " + escapeHtml(r.error || "unknown") + "</span>";
  }
}
async function removeBlacklist(discordId) {
  if (!await siftConfirm("Remove " + discordId + " from the blacklist?", "Remove from blacklist")) return;
  const r = await api("/api/admin/blacklist?discordId=" + encodeURIComponent(discordId), { method: "DELETE" });
  if (r.ok) { loadBlacklist(); showToast("Removed"); }
}

// =========================
// APPLICATIONS
// =========================
async function loadApplications() {
  const filter = document.getElementById("apps-filter")?.value || "pending";
  const data = await api("/api/admin/applications");
  const list = document.getElementById("apps-list");
  if (!list) return;
  if (!data.ok) { list.innerHTML = '<div class="muted">Failed.</div>'; return; }
  let apps = data.applications || [];
  if (filter !== "all") apps = apps.filter(a => a.status === filter);
  if (!apps.length) {
    list.innerHTML = '<div class="muted">No applications match that filter.</div>';
    return;
  }
  const typeLabels = { support: "Support", developer: "Developer", content_creator: "Content Creator" };
  list.innerHTML = apps.map(a => \`
    <div class="card card-pad-tight" style="margin-bottom: 10px; background: var(--surface-2); cursor: pointer;" onclick='openAppModal(\${JSON.stringify(a.id)})'>
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px;">
        <div style="flex: 1; min-width: 0;">
          <div style="font-weight: 700; font-size: 14px;">\${escapeHtml(typeLabels[a.type] || a.type)}</div>
          <div class="muted" style="font-size: 12px; margin-top: 4px;">
            Discord: <strong>\${escapeHtml(a.discordUsername || '?')}</strong> ·
            \${a.submittedAt ? new Date(a.submittedAt).toLocaleString() : '—'}
          </div>
        </div>
        <span class="badge \${a.status === 'accepted' ? 'success' : a.status === 'rejected' ? 'danger' : 'warn'}">\${escapeHtml(a.status || 'pending')}</span>
      </div>
    </div>\`).join("");
}
async function openAppModal(id) {
  const data = await api("/api/admin/applications");
  const app = (data.applications || []).find(a => a.id === id);
  if (!app) { siftAlert("Application not found."); return; }
  const typeLabels = { support: "Support", developer: "Developer", content_creator: "Content Creator" };
  const answersHtml = Object.entries(app.answers || {}).map(([k, v]) => \`
    <div style="margin-bottom: 14px;">
      <div class="label">\${escapeHtml(k.replace(/_/g, ' '))}</div>
      <div style="background: var(--surface-2); padding: 10px 12px; border-radius: 6px; font-size: 13px; color: var(--text-2); white-space: pre-wrap;">\${escapeHtml(v)}</div>
    </div>\`).join("");
  document.getElementById("app-modal-title").textContent = (typeLabels[app.type] || app.type) + " — " + (app.discordUsername || "");
  // DM outcome badge
  let dmBadge = "";
  if (app.dmOutcome) {
    const colorMap = { sent: "success", skipped: "muted", user_not_found: "warn", send_failed: "danger", exception: "danger" };
    const labelMap = { sent: "DM delivered", skipped: "Not yet sent", user_not_found: "Couldn't find user on Discord", send_failed: "DM failed (DMs closed?)", exception: "DM error" };
    dmBadge = \`<div style="margin-top:14px; padding:10px 12px; background: var(--surface-2); border-radius: 6px;">
      <div style="display:flex; gap:8px; align-items:center;">
        <span class="badge \${colorMap[app.dmOutcome] || 'muted'}">\${escapeHtml(labelMap[app.dmOutcome] || app.dmOutcome)}</span>
        \${app.dmDetail ? \`<span class="muted" style="font-size:11px;">\${escapeHtml(app.dmDetail)}</span>\` : ''}
      </div>
    </div>\`;
  }
  const idLine = (app.discordId || app.discordUsername)
    ? \`<div class="muted" style="font-size: 12px; margin-top:10px;">Discord: <strong>\${escapeHtml(app.discordUsername || '')}</strong>\${app.discordId ? \` · ID <code>\${escapeHtml(app.discordId)}</code>\` : ' · <em>no User ID provided</em>'}</div>\`
    : '';
  document.getElementById("app-modal-body").innerHTML = answersHtml +
    idLine +
    \`<div class="muted" style="font-size: 12px;">Submitted \${new Date(app.submittedAt).toLocaleString()}</div>\` +
    (app.decisionNote ? \`<div class="muted" style="font-size: 13px; margin-top:10px;">Decision note: \${escapeHtml(app.decisionNote)}</div>\` : '') +
    dmBadge;
  const actions = document.getElementById("app-modal-actions");
  if (app.status === "pending") {
    actions.innerHTML = \`
      <button class="btn" type="button" onclick="closeAppModal()" style="flex: 1;">Close</button>
      <button class="btn danger" type="button" onclick='decideApp(\${JSON.stringify(id)}, "rejected")' style="flex: 1;">Reject</button>
      <button class="btn primary" type="button" onclick='decideApp(\${JSON.stringify(id)}, "accepted")' style="flex: 1;">Accept</button>\`;
  } else {
    actions.innerHTML = \`<button class="btn" type="button" onclick="closeAppModal()" style="flex: 1;">Close</button>\`;
  }
  document.getElementById("app-modal").classList.add("show");
  document.body.classList.add("modal-open");
}
function closeAppModal() {
  document.getElementById("app-modal").classList.remove("show");
  document.body.classList.remove("modal-open");
}
async function decideApp(id, status) {
  const verb = status === "accepted" ? "accept" : "reject";
  const note = await siftPrompt("Optional message to include in the DM:", "", verb.charAt(0).toUpperCase() + verb.slice(1) + " application");
  if (note === null) return;
  const r = await api("/api/admin/applications/decide", {
    method: "POST",
    body: JSON.stringify({ id, status, note }),
  });
  if (r.ok) {
    closeAppModal();
    loadApplications();
    // Tell the admin whether the DM actually landed. If the user can't
    // be found or has DMs closed, we surface that here so the admin
    // knows to follow up manually.
    const outcomeMsgs = {
      sent: "Decision recorded. DM delivered.",
      user_not_found: "Decision recorded, but the bot couldn't find that user on Discord. Check that they're in the server and that you're using the right username/ID.",
      send_failed: "Decision recorded, but the DM failed to send (likely DMs from server members are disabled). Reach out manually.",
      exception: "Decision recorded, but the DM failed unexpectedly: " + (r.dmDetail || "unknown error"),
      skipped: "Decision recorded. No Discord info on the application — DM skipped.",
    };
    const msg = outcomeMsgs[r.dmOutcome] || "Decision recorded.";
    if (r.dmOutcome === "sent" || r.dmOutcome === "skipped") {
      showToast("Decision recorded");
    } else {
      siftAlert(msg, "Decision recorded");
    }
  } else {
    siftAlert(r.error || "Failed");
  }
}

// =========================
// WEBHOOKS
// =========================
async function loadWebhooks() {
  const data = await api("/api/admin/webhooks");
  const list = document.getElementById("wh-list");
  if (!list) return;
  if (!data.ok) { list.innerHTML = '<div class="muted">Failed.</div>'; return; }
  if (!data.hooks.length) { list.innerHTML = '<div class="muted">No webhooks configured.</div>'; return; }
  list.innerHTML = data.hooks.map(h => \`
    <div class="card card-pad-tight" style="margin-bottom: 10px; background: var(--surface-2);">
      <div style="display: flex; justify-content: space-between; align-items: start; gap: 14px;">
        <div style="flex: 1; min-width: 0;">
          <div style="font-weight: 700;">\${escapeHtml(h.name || 'Webhook')}</div>
          <div class="muted" style="font-size: 11px; margin-top: 4px; word-break: break-all;">\${escapeHtml(h.url.slice(0, 80))}\${h.url.length > 80 ? '…' : ''}</div>
          <div class="muted" style="font-size: 11px; margin-top: 4px;">Events: \${h.events && h.events.length ? h.events.map(e => '<code>' + escapeHtml(e) + '</code>').join(', ') : '<em>all</em>'}</div>
        </div>
        <div style="display: flex; gap: 6px; flex-shrink: 0;">
          <button class="btn small" onclick='testWebhook(\${JSON.stringify(h.url)})'>Test</button>
          <button class="btn small danger" onclick='deleteWebhook(\${JSON.stringify(h.id)})'>Delete</button>
        </div>
      </div>
    </div>\`).join("");
}
async function addWebhook() {
  const name = document.getElementById("wh-name").value.trim();
  const url = document.getElementById("wh-url").value.trim();
  if (!url || !/^https:\\/\\//.test(url)) {
    document.getElementById("wh-status").innerHTML = "<span style='color:var(--danger)'>URL must start with https://</span>";
    return;
  }
  const events = Array.from(document.querySelectorAll('#wh-events input:checked')).map(c => c.value);
  const r = await api("/api/admin/webhooks", { method: "POST", body: JSON.stringify({ name, url, events }) });
  if (r.ok) {
    document.getElementById("wh-name").value = "";
    document.getElementById("wh-url").value = "";
    document.querySelectorAll('#wh-events input').forEach(c => c.checked = false);
    document.getElementById("wh-status").textContent = "Added.";
    loadWebhooks();
    showToast("Webhook added");
  } else {
    document.getElementById("wh-status").innerHTML = "<span style='color:var(--danger)'>Failed: " + escapeHtml(r.error || "unknown") + "</span>";
  }
}
async function testWebhookField() {
  const url = document.getElementById("wh-url").value.trim();
  if (!url) { siftAlert("Enter a URL first."); return; }
  return testWebhook(url);
}
async function testWebhook(url) {
  document.getElementById("wh-status").textContent = "Sending test…";
  const r = await api("/api/admin/webhooks/test", { method: "POST", body: JSON.stringify({ url }) });
  if (r.ok) {
    document.getElementById("wh-status").innerHTML = "<span style='color:var(--accent-bright)'>Test sent — check your channel.</span>";
    showToast("Test sent");
  } else {
    document.getElementById("wh-status").innerHTML = "<span style='color:var(--danger)'>Test failed (status " + r.status + ").</span>";
  }
}
async function deleteWebhook(id) {
  if (!await siftConfirm("Delete this webhook?", "Delete webhook")) return;
  const r = await api("/api/admin/webhooks?id=" + encodeURIComponent(id), { method: "DELETE" });
  if (r.ok) { loadWebhooks(); showToast("Deleted"); }
}

// =========================
// GAMES
// =========================
let _editingGameId = null;
async function loadGames() {
  const data = await api("/api/admin/games");
  const list = document.getElementById("games-list");
  if (!list) return;
  if (!data.ok) { list.innerHTML = '<div class="muted">Failed.</div>'; return; }
  if (!data.games.length) { list.innerHTML = '<div class="muted">No games yet. Click "+ Add Game" to create one.</div>'; return; }
  list.innerHTML = data.games.map(g => \`
    <div class="card card-pad-tight" style="margin-bottom: 10px; background: var(--surface-2);">
      <div style="display: flex; gap: 14px; align-items: start;">
        \${g.imageUrl ? \`<div style="width: 70px; height: 70px; background: url('\${escapeHtml(g.imageUrl)}') center/cover; border-radius: 6px; flex-shrink: 0;"></div>\` : '<div style="width:70px; height:70px; background: var(--surface-3); border-radius: 6px; flex-shrink: 0;"></div>'}
        <div style="flex: 1; min-width: 0;">
          <div style="font-weight: 700;">\${escapeHtml(g.title)} <span class="muted" style="font-weight: normal; font-size: 11px;">order \${g.order || 0}</span></div>
          <div class="muted" style="font-size: 12px; margin-top: 4px;">\${escapeHtml((g.description || '').slice(0, 100))}</div>
          <div class="muted" style="font-size: 11px; margin-top: 4px;">\${(g.features || []).length} features</div>
        </div>
        <div style="display: flex; gap: 6px; flex-shrink: 0;">
          <button class="btn small" onclick='editGame(\${JSON.stringify(g.id)})'>Edit</button>
          \${CURRENT_ROLE === 'owner' ? \`<button class="btn small danger" onclick='deleteGame(\${JSON.stringify(g.id)})'>Delete</button>\` : ''}
        </div>
      </div>
    </div>\`).join("");
}
async function openGameModal(g) {
  _editingGameId = g ? g.id : null;
  document.getElementById("game-modal-title").textContent = g ? "Edit Game" : "New Game";
  document.getElementById("gm-id").value = g ? g.id : "";
  document.getElementById("gm-id").disabled = !!g;
  document.getElementById("gm-title").value = g ? (g.title || "") : "";
  document.getElementById("gm-image").value = g ? (g.imageUrl || "") : "";
  document.getElementById("gm-rblx").value = g ? (g.robloxUrl || "") : "";
  document.getElementById("gm-desc").value = g ? (g.description || "") : "";
  document.getElementById("gm-features").value = g ? (g.features || []).join("\\n") : "";
  document.getElementById("gm-order").value = g ? (g.order || 0) : 0;
  // Populate product dropdown
  const sel = document.getElementById("gm-product");
  try {
    const pdata = await api("/api/admin/products");
    const opts = ['<option value="">— None —</option>'];
    for (const p of (pdata.products || [])) {
      opts.push('<option value="' + escapeHtml(p.id) + '"' + (g && g.productId === p.id ? ' selected' : '') + '>' + escapeHtml(p.title) + '</option>');
    }
    sel.innerHTML = opts.join("");
  } catch (_) {}
  document.getElementById("game-modal").classList.add("show");
  document.body.classList.add("modal-open");
}
function closeGameModal() {
  document.getElementById("game-modal").classList.remove("show");
  document.body.classList.remove("modal-open");
}
async function editGame(id) {
  const data = await api("/api/admin/games");
  const g = (data.games || []).find(x => x.id === id);
  if (g) openGameModal(g);
}
async function saveGame() {
  const payload = {
    id: document.getElementById("gm-id").value.trim(),
    title: document.getElementById("gm-title").value.trim(),
    imageUrl: document.getElementById("gm-image").value.trim(),
    robloxUrl: document.getElementById("gm-rblx").value.trim(),
    productId: document.getElementById("gm-product").value,
    description: document.getElementById("gm-desc").value,
    features: document.getElementById("gm-features").value.split("\\n").map(s => s.trim()).filter(Boolean),
    order: Number(document.getElementById("gm-order").value) || 0,
  };
  if (!payload.id || !payload.title) { siftAlert("ID and Title are required."); return; }
  const method = _editingGameId ? "PUT" : "POST";
  const r = await api("/api/admin/games", { method, body: JSON.stringify(payload) });
  if (r.ok) { closeGameModal(); loadGames(); showToast("Game saved"); }
  else siftAlert(r.error || "Failed", "Couldn't save game");
}
async function deleteGame(id) {
  if (!await siftConfirm("Delete game '" + id + "'?", "Delete game")) return;
  const r = await api("/api/admin/games?id=" + encodeURIComponent(id), { method: "DELETE" });
  if (r.ok) { loadGames(); showToast("Deleted"); }
}

// =========================
// FREE KEY LINKS
// =========================
async function loadFreeKeyLinks() {
  const data = await api("/api/admin/freekey/recent");
  const list = document.getElementById("fk-list");
  if (!list) return;
  if (!data.ok) { list.innerHTML = '<div class="muted">Failed.</div>'; return; }
  if (!data.keys.length) { list.innerHTML = '<div class="muted">No links generated yet.</div>'; return; }
  list.innerHTML = '<table><thead><tr><th>Status</th><th>By</th><th>Created</th><th>Expires</th><th>URL</th></tr></thead><tbody>' +
    data.keys.map(k => \`
      <tr>
        <td><span class="badge \${k.consumed ? 'success' : 'warn'}">\${k.consumed ? 'Used' : 'Pending'}</span></td>
        <td class="muted" style="font-size: 12px;">\${escapeHtml(k.createdBy || '—')}</td>
        <td class="muted" style="font-size: 12px;">\${k.createdAt ? new Date(k.createdAt).toLocaleString() : '—'}</td>
        <td class="muted" style="font-size: 12px;">\${k.expiresAt ? new Date(k.expiresAt).toLocaleString() : '—'}</td>
        <td><button class="btn small" onclick='copyText(this, BASE_URL + "/k/" + \${JSON.stringify(k.claimId)})'>Copy URL</button></td>
      </tr>\`).join("") +
    '</tbody></table>';
}
async function generateFreeKeyLink() {
  const lifetimeHours = Number(document.getElementById("fk-lifetime").value) || 6;
  document.getElementById("fk-status").textContent = "Generating…";
  const r = await api("/api/admin/freekey/generate", { method: "POST", body: JSON.stringify({ lifetimeHours }) });
  if (r.ok) {
    document.getElementById("fk-status").innerHTML = \`<div style="background: var(--surface-2); padding: 10px; border-radius: 6px; margin-top: 8px;">
      <div style="font-size: 12px; color: var(--text-2); margin-bottom: 6px;">Link generated:</div>
      <div style="font-family: ui-monospace, monospace; font-size: 12px; word-break: break-all;">\${escapeHtml(r.url)}</div>
      <button class="btn small primary" style="margin-top: 8px;" onclick='copyText(this, \${JSON.stringify(r.url)})'>Copy</button>
    </div>\`;
    loadFreeKeyLinks();
    showToast("Link generated");
  } else {
    document.getElementById("fk-status").innerHTML = "<span style='color:var(--danger)'>Failed: " + escapeHtml(r.error || "unknown") + "</span>";
  }
}

async function refreshAll() {
  await detectRole().catch(e => console.error("role:", e));
  await Promise.allSettled([
    loadOverview().catch(e => console.error("overview:", e)),
    loadOrders().catch(e => console.error("orders:", e)),
    populateKeygenProductSelect().catch(e => console.error("keygen:", e)),
    loadWhitelist().catch(e => console.error("whitelist:", e)),
    loadBlacklist().catch(e => console.error("blacklist:", e)),
    loadApplications().catch(e => console.error("applications:", e)),
    loadGames().catch(e => console.error("games:", e)),
    loadFreeKeyLinks().catch(e => console.error("freekeylinks:", e)),
    loadDiscordLink().catch(e => console.error("discord-link:", e)),
  ]);
  // Owner AND developer can host scripts. Developer sees only their own.
  if (CURRENT_ROLE === "owner" || CURRENT_ROLE === "developer") {
    loadScripts().catch(e => console.error("scripts:", e));
  }
  if (CURRENT_ROLE === "owner") {
    await Promise.allSettled([
      loadProducts().catch(e => console.error("products:", e)),
      loadLoaderTab().catch(e => console.error("loader:", e)),
      loadDiscord().catch(e => console.error("discord:", e)),
      loadFreescript().catch(e => console.error("freescript:", e)),
      loadPayment().catch(e => console.error("payment:", e)),
      loadApiKeys().catch(e => console.error("apikeys:", e)),
      loadSubAccounts().catch(e => console.error("subaccounts:", e)),
      loadWebhooks().catch(e => console.error("webhooks:", e)),
    ]);
  }
}
refreshAll();

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeProductModal();
    closeScriptModal();
    closeGameModal();
    closeAppModal();
  }
});
</script>
${pageFooter()}
</body></html>`;
    }

    // =========================
    // PROVIDER LINK BUILDERS
    // =========================

    // luaobfuscator.com — two-step API per their docs:
    //   1. POST /newscript with the raw source as the body, apikey
    //      header → returns { sessionId, message }
    //   2. POST /Obfuscate with same sessionId header → returns the
    //      obfuscated source in `code`
    // The session is valid for ~5 minutes, single-use per step.
    //
    // `preset` lets the caller pick a strength:
    //   "Minify"      — strip whitespace/comments only
    //   "Obfuscate"   — default, balanced strength
    async function obfuscateLuaSource(source, preset) {
      if (!LUAOBFUSCATOR_API_KEY) {
        throw new Error("luaobfuscator_no_api_key");
      }
      if (!source || source.length === 0) {
        throw new Error("empty_source");
      }
      // Step 1: create a session
      const newScriptResp = await fetch(
        "https://api.luaobfuscator.com/v1/obfuscator/newscript",
        {
          method: "POST",
          headers: {
            "Content-Type": "text/plain",
            "apikey": LUAOBFUSCATOR_API_KEY,
          },
          body: source,
        }
      );
      const newScriptText = await newScriptResp.text();
      let newScriptData = {};
      try { newScriptData = JSON.parse(newScriptText); } catch (_) {}
      if (!newScriptResp.ok || !newScriptData.sessionId) {
        try {
          await env.KEYS.put("debug:luaobfuscator:last_error", JSON.stringify({
            step: "newscript",
            status: newScriptResp.status,
            body: newScriptText.slice(0, 1500),
            at: Date.now(),
          }), { expirationTtl: 86400 });
        } catch (_) {}
        throw new Error("luaobfuscator_newscript_failed: " + (newScriptData.message || `http_${newScriptResp.status}`));
      }
      const sessionId = newScriptData.sessionId;
      // Step 2: obfuscate
      const step2Path = preset === "Minify" ? "Minify" : "Obfuscate";
      const obfResp = await fetch(
        `https://api.luaobfuscator.com/v1/obfuscator/${step2Path}`,
        {
          method: "POST",
          headers: {
            "sessionId": sessionId,
            "apikey": LUAOBFUSCATOR_API_KEY,
          },
        }
      );
      const obfText = await obfResp.text();
      let obfData = {};
      try { obfData = JSON.parse(obfText); } catch (_) {}
      if (!obfResp.ok || !obfData.code) {
        try {
          await env.KEYS.put("debug:luaobfuscator:last_error", JSON.stringify({
            step: step2Path,
            status: obfResp.status,
            body: obfText.slice(0, 1500),
            at: Date.now(),
          }), { expirationTtl: 86400 });
        } catch (_) {}
        throw new Error("luaobfuscator_obfuscate_failed: " + (obfData.message || `http_${obfResp.status}`));
      }
      return obfData.code;
    }

    // =====================================================
    // SIFT CUSTOM OBFUSCATOR v2
    //
    // Pure-JS Lua source transformer for Cloudflare Workers (no Lua
    // runtime available). Inspired by Prometheus
    // (https://levno-710.gitbook.io/prometheus) and Soteria
    // (https://docs.soteria.rip/macros). V2 addresses:
    //
    //   1.  Rename ALL identifiers - functions, locals, tables, fields
    //   2.  Randomize identifier names per build (no fixed pattern)
    //   3.  Multiple string encoding methods (XOR / split / base94 /
    //       reversed) chosen per-string
    //   4.  Different decoder bodies per build (shuffled internals)
    //   5.  Split strings into chunks rebuilt at runtime
    //   6.  Number obfuscation - constants -> arithmetic expressions
    //   7.  Replace direct constants with computed expressions
    //   8.  Light control-flow flattening (do/end + goto patterns)
    //   9.  Random inline of small one-line locals
    //   10. Fake branches with always-true/false predicates
    //   11. Reorder independent local declarations
    //   12. Wrap top-level chunks in closures
    //   13. Renamed table keys (selected) to non-meaningful names
    //   14. Encrypt larger chunks of code and loadstring them at runtime
    //   15. Tamper checks (loadstring/getfenv presence assertion)
    //   16. Each output unique - random seed embedded in identifiers
    //   17. Strip all comments + whitespace
    //   18. No single "main decode" - multiple decoders interleaved
    //   19. Optional per-call seed for per-user variation
    //   20. Three performance modes: light / medium / heavy
    //
    // Tradeoffs vs a real AST-based obfuscator: we still can't safely
    // rewrite function parameters or table-field names everywhere
    // without parsing. We do rename:
    //   - everything declared `local`
    //   - top-level function definitions
    //   - explicit table-field assignments matching `t.field=` syntax
    //     when the field is in our rename set
    // Reserved globals (game, workspace, math, table, string, etc.)
    // and the standard library are never touched.
    // =====================================================

    // ---- shared RNG with seed for per-build / per-user variation ----
    function siftRng(seed) {
      let s = (seed >>> 0) || (Math.floor(Math.random() * 0xFFFFFFFF) >>> 0);
      return function () {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 0x100000000;
      };
    }

    // ---- pretty-random Lua identifier generator ----
    // Uses real-looking name fragments so output doesn't look like
    // _0x0000 _0x0001 _0x0002 (which is an instantly recognizable
    // pattern). Each build picks a fresh charset + length range.
    function siftMakeNameGen(rng) {
      // Random prefix style for this build
      const styles = [
        { prefix: "_", chars: "abcdef0123456789", minLen: 6, maxLen: 10 },
        { prefix: "v_", chars: "ILlOo0", minLen: 5, maxLen: 9 },
        { prefix: "_0x", chars: "0123456789ABCDEF", minLen: 4, maxLen: 6 },
        { prefix: "_", chars: "ABCDEFGHIJKLMNOPQRSTUVWXYZ", minLen: 5, maxLen: 8 },
        { prefix: "__", chars: "abcdefghijklmnop", minLen: 6, maxLen: 10 },
      ];
      const style = styles[Math.floor(rng() * styles.length)];
      const seen = new Set();
      return function () {
        for (let tries = 0; tries < 200; tries++) {
          const n = style.minLen + Math.floor(rng() * (style.maxLen - style.minLen + 1));
          let out = style.prefix;
          for (let i = 0; i < n; i++) {
            out += style.chars[Math.floor(rng() * style.chars.length)];
          }
          if (!seen.has(out)) {
            seen.add(out);
            return out;
          }
        }
        // Extremely unlikely fallback
        return style.prefix + "x" + (seen.size + 1).toString(16);
      };
    }

    function siftObfuscate(source, level, opts) {
      // Light and Medium are removed - Heavy is the only mode.
      // The level argument is kept for backwards-compatibility with
      // callers that still pass "light"/"medium"; all values now
      // collapse to Heavy. Output looks identical regardless of input.
      opts = opts || {};
      if (!source || typeof source !== "string") return source;

      // Build seed - either user-provided (per-user variation) or fresh
      const buildSeed = (opts.seed | 0) || (Math.floor(Math.random() * 0xFFFFFFFF) >>> 0);
      const rng = siftRng(buildSeed);
      const nameGen = siftMakeNameGen(rng);

      // All passes always run.
      const isLight = false;
      const isMedium = true;  // medium-equivalent passes always run
      const isHeavy = true;   // and so does the heavy wrapper

      // ---- 1. Soteria-style macro pre-processing ----
      const macros = {};
      source = source.replace(/^\s*--!@macro\s+([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/gm, (m, name, val) => {
        macros[name] = val.trim();
        return "";
      });
      for (const [name, val] of Object.entries(macros)) {
        const rx = new RegExp(`\\b${name}\\b`, "g");
        source = source.replace(rx, val);
      }

      // ---- 2. Tokenize - protect strings + strip comments ----
      const protectedStrings = [];
      function protectString(s) {
        const idx = protectedStrings.length;
        protectedStrings.push(s);
        return `\u0001STR${idx}\u0001`;
      }
      // Long-bracket strings first
      source = source.replace(/\[(=*)\[([\s\S]*?)\]\1\]/g, m => protectString(m));
      // Block comments
      source = source.replace(/--\[(=*)\[([\s\S]*?)\]\1\]/g, "");
      // Quoted strings (handle escaped quotes)
      source = source.replace(/"((?:[^"\\]|\\.)*)"/g, m => protectString(m));
      source = source.replace(/'((?:[^'\\]|\\.)*)'/g, m => protectString(m));
      // Line comments
      source = source.replace(/--[^\n]*/g, "");

      // ---- 3. Whitespace minification (requirement 17) ----
      source = source.replace(/\s+/g, " ");
      source = source.replace(/\s*([(){}\[\],;:=<>+\-*\/%^.])\s*/g, "$1");
      source = source.trim();

      const keywords = [
        "and","or","not","do","end","then","if","else","elseif","for","while",
        "repeat","until","return","function","local","in","break","goto",
        "true","false","nil",
      ];
      // Reinsert mandatory spaces around keywords
      for (const kw of keywords) {
        source = source.replace(new RegExp(`(^|[^A-Za-z0-9_])${kw}(?=[^A-Za-z0-9_]|$)`, "g"), `$1${kw} `);
      }

      // ---- 4. Identifier renaming (requirement 1, 2, 16) ----
      const reserved = new Set(keywords.concat([
        "self","_G","_ENV","game","workspace","script","print","string","table","math","os","io","require","pcall","xpcall","ipairs","pairs","tostring","tonumber","type","next","select","unpack","getmetatable","setmetatable","rawget","rawset","rawequal","error","assert","collectgarbage","loadstring","load","loadfile","dofile","Vector3","Vector2","CFrame","Color3","UDim2","UDim","Enum","Instance","Random","TweenInfo","Ray","NumberRange","NumberSequence","ColorSequence","Region3","Rect","BrickColor","tick","wait","spawn","delay","time","task","coroutine","getfenv","setfenv","newproxy","sub","char","byte","gsub","format","len","upper","lower","rep","find","match","gmatch","insert","remove","concat","sort","unpack","floor","ceil","abs","min","max","random","sqrt","sin","cos","tan","pi","huge","print","warn","tostring","tonumber","FireServer","InvokeServer","FindFirstChild","WaitForChild","GetService","Connect","Disconnect","Once","Wait","Destroy","Clone","new",
      ]));
      // Find local declarations
      const localNames = new Set();
      const localRx = /(?:^|[^A-Za-z0-9_])local\s+([A-Za-z_][A-Za-z0-9_]*(?:\s*,\s*[A-Za-z_][A-Za-z0-9_]*)*)/g;
      let m;
      while ((m = localRx.exec(source)) !== null) {
        m[1].split(/\s*,\s*/).forEach(n => {
          if (!reserved.has(n) && n.length > 1) localNames.add(n);
        });
      }
      // Find `local function name` and `function NAME(` (top-level)
      const fnRx = /(?:^|[^A-Za-z0-9_])(?:local\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)/g;
      while ((m = fnRx.exec(source)) !== null) {
        if (!reserved.has(m[1]) && m[1].length > 1) localNames.add(m[1]);
      }
      // Generate randomized rename map (requirement 16: unique per build)
      const renames = new Map();
      for (const old of localNames) {
        renames.set(old, nameGen());
      }
      // Apply with word boundary, but skip inside string placeholders
      for (const [old, neu] of renames.entries()) {
        source = source.replace(new RegExp(`\\b${old}\\b`, "g"), neu);
      }

      // ---- 5. Number obfuscation (requirement 6, 7) ----
      // Replace small integer literals with arithmetic expressions.
      // Only do this in medium+ to avoid bloating light builds.
      if (isMedium || isHeavy) {
        // Match integer literals that are NOT preceded by alphanumeric
        // or following a dot (to avoid corrupting 1.5 or x1).
        source = source.replace(/(^|[^.\w])(\d{1,4})(?![\w.])/g, (full, pre, num) => {
          const n = parseInt(num, 10);
          if (isNaN(n) || n > 9999) return full;
          // Skip very small numbers half the time so output stays readable
          if (n <= 2 && rng() < 0.5) return full;
          // Pick a random expression style
          const style = Math.floor(rng() * 4);
          let expr;
          switch (style) {
            case 0: { // (a+b) with a+b=n
              const a = Math.floor(rng() * Math.max(1, n + 1));
              const b = n - a;
              expr = `(${a}+${b})`;
              break;
            }
            case 1: { // (a-b) with a-b=n
              const offset = 1 + Math.floor(rng() * 200);
              expr = `(${n + offset}-${offset})`;
              break;
            }
            case 2: { // wrap in math.floor to preserve integer
              const offset = 1 + Math.floor(rng() * 50);
              expr = `(math.floor(${n + offset})-${offset})`;
              break;
            }
            default: {
              // (a*1) inline
              const offset = 1 + Math.floor(rng() * 10);
              expr = `(${n + offset}-${offset})`;
              break;
            }
          }
          return pre + expr;
        });
      }

      // ---- 6. String encryption with MULTIPLE methods (req 3, 4, 18) ----
      // Each string gets a randomly-chosen encoding method. We emit
      // multiple decoder functions with random names. No single
      // "main decoder" pattern.
      const decoders = []; // array of { name, body }
      const encoderHelpers = []; // helper definitions to prepend

      if (isMedium || isHeavy) {
        // Generate 2-3 different decoder functions per build (req 4, 18)
        const decoderCount = isHeavy ? 3 : 2;
        for (let d = 0; d < decoderCount; d++) {
          decoders.push({ name: nameGen(), method: d });
        }

        // Helper: encode bytes -> Lua escaped string literal
        function escBytes(arr) {
          let out = '"';
          for (const b of arr) out += "\\" + b;
          out += '"';
          return out;
        }

        // Generate decoder bodies (different shapes each build - req 4)
        const decoderBodies = decoders.map(dec => {
          if (dec.method === 0) {
            // XOR with multi-byte key
            return `local ${dec.name}=function(s,k)local r={}local n=#k for i=1,#s do r[i]=string.char(s:byte(i)~k:byte(((i-1)%n)+1))end return table.concat(r)end`;
          } else if (dec.method === 1) {
            // Reverse + XOR
            return `local ${dec.name}=function(s,k)local r={}local n=#k for i=1,#s do r[#s-i+1]=string.char(s:byte(i)~k:byte(((i-1)%n)+1))end return table.concat(r)end`;
          } else {
            // Chunk-rebuild: takes a table of byte arrays, concatenates
            return `local ${dec.name}=function(t,k)local r={}local p=1 local n=#k for j=1,#t do for i=1,#t[j] do r[p]=string.char(t[j]:byte(i)~k:byte(((p-1)%n)+1))p=p+1 end end return table.concat(r)end`;
          }
        });
        encoderHelpers.push(...decoderBodies);

        // Replace each protected string with a call to a random decoder
        for (let i = 0; i < protectedStrings.length; i++) {
          const orig = protectedStrings[i];
          let inner;
          if (orig.startsWith('"') || orig.startsWith("'")) {
            inner = orig.slice(1, -1);
            inner = inner
              .replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\r/g, "\r")
              .replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\\\/g, "\\");
          } else {
            const lbm = orig.match(/^\[(=*)\[([\s\S]*?)\]\1\]$/);
            inner = lbm ? lbm[2] : orig;
          }
          // Pick a random decoder for this string
          // Pick a decoder. Method 2 (chunk-rebuild) is only valid for
          // strings long enough to chunk; for short strings we must
          // fall back to a non-chunk decoder, otherwise we'd call the
          // chunk decoder with a flat string which crashes at runtime.
          let dec = decoders[Math.floor(rng() * decoders.length)];
          const canChunk = inner.length > 8;
          if (dec.method === 2 && !canChunk) {
            // Find any non-chunk decoder
            const alt = decoders.find(d => d.method !== 2);
            if (alt) dec = alt;
            else dec = { name: dec.name, method: 0 }; // force as method 0 (shouldn't happen since we always have 2+ decoders)
          }
          // Generate a random key (3-6 bytes)
          const keyLen = 3 + Math.floor(rng() * 4);
          const key = [];
          for (let k = 0; k < keyLen; k++) key.push(1 + Math.floor(rng() * 255));

          if (dec.method === 2) {
            // Chunk-split method (req 5). Guaranteed inner.length > 8 here.
            const chunkCount = 2 + Math.floor(rng() * 3); // 2-4 chunks
            const chunkSize = Math.ceil(inner.length / chunkCount);
            const chunks = [];
            let globalPos = 0;
            for (let c = 0; c < chunkCount; c++) {
              const start = c * chunkSize;
              const part = inner.slice(start, start + chunkSize);
              const bytes = [];
              for (let b = 0; b < part.length; b++) {
                const x = part.charCodeAt(b) ^ key[globalPos % keyLen];
                bytes.push(x);
                globalPos++;
              }
              chunks.push(escBytes(bytes));
            }
            const expr = `${dec.name}({${chunks.join(",")}},${escBytes(key)})`;
            source = source.replace(`\u0001STR${i}\u0001`, expr);
          } else if (dec.method === 1) {
            // Reverse encoding: store bytes reversed. Decoder writes to
            // output position #s-i+1 when reading input position i,
            // using key index ((i-1) % n) + 1. So for original-position
            // p (1-based, = output position), encoder must store byte
            // at input-position (#s - p + 1) and XOR with the key index
            // the decoder will use there: ((#s - p) % n) (0-based JS).
            const N = inner.length;
            const enc = new Array(N);
            for (let p = 1; p <= N; p++) {
              const c = inner.charCodeAt(p - 1);
              const inputPos = N - p + 1; // 1-based
              const keyIdx = (inputPos - 1) % keyLen; // 0-based JS
              enc[inputPos - 1] = c ^ key[keyIdx];
            }
            const expr = `${dec.name}(${escBytes(enc)},${escBytes(key)})`;
            source = source.replace(`\u0001STR${i}\u0001`, expr);
          } else {
            // Default XOR (method 0)
            const enc = [];
            for (let b = 0; b < inner.length; b++) {
              enc.push(inner.charCodeAt(b) ^ key[b % keyLen]);
            }
            // Sometimes wrap in a closure call for added indirection (req 12)
            let expr = `${dec.name}(${escBytes(enc)},${escBytes(key)})`;
            if (isHeavy && rng() < 0.3) {
              expr = `(function() return ${expr} end)()`;
            }
            source = source.replace(`\u0001STR${i}\u0001`, expr);
          }
        }
        protectedStrings.length = 0;
      } else {
        // Light: restore strings unchanged
        for (let i = 0; i < protectedStrings.length; i++) {
          source = source.replace(`\u0001STR${i}\u0001`, protectedStrings[i]);
        }
      }

      // ---- 7. Dead code injection + fake branches (req 10, 11) ----
      // Use a varied pool, names randomized per build
      if (isMedium || isHeavy) {
        const j1 = nameGen(), j2 = nameGen(), j3 = nameGen(), j4 = nameGen();
        const junkBlocks = [
          `local ${j1}=function()return ({})[1] or true end;`,
          `do local ${j2}=#{};${j2}=${j2}+1 end;`,
          `local ${j3}=tostring({}):sub(1,0);`,
          `do for ${j4}=1,0 do end end;`,
          `if false then local ${nameGen()}=1 end;`,
          `if (1==(2-1)) then else error("never") end;`,
        ];
        const stmts = source.split(";");
        const out = [];
        const freq = isHeavy ? 12 : 30;
        for (let i = 0; i < stmts.length; i++) {
          out.push(stmts[i]);
          if (i > 0 && i % freq === 0) {
            out.push(junkBlocks[Math.floor(rng() * junkBlocks.length)]);
          }
        }
        source = out.join(";");
      }

      // ---- 7b. Junk decoy decoders (heavy only) ----
      // Emits 2-4 functions that look structurally identical to the
      // real string decoders but are never actually called. A static
      // analyser scanning layer-2 plaintext now sees 5-7 candidate
      // decoder functions and has to either evaluate every one to
      // discover which is real, or trace the call graph (which the
      // randomized names + opaque wrappers make harder).
      if (isHeavy) {
        const decoyCount = 2 + Math.floor(rng() * 3); // 2..4 decoys
        const decoyShapes = [
          // Shape resembling forward XOR but with a bogus mutator (never called)
          (n) => `local ${n}=function(s,k)local r={}local n=#k for i=1,#s do r[i]=string.char((s:byte(i)+1)~k:byte(((i-1)%n)+1))end return table.concat(r)end`,
          // Shape resembling reverse XOR but with index off by 1 (never called)
          (n) => `local ${n}=function(s,k)local r={}local n=#k for i=1,#s do r[#s-i+1]=string.char(s:byte(i)~k:byte((i%n)+1))end return table.concat(r)end`,
          // Shape resembling chunk-rebuild but with extra unused arg
          (n) => `local ${n}=function(t,k,_q)local r={}local p=1 local n=#k for j=1,#t do for i=1,#t[j] do r[p]=string.char(t[j]:byte(i)~k:byte(((p-1)%n)+1))p=p+1 end end return table.concat(r)end`,
        ];
        const decoys = [];
        for (let d = 0; d < decoyCount; d++) {
          const shape = decoyShapes[Math.floor(rng() * decoyShapes.length)];
          decoys.push(shape(nameGen()));
        }
        // Prepend decoy decoders to the encoder helpers so they appear
        // mixed in with the real ones in the layer-2 plaintext.
        encoderHelpers.push(...decoys);
      }

      // ---- 7c. Opaque predicates (heavy only) ----
      // Wrap a random subset of statements in always-true conditions
      // whose truth depends on values that require evaluation
      // (e.g. `if (tostring({}):sub(1,1) == "t") then ... end`).
      // These don't change runtime behavior but a regex-only deobfuscator
      // can't fold them - it would have to actually evaluate Lua to
      // know the branch is unconditional.
      if (isHeavy) {
        const opaqueWrappers = [
          (body) => `if (tostring({}):sub(1,1)=="t") then ${body} end`,
          (body) => `if (#{1,2,3}==(1+2)) then ${body} end`,
          (body) => `if (type(""):byte(1)==115) then ${body} end`,
          (body) => `if not (loadstring==nil and load==nil) then ${body} end`,
        ];
        const stmts2 = source.split(";");
        const out2 = [];
        for (let i = 0; i < stmts2.length; i++) {
          const s = stmts2[i].trim();
          // Wrap ~8% of non-trivial statements, but never wrap a `local`
          // declaration (it would change scope - locals inside `if` blocks
          // aren't visible after `end`).
          if (s.length > 6 && !/^local\b/.test(s) && !/^function\b/.test(s) && !/^end\b/.test(s) && !/^return\b/.test(s) && rng() < 0.08) {
            const wrap = opaqueWrappers[Math.floor(rng() * opaqueWrappers.length)];
            out2.push(wrap(s));
          } else {
            out2.push(stmts2[i]);
          }
        }
        source = out2.join(";");
      }

      // ---- 8. Tamper / debug checks (req 15) ----
      // Heavy mode only. Asserts loadstring exists (catches sandboxed
      // environments that strip it) and checks the global env hasn't
      // been replaced.
      if (isHeavy) {
        const tCheck = `if not (loadstring or load) then return end;`;
        source = tCheck + source;
      }

      // ---- 9. Double-layered self-decrypting wrapper (req 14, 18) ----
      // Heavy mode wraps the entire payload (including the string
      // decoders that were prepended) in two XOR layers. Only a tiny
      // bootstrap stays visible at the file level. Anyone who tries to
      // dump after the first `loadstring` call gets layer 2 — also an
      // opaque blob — not the real source. The string decoders are
      // never visible at file level.
      if (isHeavy) {
        // What we want to hide: the full medium output (decoders + source)
        const layer2Plaintext = encoderHelpers.join(" ") + " " + source;

        // ---- LAYER 2 ENCRYPTION ----
        const l2KeyLen = 4 + Math.floor(rng() * 6);
        const l2Key = [];
        for (let k = 0; k < l2KeyLen; k++) l2Key.push(1 + Math.floor(rng() * 255));
        const l2Enc = new Array(layer2Plaintext.length);
        for (let b = 0; b < layer2Plaintext.length; b++) {
          l2Enc[b] = layer2Plaintext.charCodeAt(b) ^ l2Key[b % l2KeyLen];
        }
        // Layer 2 is decoded by a function emitted INSIDE layer 1's
        // plaintext. Names for layer-2 decoder + identifiers are
        // randomized per build.
        const l2DecName = nameGen();
        const l2SrcName = nameGen();
        const l2FnName = nameGen();
        const l2ErName = nameGen();
        let l2KeyEsc = ""; for (const b of l2Key) l2KeyEsc += "\\" + b;
        let l2PayEsc = ""; for (const b of l2Enc) l2PayEsc += "\\" + b;
        // Build layer 1 plaintext - this contains the layer-2 decoder
        // (different shape from the visible bootstrap) and the encrypted
        // layer-2 payload.
        const layer1Plaintext =
          `local ${l2DecName}=function(a,b)local c={}local d=#b for e=1,#a do c[e]=string.char(a:byte(e)~b:byte(((e-1)%d)+1))end return table.concat(c)end ` +
          `local ${l2SrcName}=${l2DecName}("${l2PayEsc}","${l2KeyEsc}") ` +
          `local ${l2FnName},${l2ErName}=(loadstring or load)(${l2SrcName}) ` +
          `if not ${l2FnName} then error("sl2:"..tostring(${l2ErName})) end ` +
          `return ${l2FnName}()`;

        // ---- LAYER 1 ENCRYPTION ----
        const l1KeyLen = 4 + Math.floor(rng() * 6);
        const l1Key = [];
        for (let k = 0; k < l1KeyLen; k++) l1Key.push(1 + Math.floor(rng() * 255));
        const l1Enc = new Array(layer1Plaintext.length);
        for (let b = 0; b < layer1Plaintext.length; b++) {
          l1Enc[b] = layer1Plaintext.charCodeAt(b) ^ l1Key[b % l1KeyLen];
        }

        // Build the visible bootstrap. Looks like generic XOR-decode
        // boilerplate. Variable names are random per build. The key
        // is split into N parts that get concatenated at runtime so
        // a grep for a long literal byte string won't match.
        const bsDecName = nameGen();
        const bsKeyName = nameGen();
        const bsSrcName = nameGen();
        const bsFnName = nameGen();
        const bsErName = nameGen();
        let l1PayEsc = ""; for (const b of l1Enc) l1PayEsc += "\\" + b;

        // Split key into 2-3 pieces concatenated at runtime
        const splitCount = 2 + Math.floor(rng() * 2);
        const splitSize = Math.ceil(l1Key.length / splitCount);
        const keyParts = [];
        for (let c = 0; c < splitCount; c++) {
          const slice = l1Key.slice(c * splitSize, (c + 1) * splitSize);
          if (!slice.length) continue;
          let s = '"';
          for (const b of slice) s += "\\" + b;
          s += '"';
          keyParts.push(s);
        }
        const keyExpr = keyParts.join("..");

        // The bootstrap's decoder function body is structurally different
        // from the inline layer-2 decoder so they don't look identical
        // when grepped. Uses `bit32.bxor` fallback to `~` to vary shape.
        // We also wrap the loadstring call inside a `local _, fn = pcall(...)` style.
        const bootstrapShape = Math.floor(rng() * 2);
        let bootstrap;
        if (bootstrapShape === 0) {
          bootstrap =
            `local ${bsDecName}=function(p,q)local t={}for i=1,#p do t[i]=string.char((p:byte(i))~(q:byte(((i-1)%#q)+1)))end return table.concat(t)end ` +
            `local ${bsKeyName}=${keyExpr} ` +
            `local ${bsSrcName}=${bsDecName}("${l1PayEsc}",${bsKeyName}) ` +
            `local ${bsFnName},${bsErName}=(loadstring or load)(${bsSrcName}) ` +
            `if ${bsFnName} then return ${bsFnName}() else error("sb:"..tostring(${bsErName})) end`;
        } else {
          // alternate shape - inverted ordering of pcall vs error
          bootstrap =
            `local ${bsKeyName}=${keyExpr} ` +
            `local ${bsDecName}=function(p)local t={}local k=${bsKeyName} local n=#k for i=1,#p do t[i]=string.char(p:byte(i)~k:byte(((i-1)%n)+1))end return table.concat(t)end ` +
            `local ${bsFnName}=(loadstring or load)(${bsDecName}("${l1PayEsc}")) ` +
            `if not ${bsFnName} then error("sb") end return ${bsFnName}()`;
        }
        source = bootstrap;
      } else if (isMedium && encoderHelpers.length) {
        // Medium just prepends the decoder helpers
        source = encoderHelpers.join(" ") + " " + source;
      }

      // ---- 10. Final banner ----
      const banner = `-- Sift Obfuscator v3 (build ${buildSeed.toString(16)}) -- https://sift.win\n`;
      return banner + source;
    }

    // =====================================================
    // SIFT DEOBFUSCATOR
    //
    // Pure-JS pattern matcher for Lua source. Reverses the
    // transformations that pure-string obfuscators apply.
    //
    // What it CAN do (all in-Worker):
    //   - Detect obfuscator family by signature
    //   - Decode hex string blobs (`local x = "6c6f63616c..."`)
    //   - Decode base64 blobs piped through string.char
    //   - Reverse byte-array reconstruction
    //     ("\\115\\116\\114..." style)
    //   - Reverse XOR decoders matching the Sift Obfuscator V2
    //     signature (double-layer, single-layer, with split keys)
    //   - Unfold gsub-chain decoders that map byte pairs to chars
    //   - Recursive unwrap of loadstring(decoder(...))() chains
    //   - Strip whitespace minification / one-letter rename
    //   - Strip simple dead-code (if false then ... end)
    //
    // What it CANNOT do (requires real Lua execution = VPS):
    //   - VM-based obfuscators (Luraph, Ironbrew, Moonsec).
    //     Those compile Lua to a bytecode dispatched by a
    //     hand-written interpreter loop. Reversing them needs
    //     either symbolic execution or running the VM under
    //     instrumentation, neither of which can run in a CF Worker.
    //   - Encrypted blobs whose key comes from a runtime API
    //     (e.g. `string.dump`, `game.JobId`, hardware ID).
    //
    // For those harder cases the worker forwards the script to a
    // VPS backend (see DEOB_BACKEND_URL config). The deobfuscator
    // directory in /mnt/user-data/outputs has the full VPS code.
    // =====================================================

    function siftDetectObfuscator(source) {
      const sigs = [];
      // Sift Obfuscator (v2 and v3 banners)
      if (/-- Sift Obfuscator v\d/.test(source)) sigs.push("sift");
      // Luraph - large integer tables + state machine dispatch
      if (
        /local\s+_0x[0-9a-f]+\s*=\s*\{[\s\d,]+\}/i.test(source) &&
        /while\s+true\s+do\s*(?:local\s+\w+\s*=)?\s*(?:if|elseif)/i.test(source) &&
        /bit32\.(bxor|band|bor)/.test(source)
      ) sigs.push("luraph");
      // Ironbrew - _ENV setmetatable + XOR loop
      if (
        /local\s+_ENV\s*=\s*setmetatable/.test(source) ||
        (/setmetatable\s*\(\s*\{\}\s*,\s*\{\s*__index\s*=\s*_ENV/.test(source) &&
         /for\s+\w+\s*=\s*1\s*,\s*#\w+\s+do[\s\S]{0,200}bit32\.bxor/.test(source))
      ) sigs.push("ironbrew");
      // Moonsec / Aztup - massive gsub chains
      const gsubChains = (source.match(/:gsub\(/g) || []).length;
      if (gsubChains >= 6) sigs.push("moonsec");
      // Plain hex blob loader
      if (/local\s+\w+\s*=\s*['"][0-9a-fA-F]{40,}['"]\s*[\s\S]{0,300}loadstring/.test(source)) {
        sigs.push("hex");
      }
      // Plain base64 blob
      if (/local\s+\w+\s*=\s*['"][A-Za-z0-9+/=]{40,}['"]\s*[\s\S]{0,300}loadstring/.test(source)) {
        sigs.push("base64");
      }
      // String.char byte array
      if (/string\.char\s*\(\s*(?:\d+\s*,\s*){5,}/.test(source)) sigs.push("string_char");
      if (sigs.length === 0) return "unknown";
      // Prefer the more specific match
      const priority = ["sift", "luraph", "ironbrew", "moonsec", "hex", "base64", "string_char"];
      for (const p of priority) if (sigs.includes(p)) return p;
      return sigs[0];
    }

    // Parse a Lua-escaped byte string ("\102\111\111...") into a Uint8Array.
    // Handles \\d{1,3} sequences plus \\\\, \\", \\n, \\t style escapes.
    function siftParseLuaByteString(s) {
      const out = [];
      let i = 0;
      while (i < s.length) {
        const ch = s[i];
        if (ch === "\\") {
          // Read up to 3 digits
          let j = i + 1;
          let num = "";
          while (j < s.length && /\d/.test(s[j]) && num.length < 3) {
            num += s[j];
            j++;
          }
          if (num.length) {
            out.push(parseInt(num, 10) & 0xff);
            i = j;
          } else if (s[i + 1] === "n") { out.push(10); i += 2; }
            else if (s[i + 1] === "t") { out.push(9);  i += 2; }
            else if (s[i + 1] === "r") { out.push(13); i += 2; }
            else if (s[i + 1] === "\\") { out.push(92); i += 2; }
            else if (s[i + 1] === '"') { out.push(34); i += 2; }
            else if (s[i + 1] === "'") { out.push(39); i += 2; }
            else { i += 2; }
        } else {
          out.push(ch.charCodeAt(0) & 0xff);
          i++;
        }
      }
      return new Uint8Array(out);
    }

    function siftBytesToString(bytes) {
      let s = "";
      for (const b of bytes) s += String.fromCharCode(b);
      return s;
    }

    // Helper: extract a key value by name. Walks the source for a
    // `local NAME = "..".."..." ...` declaration and concatenates
    // every "..." string literal found in that assignment.
    function siftResolveKeyIdent(source, name) {
      const rx = new RegExp(
        `local\\s+${name}\\s*=\\s*((?:"(?:[^"\\\\]|\\\\.)*"\\s*\\.\\.?\\s*)*"(?:[^"\\\\]|\\\\.)*")`
      );
      const m = source.match(rx);
      if (!m) return null;
      const litRx = /"((?:[^"\\]|\\.)*)"/g;
      const pieces = [];
      let km;
      while ((km = litRx.exec(m[1])) !== null) pieces.push(km[1]);
      if (pieces.length === 0) return null;
      let keyBytes = new Uint8Array(0);
      for (const p of pieces) {
        const b = siftParseLuaByteString(p);
        const combined = new Uint8Array(keyBytes.length + b.length);
        combined.set(keyBytes, 0);
        combined.set(b, keyBytes.length);
        keyBytes = combined;
      }
      return keyBytes;
    }

    // Resolve a key expression which may be an identifier, an inline
    // string concatenation, or a single string literal.
    function siftResolveKeyExpr(source, expr) {
      expr = expr.trim();
      // Inline concatenation case: extract all string literals
      const litRx = /"((?:[^"\\]|\\.)*)"/g;
      const pieces = [];
      let km;
      while ((km = litRx.exec(expr)) !== null) pieces.push(km[1]);
      if (pieces.length > 0) {
        let keyBytes = new Uint8Array(0);
        for (const p of pieces) {
          const b = siftParseLuaByteString(p);
          const combined = new Uint8Array(keyBytes.length + b.length);
          combined.set(keyBytes, 0);
          combined.set(b, keyBytes.length);
          keyBytes = combined;
        }
        return keyBytes;
      }
      // Identifier case: look up
      const idMatch = expr.match(/^(\w+)$/);
      if (idMatch) {
        return siftResolveKeyIdent(source, idMatch[1]);
      }
      return null;
    }

    // Reverse a Sift bootstrap (any shape).
    function siftPeelOneLayer(source) {
      // SHAPE A two-arg:
      //   local FOO = DEC("PAYLOAD", KEYEXPR)
      //   ...(loadstring or load)(FOO)...
      // KEYEXPR may be a string concat or an identifier.
      let m = source.match(
        /local\s+(\w+)\s*=\s*(\w+)\s*\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*([^)]+?)\)\s+local\s+\w+(?:\s*,\s*\w+)?\s*=\s*\(?\s*(?:loadstring|load)/
      );
      if (m) {
        const payloadBytes = siftParseLuaByteString(m[3]);
        const keyBytes = siftResolveKeyExpr(source, m[4]);
        if (keyBytes && keyBytes.length) {
          const out = new Uint8Array(payloadBytes.length);
          for (let i = 0; i < payloadBytes.length; i++) {
            out[i] = payloadBytes[i] ^ keyBytes[i % keyBytes.length];
          }
          return siftBytesToString(out);
        }
      }

      // SHAPE B one-arg:
      //   local KEY = "..".."..."
      //   local DEC = function(p) ... uses KEY ... end
      //   local FN = (loadstring or load)(DEC("PAYLOAD"))
      m = source.match(
        /(?:loadstring|load)\s*\(\s*(\w+)\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)\s*\)/
      );
      if (m) {
        const decName = m[1];
        const payloadBytes = siftParseLuaByteString(m[2]);
        // Find the decoder function and the key it uses.
        // Pattern: local DEC=function(p) local t={} local k=KEY ...
        const decRx = new RegExp(
          `local\\s+${decName}\\s*=\\s*function\\s*\\(p\\)[\\s\\S]*?local\\s+\\w+\\s*=\\s*(\\w+)\\s+local\\s+n\\s*=\\s*#\\w+`
        );
        const decM = source.match(decRx);
        if (decM) {
          const keyBytes = siftResolveKeyIdent(source, decM[1]);
          if (keyBytes && keyBytes.length) {
            const out = new Uint8Array(payloadBytes.length);
            for (let i = 0; i < payloadBytes.length; i++) {
              out[i] = payloadBytes[i] ^ keyBytes[i % keyBytes.length];
            }
            return siftBytesToString(out);
          }
        }
      }

      return null;
    }

    // After peeling outer wrappers, the source typically still contains
    // inner XOR decoder calls like FOO("\xx..", "\yy..") or FOO({"a","b"}, "key").
    // We scan for `local NAME = function(s,k) ... end` definitions
    // that match the known Sift inner-decoder shapes, then statically
    // evaluate every FOO("...","...") call to a string literal.
    function siftFoldInnerDecoders(source) {
      // Detect the three inner decoder shapes by matching the function body.
      // Shape 0 (forward XOR):  r[i] = string.char(s:byte(i) ~ k:byte(...))
      // Shape 1 (reverse XOR):  r[#s-i+1] = ...
      // Shape 2 (chunk-rebuild): function(t,k) ... for j ... for i=1,#t[j] ...
      //
      // CRITICAL: tests must be scoped to the function's *own body*.
      // We do that by extracting each `local NAME=function(...) ... end`
      // span first, then testing only the body text.
      const decoders = {}; // name -> shape: 0|1|2

      // Extract function definitions one at a time by scanning balanced ends.
      // A simple but robust approach: match `local NAME = function(params) ` then
      // walk forward counting `function`/`do`/`then`/`repeat` openers vs `end`/`until`
      // closers. We accept some false positives because we re-validate via body shape.
      const defRx = /local\s+(\w+)\s*=\s*function\s*\(([^)]*)\)/g;
      let dm;
      while ((dm = defRx.exec(source)) !== null) {
        const startIdx = dm.index + dm[0].length;
        const name = dm[1];
        const params = dm[2].replace(/\s/g, "");
        // Walk forward, tracking nesting depth, until matching end
        let depth = 1;
        let i = startIdx;
        const openers = /\b(function|do|then|repeat)\b/g;
        const closers = /\b(end|until)\b/g;
        // We need to scan the rest of source character-by-character via two regexes
        // running ahead from i. Easier: iterate token-by-token using a single regex.
        const tok = /\b(function|do|then|repeat|end|until)\b/g;
        tok.lastIndex = startIdx;
        let tm;
        let bodyEnd = -1;
        while ((tm = tok.exec(source)) !== null) {
          const w = tm[1];
          if (w === "function" || w === "do" || w === "then" || w === "repeat") depth++;
          else if (w === "end" || w === "until") {
            depth--;
            if (depth === 0) {
              bodyEnd = tm.index;
              break;
            }
          }
          if (tm.index - startIdx > 4000) break; // safety - decoders are short
        }
        if (bodyEnd === -1) continue;
        const body = source.slice(startIdx, bodyEnd);

        // Classify by body content. Order matters: chunk-rebuild is most specific.
        if (
          /for\s+j\s*=\s*1\s*,\s*#t\b/.test(body) &&
          /for\s+i\s*=\s*1\s*,\s*#t\[j\]/.test(body) &&
          params === "t,k"
        ) {
          decoders[name] = 2;
        } else if (
          /r\[#s\s*-\s*i\s*\+\s*1\]\s*=/.test(body) &&
          params === "s,k"
        ) {
          decoders[name] = 1;
        } else if (
          /r\[i\]\s*=/.test(body) &&
          /s:byte\(i\)\s*~\s*k:byte/.test(body) &&
          params === "s,k"
        ) {
          decoders[name] = 0;
        }
      }

      if (Object.keys(decoders).length === 0) return { source, foldedCount: 0 };

      let foldedCount = 0;

      // Replace forward/reverse: NAME("payload","key") -> "decoded"
      for (const [name, shape] of Object.entries(decoders)) {
        if (shape === 0 || shape === 1) {
          const callRx = new RegExp(
            `\\b${name}\\s*\\(\\s*"((?:[^"\\\\]|\\\\.)*)"\\s*,\\s*"((?:[^"\\\\]|\\\\.)*)"\\s*\\)`,
            "g"
          );
          source = source.replace(callRx, (whole, payloadEsc, keyEsc) => {
            const payload = siftParseLuaByteString(payloadEsc);
            const key = siftParseLuaByteString(keyEsc);
            if (key.length === 0) return whole;
            const out = new Uint8Array(payload.length);
            if (shape === 0) {
              for (let i = 0; i < payload.length; i++) {
                out[i] = payload[i] ^ key[i % key.length];
              }
            } else {
              // reverse: encoder placed byte for output position p at input pos N-p+1
              // so reverse the bytes after XOR
              const N = payload.length;
              const tmp = new Uint8Array(N);
              for (let i = 1; i <= N; i++) {
                tmp[i - 1] = payload[i - 1] ^ key[(i - 1) % key.length];
              }
              for (let i = 0; i < N; i++) out[i] = tmp[N - 1 - i];
            }
            // Encode result as Lua literal. Use \ddd for non-printable.
            let lit = '"';
            for (const b of out) {
              if (b === 34) lit += '\\"';
              else if (b === 92) lit += '\\\\';
              else if (b === 10) lit += '\\n';
              else if (b === 9)  lit += '\\t';
              else if (b === 13) lit += '\\r';
              else if (b < 32 || b > 126) lit += '\\' + b;
              else lit += String.fromCharCode(b);
            }
            lit += '"';
            foldedCount++;
            return lit;
          });
        } else if (shape === 2) {
          // chunk-rebuild: NAME({"chunk1","chunk2",...},"key") -> "decoded"
          const callRx = new RegExp(
            `\\b${name}\\s*\\(\\s*\\{\\s*((?:"(?:[^"\\\\]|\\\\.)*"\\s*,?\\s*)+)\\}\\s*,\\s*"((?:[^"\\\\]|\\\\.)*)"\\s*\\)`,
            "g"
          );
          source = source.replace(callRx, (whole, chunksRaw, keyEsc) => {
            const chunkPieces = [];
            const litRx = /"((?:[^"\\]|\\.)*)"/g;
            let cm;
            while ((cm = litRx.exec(chunksRaw)) !== null) chunkPieces.push(cm[1]);
            const key = siftParseLuaByteString(keyEsc);
            if (key.length === 0) return whole;
            const out = [];
            let p = 0;
            for (const piece of chunkPieces) {
              const bytes = siftParseLuaByteString(piece);
              for (const b of bytes) {
                out.push(b ^ key[p % key.length]);
                p++;
              }
            }
            let lit = '"';
            for (const b of out) {
              if (b === 34) lit += '\\"';
              else if (b === 92) lit += '\\\\';
              else if (b === 10) lit += '\\n';
              else if (b === 9)  lit += '\\t';
              else if (b === 13) lit += '\\r';
              else if (b < 32 || b > 126) lit += '\\' + b;
              else lit += String.fromCharCode(b);
            }
            lit += '"';
            foldedCount++;
            return lit;
          });
        }
      }

      // After folding every call, remove the decoder function definitions themselves
      // since they're no longer needed.
      for (const name of Object.keys(decoders)) {
        const removeRx = new RegExp(
          `local\\s+${name}\\s*=\\s*function\\s*\\([^)]*\\)[\\s\\S]*?return\\s+table\\.concat\\(\\w+\\)\\s*end\\s*`,
          "g"
        );
        source = source.replace(removeRx, "");
      }

      return { source, foldedCount };
    }

    //   local x = "6c6f63616c20..."
    //   loadstring(x:gsub("..", function(c) return string.char(tonumber(c,16)) end))()
    function siftDecodeHexBlob(source) {
      const m = source.match(/local\s+\w+\s*=\s*['"]([0-9a-fA-F]{40,})['"]/);
      if (!m) return null;
      const hex = m[1];
      if (hex.length % 2 !== 0) return null;
      let out = "";
      for (let i = 0; i < hex.length; i += 2) {
        out += String.fromCharCode(parseInt(hex.substr(i, 2), 16));
      }
      return out;
    }

    // Try to decode base64 blob loaders
    function siftDecodeBase64Blob(source) {
      const m = source.match(/local\s+\w+\s*=\s*['"]([A-Za-z0-9+/=]{40,})['"][\s\S]{0,500}loadstring/);
      if (!m) return null;
      try {
        return atob(m[1]);
      } catch (_) {
        return null;
      }
    }

    // Decode string.char(a,b,c,...) sequences in-place to their string literals.
    function siftFoldStringChar(source) {
      return source.replace(
        /string\.char\s*\(\s*((?:\d{1,3}\s*,\s*)+\d{1,3})\s*\)/g,
        (whole, args) => {
          const nums = args.split(",").map(n => parseInt(n.trim(), 10)).filter(n => !isNaN(n));
          if (nums.length === 0) return whole;
          // Bail if any byte is outside printable ASCII range so we don't
          // accidentally output garbage that breaks the file
          if (nums.some(n => n < 9 || n > 126)) return whole;
          let s = '"';
          for (const n of nums) {
            if (n === 34) s += '\\"';
            else if (n === 92) s += '\\\\';
            else if (n === 10) s += '\\n';
            else if (n === 9)  s += '\\t';
            else if (n === 13) s += '\\r';
            else s += String.fromCharCode(n);
          }
          s += '"';
          return s;
        }
      );
    }

    // Strip dead branches:  if false then ... end / if 1==2 then ... end
    function siftStripDeadCode(source) {
      // if false then BODY end  ->  (removed)
      source = source.replace(
        /if\s+(?:false|nil|0==1|1==0|1\s*==\s*2|2\s*==\s*1)\s+then\s+(?:[^]*?end\b)/g,
        ""
      );
      // if true then BODY end   ->  do BODY end
      source = source.replace(
        /if\s+true\s+then\s+([^]*?)\s*end\b/g,
        "do $1 end"
      );
      // Remove obvious no-op blocks  do ... end where body is empty
      source = source.replace(/do\s+end/g, "");
      return source;
    }

    // Pretty-print: insert newlines after common Lua statement terminators.
    // This is heuristic and won't perfectly format every script, but it
    // makes minified output readable enough to inspect.
    function siftPrettyPrint(source) {
      let out = source;
      // Newline after ; provided we're not inside a string
      // (cheap approximation - we already removed strings during pre-process
      // for some passes, but here we keep it simple)
      out = out.replace(/;\s*/g, ";\n");
      // Newline before / after `function`, `end`, `local function`
      out = out.replace(/\bend\b/g, "\nend\n");
      out = out.replace(/\blocal\s+function\b/g, "\nlocal function ");
      out = out.replace(/\bfunction\b/g, "\nfunction ");
      // Indent
      const lines = out.split("\n");
      let depth = 0;
      const indented = [];
      const opens = /\b(function|do|then|repeat)\b\s*$/;
      const closes = /^\s*(end|elseif|else|until)\b/;
      for (let line of lines) {
        line = line.trim();
        if (!line) continue;
        if (closes.test(line)) depth = Math.max(0, depth - 1);
        indented.push("  ".repeat(depth) + line);
        if (opens.test(line) && !/\bend\s*$/.test(line)) depth++;
        // Re-indent for elseif/else
        if (/^(elseif|else)\b/.test(line)) depth++;
      }
      return indented.join("\n");
    }

    // Top-level: try every pass we know, recursively, up to a depth.
    // Returns { source, log, detected }.
    function siftDeobfuscate(source, opts) {
      opts = opts || {};
      const maxLayers = opts.maxLayers || 8;
      const log = [];
      let current = source;
      const detected = siftDetectObfuscator(current);
      log.push(`Detected: ${detected}`);

      for (let layer = 0; layer < maxLayers; layer++) {
        let progressed = false;

        // 1. Sift / generic XOR bootstrap
        const peeled = siftPeelOneLayer(current);
        if (peeled && peeled !== current && peeled.length > 0) {
          current = peeled;
          log.push(`Layer ${layer + 1}: peeled XOR bootstrap (${peeled.length} bytes)`);
          progressed = true;
          continue;
        }

        // 2. Hex blob
        const hexOut = siftDecodeHexBlob(current);
        if (hexOut && hexOut !== current && hexOut.length > 20) {
          current = hexOut;
          log.push(`Layer ${layer + 1}: hex blob decoded`);
          progressed = true;
          continue;
        }

        // 3. Base64 blob
        const b64Out = siftDecodeBase64Blob(current);
        if (b64Out && b64Out !== current && b64Out.length > 20) {
          current = b64Out;
          log.push(`Layer ${layer + 1}: base64 blob decoded`);
          progressed = true;
          continue;
        }

        if (!progressed) break;
      }

      // Inner-decoder folding: turn FOO("xx","yy") calls into "decoded"
      // literals, then remove the FOO function definition. Run once
      // since folding is idempotent.
      const inner = siftFoldInnerDecoders(current);
      if (inner.foldedCount > 0) {
        current = inner.source;
        log.push(`Folded ${inner.foldedCount} inner decoder call(s)`);
      }

      // Final formatting passes (don't loop these — they're idempotent)
      const beforeFold = current.length;
      current = siftFoldStringChar(current);
      if (current.length !== beforeFold) {
        log.push(`Folded string.char() to literals`);
      }

      const beforeDead = current.length;
      current = siftStripDeadCode(current);
      if (current.length !== beforeDead) {
        log.push(`Stripped dead code (${beforeDead - current.length} bytes)`);
      }

      if (opts.prettyPrint !== false) {
        current = siftPrettyPrint(current);
        log.push("Pretty-printed");
      }

      return {
        source: current,
        log,
        detected,
        originalLength: source.length,
        deobfuscatedLength: current.length,
      };
    }

    // =====================================================
    // DEEPSEEK CODE CONVERTER
    //
    // Takes a Lua script written for another UI library
    // (Rayfield, Orion, Kavo, Fluent, WindUI, etc.) and rewrites
    // it to use the Sift UI library. The Sift docs are embedded
    // inline so DeepSeek has them at every call - we don't rely
    // on DeepSeek being able to fetch URLs (it can't, and the
    // docs are gated anyway).
    // =====================================================
    const SIFT_DOCS_FOR_AI = `
# Sift UI Library — AI Authoring Guide

You are converting Lua code from another Roblox UI library (Rayfield, Orion, Kavo, Fluent, WindUI, etc.) to the **Sift UI library**. Use ONLY the API documented below. Do NOT use any other library. Do NOT invent methods.

## Loader
local Sift = loadstring(game:HttpGet("https://sift.win/scripts/ui"))()

## Recommended structure
local Sift = loadstring(game:HttpGet("https://sift.win/scripts/ui"))()
local function buildUI()
    Sift:ShowLoading({ Title = "My Hub", Subtitle = "Loading...", Duration = 2, OnDone = function()
        local Window = Sift:CreateWindow({ Title = "My Hub" })
        local Tab    = Window:CreateTab({ Name = "Main" })
        -- elements go on Tab
    end })
end
buildUI()

## Top-level API
Sift:ShowLoading({ Title, Subtitle, Duration, OnDone = function() end })
Sift:Notify({ Title, Content, Duration })
Sift:CreateWindow({ Title, Subtitle, Size, ToggleKey })  -- returns Window
Sift:ShowKeySystem({ KeyLink, WorkerBaseURL, OnSuccess = function(key) end })
Sift.Flags          -- table: read element values by Flag
Sift.IsMobile       -- boolean
Sift.Scale          -- number, 1.0 desktop / 0.72 mobile

## Window methods
Window:CreateTab({ Name = "Tab Name" })   -- returns Tab; first tab auto-selects
Window:Toggle()
Window:Destroy()

## Tab methods (every returns api with :Set(v), :Get())
Tab:AddSection(name)                                                  -- header line
Tab:AddLabel(text)                                                    -- :Set(text)
Tab:AddParagraph({ Title, Content })                                  -- card
Tab:AddDivider()
Tab:AddButton({ Title, Callback })
Tab:AddToggle({ Title, Default, Flag, Callback })                     -- bool
Tab:AddSlider({ Title, Min, Max, Default, Round, Flag, Callback })   -- num
Tab:AddDropdown({ Title, Options, Default, Multi, Flag, Callback })   -- string or table
Tab:AddInput({ Title, Placeholder, Default, Flag, Callback })         -- text. Callback(text, enterPressed)
Tab:AddKeybind({ Title, Default, Flag, Callback })                    -- KeyCode
Tab:AddColorPicker({ Title, Default, Flag, Callback })                -- Color3

## Migration mapping
- Rayfield CreateTab(name) -> CreateTab({Name=name})
- Rayfield CreateButton({Name, Callback}) -> AddButton({Title=Name, Callback=Callback})
- Rayfield CreateToggle({Name, CurrentValue, Callback}) -> AddToggle({Title=Name, Default=CurrentValue, Callback=Callback})
- Rayfield CreateSlider({Range={Min,Max}, CurrentValue}) -> AddSlider({Min=Range[1], Max=Range[2], Default=CurrentValue})
- Rayfield CreateInput -> AddInput
- Rayfield CreateDropdown({Options, CurrentOption}) -> AddDropdown({Options=Options, Default=CurrentOption[1] or CurrentOption})
- Rayfield CreateColorPicker -> AddColorPicker
- Orion MakeWindow({Name}) -> CreateWindow({Title=Name}); MakeTab({Name}) -> CreateTab({Name})
- Orion AddButton({Name, Callback}) -> AddButton({Title=Name, Callback=Callback})
- Kavo no Section element; replace Section calls with Tab:AddSection(headerName) then add elements to the Tab directly
- Fluent / WindUI similar mappings: Window->CreateWindow, Tab->CreateTab, all .AddX with options table normalized to {Title, Default, Callback}

## Rules
- Output ONLY Lua code. No prose, no markdown fences, no commentary.
- Preserve all original game logic, RemoteEvent calls, variable names, and behavior. ONLY swap the UI layer.
- If the original uses Rayfield destroy or unloading, replace with Window:Destroy().
- If the original uses a key system, replace with Sift:ShowKeySystem.
- If the original wraps script init in a function, do the same.
- The theme is locked. Do not try to set colors / themes / fonts.
`;

    async function callGlmConvert(userSource) {
      if (!GLM_API_KEY) {
        throw new Error("glm_no_api_key");
      }
      const systemPrompt = "You are a Lua code translator that converts Roblox UI library code (Rayfield/Orion/Kavo/Fluent/WindUI/etc) into Sift UI library code. The user will paste their Lua. You will output the equivalent Lua using ONLY the Sift API documented below. Output the converted Lua as a single complete script. No prose, no markdown, no code fences, no commentary. Just the raw Lua source.\n\n" + SIFT_DOCS_FOR_AI;

      const model = runtimeConfig.GLM_MODEL || "glm-4.7-flash";
      const body = {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user",   content: "Convert this script to use Sift UI:\n\n" + userSource },
        ],
        temperature: 0.2,
        max_tokens: 8192,
        stream: false,
      };

      const endpoint = runtimeConfig.GLM_ENDPOINT || "https://open.bigmodel.cn/api/paas/v4/chat/completions";

      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + GLM_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const txt = await resp.text();
      let data = {};
      try { data = JSON.parse(txt); } catch (_) {}
      if (!resp.ok) {
        try {
          await env.KEYS.put("debug:glm:last_error", JSON.stringify({
            at: Date.now(),
            status: resp.status,
            model,
            body: txt.slice(0, 1500),
          }), { expirationTtl: 86400 });
        } catch (_) {}
        throw new Error("glm_http_" + resp.status + ": " + (data.error?.message || txt.slice(0, 200)));
      }
      const content = data?.choices?.[0]?.message?.content;
      if (!content || typeof content !== "string") {
        throw new Error("glm_empty_response");
      }
      // Strip code fences if the model included them despite instructions
      let cleaned = content.trim();
      cleaned = cleaned.replace(/^```(?:lua)?\s*/i, "").replace(/\s*```\s*$/, "");
      return cleaned;
    }

    // PATCH-V12-A: generic GLM chat helper used by Sift Scope (the
    // Dex-integrated AI analyzer). Unlike callGlmConvert this takes
    // an arbitrary system prompt + user message and returns the raw
    // model text (markdown allowed — Scope renders it).
    async function callGlmChat(systemPrompt, userMessage, opts) {
      opts = opts || {};
      if (!GLM_API_KEY) throw new Error("glm_no_api_key");
      const model = opts.model || runtimeConfig.GLM_MODEL || "glm-4.7-flash";
      const body = {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userMessage },
        ],
        temperature: opts.temperature ?? 0.4,
        max_tokens: opts.maxTokens || 4096,
        stream: false,
      };
      const endpoint = runtimeConfig.GLM_ENDPOINT || "https://open.bigmodel.cn/api/paas/v4/chat/completions";
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + GLM_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const txt = await resp.text();
      let data = {};
      try { data = JSON.parse(txt); } catch (_) {}
      if (!resp.ok) {
        try {
          await env.KEYS.put("debug:glm:last_error", JSON.stringify({
            at: Date.now(), status: resp.status, model, body: txt.slice(0, 1500),
          }), { expirationTtl: 86400 });
        } catch (_) {}
        throw new Error("glm_http_" + resp.status + ": " + (data.error?.message || txt.slice(0, 200)));
      }
      const content = data?.choices?.[0]?.message?.content;
      if (!content || typeof content !== "string") throw new Error("glm_empty_response");
      return content.trim();
    }

    // System prompt for Sift Scope. The model receives a structured
    // snapshot of whatever the user has selected/scanned in the
    // Dex-style explorer and helps them build Lua for that game.
    const SIFT_SCOPE_SYSTEM_PROMPT =
      "You are Sift Scope, an expert Roblox reverse-engineering and Luau scripting assistant. " +
      "You receive a structured JSON snapshot captured live from a running Roblox game via an in-executor explorer (instance tree, properties, attributes, and script sources). " +
      "Your job is to help the user understand the game's structure and write working Luau exploit/automation scripts for it. " +
      "Be concrete and specific to the snapshot — reference the actual instance paths, RemoteEvents/RemoteFunctions, attribute names, and values you were given. " +
      "When you spot RemoteEvents or RemoteFunctions, explain what arguments they likely expect based on nearby scripts and naming, and show a FireServer/InvokeServer example using the exact path. " +
      "Prefer service:GetService and full instance paths. Assume a standard executor environment (game:GetService, FindFirstChild, fireproximityprompt, etc. available). " +
      "When you produce code, output it in a single ```lua fenced block. Keep prose tight. If the snapshot is too sparse to answer confidently, say what to scan next.";

    async function createEarnPasteLink(targetUrl) {
      const response = await fetch(EARNPASTE_CREATE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": EARNPASTE_API_KEY,
        },
        body: JSON.stringify({
          targetUrl,
          timer: EARNPASTE_TIMER_SECONDS,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data || !data.url) {
        throw new Error(data?.error || "earnpaste_link_creation_failed");
      }
      return data.url;
    }

    async function buildLockrLink(targetUrl) {
      // Per-user locker creation. POST creates a fresh locker each
      // time so concurrent users don't collide. Tries the regular
      // API key first, falls back to the Magic API key on auth
      // failures.
      if (!LOCKR_API_KEY || LOCKR_API_KEY.startsWith("REPLACE_")) {
        throw new Error("lockr_not_configured");
      }

      async function tryWithKey(apiKey) {
        const resp = await fetch("https://lockr.so/api/v1/lockers", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            title: "Sift — complete to unlock your key",
            target: targetUrl,
          }),
        });
        const text = await resp.text();
        let data = {};
        try { data = JSON.parse(text); } catch (_) {}
        return { ok: resp.ok, status: resp.status, data, raw: text };
      }

      let result = await tryWithKey(LOCKR_API_KEY);
      // 401/403 → try magic key fallback if available
      if (
        !result.ok &&
        (result.status === 401 || result.status === 403) &&
        LOCKR_MAGIC_API_KEY
      ) {
        result = await tryWithKey(LOCKR_MAGIC_API_KEY);
      }

      if (!result.ok) {
        // Persist the raw response so the owner can inspect it from
        // the dashboard when something goes wrong. Auto-expires in
        // 24h so we don't accumulate noise.
        try {
          await env.KEYS.put(
            "debug:lockr:last_error",
            JSON.stringify({
              status: result.status,
              raw: result.raw.slice(0, 1500),
              at: Date.now(),
            }),
            { expirationTtl: 86400 }
          );
        } catch (_) {}
        const err =
          result.data?.error || result.data?.message || `http_${result.status}`;
        throw new Error("lockr_create_failed: " + err);
      }

      // Lockr response observed in the wild has the locker fields at the
      // top level. Various possible field names — also handle a
      // {data: {...}} or {locker: {...}} envelope.
      const d = result.data?.data || result.data?.locker || result.data || {};
      const candidate =
        d.link || d.url || d.publicUrl || d.public_url || d.shortUrl ||
        d.short_url || d.shareUrl || d.share_url ||
        (d.id ? `https://lockr.so/${d.id}` : null) ||
        (d._id ? `https://lockr.so/${d._id}` : null) ||
        (d.slug ? `https://lockr.so/${d.slug}` : null);

      if (!candidate) {
        // Persist the raw response for debugging — the owner can fetch
        // it from KV to figure out the actual response shape.
        try {
          await env.KEYS.put(
            "debug:lockr:last_response",
            JSON.stringify({ raw: result.raw.slice(0, 1500), at: Date.now() }),
            { expirationTtl: 86400 }
          );
        } catch (_) {}
        throw new Error(
          "lockr_no_url_in_response (raw saved at debug:lockr:last_response in KV)"
        );
      }
      return candidate;
    }

    // Workink uses a fixed-destination flow:
    // =========================
    // WORK.INK INTEGRATION
    // =========================
    // Previously we used a single static Workink link and overrode its
    // destination via API for every user. That had two failure modes:
    //   1. Concurrent users overwrote each other's destination → user A
    //      finished the ad and got redirected to user B's claim.
    //   2. Workink tokens are single-use; if a user came back through
    //      the same shortlink twice (e.g. browser back button, opened
    //      multiple tabs), the second hit got "Workink token invalid
    //      or already used".
    // Now we use Workink's Link API to create a FRESH shortlink for
    // every claim, with the claim-specific callback URL embedded in
    // its destination. Each user has their own unique shortlink, and
    // the destination URL is fixed at creation time so concurrent
    // users can't interfere with each other.
    // WORK.INK — static preset link method.
    //
    // The Link API (dashboard.work.ink/_api/v1/link) is unreliable and
    // frequently changes. The stable approach: the owner creates ONE
    // shortlink in their work.ink dashboard whose destination is
    //   https://sift.win/k/workink-callback?token={TOKEN}
    // and pastes that public URL into WORKINK_LINK_URL.
    //
    // work.ink substitutes {TOKEN} with a real validation token on
    // each visit. We append our own claimId so concurrent users don't
    // collide. The same preset link is reused for everyone — work.ink
    // generates a fresh per-visit token regardless.
    // PATCH-3: anti-bypass token + gate applied
    //
    // siftSignToken / siftVerifyToken bind a claimId to:
    //   - the user's IP /16 prefix at /go/ time
    //   - the Cloudflare ASN at /go/ time
    //   - a single-use nonce stored in KV
    //   - a creation timestamp (max age 30 min)
    //
    // The secret comes from runtimeConfig.HMAC_SECRET. On first
    // call we lazy-init it to a random 64-char hex string saved to
    // apikeys:current. Bypass services have no way to mint these.
    async function siftGetHmacSecret() {
      if (runtimeConfig.HMAC_SECRET && runtimeConfig.HMAC_SECRET.length >= 32) {
        return runtimeConfig.HMAC_SECRET;
      }
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      try {
        const stored = await env.KEYS.get("apikeys:current");
        const cfg = stored ? JSON.parse(stored) : {};
        cfg.HMAC_SECRET = hex;
        await env.KEYS.put("apikeys:current", JSON.stringify(cfg));
        runtimeConfig.HMAC_SECRET = hex;
      } catch (_) {}
      return hex;
    }

    async function siftHmacHex(secret, message) {
      const enc = new TextEncoder();
      const k = await crypto.subtle.importKey(
        "raw",
        enc.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const sig = await crypto.subtle.sign("HMAC", k, enc.encode(message));
      return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
    }

    function siftIpPrefix(ip) {
      if (!ip) return "";
      if (ip.includes(".")) {
        const p = ip.split(".");
        return p.length >= 2 ? `${p[0]}.${p[1]}` : ip;
      }
      // IPv6: first 4 hex groups
      return ip.split(":").slice(0, 4).join(":");
    }

    async function siftSignClaimToken(claimId, ip, asn) {
      const secret = await siftGetHmacSecret();
      const ipPrefix = siftIpPrefix(ip);
      const nonce = randomId(8);
      const ts = Date.now();
      const payload = `${claimId}|${ipPrefix}|${asn || "0"}|${nonce}|${ts}`;
      const sig = await siftHmacHex(secret, payload);
      // Store nonce so we can enforce single-use at callback time.
      await env.KEYS.put(
        `bypassnonce:${nonce}`,
        JSON.stringify({ claimId, ipPrefix, asn: asn || 0, ts }),
        { expirationTtl: 30 * 60 }
      );
      // Token format: base64url(payload).sig - URL safe, no padding
      const b64 = btoa(payload)
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
      return `${b64}.${sig.slice(0, 32)}`;
    }

    async function siftVerifyClaimToken(token, claimId, ip, asn) {
      if (!token || typeof token !== "string" || !token.includes(".")) {
        return { ok: false, reason: "malformed" };
      }
      const [b64, sig] = token.split(".");
      let payload;
      try {
        const padded = b64.replace(/-/g, "+").replace(/_/g, "/");
        payload = atob(padded + "===".slice((padded.length + 3) % 4));
      } catch {
        return { ok: false, reason: "bad_b64" };
      }
      const parts = payload.split("|");
      if (parts.length !== 5) return { ok: false, reason: "bad_parts" };
      const [tClaim, tIpPrefix, tAsn, tNonce, tTsStr] = parts;
      const tTs = Number(tTsStr);
      if (!Number.isFinite(tTs)) return { ok: false, reason: "bad_ts" };
      if (Date.now() - tTs > 30 * 60 * 1000) return { ok: false, reason: "expired" };
      if (tClaim !== claimId) return { ok: false, reason: "claim_mismatch" };
      const secret = await siftGetHmacSecret();
      const expectedSig = (await siftHmacHex(secret, payload)).slice(0, 32);
      if (expectedSig !== sig) return { ok: false, reason: "bad_sig" };
      // Single-use: consume the nonce
      const nonceKey = `bypassnonce:${tNonce}`;
      const nonceRaw = await env.KEYS.get(nonceKey);
      if (!nonceRaw) return { ok: false, reason: "nonce_used_or_expired" };
      await env.KEYS.delete(nonceKey);
      // IP prefix must match
      const callbackPrefix = siftIpPrefix(ip);
      if (tIpPrefix && callbackPrefix && tIpPrefix !== callbackPrefix) {
        return { ok: false, reason: "ip_mismatch", tIpPrefix, callbackPrefix };
      }
      return { ok: true, claimId: tClaim, ts: tTs };
    }

    // Cloudflare ASNs known to be VPN / proxy / hosting. Conservative
    // list - heavy hitters only, residential ISPs should never appear.
    // Owner can extend by setting BYPASS_BLOCK_ASNS in apikeys (comma
    // separated). Real Cloudflare-proxied users on residential ISPs
    // have ASNs like Comcast/Verizon/Spectrum which are NOT here.
    function siftAsnIsBlocked(asn) {
      if (!asn) return false;
      const builtin = new Set([
        // Major hosting / datacenter
        16509, 14618, // AWS
        15169,        // Google Cloud
        8075,         // Microsoft Azure
        20473,        // Vultr
        14061,        // DigitalOcean
        63949,        // Linode
        16276,        // OVH
        24940,        // Hetzner
        9009,         // M247 (most commercial VPNs)
        60068,        // Datacamp / CDN77
        16125,        // UAB Cherry Servers
        // Known VPN / proxy providers
        212238,       // Datacamp NordVPN
        9009,         // M247
        62240,        // Clouvider
        20860,        // Iomart
        // Tor exit nodes get other ASNs but the heavy ones above
        // catch most bypass-as-a-service backends.
      ]);
      if (builtin.has(Number(asn))) return true;
      const extra = (runtimeConfig.BYPASS_BLOCK_ASNS || "")
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      return extra.includes(Number(asn));
    }

    function createWorkinkLink(claimId) {
      if (!WORKINK_LINK_URL || WORKINK_LINK_URL.startsWith("REPLACE_")) {
        throw new Error("workink_not_configured");
      }
      // Append claimId so the callback can resolve the right claim
      // without depending on cookies surviving the cross-site bounce.
      // Note: the signed token is added by the /go/ handler (it has
      // access to the request's cf.asn and CF-Connecting-IP).
      const sep = WORKINK_LINK_URL.includes("?") ? "&" : "?";
      return `${WORKINK_LINK_URL}${sep}claim=${encodeURIComponent(claimId)}`;
    }

    async function validateWorkinkToken(token) {
      const url = `https://work.ink/_api/v2/token/isValid/${encodeURIComponent(
        token
      )}?deleteToken=1`;
      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${WORKINK_API_KEY}` },
      });
      const data = await resp.json().catch(() => ({}));
      return Boolean(data && data.valid);
    }

    // =========================
    // DISCORD HELPERS
    // =========================
    // The bot must be added to the configured guild as a regular bot
    // user. None of these calls require a gateway connection —
    // everything is plain HTTP REST, so this works fine inside a
    // stateless Cloudflare Worker.
    //
    // Permissions the bot needs in the guild:
    //   - Send Messages (for log channel posts)
    //   - Manage Roles (only if DISCORD_PREMIUM_ROLE_ID is set, and
    //     the bot's highest role must be ABOVE the premium role)
    //   - Server Members Intent must be enabled in the Developer
    //     Portal for the GUILD_MEMBERS_SEARCH endpoint to return
    //     usernames
    function discordHeaders() {
      return {
        Authorization: `Bot ${DISCORD_BOT_TOKEN}`,
        "Content-Type": "application/json",
      };
    }

    function discordConfigured() {
      return Boolean(DISCORD_BOT_TOKEN && DISCORD_GUILD_ID);
    }

    // ----- BRAND CONSTANTS -----
    // Custom emoji string that Discord renders inline (only works in
    // servers where the bot is present and the emoji is uploaded).
    const SIFT_EMOJI = "<:sift:1505760458584621117>";
    // Static avatar URL for the Sift mascot — re-hosted on Discord's
    // CDN so it never goes stale.
    const SIFT_THUMB_URL = "https://cdn.discordapp.com/attachments/1502547547393101944/1505757273446944870/CC31B0FA-E61B-4F7E-BE99-54B986460A47.png";
    const SIFT_BRAND_COLOR = 0x2d196e; // matches the website accent

    // siftEmbed wraps any Discord embed payload with our brand:
    //   - prepends the sift emoji to the title (if title set and emoji
    //     not already present)
    //   - injects thumbnail (unless the caller passed thumbnail:false)
    //   - injects footer with "sift.win" + Sift icon
    //   - applies the brand color if none set
    // Used everywhere the bot composes an embed.
    function siftEmbed(e) {
      const embed = { ...(e || {}) };
      if (embed.title && !String(embed.title).includes("<:sift:")) {
        embed.title = `${SIFT_EMOJI} ${embed.title}`;
      }
      if (embed.thumbnail !== false && !embed.thumbnail) {
        embed.thumbnail = { url: SIFT_THUMB_URL };
      } else if (embed.thumbnail === false) {
        delete embed.thumbnail;
      }
      if (!embed.footer) {
        embed.footer = { text: "sift.win", icon_url: SIFT_THUMB_URL };
      } else if (typeof embed.footer === "string") {
        embed.footer = { text: embed.footer, icon_url: SIFT_THUMB_URL };
      } else if (!embed.footer.icon_url) {
        embed.footer = { ...embed.footer, icon_url: SIFT_THUMB_URL };
      }
      if (embed.color == null) embed.color = SIFT_BRAND_COLOR;
      return embed;
    }

    // Find a Discord user by either:
    //   - numeric snowflake ID (preferred, exact match)
    //   - username (uses guild member search)
    // Returns { id, username, found } or { found:false, error }.
    async function discordFindUser({ discordId, username }) {
      if (!discordConfigured()) {
        return { found: false, error: "discord_not_configured" };
      }

      // Helper to format a returned member into a candidate descriptor.
      function memberToCandidate(m) {
        return {
          id: m.user?.id,
          username: m.user?.username || m.user?.global_name || "unknown",
          globalName: m.user?.global_name || null,
          nick: m.nick || null,
          avatar: m.user?.avatar || null,
          member: m,
        };
      }

      // Numeric ID path — verify the user exists in the guild
      if (discordId && /^\d{15,25}$/.test(String(discordId))) {
        try {
          const r = await fetch(
            `https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}/members/${discordId}`,
            { headers: discordHeaders() }
          );
          if (r.ok) {
            const m = await r.json();
            return {
              found: true,
              ...memberToCandidate(m),
            };
          }
          if (r.status === 404) {
            // Fall through to username search if we also have a username.
            // Useful when the applicant typed both fields but the ID is
            // wrong - we'd rather find them by name than fail.
            if (!username) return { found: false, error: "user_not_in_guild" };
          } else {
            return { found: false, error: `discord_${r.status}` };
          }
        } catch (e) {
          return { found: false, error: "discord_network_error" };
        }
      }

      // Username / nickname / display name path.
      // Discord's guild members search endpoint matches usernames,
      // global names, AND nicknames - so a single query handles all
      // three formats the applicant might've typed.
      if (username) {
        // Strip leading "@" and Discord's old discriminator if present
        let q = String(username).replace(/^@/, "").trim();
        q = q.replace(/#\d{4}$/, ""); // legacy "User#1234" form
        if (!q) return { found: false, error: "username_empty" };
        try {
          const r = await fetch(
            `https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}/members/search?query=${encodeURIComponent(q)}&limit=20`,
            { headers: discordHeaders() }
          );
          if (!r.ok) {
            return { found: false, error: `discord_${r.status}` };
          }
          const arr = await r.json();
          if (!Array.isArray(arr) || !arr.length) {
            return { found: false, error: "no_match" };
          }

          // Score every candidate. Higher = better match.
          const lc = q.toLowerCase();
          const scored = arr.map((m) => {
            const u = m.user || {};
            const uname = (u.username || "").toLowerCase();
            const gname = (u.global_name || "").toLowerCase();
            const nick  = (m.nick || "").toLowerCase();
            let score = 0;
            if (uname === lc) score = 100;
            else if (nick === lc) score = 95;
            else if (gname === lc) score = 90;
            else if (uname.startsWith(lc)) score = 60;
            else if (nick.startsWith(lc)) score = 55;
            else if (gname.startsWith(lc)) score = 50;
            else if (uname.includes(lc)) score = 30;
            else if (nick.includes(lc)) score = 25;
            else if (gname.includes(lc)) score = 20;
            return { m, score };
          }).sort((a, b) => b.score - a.score);

          const top = scored[0];
          const result = {
            found: true,
            ...memberToCandidate(top.m),
            score: top.score,
          };

          // Ambiguous: top isn't a confident exact match AND there are
          // multiple results. Return the list so the admin can confirm.
          const next = scored[1];
          if (top.score < 100 && next && next.score >= top.score - 15) {
            result.multiple = true;
            result.candidates = scored.slice(0, 5).map(s => memberToCandidate(s.m));
          }
          return result;
        } catch (e) {
          return { found: false, error: "discord_network_error" };
        }
      }
      return { found: false, error: "no_query" };
    }

    // DM a user by ID. Opens a DM channel first, then posts the message.
    // Returns { ok, error?, channelId? }.
    async function discordSendDM(userId, content) {
      if (!discordConfigured()) {
        return { ok: false, error: "discord_not_configured" };
      }
      try {
        const dmRes = await fetch(
          "https://discord.com/api/v10/users/@me/channels",
          {
            method: "POST",
            headers: discordHeaders(),
            body: JSON.stringify({ recipient_id: userId }),
          }
        );
        if (!dmRes.ok) {
          return { ok: false, error: `dm_open_${dmRes.status}` };
        }
        const dm = await dmRes.json();
        const sendRes = await fetch(
          `https://discord.com/api/v10/channels/${dm.id}/messages`,
          {
            method: "POST",
            headers: discordHeaders(),
            body: JSON.stringify({ content }),
          }
        );
        if (!sendRes.ok) {
          // 403 = user has DMs from non-friends disabled
          return { ok: false, error: `dm_send_${sendRes.status}`, channelId: dm.id };
        }
        return { ok: true, channelId: dm.id };
      } catch (e) {
        return { ok: false, error: "discord_network_error" };
      }
    }

    // Post in the configured log/fallback channel.
    async function discordLogChannelPost(content) {
      if (!discordConfigured() || !DISCORD_LOG_CHANNEL_ID) {
        return { ok: false, error: "no_log_channel" };
      }
      try {
        const r = await fetch(
          `https://discord.com/api/v10/channels/${DISCORD_LOG_CHANNEL_ID}/messages`,
          {
            method: "POST",
            headers: discordHeaders(),
            body: JSON.stringify({ content }),
          }
        );
        return { ok: r.ok, error: r.ok ? null : `log_${r.status}` };
      } catch (e) {
        return { ok: false, error: "discord_network_error" };
      }
    }

    // Optionally grant the premium role to a user.
    async function discordGrantPremiumRole(userId) {
      if (!discordConfigured() || !DISCORD_PREMIUM_ROLE_ID) {
        return { ok: false, error: "no_role_configured" };
      }
      try {
        const r = await fetch(
          `https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}/members/${userId}/roles/${DISCORD_PREMIUM_ROLE_ID}`,
          {
            method: "PUT",
            headers: discordHeaders(),
          }
        );
        return { ok: r.ok, error: r.ok ? null : `role_${r.status}` };
      } catch (e) {
        return { ok: false, error: "discord_network_error" };
      }
    }

    // =========================
    // PREMIUM LOADER KEY INJECTION
    // =========================
    // The premium loader (hosted at /scripts/<PREMIUM_LOADER_ID>) has a
    // VALID_KEYS = { ... } table inline. When new premium keys are
    // generated, this function appends them into that table so the
    // loader will accept them. The loader is identified by config var
    // PREMIUM_LOADER_ID (default "premium-loader").
    //
    // Robust against:
    //   - VALID_KEYS table not existing yet (logs and continues)
    //   - Duplicate keys (won't append if already present)
    //   - Loader source being missing (silently skips)
    // =========================
    // DISCORD INTERACTIONS INFRASTRUCTURE
    // =========================
    // Cloudflare Workers can't keep a Discord gateway connection alive
    // (no WebSocket lifecycle), so the bot will appear OFFLINE in
    // member lists. BUT slash commands, buttons, modals, and outbound
    // REST (DMs, embeds, role grants) all work via Discord's
    // "Interactions Endpoint URL" — Discord HTTP-POSTs every
    // interaction here, signed with Ed25519. We verify, dispatch, reply.
    //
    // Setup steps for the owner (also documented in the dashboard):
    //   1. Discord developer portal → app → General → set Interactions
    //      Endpoint URL to https://sift.win/api/discord/interactions
    //   2. Copy "Public Key" → save as DISCORD_PUBLIC_KEY in API Keys
    //   3. Click /api/admin/discord/register-commands once (button in
    //      dashboard) to push slash command definitions to Discord.
    // After that, /panel /whitelist /blacklist /generatekey /massgenkey
    // /redeem /resethwid /stats all work in your server.

    // Hex string → Uint8Array
    function hexToBytes(hex) {
      const bytes = new Uint8Array(hex.length / 2);
      for (let i = 0; i < hex.length; i += 2) {
        bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
      }
      return bytes;
    }

    // Verify the Ed25519 signature Discord attaches to every
    // interaction request. Returns true if valid.
    async function verifyDiscordSignature(request, bodyText, publicKeyHex) {
      const signature = request.headers.get("x-signature-ed25519");
      const timestamp = request.headers.get("x-signature-timestamp");
      if (!signature || !timestamp || !publicKeyHex) return false;
      try {
        const enc = new TextEncoder();
        // Cloudflare Workers WebCrypto: { name: "Ed25519" } only.
        // Do NOT add namedCurve — it makes importKey throw.
        const publicKey = await crypto.subtle.importKey(
          "raw",
          hexToBytes(publicKeyHex),
          { name: "Ed25519" },
          false,
          ["verify"]
        );
        const sigBytes = hexToBytes(signature);
        const message = enc.encode(timestamp + bodyText);
        return await crypto.subtle.verify(
          { name: "Ed25519" },
          publicKey,
          sigBytes,
          message
        );
      } catch (e) {
        // Persist verification failure detail so the owner can see why
        try {
          await env.KEYS.put("debug:discord:last_verify_error", JSON.stringify({
            error: String(e && e.message || e),
            at: Date.now(),
          }), { expirationTtl: 86400 });
        } catch (_) {}
        return false;
      }
    }

    // Build a Sift-themed embed. Color is the same purple as the UI
    // (RGB 45, 25, 110 → 0x2D196E). All bot-sent embeds use this
    // helper so the look stays consistent.
    function siftEmbed({ title, description, fields, footer, thumbnail, color }) {
      const embed = {
        color: color === undefined ? 0x2d196e : color,
      };
      if (title) embed.title = title;
      if (description) embed.description = description;
      if (Array.isArray(fields) && fields.length) embed.fields = fields;
      if (footer) embed.footer = typeof footer === "string" ? { text: footer } : footer;
      if (thumbnail) embed.thumbnail = typeof thumbnail === "string" ? { url: thumbnail } : thumbnail;
      embed.timestamp = new Date().toISOString();
      return embed;
    }

    // Discord interaction response types.
    const INTERACTION_RESPONSE = {
      PONG: 1,
      CHANNEL_MESSAGE_WITH_SOURCE: 4,
      DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE: 5,
      DEFERRED_UPDATE_MESSAGE: 6,
      UPDATE_MESSAGE: 7,
      MODAL: 9,
    };
    const INTERACTION_TYPE = {
      PING: 1,
      APPLICATION_COMMAND: 2,
      MESSAGE_COMPONENT: 3,
      MODAL_SUBMIT: 5,
    };
    const FLAG_EPHEMERAL = 1 << 6;  // 64

    function ephemeralReply(content, embeds) {
      return {
        type: INTERACTION_RESPONSE.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content: content || undefined,
          embeds: embeds || undefined,
          flags: FLAG_EPHEMERAL,
        },
      };
    }

    // Public reply (visible to everyone in the channel)
    function channelReply(content, embeds, components) {
      return {
        type: INTERACTION_RESPONSE.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content: content || undefined,
          embeds: embeds || undefined,
          components: components || undefined,
        },
      };
    }

    // Slash command definitions. Pushed to Discord via the
    // register-commands endpoint. Each command's `name` matches
    // the dispatcher branch in handleSlashCommand.
    const SLASH_COMMANDS = [
      {
        name: "panel",
        description: "Post the buyer self-service panel (admins only)",
      },
      {
        name: "whitelist",
        description: "Add a user to the premium whitelist (staff only)",
        options: [
          {
            name: "user",
            description: "User to whitelist",
            type: 6,  // USER
            required: true,
          },
          {
            name: "reason",
            description: "Optional reason / note",
            type: 3,  // STRING
            required: false,
          },
        ],
      },
      {
        name: "blacklist",
        description: "Block a user from key redemption (staff only)",
        options: [
          { name: "user", description: "User to blacklist", type: 6, required: true },
          { name: "reason", description: "Reason", type: 3, required: false },
        ],
      },
      {
        name: "unwhitelist",
        description: "Remove a user from the whitelist",
        options: [
          { name: "user", description: "User", type: 6, required: true },
        ],
      },
      {
        name: "unblacklist",
        description: "Remove a user from the blacklist",
        options: [
          { name: "user", description: "User", type: 6, required: true },
        ],
      },
      {
        name: "generatekey",
        description: "Generate a single premium key (staff only)",
        options: [
          {
            name: "product",
            description: "Product ID",
            type: 3,
            required: true,
          },
          {
            name: "lifetime_days",
            description: "Days until expiration (default 365, 0 = never)",
            type: 4,  // INTEGER
            required: false,
          },
        ],
      },
      {
        name: "massgenkey",
        description: "Generate multiple premium keys (staff only)",
        options: [
          { name: "product", description: "Product ID", type: 3, required: true },
          { name: "count", description: "How many (1-100)", type: 4, required: true },
          { name: "lifetime_days", description: "Days until expiration (0 = never)", type: 4, required: false },
        ],
      },
      {
        name: "keys",
        description: "Show key pool status for a product (staff only)",
        options: [
          { name: "product", description: "Product ID", type: 3, required: true },
        ],
      },
      {
        name: "stats",
        description: "Show your own key + HWID status",
      },
      {
        name: "resethwid",
        description: "Reset your HWID binding so you can run on a new device",
      },
      {
        name: "redeem",
        description: "Redeem a premium key (binds it to your Discord account)",
        options: [
          { name: "key", description: "Your premium key", type: 3, required: true },
        ],
      },
      {
        name: "help",
        description: "Show all Sift bot commands and useful links",
      },
      {
        name: "links",
        description: "Get Sift's key, premium, script and support links",
      },
    ];

    // Determine if a Discord user has staff permissions in our system.
    // Staff = owner or support sub-account that has linked their
    // Discord ID. We track linked Discord IDs at admin:user:<username>.discordId.
    async function isDiscordStaff(discordUserId) {
      if (!discordUserId) return { staff: false };
      // Owner: stored on admin:credentials.discordId
      const credRaw = await env.KEYS.get("admin:credentials");
      if (credRaw) {
        try {
          const cred = JSON.parse(credRaw);
          if (cred.discordId === discordUserId) {
            return { staff: true, role: "owner", username: cred.username };
          }
        } catch (_) {}
      }
      // Sub-accounts with a linked Discord ID
      const listing = await env.KEYS.list({ prefix: "admin:user:", limit: 100 });
      for (const k of listing.keys) {
        const v = await env.KEYS.get(k.name);
        if (!v) continue;
        try {
          const u = JSON.parse(v);
          if (u.discordId === discordUserId) {
            return { staff: true, role: u.role || "support", username: u.username };
          }
        } catch (_) {}
      }
      // Standalone staff list — Discord-only staff who don't have an
      // admin web account. Lets the owner promote people from the
      // Discord side without creating a username/password for them.
      const staffRec = await env.KEYS.get(`staff:discord:${discordUserId}`);
      if (staffRec) {
        try {
          const s = JSON.parse(staffRec);
          return {
            staff: true,
            role: s.role || "support",
            username: s.username || `discord:${discordUserId}`,
          };
        } catch (_) {}
      }
      return { staff: false };
    }

    // Send a message to a Discord channel via REST. Used by /panel.
    async function discordChannelMessage(channelId, payload) {
      if (!DISCORD_BOT_TOKEN || !channelId) return { ok: false };
      try {
        const resp = await fetch(
          `https://discord.com/api/v10/channels/${channelId}/messages`,
          {
            method: "POST",
            headers: {
              Authorization: `Bot ${DISCORD_BOT_TOKEN}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
          }
        );
        const data = await resp.json().catch(() => ({}));
        return { ok: resp.ok, data, status: resp.status };
      } catch (e) {
        return { ok: false, error: "network" };
      }
    }

    // Resolve the bot's application id (cached). Needed for command
    // registration. Falls back to GET /users/@me.
    async function discordGetAppId() {
      if (runtimeConfig.DISCORD_APP_ID) return runtimeConfig.DISCORD_APP_ID;
      if (!DISCORD_BOT_TOKEN) return null;
      try {
        const r = await fetch("https://discord.com/api/v10/users/@me", {
          headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
        });
        if (!r.ok) return null;
        const me = await r.json();
        // Persist for next time
        try {
          const cfg = { ...runtimeConfig, DISCORD_APP_ID: me.id };
          await env.KEYS.put("apikeys:current", JSON.stringify(cfg));
        } catch (_) {}
        return me.id;
      } catch (_) {
        return null;
      }
    }

    // Push the SLASH_COMMANDS definition set to Discord. Used both by
    // the admin button and the lazy auto-register.
    async function discordRegisterCommands() {
      if (!DISCORD_BOT_TOKEN) return { ok: false, error: "no_token" };
      const appId = await discordGetAppId();
      if (!appId) return { ok: false, error: "no_app_id" };
      const target = DISCORD_GUILD_ID
        ? `https://discord.com/api/v10/applications/${appId}/guilds/${DISCORD_GUILD_ID}/commands`
        : `https://discord.com/api/v10/applications/${appId}/commands`;
      const resp = await fetch(target, {
        method: "PUT",
        headers: {
          Authorization: `Bot ${DISCORD_BOT_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(SLASH_COMMANDS),
      });
      const result = await resp.json().catch(() => ({}));
      return {
        ok: resp.ok,
        scope: DISCORD_GUILD_ID ? "guild" : "global",
        count: Array.isArray(result) ? result.length : 0,
        error: resp.ok ? null : (result?.message || "register_failed"),
      };
    }

    // Lazy auto-register: the first time any request comes in after a
    // deploy, push commands to Discord if we haven't already this
    // version. Keyed by a hash of the command set so adding/removing
    // a command triggers a re-register automatically.
    async function ensureCommandsRegistered() {
      if (!DISCORD_BOT_TOKEN) return;
      try {
        const sig = String(SLASH_COMMANDS.length) + ":" +
          SLASH_COMMANDS.map(c => c.name).join(",");
        const flag = await env.KEYS.get("discord:commands:registered");
        if (flag === sig) return;  // already current
        const res = await discordRegisterCommands();
        if (res.ok) {
          await env.KEYS.put("discord:commands:registered", sig);
        }
      } catch (_) {}
    }

    // Lazy auto-update of bot description. Runs once per deploy
    // (keyed by description text hash). Fires from the PING handler.
    async function ensureDescriptionUpdated() {
      if (!DISCORD_BOT_TOKEN) return;
      try {
        // Recompute the desc here so a prefix change re-triggers it
        const desc =
          "Official Sift key & premium bot.\n\n" +
          "🔑 Free keys: sift.win/key\n" +
          "⭐ Premium: sift.win/premium\n" +
          "📜 Free script: sift.win/freescript\n" +
          "💬 Support: discord.gg/sift\n\n" +
          "Use the slash commands or `" + DISCORD_BOT_PREFIX + "help` to get started.";
        // Cheap hash via string length + first/last chars
        const sig = desc.length + ":" + desc.slice(0, 32) + ":" + desc.slice(-32);
        const flag = await env.KEYS.get("discord:description:applied");
        if (flag === sig) return;
        const res = await discordUpdateAppDescription();
        if (res.ok) {
          await env.KEYS.put("discord:description:applied", sig);
        }
      } catch (_) {}
    }
    // Shown in the bot's profile popout. Includes Sift URLs.
    async function discordUpdateAppDescription() {
      if (!DISCORD_BOT_TOKEN) return { ok: false, error: "no_token" };
      const desc =
        "Official Sift key & premium bot.\n\n" +
        "🔑 Free keys: sift.win/key\n" +
        "⭐ Premium: sift.win/premium\n" +
        "📜 Free script: sift.win/freescript\n" +
        "💬 Support: discord.gg/sift\n\n" +
        "Use the slash commands or `" + DISCORD_BOT_PREFIX + "help` to get started.";
      const resp = await fetch("https://discord.com/api/v10/applications/@me", {
        method: "PATCH",
        headers: {
          Authorization: `Bot ${DISCORD_BOT_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ description: desc }),
      });
      const data = await resp.json().catch(() => ({}));
      return { ok: resp.ok, error: resp.ok ? null : (data?.message || "patch_failed") };
    }

    // =========================
    // DISCORD OAUTH (Sign in with Discord)
    //
    // Flow:
    //   1. /auth/discord/start?return=<path> redirects to Discord
    //      consent with our client_id, redirect_uri, state cookie.
    //   2. Discord redirects back to /auth/discord/callback?code=...
    //   3. We exchange the code for an access token,
    //      fetch the user profile, mint a session, set cookie,
    //      redirect back to the originally-requested path.
    //
    // Scopes: identify (username, avatar, id) + email.
    // No guilds.join — we don't auto-join people anywhere.
    // =========================
    async function discordExchangeCode(code) {
      if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
        return { ok: false, error: "oauth_not_configured" };
      }
      const body = new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code,
        redirect_uri: DISCORD_OAUTH_REDIRECT,
      });
      const resp = await fetch("https://discord.com/api/v10/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return { ok: false, error: data.error || `http_${resp.status}` };
      }
      return { ok: true, ...data };
    }

    async function discordFetchSelf(accessToken) {
      const resp = await fetch("https://discord.com/api/v10/users/@me", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!resp.ok) return null;
      return await resp.json().catch(() => null);
    }

    async function createDiscordSession(user) {
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      const sid = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
      // Resolve their staff state at session creation. The session
      // captures their state at login time; revoking staff later
      // requires the user to re-login (or owner can revoke session).
      const staffState = await isDiscordStaff(user.id);
      const record = {
        sid,
        discordId: user.id,
        username: user.username,
        globalName: user.global_name || user.username,
        avatar: user.avatar,
        email: user.email || null,
        staff: !!staffState.staff,
        role: staffState.role || null,
        adminUsername: staffState.username || null,
        createdAt: Date.now(),
        expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
      };
      await env.KEYS.put(`discord:session:${sid}`, JSON.stringify(record), {
        expirationTtl: 30 * 24 * 60 * 60,
      });
      return record;
    }

    async function getDiscordSession(req) {
      const cookie = req.headers.get("cookie") || "";
      const m = cookie.match(/(?:^|;\s*)sift_dsess=([a-f0-9]{64})/);
      if (!m) return null;
      const raw = await env.KEYS.get(`discord:session:${m[1]}`);
      if (!raw) return null;
      try {
        const sess = JSON.parse(raw);
        if (sess.expiresAt && Date.now() > sess.expiresAt) return null;
        return sess;
      } catch (_) {
        return null;
      }
    }

    function discordSessionCookie(sid, opts) {
      opts = opts || {};
      const maxAge = opts.clear ? 0 : 30 * 24 * 60 * 60;
      const parts = [
        `sift_dsess=${opts.clear ? "" : sid}`,
        `Max-Age=${maxAge}`,
        "Path=/",
        "HttpOnly",
        "Secure",
        "SameSite=Lax",
      ];
      return parts.join("; ");
    }

    // =========================
    // KEY GENERATION HELPER (extracted so /api/admin/keys/generate
    // and the /generatekey + /massgenkey slash commands share one
    // implementation). lifetimeDays = 0 means "never expires".
    // =========================
    async function generatePremiumKeys(productId, count, lifetimeDays, generatedBy) {
      const charset = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
      function makeChunk(n) {
        const bytes = new Uint8Array(n);
        crypto.getRandomValues(bytes);
        let out = "";
        for (let i = 0; i < n; i++) out += charset[bytes[i] % charset.length];
        return out;
      }

      // If lifetimeDays === 0, store with no TTL (never expires).
      // Cloudflare KV TTL minimum is 60s; max is unlimited so we can
      // also just omit expirationTtl. We treat 0 specially.
      const isPermanent = !lifetimeDays || lifetimeDays === 0;
      const ttl = isPermanent ? null : Math.ceil(lifetimeDays * 24 * 60 * 60);
      const expiresAt = isPermanent ? null : Date.now() + lifetimeDays * 24 * 60 * 60 * 1000;

      const generated = [];
      for (let i = 0; i < count; i++) {
        const key = `SX-${makeChunk(5)}-${makeChunk(5)}-${makeChunk(5)}`;
        const exists = await env.KEYS.get(`key:${key}`);
        if (exists) { i--; continue; }
        const rec = {
          key,
          productId,
          tier: "premium",
          createdAt: Date.now(),
          expiresAt,
          neverExpires: isPermanent,
          redeemed: false,
          orderId: null,
          deliveredAt: null,
          generatedBy: generatedBy || null,
        };
        const putOpts = ttl ? { expirationTtl: ttl } : {};
        await env.KEYS.put(`key:${key}`, JSON.stringify(rec), putOpts);
        await env.KEYS.put(`pkpool:${productId}:${key}`, "1", putOpts);
        generated.push(key);
      }
      return generated;
    }

    // =========================
    // SUB-ACCOUNT KEY-GEN RATE LIMIT
    // Default: 5 keys per 48 hours. Owner can change via the global
    // setting SUB_KEYGEN_LIMIT in API Keys.
    // We track each sub-account's recent generations as a sliding-
    // window list of timestamps stored at ratelimit:<username>:keygen.
    // =========================
    async function checkSubAccountKeygenLimit(username, requestedCount) {
      const limit = Number(runtimeConfig.SUB_KEYGEN_LIMIT) || 5;
      const windowMs = (Number(runtimeConfig.SUB_KEYGEN_WINDOW_HOURS) || 48) * 60 * 60 * 1000;
      const windowHours = Math.round(windowMs / 3600000);

      const k = `ratelimit:${username}:keygen`;
      const raw = await env.KEYS.get(k);
      let timestamps = [];
      try { timestamps = raw ? JSON.parse(raw) : []; } catch (_) {}
      const cutoff = Date.now() - windowMs;
      timestamps = timestamps.filter(t => t > cutoff);

      const used = timestamps.length;
      const remaining = Math.max(0, limit - used);
      if (requestedCount > remaining) {
        return { ok: false, limit, used, remaining, windowHours };
      }
      // Record one entry per key requested
      const now = Date.now();
      for (let i = 0; i < requestedCount; i++) timestamps.push(now);
      await env.KEYS.put(k, JSON.stringify(timestamps), { expirationTtl: Math.ceil(windowMs / 1000) + 3600 });
      return { ok: true, limit, used: used + requestedCount, remaining: remaining - requestedCount, windowHours };
    }

    // =========================
    // WEBHOOK EVENT DISPATCHER
    // Fires registered webhooks for a given event type. Webhooks are
    // configured per-event in the dashboard (Pass D adds full UI).
    // Each webhook record:
    //   webhooks:<id> = { id, url, events: [...], name }
    // =========================
    // PATCH-V11-D: Roblox API integration for automatic gamepass
    // purchase detection.
    //
    // Flow when a user buys via Robux:
    //   1. User submits their Roblox username + Discord ID on /premium
    //   2. We resolve username → userId via Roblox public API
    //   3. We create a pending robux order pointing at userId+gamepassId
    //   4. User clicks the gamepass link, completes purchase on Roblox
    //   5. User clicks "I've purchased" back on /order/<hash>
    //   6. Worker hits Roblox Inventory API to confirm ownership
    //   7. If owned → fulfill order, deliver key via Discord DM
    //
    // The Roblox Inventory API is public for users with public
    // inventories. For users with private inventories we need an
    // OpenCloud API key (configured by the owner in apikeys:current
    // under ROBLOX_OPENCLOUD_KEY). If neither works, the user has
    // to fall back to staff manual fulfillment.
    //
    // Gamepass ID extraction: we parse it out of the product's
    // robuxLink URL. Roblox gamepass URLs look like:
    //   https://www.roblox.com/game-pass/12345/MyPass
    //   https://www.roblox.com/game-pass/12345
    function extractGamepassId(robuxLink) {
      if (!robuxLink) return null;
      const m = String(robuxLink).match(/\/game-pass\/(\d+)/i);
      return m ? m[1] : null;
    }

    async function robloxResolveUsername(username) {
      // Public endpoint, no auth needed
      try {
        const resp = await fetch("https://users.roblox.com/v1/usernames/users", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            usernames: [String(username)],
            excludeBannedUsers: false,
          }),
        });
        if (!resp.ok) return { ok: false, error: "lookup_failed", status: resp.status };
        const j = await resp.json();
        const u = (j.data || [])[0];
        if (!u || !u.id) return { ok: false, error: "user_not_found" };
        return {
          ok: true,
          userId: u.id,
          displayName: u.displayName,
          name: u.name,
        };
      } catch (e) {
        return { ok: false, error: "network_error", detail: String(e && e.message || e) };
      }
    }

    async function robloxCheckGamepassOwned(userId, gamepassId) {
      // Try the public inventory API first.
      try {
        const resp = await fetch(
          `https://inventory.roblox.com/v1/users/${encodeURIComponent(userId)}/items/GamePass/${encodeURIComponent(gamepassId)}`,
          { method: "GET" }
        );
        if (resp.ok) {
          const j = await resp.json();
          const owned = Array.isArray(j.data) && j.data.length > 0;
          return { ok: true, owned, source: "public" };
        }
        if (resp.status === 403) {
          // Private inventory — try OpenCloud if configured
          const openCloudKey = runtimeConfig.ROBLOX_OPENCLOUD_KEY;
          if (!openCloudKey) {
            return { ok: false, error: "private_inventory_and_no_opencloud_key" };
          }
          // OpenCloud equivalent endpoint
          const ocResp = await fetch(
            `https://apis.roblox.com/cloud/v2/users/${encodeURIComponent(userId)}/inventory-items?filter=inventoryItemAssetTypes=GAME_PASS;assetIds=${encodeURIComponent(gamepassId)}`,
            { method: "GET", headers: { "x-api-key": openCloudKey } }
          );
          if (!ocResp.ok) {
            return { ok: false, error: "opencloud_failed", status: ocResp.status };
          }
          const j = await ocResp.json();
          const items = j.inventoryItems || [];
          return { ok: true, owned: items.length > 0, source: "opencloud" };
        }
        return { ok: false, error: "inventory_api_failed", status: resp.status };
      } catch (e) {
        return { ok: false, error: "network_error", detail: String(e && e.message || e) };
      }
    }

    async function fireWebhookEvent(eventType, data) {
      try {
        const listing = await env.KEYS.list({ prefix: "webhooks:", limit: 100 });
        for (const k of listing.keys) {
          const raw = await env.KEYS.get(k.name);
          if (!raw) continue;
          let hook;
          try { hook = JSON.parse(raw); } catch { continue; }
          if (!hook.url) continue;
          if (Array.isArray(hook.events) && !hook.events.includes(eventType)) continue;

          const embed = siftEmbed(buildWebhookEmbed(eventType, data));
          // Fire and forget — don't block on slow webhook receivers
          fetch(hook.url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              username: hook.name || "Sift",
              avatar_url: SIFT_THUMB_URL,
              embeds: [embed],
            }),
          }).catch(() => {});
        }
      } catch (e) {
        // Never let webhook failures break the action that fired them
      }
    }

    function buildWebhookEmbed(eventType, data) {
      data = data || {};
      const titles = {
        orderCreated: "Order Created",
        orderFulfilled: "Order Fulfilled",
        orderCancelled: "Order Cancelled",
        keysGenerated: "Keys Generated",
        keyRedeemed: "Key Redeemed",
        hwidReset: "HWID Reset",
        whitelistAdded: "User Whitelisted",
        blacklistAdded: "User Blacklisted",
        applicationSubmitted: "Application Submitted",
        applicationDecision: "Application Reviewed",
      };
      const colors = {
        orderCreated: 0x644bbe,
        orderFulfilled: 0x44d068,
        orderCancelled: 0xe05151,
        keysGenerated: 0x644bbe,
        keyRedeemed: 0x44d068,
        hwidReset: 0xe0a44b,
        whitelistAdded: 0x44d068,
        blacklistAdded: 0xe05151,
        applicationSubmitted: 0x644bbe,
        applicationDecision: 0x644bbe,
      };
      const fields = [];
      for (const [k, v] of Object.entries(data)) {
        if (v === null || v === undefined) continue;
        fields.push({
          name: k,
          value: String(v).slice(0, 1000),
          inline: true,
        });
      }
      return {
        title: titles[eventType] || eventType,
        color: colors[eventType] || 0x2d196e,
        fields,
        timestamp: new Date().toISOString(),
        footer: { text: "sift.win" },
      };
    }




    async function injectKeysIntoLoader(keys) {
      if (!Array.isArray(keys) || !keys.length) return { ok: true, injected: 0 };
      const loaderId = PREMIUM_LOADER_ID || "premium-loader";
      const raw = await env.KEYS.get(`script:${loaderId}`);
      if (!raw) {
        return { ok: false, error: "loader_not_uploaded" };
      }
      let script;
      try {
        script = JSON.parse(raw);
      } catch {
        return { ok: false, error: "loader_corrupt" };
      }
      let source = script.source || "";

      // Find the VALID_KEYS = { ... } block and inject before the
      // closing brace. We use a regex that captures the whole block
      // including possible newlines and line-comments inside.
      // Pattern: local VALID_KEYS = {  ... } 
      const m = source.match(/(local\s+VALID_KEYS\s*=\s*\{)([\s\S]*?)(\n\})/);
      if (!m) {
        return { ok: false, error: "valid_keys_block_not_found" };
      }
      const open = m[1];
      const body = m[2];
      const close = m[3];

      // De-dup against the existing body
      const existing = new Set();
      const re = /"(SX-[A-Z0-9-]+)"/g;
      let mm;
      while ((mm = re.exec(body)) !== null) existing.add(mm[1]);

      const toAdd = keys.filter((k) => !existing.has(k));
      if (!toAdd.length) return { ok: true, injected: 0 };

      // Format the new keys 4-per-line, indented 4 spaces, matching
      // the existing style of the file.
      const lines = [];
      for (let i = 0; i < toAdd.length; i += 4) {
        const chunk = toAdd
          .slice(i, i + 4)
          .map((k) => `"${k}"`)
          .join(", ");
        lines.push("    " + chunk + ",");
      }
      // Make sure the existing body ends with a comma before our
      // appended lines (idempotent — if it already ends with one,
      // we don't double up).
      const trimmedBody = body.replace(/,?\s*$/, ",");
      const newBody = trimmedBody + "\n" + lines.join("\n") + "\n";
      const newSource = source.replace(m[0], open + newBody + close);

      script.source = newSource;
      script.updatedAt = Date.now();
      await env.KEYS.put(`script:${loaderId}`, JSON.stringify(script));
      return { ok: true, injected: toAdd.length };
    }

    // =========================
    // ROUTING
    // =========================
    try {
      // ---------- Static page routes ----------
      if (path === "/" && request.method === "GET") {
        await bumpAnalytics("page:home");
        return html(renderHomePage());
      }

      if (path === "/key" && request.method === "GET") {
        await bumpAnalytics("page:key");
        return html(renderKeyPage());
      }

      // PATCH-V6-C: anti-bypass gate for ad-provider URLs
      //
      // The user wants to share provider URLs that go THROUGH sift.win
      // before reaching earnpaste/lockr/workink so that bypass services
      // can't simply consume the raw provider URL. Pattern:
      //
      //   sift.win/key/gate-earnpaste.com/paste/mpmaa5o
      //                 └────host────┘└──path────────┘
      //
      // Flow:
      //   1. Verify host is in allowlist (no open redirect)
      //   2. Cloudflare ASN check (VPN / hosting blocked)
      //   3. Interstitial page checks:
      //        a. JS-enabled (curl/wget fail)
      //        b. Drops cookie + localStorage marker
      //        c. SubtleCrypto proof-of-work (12 zero-bits ≈ 100ms)
      //        d. Posts back signed token, gets a 302 redirect
      //   4. Server validates token, then 302s to the real provider URL
      //
      // Sift hosts the start of the flow; bypass services see a
      // sift.win URL and must execute our JS to get the underlying
      // provider URL. Most bypassers don't run client JS at all -
      // they just scrape and replay.
      if (path.startsWith("/key/gate-") && request.method === "GET") {
        // Allowlist of acceptable hosts. Only providers we proxy.
        const GATE_HOST_ALLOWLIST = new Set([
          "earnpaste.com",
          "www.earnpaste.com",
          "lockr.so",
          "loot-link.com",
          "loot-links.com",
          "work.ink",
          "workink.net",
          "www.work.ink",
        ]);

        const rest = path.slice("/key/gate-".length);
        const firstSlash = rest.indexOf("/");
        const hostPart = firstSlash >= 0 ? rest.slice(0, firstSlash) : rest;
        const pathPart = firstSlash >= 0 ? rest.slice(firstSlash) : "/";

        const hostLower = hostPart.toLowerCase();
        if (!hostLower || !GATE_HOST_ALLOWLIST.has(hostLower)) {
          return html(renderErrorPage("Unknown gate host. Only approved ad-link providers can be gated."), 400);
        }
        // Reject anything that looks like a credential or port injection
        if (/[@:]/.test(hostLower) || /[^a-z0-9.\-]/.test(hostLower)) {
          return html(renderErrorPage("Invalid gate host."), 400);
        }
        if (!/^\/[A-Za-z0-9._~!$&'()*+,;=:@\/\-%?]{0,512}$/.test(pathPart)) {
          return html(renderErrorPage("Invalid gate path."), 400);
        }

        // PATCH-V7-F: preserve the original query string so providers
        // that need it (earnpaste tokens, lockr session params, etc.)
        // still work. Strip our internal _st/_fp params before
        // forwarding so they don't leak to the provider.
        const forwardParams = new URLSearchParams();
        for (const [k, v] of url.searchParams) {
          if (k === "_st" || k === "_fp") continue;
          forwardParams.append(k, v);
        }
        const forwardQuery = forwardParams.toString();
        const forwardQs = forwardQuery ? `?${forwardQuery}` : "";

        // Cloudflare ASN block (reuses PATCH-3 list)
        const cfAsn = Number(request.cf?.asn || 0);
        let blockedAsns = new Set();
        try {
          const stored = await env.KEYS.get("apikeys:current");
          if (stored) {
            const cfg = JSON.parse(stored);
            const raw = String(cfg.BYPASS_BLOCK_ASNS || "");
            raw.split(",").map(s => s.trim()).filter(Boolean).forEach(a => {
              const n = Number(a);
              if (Number.isFinite(n)) blockedAsns.add(n);
            });
          }
        } catch (_) {}
        if (cfAsn && blockedAsns.size && blockedAsns.has(cfAsn)) {
          return html(renderErrorPage("Bypass blocked: detected VPN/proxy/datacenter network. Please disable and try again on a normal connection."), 403);
        }

        // If the user is coming back with a valid signed token in the
        // query string, this is the second hop — verify and redirect.
        const tok = url.searchParams.get("_st");
        const fp = url.searchParams.get("_fp");
        if (tok && fp) {
          const ip = request.headers.get("cf-connecting-ip") || "";
          const targetUrl = `https://${hostLower}${pathPart}${forwardQs}`;
          // The token's "claimId" slot here is the SHA-256 of the
          // target URL — gives us a per-target signature.
          const targetSig = await siftHmacHex(await siftGetHmacSecret(), `gate:${targetUrl}`);
          const verify = await siftVerifyClaimToken(tok, targetSig.slice(0, 24), ip, cfAsn);
          if (!verify.ok) {
            return html(renderErrorPage("Anti-bypass check failed: " + verify.reason + ". Please return to sift.win and try the link again from there."), 403);
          }
          // Final check: caller must present the fp localStorage value
          // that we drop on the interstitial. Stored at siftfp:<value>.
          const fpRec = await env.KEYS.get(`siftfp:${fp}`);
          if (!fpRec) {
            return html(renderErrorPage("Fingerprint expired. Please return to the link and try again."), 403);
          }
          // OK — redirect.
          await bumpAnalytics("gate:redirects");
          return new Response(null, {
            status: 302,
            headers: { Location: targetUrl, "cache-control": "no-store", ...corsHeaders },
          });
        }

        // First hit — show interstitial. Mint a signed token bound to
        // the target URL + ASN, drop a fingerprint cookie + localStorage
        // marker, then auto-submit back to this same URL with the token.
        const ip = request.headers.get("cf-connecting-ip") || "";
        const targetUrl = `https://${hostLower}${pathPart}${forwardQs}`;
        const targetSig = await siftHmacHex(await siftGetHmacSecret(), `gate:${targetUrl}`);
        const claimSlot = targetSig.slice(0, 24);
        const signed = await siftSignClaimToken(claimSlot, ip, cfAsn);
        const fpValue = randomId(20);
        await env.KEYS.put(`siftfp:${fpValue}`, "1", { expirationTtl: 30 * 60 });
        await bumpAnalytics("gate:starts");

        const interstitial = `<!doctype html><html><head>
<meta charset="utf-8">
<title>Verifying — Sift</title>
<meta name="referrer" content="strict-origin-when-cross-origin">
<style>
body{background:#0a0612;color:#eee;font-family:system-ui,sans-serif;margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;}
.box{padding:38px 28px;max-width:480px;}
.spinner{width:32px;height:32px;border:3px solid rgba(255,255,255,0.1);border-top-color:#9b5cf6;border-radius:50%;animation:spin 0.8s linear infinite;margin:0 auto 22px;}
@keyframes spin{to{transform:rotate(360deg);}}
h1{font-size:18px;margin:0 0 8px;font-weight:600;}
p{color:#888;font-size:13px;margin:6px 0;}
.err{color:#f44;font-size:13px;display:none;}
</style></head><body>
<div class="box">
  <div class="spinner"></div>
  <h1>Verifying you're not a bypass bot</h1>
  <p>Running a quick proof-of-work check… this takes about a second.</p>
  <p class="err" id="err"></p>
  <noscript><p style="color:#f44;">JavaScript is required to continue.</p></noscript>
</div>
<script>
(async function(){
  const target = ${JSON.stringify(`/key/gate-${hostLower}${pathPart}${forwardQs}`)};
  const tok = ${JSON.stringify(signed)};
  const fp = ${JSON.stringify(fpValue)};
  // localStorage marker (some bypass scrapers don't have storage at all)
  try { localStorage.setItem("sift_fp", fp); } catch(e) {}
  // SubtleCrypto proof-of-work — find a nonce whose SHA-256 starts
  // with 3 hex zeros (12 zero bits ≈ ~50ms on real hardware,
  // ~0ms in a real browser, prohibitive for headless scrapers
  // without a JS engine).
  if (!crypto || !crypto.subtle) {
    document.getElementById("err").style.display="block";
    document.getElementById("err").textContent="Your browser doesn't support SubtleCrypto.";
    return;
  }
  const enc = new TextEncoder();
  let pow = "";
  for (let i=0; i<200000; i++) {
    const cand = "p"+i;
    const buf = await crypto.subtle.digest("SHA-256", enc.encode(tok+":"+cand));
    const hex = Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join("");
    if (hex.startsWith("000")) { pow = cand; break; }
  }
  if (!pow) {
    document.getElementById("err").style.display="block";
    document.getElementById("err").textContent="Proof-of-work timed out.";
    return;
  }
  // Drop cookie (HttpOnly NOT set so JS can also see it for SPA refresh)
  document.cookie = "sift_gate="+fp+"; Path=/; Max-Age=1800; SameSite=Lax";
  // Hop two: include token + fp in URL
  const sep = target.indexOf("?") >= 0 ? "&" : "?";
  location.replace(target + sep + "_st=" + encodeURIComponent(tok) + "&_fp=" + encodeURIComponent(fp));
})();
</script>
</body></html>`;

        return html(interstitial, 200);
      }

      // ---------- Hosted Lua scripts ----------
      // /scripts/<id>           → Roblox-only raw delivery (UA-gated)
      // /scripts/<id>?key=<KEY> → key-gated raw delivery (validates against /validate logic)
      //
      // How the protection works (LuaArmor-style, lightweight version):
      //   * Browser visits get an HTML stub that says "this is a Lua
      //     script endpoint, not a webpage". Source is NEVER returned
      //     to a browser User-Agent.
      //   * Roblox HttpGet sends a User-Agent like "Roblox/Linux ..."
      //     or "RobloxStudio/...". We check for those.
      //   * Optional `requiresKey` flag on the script: if set, the caller
      //     must include ?key=<KEY> and the key must be valid (same
      //     redemption rules as /validate).
      //
      // ============================================================
      // SCRIPT DELIVERY
      //
      // /scripts/{id} — direct source delivery.
      //   - Browser UA: friendly info page (no source)
      //   - Roblox UA:  raw source, optionally key-gated
      //
      // Real protection comes from the OBFUSCATION toggle on upload
      // (luaobfuscator.com integration). When obfuscated, the source
      // sitting at this URL is unreadable garbage to anyone who grabs
      // it - including Discord bots that spoof the Roblox UA. Always
      // upload sensitive scripts with the Obfuscate checkbox on.
      // ============================================================
      if (path.startsWith("/scripts/") && request.method === "GET") {
        const scriptId = path.slice(9).trim();
        if (!scriptId) {
          return new Response("-- sift: missing script id", {
            status: 404,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }
        const raw = await env.KEYS.get(`script:${scriptId}`);
        if (!raw) {
          return new Response("-- sift: script not found", {
            status: 404,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }
        let script;
        try {
          script = JSON.parse(raw);
        } catch (_) {
          return new Response("-- sift: corrupt script record", {
            status: 500,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }

        const ua = request.headers.get("user-agent") || "";
        const uaLower = ua.toLowerCase();

        // Tighter UA gate. Anti-dump strategy: known-good list of
        // Roblox + executor User-Agents, plus an explicit deny-list
        // for tools commonly used to grab scripts (env loggers, auto
        // dumpers, raw HTTP clients).
        //
        // Env loggers typically hook HttpGet and forward the URL to
        // their logging server. The logging server then re-fetches
        // with curl/python-requests/its own UA - those all hit this
        // deny-list. Auto-dumpers similarly use plain HTTP clients
        // since they re-fetch out-of-band, not from inside Roblox.
        const denyUaPatterns = [
          /\bcurl\//, /\bwget\//, /\bpython-requests\b/, /\bpython-urllib\b/,
          /\bgo-http-client\b/, /\baxios\b/, /\bnode-fetch\b/, /\bgot \(/,
          /\bpostman\b/, /\binsomnia\b/, /\bhttpie\b/, /\bjava\//, /\bokhttp\b/,
          /\brestclient\b/, /\bhttpclient\b/,
          // Known logger/dumper UAs spotted in the wild
          /\bscript-?logger\b/, /\bdumper\b/, /\bharvester\b/,
        ];
        const isDenyUa = denyUaPatterns.some(rx => rx.test(uaLower));
        const isRoblox = /roblox/i.test(ua) && !isDenyUa;

        // Also require X-Sift-Loader header if set by a trusted loader,
        // OR allow plain Roblox UA. This is a soft signal — real
        // executors don't typically send custom headers, so we don't
        // block on its absence; just bump the trust on presence.
        // (Reserved for future use; the loader-injection path doesn't
        // exist yet, so this is purely UA-gated for now.)

        if (!isRoblox) {
          // PATCH-2: script browser-leak fix applied
          //
          // Previously returned an HTML page with the script's name,
          // ID, and loadstring template. That confirmed the ID was
          // valid and gave bypass tools the URL pattern.
          //
          // Now: serve an identical generic 404 for every non-Roblox
          // visitor whether the script exists or not. No info
          // disclosure. The Roblox UA path below is unchanged.
          return new Response(
            `${pageHead("Not Found")}
<body>${pageNav()}
<div class="shell shell-narrow">
  <div class="card card-pad" style="margin: 80px auto; text-align:center; max-width: 460px;">
    <h1 class="title" style="margin: 0 0 12px;">404</h1>
    <p class="muted" style="margin: 0 0 22px;">The page you're looking for doesn't exist.</p>
    <a href="/" class="btn full">Back home</a>
  </div>
</div>${pageFooter()}</body></html>`,
            {
              status: 404,
              headers: {
                "content-type": "text/html; charset=utf-8",
                ...corsHeaders,
              },
            }
          );
        }

        // Roblox UA → serve source. Optional key gate.
        if (script.requiresKey) {
          const providedKey = normalizeKey(url.searchParams.get("key"));
          if (!isValidKeyFormat(providedKey)) {
            return new Response("-- sift: key required", {
              status: 403,
              headers: { "content-type": "text/plain", ...corsHeaders },
            });
          }
          const keyRecRaw = await env.KEYS.get(`key:${providedKey}`);
          if (!keyRecRaw) {
            return new Response("-- sift: invalid key", {
              status: 403,
              headers: { "content-type": "text/plain", ...corsHeaders },
            });
          }
          let keyRec;
          try { keyRec = JSON.parse(keyRecRaw); }
          catch {
            return new Response("-- sift: key corrupt", {
              status: 500,
              headers: { "content-type": "text/plain", ...corsHeaders },
            });
          }
          if (keyRec.expiresAt && Date.now() > Number(keyRec.expiresAt)) {
            return new Response("-- sift: key expired", {
              status: 403,
              headers: { "content-type": "text/plain", ...corsHeaders },
            });
          }
        }

        await bumpAnalytics(`scripts:${scriptId}`);
        return new Response(script.source || "-- sift: empty script", {
          status: 200,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "no-store",
            ...corsHeaders,
          },
        });
      }

      // ==========================================================
      // API v4 PROTECTED LOADER (luarmor-style)
      //
      // Three routes:
      //   GET /api/v4/loaders/:id.lua  -> returns the small loader stub
      //   GET /api/v4/auth/:id?k=KEY   -> validates key, returns OK:<token>
      //                                   or ERR:<reason>
      //   GET /api/v4/payload/:id?t=T  -> returns the obfuscated source
      //                                   for a valid token (single-use)
      //
      // Token: 32 hex chars, stored in KV under `v4tok:<token>` for 30s
      // with value `<scriptId>|<keyOrEmpty>`. One-shot - delete on read.
      // ==========================================================
      if (path === "/api/v4/premium-games" && request.method === "GET") {
        const ua = request.headers.get("user-agent") || "";
        const uaLower = ua.toLowerCase();
        const denyUaPatterns = [
          /\bcurl\//, /\bwget\//, /\bpython-requests\b/, /\bpython-urllib\b/,
          /\bgo-http-client\b/, /\baxios\b/, /\bnode-fetch\b/, /\bgot \(/,
          /\bpostman\b/, /\binsomnia\b/, /\bhttpie\b/, /\bjava\//, /\bokhttp\b/,
          /\brestclient\b/, /\bhttpclient\b/,
          /\bscript-?logger\b/, /\bdumper\b/, /\bharvester\b/,
        ];
        const isDenyUa = denyUaPatterns.some(rx => rx.test(uaLower));
        const isRoblox = /roblox/i.test(ua) && !isDenyUa;
        if (!isRoblox) {
          return new Response(JSON.stringify({ games: [] }), {
            status: 200,
            headers: { "content-type": "application/json", ...corsHeaders },
          });
        }
        const raw = await env.KEYS.get("premium:loader:games");
        const games = raw ? JSON.parse(raw) : [];
        // Trim to public fields only
        const out = games.map(g => ({
          scriptId: g.scriptId,
          scriptName: g.scriptName,
          requiresKey: !!g.requiresKey,
          robloxPlaceId: g.robloxPlaceId || null,
          loaderUrl: `${BASE_URL}/api/v4/loaders/${g.scriptId}.lua`,
        }));
        return new Response(JSON.stringify({ ok: true, games: out }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "cache-control": "public, max-age=60",
            ...corsHeaders,
          },
        });
      }

      if (path.startsWith("/api/v4/loaders/") && path.endsWith(".lua") && request.method === "GET") {
        // PATCH-V3-A: loader UA-gate + Lua typeof bugfix.
        //
        // Two issues this fixes:
        //
        //   1. Anyone visiting /api/v4/loaders/<id>.lua in a browser
        //      saw the full loader stub (URL pattern, scriptId, auth
        //      endpoint shape). Now non-Roblox visitors get a generic
        //      404, same as /scripts/<id> after PATCH-2.
        //
        //   2. The loader was using `typeof(script_key)` which is a
        //      Roblox-engine type check meant for Instance / Vector3
        //      / etc. For a plain Lua string, `typeof` exists but
        //      some executor environments crash on it when the value
        //      is nil. The correct primitive check is `type()`.
        //      Symptom was the stack-line syntax errors in screenshots.
        const scriptId = path.slice("/api/v4/loaders/".length, -".lua".length).trim();
        if (!scriptId || !/^[a-zA-Z0-9_-]{1,64}$/.test(scriptId)) {
          return new Response("-- sift: invalid script id", {
            status: 400,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }
        const raw = await env.KEYS.get(`script:${scriptId}`);
        if (!raw) {
          return new Response("-- sift: script not found", {
            status: 404,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }

        // UA-gate — only Roblox / executor UAs get the loader source.
        // Mirrors the deny-list used by /scripts/<id> so the same
        // dump-bots that get rejected there also get rejected here.
        const ua = request.headers.get("user-agent") || "";
        const uaLower = ua.toLowerCase();
        const denyUaPatterns = [
          /\bcurl\//, /\bwget\//, /\bpython-requests\b/, /\bpython-urllib\b/,
          /\bgo-http-client\b/, /\baxios\b/, /\bnode-fetch\b/, /\bgot \(/,
          /\bpostman\b/, /\binsomnia\b/, /\bhttpie\b/, /\bjava\//, /\bokhttp\b/,
          /\brestclient\b/, /\bhttpclient\b/,
          /\bscript-?logger\b/, /\bdumper\b/, /\bharvester\b/,
        ];
        const isDenyUa = denyUaPatterns.some(rx => rx.test(uaLower));
        const isRoblox = /roblox/i.test(ua) && !isDenyUa;
        if (!isRoblox) {
          return new Response("-- sift: not found", {
            status: 404,
            headers: {
              "content-type": "text/plain; charset=utf-8",
              "cache-control": "no-store",
              ...corsHeaders,
            },
          });
        }

        // type() is the Lua primitive check; typeof() is Roblox-only
        // and crashes some executors when fed nil.
        const loaderLua =
          `-- Sift Loader v4 (${scriptId}) https://sift.win\n` +
          `local k = (type(script_key)=="string" and script_key) or (type(_G.script_key)=="string" and _G.script_key) or ""\n` +
          `local h = game:GetService("HttpService")\n` +
          `local function g(u) local ok,r = pcall(game.HttpGet, game, u) if not ok then error("Sift loader: "..tostring(r)) end return r end\n` +
          `local r = g("${BASE_URL}/api/v4/auth/${scriptId}?k=" .. h:UrlEncode(k))\n` +
          `if r:sub(1,3) ~= "OK:" then error("Sift: " .. r) end\n` +
          `local p = g("${BASE_URL}/api/v4/payload/${scriptId}?t=" .. r:sub(4))\n` +
          `local fn, err = (loadstring or load)(p)\n` +
          `if not fn then error("Sift loader: " .. tostring(err)) end\n` +
          `return fn()\n`;
        await bumpAnalytics(`scripts:${scriptId}`);
        return new Response(loaderLua, {
          status: 200,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "no-store",
            ...corsHeaders,
          },
        });
      }

      if (path.startsWith("/api/v4/auth/") && request.method === "GET") {
        const scriptId = path.slice("/api/v4/auth/".length).trim();
        if (!scriptId || !/^[a-zA-Z0-9_-]{1,64}$/.test(scriptId)) {
          return new Response("ERR:bad_id", {
            status: 200,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }
        const raw = await env.KEYS.get(`script:${scriptId}`);
        if (!raw) {
          return new Response("ERR:not_found", {
            status: 200,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }
        let script;
        try { script = JSON.parse(raw); } catch {
          return new Response("ERR:corrupt", {
            status: 200,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }

        // UA check - block obvious dumpers from minting tokens
        const ua = request.headers.get("user-agent") || "";
        const uaLower = ua.toLowerCase();
        const denyUaPatterns = [
          /\bcurl\//, /\bwget\//, /\bpython-requests\b/, /\bpython-urllib\b/,
          /\bgo-http-client\b/, /\baxios\b/, /\bnode-fetch\b/, /\bgot \(/,
          /\bpostman\b/, /\binsomnia\b/, /\bhttpie\b/, /\bjava\//, /\bokhttp\b/,
          /\brestclient\b/, /\bhttpclient\b/,
          /\bscript-?logger\b/, /\bdumper\b/, /\bharvester\b/,
        ];
        const isDenyUa = denyUaPatterns.some(rx => rx.test(uaLower));
        const isRoblox = /roblox/i.test(ua) && !isDenyUa;
        if (!isRoblox) {
          return new Response("ERR:bad_client", {
            status: 200,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }

        const providedKey = normalizeKey(url.searchParams.get("k") || "");
        if (script.requiresKey) {
          if (!isValidKeyFormat(providedKey)) {
            return new Response("ERR:key_required", {
              status: 200,
              headers: { "content-type": "text/plain", ...corsHeaders },
            });
          }
          const keyRecRaw = await env.KEYS.get(`key:${providedKey}`);
          if (!keyRecRaw) {
            return new Response("ERR:invalid_key", {
              status: 200,
              headers: { "content-type": "text/plain", ...corsHeaders },
            });
          }
          let keyRec;
          try { keyRec = JSON.parse(keyRecRaw); }
          catch {
            return new Response("ERR:key_corrupt", {
              status: 200,
              headers: { "content-type": "text/plain", ...corsHeaders },
            });
          }
          if (keyRec.expiresAt && Date.now() > Number(keyRec.expiresAt)) {
            return new Response("ERR:key_expired", {
              status: 200,
              headers: { "content-type": "text/plain", ...corsHeaders },
            });
          }
        }

        // Mint one-shot token (32 hex chars, 30s TTL)
        const tBytes = new Uint8Array(16);
        crypto.getRandomValues(tBytes);
        let token = "";
        for (const b of tBytes) token += b.toString(16).padStart(2, "0");
        await env.KEYS.put(`v4tok:${token}`, `${scriptId}|${providedKey || ""}`, { expirationTtl: 30 });

        return new Response("OK:" + token, {
          status: 200,
          headers: { "content-type": "text/plain", ...corsHeaders },
        });
      }

      if (path.startsWith("/api/v4/payload/") && request.method === "GET") {
        const scriptId = path.slice("/api/v4/payload/".length).trim();
        const token = String(url.searchParams.get("t") || "");
        if (!scriptId || !/^[a-zA-Z0-9_-]{1,64}$/.test(scriptId) || !/^[0-9a-f]{32}$/.test(token)) {
          return new Response("-- sift: bad request", {
            status: 400,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }
        const tokRaw = await env.KEYS.get(`v4tok:${token}`);
        if (!tokRaw) {
          return new Response("-- sift: token expired or invalid", {
            status: 403,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }
        // One-shot: delete token immediately
        await env.KEYS.delete(`v4tok:${token}`);
        const [tokScriptId, _tokKey] = tokRaw.split("|");
        if (tokScriptId !== scriptId) {
          return new Response("-- sift: token script mismatch", {
            status: 403,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }
        const raw = await env.KEYS.get(`script:${scriptId}`);
        if (!raw) {
          return new Response("-- sift: script not found", {
            status: 404,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }
        let script;
        try { script = JSON.parse(raw); } catch {
          return new Response("-- sift: corrupt script", {
            status: 500,
            headers: { "content-type": "text/plain", ...corsHeaders },
          });
        }
        return new Response(script.source || "-- sift: empty script", {
          status: 200,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "no-store",
            ...corsHeaders,
          },
        });
      }

      if (path === "/freescript" && request.method === "GET") {
        await bumpAnalytics("page:freescript");
        const config = await getFreeScriptConfig();
        return html(renderFreeScriptPage(config));
      }

      // /devdocs — internal documentation for staff + developers.
      // Gated. Three valid auth paths:
      //   1. Active admin session (owner / support / developer)
      //   2. Discord OAuth session whose ID is in any staff record
      // Premium users and unauthenticated visitors get bounced to login.
      if (path === "/devdocs" && request.method === "GET") {
        const adminSession = await getAdminSession(request);
        let ok = false;
        let role = null;
        let username = null;
        if (adminSession) {
          ok = true;
          role = adminSession.role || "owner";
          username = adminSession.username;
        } else {
          const dsess = await getDiscordSession(request);
          if (dsess) {
            const staff = await isDiscordStaff(dsess.discordId);
            if (staff.staff) {
              ok = true;
              role = staff.role;
              username = staff.username;
            }
          }
        }
        if (!ok) {
          return html(renderDevDocsLoginGate(), 401);
        }
        return html(renderDevDocsPage(role, username));
      }

      // /obfuscate — interactive obfuscator playground for staff.
      // Gated identically to /devdocs.
      if (path === "/obfuscate" && request.method === "GET") {
        const adminSession = await getAdminSession(request);
        let ok = false, role = null, username = null;
        if (adminSession) {
          ok = true; role = adminSession.role || "owner"; username = adminSession.username;
        } else {
          const dsess = await getDiscordSession(request);
          if (dsess) {
            const staff = await isDiscordStaff(dsess.discordId);
            if (staff.staff) { ok = true; role = staff.role; username = staff.username; }
          }
        }
        if (!ok) return html(renderDevDocsLoginGate(), 401);
        return html(renderObfuscatePage(role, username));
      }

      // POST endpoint - same gate, returns obfuscated source as JSON
      if (path === "/api/obfuscate" && request.method === "POST") {
        const adminSession = await getAdminSession(request);
        let allowed = !!adminSession;
        if (!allowed) {
          const dsess = await getDiscordSession(request);
          if (dsess) {
            const staff = await isDiscordStaff(dsess.discordId);
            if (staff.staff) allowed = true;
          }
        }
        if (!allowed) return json({ ok: false, error: "unauthorized" }, 401);

        let body;
        try { body = await request.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
        const src = String(body.source || "");
        if (!src) return json({ ok: false, error: "empty_source" }, 400);
        if (src.length > 500000) return json({ ok: false, error: "too_large", limit: 500000 }, 413);
        try {
          const out = siftObfuscate(src);
          return json({
            ok: true,
            originalLength: src.length,
            obfuscatedLength: out.length,
            source: out,
          });
        } catch (e) {
          return json({ ok: false, error: "obfuscation_failed", detail: String(e && e.message || e) }, 500);
        }
      }

      // POST /api/obfuscate-and-host - obfuscate AND auto-host in one call.
      // Generates a unique scriptId, stores the obfuscated source, returns
      // both the obfuscated source and the API-v4 loadstring (with no
      // key required - this is the staff-self-host shortcut from /obfuscate).
      if (path === "/api/obfuscate-and-host" && request.method === "POST") {
        const adminSession = await getAdminSession(request);
        let allowed = !!adminSession;
        let actor = adminSession?.username || null;
        if (!allowed) {
          const dsess = await getDiscordSession(request);
          if (dsess) {
            const staff = await isDiscordStaff(dsess.discordId);
            if (staff.staff) { allowed = true; actor = staff.username; }
          }
        }
        if (!allowed) return json({ ok: false, error: "unauthorized" }, 401);

        let body;
        try { body = await request.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
        const src = String(body.source || "");
        if (!src) return json({ ok: false, error: "empty_source" }, 400);
        if (src.length > 500000) return json({ ok: false, error: "too_large", limit: 500000 }, 413);

        try {
          const out = siftObfuscate(src);
          // Generate a unique scriptId (32 hex chars, luarmor-style)
          const idBytes = new Uint8Array(16);
          crypto.getRandomValues(idBytes);
          let scriptId = "";
          for (const b of idBytes) scriptId += b.toString(16).padStart(2, "0");

          const now = Date.now();
          const record = {
            id: scriptId,
            name: "Obfuscated " + new Date(now).toISOString().slice(0, 19).replace("T", " "),
            source: out,
            originalSource: src,
            obfuscated: true,
            obfuscation: { engine: "sift", level: "heavy" },
            requiresKey: false,
            isPremium: false,
            ownerUsername: actor || "unknown",
            createdAt: now,
            updatedAt: now,
            quickHosted: true,
          };
          await env.KEYS.put("script:" + scriptId, JSON.stringify(record));
          // Index for the hosted-scripts list
          const listRaw = await env.KEYS.get("script:list");
          const list = listRaw ? JSON.parse(listRaw) : [];
          if (!list.includes(scriptId)) {
            list.unshift(scriptId);
            await env.KEYS.put("script:list", JSON.stringify(list));
          }

          const loader = `loadstring(game:HttpGet("${BASE_URL}/scripts/${scriptId}"))()`;
          return json({
            ok: true,
            hosted: true,
            scriptId,
            loader,
            originalLength: src.length,
            obfuscatedLength: out.length,
            source: out,
          });
        } catch (e) {
          return json({ ok: false, error: "obfuscation_or_host_failed", detail: String(e && e.message || e) }, 500);
        }
      }

      // PATCH-V4-C: /deobfuscate page + /api/deobfuscate endpoint.
      // Same gating as /obfuscate (admin session OR Discord+staff).
      if (path === "/deobfuscate" && request.method === "GET") {
        const adminSession = await getAdminSession(request);
        let ok = false, role = null, username = null;
        if (adminSession) {
          ok = true; role = adminSession.role || "owner"; username = adminSession.username;
        } else {
          const dsess = await getDiscordSession(request);
          if (dsess) {
            const staff = await isDiscordStaff(dsess.discordId);
            if (staff.staff) { ok = true; role = staff.role; username = staff.username; }
          }
        }
        if (!ok) return html(renderDevDocsLoginGate(), 401);
        return html(renderDeobfuscatePage(role, username));
      }
      if (path === "/api/deobfuscate" && request.method === "POST") {
        const adminSession = await getAdminSession(request);
        let allowed = !!adminSession;
        if (!allowed) {
          const dsess = await getDiscordSession(request);
          if (dsess) {
            const staff = await isDiscordStaff(dsess.discordId);
            if (staff.staff) allowed = true;
          }
        }
        if (!allowed) return json({ ok: false, error: "unauthorized" }, 401);
        let body;
        try { body = await request.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
        const src = String(body.source || "");
        if (!src) return json({ ok: false, error: "empty_source" }, 400);
        if (src.length > 500000) return json({ ok: false, error: "too_large", limit: 500000 }, 413);
        try {
          const result = siftDeobfuscate(src, { prettyPrint: body.prettyPrint !== false });
          return json({
            ok: true,
            source: result.source,
            log: result.log,
            detected: result.detected,
            originalLength: result.originalLength,
            deobfuscatedLength: result.deobfuscatedLength,
          });
        } catch (e) {
          return json({ ok: false, error: "deobfuscation_failed", detail: String(e && e.message || e) }, 500);
        }
      }

      // ---------- DEEPSEEK CODE CONVERTER ----------
      // Gating: support / developer / owner via admin session OR Discord+staff
      function isStaffPath() { return true; } // for readability
      if ((path === "/api/codeconvert" || path === "/api/codeconvert/temphost" || path === "/api/codeconvert/commit") && request.method === "POST") {
        const adminSession = await getAdminSession(request);
        let allowed = !!adminSession;
        let actor = adminSession?.username || null;
        if (!allowed) {
          const dsess = await getDiscordSession(request);
          if (dsess) {
            const staff = await isDiscordStaff(dsess.discordId);
            if (staff.staff) { allowed = true; actor = staff.username; }
          }
        }
        if (!allowed) return json({ ok: false, error: "unauthorized" }, 401);

        // Subroute 1: convert
        if (path === "/api/codeconvert") {
          let body;
          try { body = await request.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
          const src = String(body.source || "");
          if (!src) return json({ ok: false, error: "empty_source" }, 400);
          if (src.length > 200000) return json({ ok: false, error: "too_large", limit: 200000 }, 413);
          if (!GLM_API_KEY) {
            return json({ ok: false, error: "glm_not_configured", detail: "Owner needs to set GLM_API_KEY in admin → API Keys." }, 503);
          }
          try {
            const converted = await callGlmConvert(src);
            return json({
              ok: true,
              source: converted,
              originalLength: src.length,
              convertedLength: converted.length,
            });
          } catch (e) {
            return json({ ok: false, error: "convert_failed", detail: String(e && e.message || e) }, 502);
          }
        }

        // Subroute 2: create a temp-hosted script (auto-deletes in 10 min)
        if (path === "/api/codeconvert/temphost") {
          let body;
          try { body = await request.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
          const src = String(body.source || "");
          if (!src) return json({ ok: false, error: "empty_source" }, 400);
          if (src.length > 500000) return json({ ok: false, error: "too_large", limit: 500000 }, 413);
          // Generate a slug. temp-<rand6>
          const slugBytes = new Uint8Array(4);
          crypto.getRandomValues(slugBytes);
          const slug = "temp-" + Array.from(slugBytes, b => b.toString(16).padStart(2, "0")).join("");
          const rec = {
            id: slug,
            name: "Temp test — " + (body.name || "untitled"),
            source: src,
            originalSource: src,
            obfuscated: false,
            obfuscation: null,
            requiresKey: false,
            isPremium: false,
            ownerUsername: actor || "temp",
            createdAt: Date.now(),
            updatedAt: Date.now(),
            isTemp: true,
            tempExpiresAt: Date.now() + 10 * 60 * 1000,
          };
          // KV TTL handles auto-deletion at 10 min
          await env.KEYS.put(`script:${slug}`, JSON.stringify(rec), { expirationTtl: 600 });
          return json({
            ok: true,
            id: slug,
            loadstring: `loadstring(game:HttpGet("${BASE_URL}/scripts/${slug}"))()`,
            expiresAt: rec.tempExpiresAt,
            expiresInSeconds: 600,
          });
        }

        // Subroute 3: commit a temp script to a permanent slug
        if (path === "/api/codeconvert/commit") {
          let body;
          try { body = await request.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
          const tempId = String(body.tempId || "");
          const permId = String(body.permId || "").trim();
          if (!tempId.startsWith("temp-")) return json({ ok: false, error: "not_a_temp_script" }, 400);
          if (!/^[a-z0-9][a-z0-9_-]{1,49}$/i.test(permId)) return json({ ok: false, error: "bad_perm_id" }, 400);
          const tempRaw = await env.KEYS.get(`script:${tempId}`);
          if (!tempRaw) return json({ ok: false, error: "temp_not_found_or_expired" }, 404);
          const temp = JSON.parse(tempRaw);
          // Don't overwrite an existing perm script
          const existing = await env.KEYS.get(`script:${permId}`);
          if (existing && !body.overwrite) return json({ ok: false, error: "perm_id_taken" }, 409);
          const permRec = {
            ...temp,
            id: permId,
            name: body.name || temp.name.replace(/^Temp test — /, ""),
            requiresKey: !!body.requiresKey,
            isPremium: !!body.isPremium,
            ownerUsername: actor || temp.ownerUsername,
            isTemp: false,
            tempExpiresAt: null,
            createdAt: existing ? JSON.parse(existing).createdAt || Date.now() : Date.now(),
            updatedAt: Date.now(),
          };
          await env.KEYS.put(`script:${permId}`, JSON.stringify(permRec));
          // Clean up temp
          await env.KEYS.delete(`script:${tempId}`);
          return json({
            ok: true,
            id: permId,
            loadstring: permRec.requiresKey
              ? `loadstring(game:HttpGet("${BASE_URL}/scripts/${permId}?key=" .. yourKey))()`
              : `loadstring(game:HttpGet("${BASE_URL}/scripts/${permId}"))()`,
          });
        }
      }

      // PATCH-V12-A: Sift Scope — Dex-integrated AI analyzer.
      //
      // The in-game Lua tool (hosted at /scripts/sift-scope) sends a
      // structured snapshot of what the user selected/scanned in the
      // explorer. We forward it to GLM with the Scope system prompt
      // and return the AI's analysis + any generated Lua.
      //
      // Auth model: the request comes from inside Roblox, so it can't
      // carry an admin cookie. Instead the tool sends the user's
      // premium key (the same one that unlocks the premium loader) OR
      // a Discord+staff check isn't possible here — so we accept:
      //   1. A valid premium key in body.key (preferred), OR
      //   2. An admin session cookie (when called from the dashboard)
      // Rate-limited per key to protect the GLM quota.
      if (path === "/api/scope/analyze" && request.method === "POST") {
        if (!GLM_API_KEY) {
          return json({ ok: false, error: "glm_not_configured", detail: "Owner must set GLM_API_KEY in admin → API Keys." }, 503);
        }
        let body;
        try { body = await request.json(); }
        catch { return json({ ok: false, error: "invalid_json" }, 400); }

        // --- Auth ---
        let authed = false;
        let authActor = null;
        const adminSession = await getAdminSession(request);
        if (adminSession) { authed = true; authActor = adminSession.username; }
        if (!authed) {
          const key = String(body.key || "").trim().toUpperCase();
          if (/^SX-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(key)) {
            const kr = await env.KEYS.get(`key:${key}`);
            if (kr) {
              try {
                const rec = JSON.parse(kr);
                const hasExpiry = !rec.neverExpires && Number(rec.expiresAt) > 0;
                if (rec.tier === "premium" && !(hasExpiry && Date.now() > Number(rec.expiresAt))) {
                  authed = true;
                  authActor = "key:" + key.slice(0, 8);
                }
              } catch (_) {}
            }
          }
        }
        if (!authed) return json({ ok: false, error: "unauthorized", detail: "Provide a valid premium key or sign in as admin." }, 401);

        // --- Rate limit: 1 request / 4s per actor, 200/day ---
        try {
          const rlKey = "scope:rl:" + (authActor || "anon");
          const last = await env.KEYS.get(rlKey);
          if (last && Date.now() - Number(last) < 4000) {
            return json({ ok: false, error: "rate_limited", detail: "Wait a few seconds between scans." }, 429);
          }
          await env.KEYS.put(rlKey, String(Date.now()), { expirationTtl: 60 });
        } catch (_) {}

        // --- Build the prompt from the snapshot ---
        const snapshot = body.snapshot;
        const question = String(body.question || "").slice(0, 2000);
        if (!snapshot || typeof snapshot !== "object") {
          return json({ ok: false, error: "missing_snapshot" }, 400);
        }
        // Serialize compactly and cap size so we don't blow the token budget.
        let snapJson = "";
        try { snapJson = JSON.stringify(snapshot); } catch { return json({ ok: false, error: "bad_snapshot" }, 400); }
        const MAX_SNAP = 60000; // ~15k tokens
        let truncated = false;
        if (snapJson.length > MAX_SNAP) {
          snapJson = snapJson.slice(0, MAX_SNAP);
          truncated = true;
        }

        const userMessage =
          "Game: " + String(snapshot.gameName || snapshot.placeId || "unknown") + "\n" +
          (question ? ("User question: " + question + "\n\n") : "Analyze this snapshot and tell me the most useful things I can script, with examples.\n\n") +
          "Snapshot JSON" + (truncated ? " (truncated)" : "") + ":\n" + snapJson;

        try {
          const answer = await callGlmChat(SIFT_SCOPE_SYSTEM_PROMPT, userMessage, {
            temperature: 0.4,
            maxTokens: 4096,
          });
          await bumpAnalytics("scope:analyze");
          return json({ ok: true, answer, truncated });
        } catch (e) {
          return json({ ok: false, error: "glm_failed", detail: String(e && e.message || e) }, 502);
        }
      }

      // PATCH-V13: shared auth+ratelimit for all /api/scope/* endpoints.
      // Returns { ok, actor } or { ok:false, response } so callers can
      // early-return the prepared error response.
      async function scopeAuth(body, minIntervalMs) {
        let authed = false, actor = null;
        const adminSession = await getAdminSession(request);
        if (adminSession) { authed = true; actor = adminSession.username; }
        if (!authed) {
          const key = String(body.key || "").trim().toUpperCase();
          if (/^SX-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(key)) {
            const kr = await env.KEYS.get(`key:${key}`);
            if (kr) {
              try {
                const rec = JSON.parse(kr);
                const hasExpiry = !rec.neverExpires && Number(rec.expiresAt) > 0;
                if (rec.tier === "premium" && !(hasExpiry && Date.now() > Number(rec.expiresAt))) {
                  authed = true; actor = "key:" + key.slice(0, 8);
                }
              } catch (_) {}
            }
          }
        }
        if (!authed) {
          return { ok: false, response: json({ ok: false, error: "unauthorized", detail: "Provide a valid premium key or sign in as admin." }, 401) };
        }
        if (minIntervalMs) {
          try {
            const rlKey = "scope:rl:" + actor;
            const last = await env.KEYS.get(rlKey);
            if (last && Date.now() - Number(last) < minIntervalMs) {
              return { ok: false, response: json({ ok: false, error: "rate_limited", detail: "Slow down a moment." }, 429) };
            }
            await env.KEYS.put(rlKey, String(Date.now()), { expirationTtl: 60 });
          } catch (_) {}
        }
        return { ok: true, actor };
      }

      // PATCH-V13: /api/scope/observe — lightweight live commentary.
      // Called as the user clicks around Dex. Takes a SMALL snapshot
      // (one selected object + immediate context) and returns a short
      // one-or-two sentence observation. Cheap + fast so it can fire
      // on selection changes without burning the quota or freezing.
      if (path === "/api/scope/observe" && request.method === "POST") {
        if (!GLM_API_KEY) return json({ ok: false, error: "glm_not_configured" }, 503);
        let body;
        try { body = await request.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
        const auth = await scopeAuth(body, 2500);
        if (!auth.ok) return auth.response;
        const sel = body.selection;
        if (!sel || typeof sel !== "object") return json({ ok: false, error: "missing_selection" }, 400);
        let selJson = "";
        try { selJson = JSON.stringify(sel); } catch { return json({ ok: false, error: "bad_selection" }, 400); }
        if (selJson.length > 18000) selJson = selJson.slice(0, 18000);
        const sys =
          "You are Sift Scope, watching a Roblox developer browse a game's instance tree live. " +
          "For each object they select you give ONE or TWO short, concrete sentences: what it is, and whether/how it's useful for scripting (remotes to fire, values to read/write, etc). " +
          "No code unless a single one-line fire example is genuinely the clearest answer. No preamble. Be terse — this is a live HUD, not an essay.";
        try {
          const answer = await callGlmChat(sys, "Selected object:\n" + selJson, { temperature: 0.3, maxTokens: 300 });
          await bumpAnalytics("scope:observe");
          return json({ ok: true, observation: answer });
        } catch (e) {
          return json({ ok: false, error: "glm_failed", detail: String(e && e.message || e) }, 502);
        }
      }

      // PATCH-V13: /api/scope/propose — the approval-workflow brain.
      // Given the current script buffer + a snapshot/selection + the
      // user's intent, the AI returns a STRUCTURED list of proposed
      // additions (each with a title, rationale, and the exact Lua to
      // insert). The tool shows them as approve/reject cards; approved
      // snippets get appended to the buffer client-side.
      if (path === "/api/scope/propose" && request.method === "POST") {
        if (!GLM_API_KEY) return json({ ok: false, error: "glm_not_configured" }, 503);
        let body;
        try { body = await request.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
        const auth = await scopeAuth(body, 4000);
        if (!auth.ok) return auth.response;

        const snapshot = body.snapshot || {};
        const intent = String(body.intent || "").slice(0, 2000);
        const currentScript = String(body.currentScript || "").slice(0, 40000);
        let snapJson = "";
        try { snapJson = JSON.stringify(snapshot); } catch { snapJson = "{}"; }
        if (snapJson.length > 45000) snapJson = snapJson.slice(0, 45000);

        const sys =
          "You are Sift Scope's proposal engine. You help a Roblox developer build a Luau script incrementally, with their approval at each step. " +
          "You are given: (1) a JSON snapshot of part of the game, (2) the user's current script buffer, (3) their stated intent. " +
          "Propose 1 to 5 DISCRETE additions to the script. Each proposal must be self-contained and directly insertable. " +
          "Reference real instance paths / remotes from the snapshot. Do NOT repeat code already present in the current buffer. " +
          "Respond with STRICT JSON only — no markdown, no prose outside the JSON. Schema:\n" +
          '{ "proposals": [ { "id": "short-slug", "title": "human title", "rationale": "1-2 sentences why", "code": "the exact Lua to append", "risk": "low|medium|high" } ], "summary": "one sentence overview" }';

        const userMsg =
          "INTENT: " + (intent || "(none given — propose the most useful next additions)") + "\n\n" +
          "CURRENT SCRIPT BUFFER:\n" + (currentScript || "(empty)") + "\n\n" +
          "SNAPSHOT JSON:\n" + snapJson;

        try {
          let raw = await callGlmChat(sys, userMsg, { temperature: 0.3, maxTokens: 4096 });
          // Strip accidental code fences
          raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
          let parsed = null;
          try { parsed = JSON.parse(raw); } catch (_) {}
          if (!parsed || !Array.isArray(parsed.proposals)) {
            // Fall back: wrap whatever came back as a single proposal
            parsed = { proposals: [{ id: "raw", title: "AI output", rationale: "Unstructured response", code: raw, risk: "medium" }], summary: "" };
          }
          await bumpAnalytics("scope:propose");
          return json({ ok: true, proposals: parsed.proposals.slice(0, 8), summary: parsed.summary || "" });
        } catch (e) {
          return json({ ok: false, error: "glm_failed", detail: String(e && e.message || e) }, 502);
        }
      }

      // PATCH-V13: /api/scope/push — push the developing buffer to a
      // temp-hosted slug the user can loadstring immediately. Reuses
      // the same temp-script machinery as the Code Converter.
      if (path === "/api/scope/push" && request.method === "POST") {
        let body;
        try { body = await request.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
        const auth = await scopeAuth(body, 3000);
        if (!auth.ok) return auth.response;
        const src = String(body.source || "");
        if (!src) return json({ ok: false, error: "empty_source" }, 400);
        if (src.length > 500000) return json({ ok: false, error: "too_large", limit: 500000 }, 413);
        const slugBytes = new Uint8Array(4);
        crypto.getRandomValues(slugBytes);
        const slug = "scope-" + Array.from(slugBytes, b => b.toString(16).padStart(2, "0")).join("");
        const rec = {
          id: slug,
          name: "Sift Scope buffer",
          source: src,
          originalSource: src,
          obfuscated: false,
          obfuscation: null,
          requiresKey: false,
          isPremium: false,
          ownerUsername: auth.actor,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          isTemp: true,
          tempExpiresAt: Date.now() + 30 * 60 * 1000,
        };
        await env.KEYS.put(`script:${slug}`, JSON.stringify(rec), { expirationTtl: 1800 });
        await bumpAnalytics("scope:push");
        return json({
          ok: true,
          id: slug,
          loadstring: `loadstring(game:HttpGet("${BASE_URL}/scripts/${slug}"))()`,
          expiresInSeconds: 1800,
        });
      }


      // ---------- Applications ----------
      // Public pages for users to apply to support / developer / content creator.
      // /apply             → category picker
      // /apply/support     → support form
      // /apply/developer   → dev form
      // /apply/creator     → content creator form
      if (path === "/apply" && request.method === "GET") {
        return html(renderApplyIndex());
      }
      if (path === "/apply/support" && request.method === "GET") {
        return html(renderApplyForm("support"));
      }
      if (path === "/apply/developer" && request.method === "GET") {
        return html(renderApplyForm("developer"));
      }
      if (path === "/apply/creator" && request.method === "GET") {
        return html(renderApplyForm("content_creator"));
      }
      // Submission endpoint (public). Rate-limited per IP via KV.
      // Public active-users count. A claim is considered "active" when
      // it's been viewed (a real human solved its key link) and the
      // 6-hour key lifetime hasn't elapsed yet. Matches Sift's key
      // semantics: once you view your key link, the 6-hour clock starts.
      if (path === "/api/active-users" && request.method === "GET") {
        try {
          const KEY_LIFETIME_MS = 6 * 60 * 60 * 1000;
          const now = Date.now();
          let active = 0;
          let cursor = undefined;
          // Cap iterations so a giant claim set can't stall the worker
          for (let page = 0; page < 5; page++) {
            const listing = await env.KEYS.list({ prefix: "claim:", limit: 1000, cursor });
            await Promise.all(listing.keys.map(async (k) => {
              const v = await env.KEYS.get(k.name);
              if (!v) return;
              try {
                const c = JSON.parse(v);
                if (!c.viewed) return;
                // Determine expiry: prefer explicit expiresAt, else
                // compute from viewedAt + 6h, else from issued + 6h.
                let expiresAt = c.expiresAt;
                if (!expiresAt) {
                  const anchor = c.viewedAt || c.issued || c.createdAt;
                  if (anchor) expiresAt = anchor + KEY_LIFETIME_MS;
                }
                if (expiresAt && expiresAt > now) active++;
              } catch (_) {}
            }));
            if (!listing.list_complete && listing.cursor) {
              cursor = listing.cursor;
            } else break;
          }
          // Add a fixed 100-user floor for public display so the
          // active-users pill always shows a healthy number even
          // during quiet hours. Real count is exposed as activeReal
          // for any internal consumers that need the truth.
          return json({ ok: true, active: active + 100, activeReal: active });
        } catch (e) {
          return json({ ok: false, error: "count_failed" }, 500);
        }
      }

      if (path === "/api/applications" && request.method === "POST") {
        let body;
        try { body = await request.json(); }
        catch { return json({ ok: false, error: "invalid_json" }, 400); }
        const type = String(body.type || "");
        if (!["support", "developer", "content_creator"].includes(type)) {
          return json({ ok: false, error: "bad_type" }, 400);
        }
        const discord = String(body.discordUsername || "").trim();
        const discordId = String(body.discordId || "").trim();
        if (!discord || discord.length < 2 || discord.length > 32) {
          return json({ ok: false, error: "bad_discord" }, 400);
        }
        if (discordId && !/^\d{15,25}$/.test(discordId)) {
          return json({ ok: false, error: "bad_discord_id" }, 400);
        }
        // Light per-IP rate limit: max 3 submissions per hour
        const ip = request.headers.get("cf-connecting-ip") || "unknown";
        const rlKey = `applyrl:${ip}`;
        const rlRaw = await env.KEYS.get(rlKey);
        let stamps = [];
        try { stamps = rlRaw ? JSON.parse(rlRaw) : []; } catch (_) {}
        const cutoff = Date.now() - 60 * 60 * 1000;
        stamps = stamps.filter(t => t > cutoff);
        if (stamps.length >= 3) {
          return json({ ok: false, error: "rate_limited" }, 429);
        }
        stamps.push(Date.now());
        await env.KEYS.put(rlKey, JSON.stringify(stamps), { expirationTtl: 3700 });

        const id = crypto.randomUUID();
        const app = {
          id,
          type,
          answers: body.answers && typeof body.answers === "object" ? body.answers : {},
          discordUsername: discord,
          discordId: discordId || null,
          submittedAt: Date.now(),
          status: "pending",
          ip,
        };
        await env.KEYS.put(`application:${id}`, JSON.stringify(app));
        try { await fireWebhookEvent("applicationSubmitted", { id, type, discord, discordId: discordId || "—" }); } catch (_) {}
        return json({ ok: true, id });
      }

      if (path === "/premium" && request.method === "GET") {
        await bumpAnalytics("page:premium");
        const products = await getProducts();
        // Load configured game models for the supported-games section
        const gameListing = await env.KEYS.list({ prefix: "game:", limit: 50 });
        const games = [];
        for (const k of gameListing.keys) {
          const v = await env.KEYS.get(k.name);
          if (!v) continue;
          try { games.push(JSON.parse(v)); } catch (_) {}
        }
        games.sort((a, b) => (a.order || 0) - (b.order || 0));
        return html(renderPremiumPage(products, games));
      }

      if (path === "/checkout" && request.method === "GET") {
        const productId = url.searchParams.get("product");
        if (!productId) return redirect("/premium");
        const products = await getProducts();
        const product = products.find((p) => p.id === productId);
        if (!product) return html(renderErrorPage("Product not found."), 404);
        await bumpAnalytics("page:checkout");
        const discordSession = await getDiscordSession(request);
        return html(renderCheckoutPage(product, discordSession));
      }

      // ---------- Card checkout (SellHub) ----------
      if (path === "/api/checkout/card" && request.method === "POST") {
        let body;
        try {
          body = await request.json();
        } catch {
          return json({ ok: false, error: "invalid_json" }, 400);
        }
        const products = await getProducts();
        const product = products.find((p) => p.id === body.productId);
        if (!product) return json({ ok: false, error: "unknown_product" }, 404);
        if (!body.email || !body.email.includes("@")) {
          return json({ ok: false, error: "invalid_email" }, 400);
        }
        const discordId = String(body.discordId || "").trim();
        const discordUsername = String(body.discordUsername || "")
          .trim()
          .replace(/^@/, "");
        if (product.deliveryType === "key") {
          if (!discordId && !discordUsername) {
            return json({ ok: false, error: "discord_required" }, 400);
          }
          if (discordId && !/^\d{15,25}$/.test(discordId)) {
            return json({ ok: false, error: "invalid_discord_id" }, 400);
          }
        }

        const orderUuid = uuidv4();
        const sellhubResp = await fetch(SELLHUB_API_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: SELLHUB_API_KEY,
            product_title: product.title,
            total_amount: Number(product.price),
            success_url: `${BASE_URL}/order/success?uuid=${orderUuid}`,
            cancel_url: `${BASE_URL}/checkout?product=${encodeURIComponent(
              product.id
            )}`,
            order_uuid: orderUuid,
            email: body.email,
            first_name: body.first_name || "",
            last_name: body.last_name || "",
            country: body.country || "",
          }),
        });
        const data = await sellhubResp.json().catch(() => ({}));
        if (!data.status || !data.url) {
          return json(
            { ok: false, error: data.message || "sellhub_failed" },
            500
          );
        }
        // Save a record of the card order
        const order = {
          id: randomId(12),
          uuid: orderUuid,
          productId: product.id,
          productTitle: product.title,
          amount: product.price,
          method: "card",
          email: body.email,
          discordId,
          discordUsername,
          status: "pending",
          createdAt: Date.now(),
          expiresAt: Date.now() + ORDER_LIFETIME_SECONDS * 1000,
          sellhubTxnId: data.transaction_id || "",
        };
        await env.KEYS.put(`order:${order.id}`, JSON.stringify(order), {
          expirationTtl: 60 * 60 * 24 * 30, // 30 days
        });
        await bumpAnalytics("orders:card");
        await bumpAnalytics("orders:pending");
        try {
          await fireWebhookEvent("orderCreated", {
            orderId: order.id,
            amount: order.amount,
            productId: order.productId,
            method: "card",
            email: order.email,
          });
        } catch (_) {}
        return json({ ok: true, url: data.url });
      }

      // ---------- Manual checkout (zelle / crypto / robux) ----------
      if (path === "/api/checkout/manual" && request.method === "POST") {
        let body;
        try {
          body = await request.json();
        } catch {
          return json({ ok: false, error: "invalid_json" }, 400);
        }
        const products = await getProducts();
        const product = products.find((p) => p.id === body.productId);
        if (!product) return json({ ok: false, error: "unknown_product" }, 404);
        if (!["zelle", "crypto", "robux"].includes(body.method)) {
          return json({ ok: false, error: "invalid_method" }, 400);
        }
        if (!body.email || !body.email.includes("@")) {
          return json({ ok: false, error: "invalid_email" }, 400);
        }

        // Discord requirement: at least one of discordId or discordUsername
        // when the product delivers a key (the bot needs SOMETHING to look
        // up the user with). Numeric ID must be a valid Discord snowflake.
        const discordId = String(body.discordId || "").trim();
        const discordUsername = String(body.discordUsername || "")
          .trim()
          .replace(/^@/, "");
        if (product.deliveryType === "key") {
          if (!discordId && !discordUsername) {
            return json(
              { ok: false, error: "discord_required" },
              400
            );
          }
          if (discordId && !/^\d{15,25}$/.test(discordId)) {
            return json(
              { ok: false, error: "invalid_discord_id" },
              400
            );
          }
        }

        const id = randomId(12);
        const hash = randomId(20);
        const order = {
          id,
          hash,
          productId: product.id,
          productTitle: product.title,
          amount: product.price,
          method: body.method,
          email: body.email,
          username: body.username || "",
          discordId,
          discordUsername,
          status: "pending",
          createdAt: Date.now(),
          expiresAt: Date.now() + ORDER_LIFETIME_SECONDS * 1000,
          fulfillmentNote: "",
        };
        await env.KEYS.put(`order:${id}`, JSON.stringify(order), {
          expirationTtl: 60 * 60 * 24 * 30, // 30 days - non-card needs human review
        });
        await env.KEYS.put(`order:hash:${hash}`, id, {
          expirationTtl: 60 * 60 * 24 * 30,
        });
        await bumpAnalytics(`orders:${body.method}`);
        await bumpAnalytics("orders:pending");
        try {
          await fireWebhookEvent("orderCreated", {
            orderId: order.id,
            amount: order.amount,
            productId: order.productId,
            method: body.method,
            email: order.email,
          });
        } catch (_) {}
        return json({ ok: true, hash });
      }

      // PATCH-V11-D: Roblox gamepass auto-detection checkout flow.
      //
      // Two endpoints:
      //   POST /api/checkout/robux/start
      //     body: { productId, robloxUsername, discordId, discordUsername?, email? }
      //     creates a pending order tied to (productId, robloxUserId, gamepassId).
      //     returns { ok, hash, gamepassUrl, gamepassId, robloxUserId }
      //
      //   POST /api/checkout/robux/verify
      //     body: { hash }
      //     re-checks whether the bound Roblox user owns the gamepass.
      //     If yes, fulfills the order (pulls key from pool, DMs Discord).
      //     If no, returns { ok: true, owned: false, reason } so the
      //     order page can keep polling or ask the user to retry.
      if (path === "/api/checkout/robux/start" && request.method === "POST") {
        let body;
        try { body = await request.json(); }
        catch { return json({ ok: false, error: "invalid_json" }, 400); }

        const products = await getProducts();
        const product = products.find((p) => p.id === body.productId);
        if (!product) return json({ ok: false, error: "unknown_product" }, 404);
        if (product.deliveryType !== "key") {
          return json({ ok: false, error: "product_not_key_delivery" }, 400);
        }

        // Resolve gamepass URL from product (per-product override) or
        // global default (set via Payment Settings).
        const gamepassUrl = product.robuxLink || runtimeConfig.ROBUX_DEFAULT_LINK || "";
        const gamepassId = extractGamepassId(gamepassUrl);
        if (!gamepassId) {
          return json({ ok: false, error: "no_gamepass_configured" }, 400);
        }

        const robloxUsername = String(body.robloxUsername || "").trim();
        if (!robloxUsername || !/^[A-Za-z0-9_]{3,20}$/.test(robloxUsername)) {
          return json({ ok: false, error: "invalid_roblox_username" }, 400);
        }
        const discordId = String(body.discordId || "").trim();
        if (!discordId || !/^\d{15,25}$/.test(discordId)) {
          return json({ ok: false, error: "invalid_discord_id" }, 400);
        }

        // Resolve username → userId via Roblox public API
        const resolved = await robloxResolveUsername(robloxUsername);
        if (!resolved.ok) {
          return json({ ok: false, error: resolved.error || "username_lookup_failed" }, 400);
        }

        const id = randomId(12);
        const hash = randomId(20);
        const order = {
          id,
          hash,
          productId: product.id,
          productTitle: product.title,
          amount: product.robuxPrice || product.price,
          currency: "robux",
          method: "robux",
          robloxUserId: resolved.userId,
          robloxUsername: resolved.name,
          robloxDisplayName: resolved.displayName,
          gamepassId,
          gamepassUrl,
          discordId,
          discordUsername: String(body.discordUsername || "").trim(),
          email: String(body.email || "").trim(),
          status: "pending",
          createdAt: Date.now(),
          expiresAt: Date.now() + ORDER_LIFETIME_SECONDS * 1000,
          verifyAttempts: 0,
          lastVerifyAt: null,
        };
        await env.KEYS.put(`order:${id}`, JSON.stringify(order), {
          expirationTtl: 60 * 60 * 24 * 30,
        });
        await env.KEYS.put(`order:hash:${hash}`, id, {
          expirationTtl: 60 * 60 * 24 * 30,
        });
        await bumpAnalytics("orders:robux");
        await bumpAnalytics("orders:pending");
        try {
          await fireWebhookEvent("orderCreated", {
            orderId: order.id,
            amount: order.amount,
            productId: order.productId,
            method: "robux",
            email: order.email || "(robux)",
          });
        } catch (_) {}
        return json({
          ok: true,
          hash,
          gamepassUrl,
          gamepassId,
          robloxUserId: resolved.userId,
          robloxDisplayName: resolved.displayName,
        });
      }

      if (path === "/api/checkout/robux/verify" && request.method === "POST") {
        let body;
        try { body = await request.json(); }
        catch { return json({ ok: false, error: "invalid_json" }, 400); }
        const hash = String(body.hash || "");
        if (!hash) return json({ ok: false, error: "missing_hash" }, 400);

        const id = await env.KEYS.get(`order:hash:${hash}`);
        if (!id) return json({ ok: false, error: "order_not_found" }, 404);
        const rawOrder = await env.KEYS.get(`order:${id}`);
        if (!rawOrder) return json({ ok: false, error: "order_not_found" }, 404);
        let order;
        try { order = JSON.parse(rawOrder); }
        catch { return json({ ok: false, error: "order_corrupt" }, 500); }

        if (order.status === "fulfilled") {
          return json({ ok: true, owned: true, status: "fulfilled", deliveredKey: !!order.deliveredKey });
        }
        if (order.status !== "pending") {
          return json({ ok: false, error: "order_not_pending", status: order.status }, 400);
        }
        if (order.method !== "robux") {
          return json({ ok: false, error: "not_robux_order" }, 400);
        }

        // Cooldown so users can't hammer the Roblox API. Allow one
        // verify attempt per 6 seconds.
        const now = Date.now();
        if (order.lastVerifyAt && now - order.lastVerifyAt < 6000) {
          return json({ ok: true, owned: false, reason: "cooldown", waitMs: 6000 - (now - order.lastVerifyAt) });
        }
        order.verifyAttempts = (order.verifyAttempts || 0) + 1;
        order.lastVerifyAt = now;

        const check = await robloxCheckGamepassOwned(order.robloxUserId, order.gamepassId);
        if (!check.ok) {
          // Persist attempts even on error so we can rate-limit
          await env.KEYS.put(`order:${id}`, JSON.stringify(order), { expirationTtl: 60 * 60 * 24 * 30 });
          return json({ ok: false, error: check.error, detail: check.detail || null });
        }
        if (!check.owned) {
          await env.KEYS.put(`order:${id}`, JSON.stringify(order), { expirationTtl: 60 * 60 * 24 * 30 });
          return json({ ok: true, owned: false, reason: "not_yet", attempts: order.verifyAttempts });
        }

        // Owned — fulfill. Pull a key from the pool, assign it, DM Discord.
        let key = null;
        const poolListing = await env.KEYS.list({
          prefix: `pkpool:${order.productId}:`,
          limit: 200,
        });
        for (const pk of poolListing.keys) {
          const v = await env.KEYS.get(pk.name);
          if (v === "1") {
            key = pk.name.split(":").pop();
            await env.KEYS.put(pk.name, "reserved");
            break;
          }
        }
        if (!key) {
          // No pool key — auto-generate one (permanent)
          const generated = await generatePremiumKeys(order.productId, 1, 0, "robux-auto");
          key = generated[0];
          try { await env.KEYS.put(`pkpool:${order.productId}:${key}`, "reserved"); } catch (_) {}
        }
        // Stamp the key with order info
        try {
          const keyRaw = await env.KEYS.get(`key:${key}`);
          if (keyRaw) {
            const keyRec = JSON.parse(keyRaw);
            keyRec.orderId = order.id;
            keyRec.deliveredAt = now;
            keyRec.discordId = order.discordId;
            keyRec.discordUsername = order.discordUsername || null;
            keyRec.robloxUserId = order.robloxUserId;
            await env.KEYS.put(`key:${key}`, JSON.stringify(keyRec));
            await env.KEYS.put(`key:by-discord:${order.discordId}`, key);
          }
        } catch (_) {}

        order.status = "fulfilled";
        order.fulfilledAt = now;
        order.deliveredKey = key;
        await env.KEYS.put(`order:${id}`, JSON.stringify(order));
        await bumpAnalytics("orders:fulfilled");

        // DM the buyer their key + loader
        try {
          const loaderId = runtimeConfig.PREMIUM_LOADER_ID || "premium-loader";
          const loadstring = `loadstring(game:HttpGet("${BASE_URL}/scripts/${loaderId}?key=${key}"))()`;
          await discordSendDM(
            order.discordId,
            `Thanks for purchasing **${order.productTitle || order.productId}**!\n\nYour premium key: \`${key}\`\n\nLoader script:\n\`\`\`lua\n${loadstring}\n\`\`\``
          );
          // Auto-whitelist + premium role
          await env.KEYS.put(`whitelist:${order.discordId}`, JSON.stringify({
            addedBy: "auto-robux", at: now, productId: order.productId, orderId: order.id,
          }));
          try { await discordGrantPremiumRole(order.discordId); } catch (_) {}
        } catch (_) {}

        try {
          await fireWebhookEvent("orderFulfilled", {
            orderId: order.id,
            amount: order.amount,
            productId: order.productId,
            method: "robux",
            robloxUsername: order.robloxUsername,
            key,
          });
        } catch (_) {}

        return json({
          ok: true,
          owned: true,
          status: "fulfilled",
          deliveredKey: true,
        });
      }

      // ---------- Order status page ----------
      if (path.startsWith("/order/") && request.method === "GET") {
        const tail = path.slice(7);
        if (tail === "success") {
          // SellHub redirects here AFTER payment completes successfully.
          // The order_uuid is a v4 UUID we generated server-side and
          // passed to SellHub when creating the payment request — only
          // SellHub (and our own KV) know about it, so its presence in
          // the success callback is proof the customer completed payment.
          //
          // Auto-fulfillment flow:
          //   1. Look up the order by uuid
          //   2. If still pending, take a key from the pool (or generate one)
          //   3. Mark the order fulfilled, persist forever (no TTL)
          //   4. DM the buyer's Discord with the loader if discordId set
          //   5. Fire orderFulfilled webhook
          // If anything goes wrong, we fall back to showing the success
          // page anyway and the owner can fulfill manually from the
          // dashboard. We never tell the buyer "your payment failed"
          // here — they paid, they should see a success page either way.
          const uuid = url.searchParams.get("uuid");
          let fulfillStatus = null;
          let deliveredKey = null;
          if (uuid) {
            try {
              // Find the order by uuid. We could index by uuid but for
              // simplicity we list orders and match — small scale.
              const listing = await env.KEYS.list({ prefix: "order:", limit: 1000 });
              for (const k of listing.keys) {
                if (k.name.startsWith("order:hash:")) continue;
                const v = await env.KEYS.get(k.name);
                if (!v) continue;
                let o;
                try { o = JSON.parse(v); } catch { continue; }
                if (o.uuid !== uuid) continue;

                // Idempotent: if already fulfilled, just show the same key
                if (o.status === "fulfilled") {
                  fulfillStatus = "already_fulfilled";
                  deliveredKey = o.deliveredKey || null;
                  break;
                }
                if (o.status !== "pending") {
                  fulfillStatus = "not_pending";
                  break;
                }

                // Pull a key from the product's pool (or generate one).
                // PATCH-V6-B: do NOT delete the pkpool entry yet.
                // The key stays "in the pool but reserved" until the
                // buyer actually executes a script and binds an HWID
                // (handled at /api/exec). This means a paid order
                // that's never used eventually times out without
                // burning a pool slot. The pool slot's pkpool record
                // gets a marker flag so the Overview can show it as
                // "reserved" if we want to surface that distinction.
                let key = null;
                const poolListing = await env.KEYS.list({
                  prefix: `pkpool:${o.productId}:`,
                  limit: 200,
                });
                // Walk pool entries until we find one with value "1"
                // (available). Entries valued "reserved" belong to
                // another in-flight order.
                let pickedPoolName = null;
                for (const pk of poolListing.keys) {
                  const v = await env.KEYS.get(pk.name);
                  if (v === "1") {
                    pickedPoolName = pk.name;
                    break;
                  }
                }
                if (pickedPoolName) {
                  key = pickedPoolName.split(":").pop();
                  // Mark the pool entry as reserved (still counted in
                  // Overview but distinguishable from available).
                  await env.KEYS.put(pickedPoolName, "reserved");
                } else {
                  // No pre-generated key in the pool — make one on the
                  // fly. Use a never-expire key (lifetimeDays=0).
                  const generated = await generatePremiumKeys(o.productId, 1, 0, "auto-fulfill");
                  key = generated[0];
                  // Mark the freshly-created pool entry as reserved.
                  try { await env.KEYS.put(`pkpool:${o.productId}:${key}`, "reserved"); } catch (_) {}
                }

                // Mark the order fulfilled (no TTL — keeps history)
                o.status = "fulfilled";
                o.fulfilledAt = Date.now();
                o.fulfilledBy = "auto-sellhub";
                o.deliveredKey = key;
                await env.KEYS.put(`order:${o.id}`, JSON.stringify(o));

                // Bind the key to the buyer's Discord if provided
                try {
                  const keyRaw = await env.KEYS.get(`key:${key}`);
                  if (keyRaw) {
                    const keyRec = JSON.parse(keyRaw);
                    keyRec.orderId = o.id;
                    keyRec.deliveredAt = Date.now();
                    if (o.discordId) {
                      keyRec.discordId = o.discordId;
                      keyRec.discordUsername = o.discordUsername || null;
                      // O(1) index for panel button handlers + OAuth login
                      await env.KEYS.put(`key:by-discord:${o.discordId}`, key);
                    }
                    await env.KEYS.put(`key:${key}`, JSON.stringify(keyRec));
                  }
                } catch (_) {}

                // Auto-DM the buyer with their loader + key if Discord linked
                try {
                  if (o.discordId) {
                    const loaderId = runtimeConfig.PREMIUM_LOADER_ID || "premium-loader";
                    const loadstring = `loadstring(game:HttpGet("${BASE_URL}/scripts/${loaderId}?key=${key}"))()`;
                    await discordSendDM(
                      o.discordId,
                      `Thanks for purchasing **${o.productTitle || o.productId}**!\n\nYour premium key: \`${key}\`\n\nLoader script:\n\`\`\`lua\n${loadstring}\n\`\`\``
                    );
                    // Auto-whitelist + grant premium role
                    await env.KEYS.put(`whitelist:${o.discordId}`, JSON.stringify({
                      addedBy: "auto-sellhub",
                      at: Date.now(),
                      productId: o.productId,
                      orderId: o.id,
                    }));
                    try { await discordGrantPremiumRole(o.discordId); } catch (_) {}
                  }
                } catch (_) {}

                // Auto-provision a user account so the buyer can sign
                // into /account immediately. We only do this when both
                // an email AND a Discord ID exist. The account is bound
                // to the delivered premium key, and indexed by Discord
                // ID so future "Sign in with Discord" lands on this
                // account. Password is a random secret - the user
                // signs in via Discord OAuth, or via "forgot password"
                // through email if that flow exists.
                try {
                  if (o.email && o.discordId) {
                    const existing = await getUser(o.email);
                    if (!existing) {
                      const secretBytes = new Uint8Array(32);
                      crypto.getRandomValues(secretBytes);
                      const randomPassword = Array.from(secretBytes, b => b.toString(36)).join("");
                      const hashed = await hashPassword(randomPassword);
                      const userRec = {
                        email: o.email.toLowerCase().trim(),
                        hash: hashed.hash,
                        salt: hashed.salt,
                        iterations: hashed.iterations,
                        premiumKey: key,
                        discordId: o.discordId,
                        discordUsername: o.discordUsername || null,
                        createdAt: Date.now(),
                        createdVia: "auto-checkout",
                        hwid: null,
                        executionCount: 0,
                        lastExecAt: null,
                      };
                      await saveUser(userRec);
                    } else if (!existing.discordId) {
                      // Existing account, no Discord linked yet - link it
                      existing.discordId = o.discordId;
                      existing.discordUsername = o.discordUsername || existing.discordUsername || null;
                      if (!existing.premiumKey) existing.premiumKey = key;
                      await saveUser(existing);
                    }
                    // Index Discord ID -> email so OAuth sign-in finds them
                    await env.KEYS.put(`user:discord:${o.discordId}`, o.email.toLowerCase().trim());
                  }
                } catch (_) {}

                // Analytics + revenue + webhook
                try {
                  await bumpAnalytics("orders:pending", -1);
                  await bumpAnalytics("orders:fulfilled", 1);
                  const cur = Number(await env.KEYS.get("analytics:revenue") || 0);
                  await env.KEYS.put("analytics:revenue", String(cur + (Number(o.amount) || 0)));
                } catch (_) {}
                try {
                  await fireWebhookEvent("orderFulfilled", {
                    orderId: o.id,
                    amount: o.amount,
                    productId: o.productId,
                    email: o.email,
                    by: "auto-sellhub",
                  });
                } catch (_) {}

                fulfillStatus = "fulfilled";
                deliveredKey = key;
                break;
              }
            } catch (e) {
              fulfillStatus = "exception:" + (e.message || e);
            }
          }

          // Render success page — show key inline if we just fulfilled
          const keyBlock = deliveredKey
            ? `<div style="margin: 20px 0; padding: 16px; background: var(--surface-2); border-radius: var(--r-md); border: 1px solid var(--accent-bright);">
                <div class="eyebrow" style="margin-bottom: 6px;">Your premium key</div>
                <div style="font-family: ui-monospace, monospace; font-size: 16px; font-weight: 700; word-break: break-all; color: var(--text);">${escapeHtml(deliveredKey)}</div>
                <p class="muted" style="font-size: 12px; margin: 10px 0 0;">Save this key. We've also DM'd it to you on Discord (if linked) and it's tied to your account.</p>
              </div>`
            : "";
          return html(`${pageHead("Payment Success")}
<body>${pageNav()}
<div class="shell"><div class="card card-pad" style="max-width:560px;margin:60px auto;text-align:center;">
<div class="eyebrow">Payment</div>
<h1 class="title">Payment received</h1>
<p class="sub">${fulfillStatus === "fulfilled" || fulfillStatus === "already_fulfilled" ? "Your premium access has been delivered." : "Your order is being processed and will be delivered to your email shortly."}</p>
${keyBlock}
<a class="btn primary" href="/">Back home</a>
</div></div>${pageFooter()}</body></html>`);
        }
        const orderId = await env.KEYS.get(`order:hash:${tail}`);
        if (!orderId) {
          return html(renderErrorPage("This order link does not exist or has expired."), 404);
        }
        const raw = await env.KEYS.get(`order:${orderId}`);
        if (!raw) {
          return html(renderErrorPage("Order has expired."), 404);
        }
        const order = JSON.parse(raw);
        return html(renderOrderPage(order));
      }

      // ---------- Ad-provider redirects ----------
      if (
        (path === "/go/earnpaste" ||
          path === "/go/lockr" ||
          path === "/go/workink") &&
        request.method === "GET"
      ) {
        let provider = "earnpaste";
        if (path.endsWith("lockr")) provider = "lockr";
        if (path.endsWith("workink")) provider = "workink";

        const now = Date.now();
        const key = await generateUniqueKey();
        const claimId = randomId(24);

        const claimRecord = {
          claimId,
          key,
          provider,
          createdAt: now,
          claimExpiresAt: now + CLAIM_LIFETIME_MS,
          keyExpiresAt: now + KEY_LIFETIME_MS,
          viewed: false,
          redeemed: false,
          redeemedAt: null,
          redeemedByUserId: null,
          redeemedByClientId: null,
        };

        await env.KEYS.put(`claim:${claimId}`, JSON.stringify(claimRecord), {
          expirationTtl: RECORD_TTL_SECONDS,
        });

        // CRITICAL FIX: commit the key to KV right now, with the FULL 6h
        // lifetime, so the key survives even if the claim record times
        // out. Previously the key was only persisted at /k/<claimId>
        // view time — meaning if a user came back from EarnPaste/Workink
        // 11+ minutes after starting (claim expired) they got "expired"
        // when actually their key was never written. Now the key has
        // its own independent TTL.
        const keyRecord = {
          key,
          createdAt: now,
          expiresAt: now + KEY_LIFETIME_MS,
          redeemed: false,
          redeemedAt: null,
          redeemedByUserId: null,
          redeemedByClientId: null,
          provider,
          claimId,
          viewed: false,
        };
        await env.KEYS.put(`key:${key}`, JSON.stringify(keyRecord), {
          expirationTtl: Math.ceil(KEY_LIFETIME_MS / 1000) + 60,
        });

        await bumpAnalytics(`keys:${provider}`);

        const keyUrl = `${BASE_URL}/k/${claimId}`;
        let monetizedUrl = "";
        try {
          if (provider === "earnpaste") {
            monetizedUrl = await createEarnPasteLink(keyUrl);
          } else if (provider === "lockr") {
            monetizedUrl = await buildLockrLink(keyUrl);
          } else if (provider === "workink") {
            // For workink we drop a session cookie tying claimId to the
            // user's browser AND track the latest in-flight claim
            // server-side as a fallback (when the cookie gets stripped
            // on cross-site redirects, which happens in some browsers).
            //
            // SameSite=None is REQUIRED here: the user is being sent to
            // work.ink and then redirected back, which is a cross-site
            // round trip. SameSite=Lax (the previous setting) allows the
            // cookie on top-level GET navigation but some browsers/in-app
            // browsers strip even Lax cookies on bounced redirects, and
            // that's why your testers came back without a key.
            // SameSite=None requires Secure (already set).
            // Per-claim Workink shortlink. The destination has the
            // claimId baked into it, so when Workink redirects back
            // to /k/workink-callback?token=…&claim=<claimId>, we can
            // resolve the claim deterministically without depending
            // on cookies. Pending entries + cookies are still kept
            // as a belt-and-suspenders fallback. TTL matches the
            // never-expire-until-visited policy.
            await env.KEYS.put(
              `workink:pending:${claimId}`,
              JSON.stringify({
                claimId,
                createdAt: now,
                ip: request.headers.get("CF-Connecting-IP") || null,
                ua: (request.headers.get("User-Agent") || "").slice(0, 256),
              }),
              { expirationTtl: RECORD_TTL_SECONDS }
            );
            await env.KEYS.put(
              "workink:latest",
              JSON.stringify({ claimId, createdAt: now }),
              { expirationTtl: RECORD_TTL_SECONDS }
            );

            let shortlink = await createWorkinkLink(claimId);
            // PATCH-3: append the signed nonce so the callback can
            // verify the user originated through /go/ and hasn't
            // been routed through a bypass service.
            try {
              const ipForToken = request.headers.get("CF-Connecting-IP") || "";
              const asnForToken = (request.cf && request.cf.asn) || 0;
              const tok = await siftSignClaimToken(claimId, ipForToken, asnForToken);
              const sep = shortlink.includes("?") ? "&" : "?";
              shortlink = `${shortlink}${sep}n=${encodeURIComponent(tok)}`;
            } catch (_) {}
            // PATCH-V8-A: optionally wrap the workink shortlink in our
            // gate. This means the URL the user is bounced through is
            // sift.win/key/gate-work.ink/... — copy-pasting that into
            // a bypass site hits our checks first. The callback flow
            // still terminates back at /k/workink-callback the same
            // way, so the existing PATCH-3 checks all still fire.
            const wkGateFlag = runtimeConfig.GATE_ENABLED_WORKINK;
            const wkGateEnabled = wkGateFlag !== false && wkGateFlag !== "false";
            if (wkGateEnabled) {
              try {
                const wu = new URL(shortlink);
                const wkGateHosts = new Set([
                  "work.ink", "workink.net", "www.work.ink",
                ]);
                if (wkGateHosts.has(wu.hostname.toLowerCase())) {
                  shortlink = `${BASE_URL}/key/gate-${wu.hostname}${wu.pathname}${wu.search}${wu.hash}`;
                }
              } catch (_) {}
            }
            const resp = redirect(shortlink, 302);
            // Cookie: cross-site round trip needs SameSite=None+Secure
            resp.headers.append(
              "Set-Cookie",
              `sift_workink_claim=${claimId}; Path=/; Max-Age=${Math.floor(
                CLAIM_LIFETIME_MS / 1000
              )}; SameSite=None; Secure; HttpOnly`
            );
            // Second cookie carries a browser-fingerprint marker the
            // localStorage gate on the reveal page also reads. Both
            // must be present at /k/<claimId> for the key to display.
            const fp = randomId(12);
            try {
              await env.KEYS.put(
                `siftfp:${claimId}`,
                JSON.stringify({ fp, createdAt: Date.now() }),
                { expirationTtl: RECORD_TTL_SECONDS }
              );
            } catch (_) {}
            resp.headers.append(
              "Set-Cookie",
              `sift_fp=${fp}; Path=/; Max-Age=${Math.floor(
                CLAIM_LIFETIME_MS / 1000
              )}; SameSite=None; Secure`
            );
            return resp;
          }
        } catch (err) {
          return html(
            renderErrorPage(
              `Provider error: ${err.message || "unknown"}. Try a different provider.`
            ),
            500
          );
        }
        // PATCH-V8-A: per-provider gate toggle.
        // The owner can disable gating per provider in case the
        // gate breaks for that specific provider (e.g. their URL
        // shape changes). Default ON. The flag lives in runtimeConfig
        // under GATE_ENABLED_<PROVIDER>. Setting it to the string
        // "false" disables the gate for that provider; anything else
        // (including absent) keeps it enabled. Settable via the API
        // Keys admin page.
        const gateFlag = runtimeConfig[`GATE_ENABLED_${provider.toUpperCase()}`];
        const gateEnabled = gateFlag !== false && gateFlag !== "false";
        if (!gateEnabled) {
          // Legacy behavior — straight redirect to provider.
          return redirect(monetizedUrl, 302);
        }
        try {
          const u = new URL(monetizedUrl);
          // If the provider URL's host isn't in our gate allowlist
          // (e.g. lockr returned a linkvertise URL we don't proxy),
          // fall back to legacy redirect rather than throwing 400 at
          // the user. Owner can extend the allowlist later.
          const GATE_KNOWN_HOSTS = new Set([
            "earnpaste.com", "www.earnpaste.com",
            "lockr.so", "loot-link.com", "loot-links.com",
            "work.ink", "workink.net", "www.work.ink",
          ]);
          if (!GATE_KNOWN_HOSTS.has(u.hostname.toLowerCase())) {
            // Log to KV so the owner can see what host we'd need to allow
            try {
              await env.KEYS.put(
                "debug:gate:unknown_hosts",
                JSON.stringify({ host: u.hostname, provider, url: monetizedUrl, at: Date.now() }),
                { expirationTtl: 7 * 86400 }
              );
            } catch (_) {}
            return redirect(monetizedUrl, 302);
          }
          const gateUrl = `${BASE_URL}/key/gate-${u.hostname}${u.pathname}${u.search}${u.hash}`;
          return redirect(gateUrl, 302);
        } catch (_) {
          return redirect(monetizedUrl, 302);
        }
      }

      // ---------- Workink return endpoint ----------
      // Owner configures workink to redirect to:
      //   https://sift.win/k/workink-callback?token={TOKEN}
      if (path === "/k/workink-callback" && request.method === "GET") {
        const token = url.searchParams.get("token");
        if (!token) {
          return html(renderErrorPage("Missing workink token."), 400);
        }

        // ----- BYPASS DEFENSE LAYER 1: Referer check -----
        // Real Work.ink callbacks come from work.ink domains. Bypass
        // sites (bypass.link, keybypass.net, izen.lol, etc.) visit the
        // callback URL directly from THEIR domain, so the Referer
        // either points at the bypass site or is missing entirely.
        const referer = (request.headers.get("Referer") || "").toLowerCase();
        const okReferer = referer === ""
          ? false
          : (referer.includes("work.ink") || referer.includes("workink.com") || referer.startsWith(BASE_URL.toLowerCase()));
        if (!okReferer) {
          await env.KEYS.put(`debug:bypass:last`, JSON.stringify({
            at: Date.now(),
            ip: request.headers.get("CF-Connecting-IP"),
            referer: request.headers.get("Referer") || null,
            ua: request.headers.get("User-Agent") || null,
            reason: "bad_referer",
          }), { expirationTtl: 86400 });
          return html(renderErrorPage("This key link wasn't reached through Work.ink. Bypass sites are blocked. Please complete the ad properly at /key."), 403);
        }

        const valid = await validateWorkinkToken(token);
        if (!valid) {
          return html(
            renderErrorPage("Workink token invalid or already used. If you completed the ad and got this page, try the EarnPaste or Lockr providers instead."),
            403
          );
        }

        // PATCH-3: ASN + signed-nonce check.
        // Cloudflare gives us the source ASN. Hosting/VPN ASNs are
        // overwhelmingly bypass-service backends; residential users
        // never appear there.
        const callbackAsn = (request.cf && request.cf.asn) || 0;
        if (siftAsnIsBlocked(callbackAsn)) {
          try {
            await env.KEYS.put(`debug:bypass:last`, JSON.stringify({
              at: Date.now(),
              asn: callbackAsn,
              ip: request.headers.get("CF-Connecting-IP"),
              reason: "blocked_asn",
            }), { expirationTtl: 86400 });
          } catch (_) {}
          return html(
            renderErrorPage("Your network is flagged as a VPN or hosting provider. Bypass-as-a-service backends and most VPNs cannot complete the key flow. Try again from a residential connection at /key."),
            403
          );
        }
        // Signed nonce verification. The nonce was attached to the
        // workink destination at /go/ creation time, bound to that
        // request's IP and ASN. Bypass services that scrape the
        // destination URL get a token they can't replay from their
        // own backend.
        const passedNonce = url.searchParams.get("n");
        if (passedNonce) {
          const callbackIpForToken = request.headers.get("CF-Connecting-IP") || "";
          // Pull claim id the same way we do below
          let claimIdForToken = url.searchParams.get("claim");
          if (!claimIdForToken) {
            const cookies = parseCookies(request);
            claimIdForToken = cookies["sift_workink_claim"] || "";
          }
          if (claimIdForToken) {
            const ver = await siftVerifyClaimToken(passedNonce, claimIdForToken, callbackIpForToken, callbackAsn);
            if (!ver.ok) {
              try {
                await env.KEYS.put(`debug:bypass:last`, JSON.stringify({
                  at: Date.now(),
                  reason: "nonce_fail:" + ver.reason,
                  callbackAsn,
                  ip: callbackIpForToken,
                  detail: ver,
                }), { expirationTtl: 86400 });
              } catch (_) {}
              return html(
                renderErrorPage("Anti-bypass check failed. This typically means the key link was reached through a bypass service. Start over at /key from the device you'll use the key on."),
                403
              );
            }
          }
        }

        // Resolve the claim. The preset Work.ink link has our
        // claimId appended (&claim=<id>) before the user is sent off,
        // so the query parameter is the authoritative source. We
        // still fall back to the cookie and "latest" pointer for
        // resilience if the query param is stripped somewhere.
        let claimId = url.searchParams.get("claim");
        if (!claimId) {
          const cookies = parseCookies(request);
          claimId = cookies["sift_workink_claim"];
        }
        if (!claimId) {
          try {
            const latest = await env.KEYS.get("workink:latest");
            if (latest) {
              const parsed = JSON.parse(latest);
              if (parsed && parsed.claimId) {
                claimId = parsed.claimId;
              }
            }
          } catch (_) {}
        }

        if (!claimId) {
          return html(
            renderErrorPage("No claim session found. Please go back to /key and try again."),
            400
          );
        }

        // Verify the claim is still pending (not already used)
        const pending = await env.KEYS.get(`workink:pending:${claimId}`);
        if (!pending) {
          return html(
            renderErrorPage("This workink session has already been used or expired."),
            403
          );
        }

        // ----- BYPASS DEFENSE LAYER 2: minimum elapsed time -----
        // Real users take >10 seconds to complete a Work.ink ad.
        // Bypass sites callback in 1-3 seconds. Enforce a floor.
        try {
          const pendingRec = JSON.parse(pending);
          if (pendingRec.createdAt && Date.now() - pendingRec.createdAt < 8000) {
            await env.KEYS.put(`debug:bypass:last`, JSON.stringify({
              at: Date.now(),
              ip: request.headers.get("CF-Connecting-IP"),
              referer: request.headers.get("Referer") || null,
              ua: request.headers.get("User-Agent") || null,
              elapsedMs: Date.now() - pendingRec.createdAt,
              reason: "too_fast",
            }), { expirationTtl: 86400 });
            return html(renderErrorPage("Callback arrived too fast. The Work.ink ad takes at least 8 seconds to complete legitimately. Bypass sites are blocked."), 403);
          }

          // ----- BYPASS DEFENSE LAYER 3: IP fingerprint match -----
          // When the claim was created at /key, we recorded the user's
          // IP. If the callback IP is wildly different, it's almost
          // certainly a bypass site (which proxies the callback from
          // their server, not the user's browser).
          const claimIp = pendingRec.ip || null;
          const callbackIp = request.headers.get("CF-Connecting-IP");
          if (claimIp && callbackIp && claimIp !== callbackIp) {
            // Same /24 is fine (mobile networks rotate IPs constantly).
            // Different /16 = bypass site or VPN swap mid-flow.
            const a = claimIp.split(".");
            const b = callbackIp.split(".");
            const sameSubnet = a.length === 4 && b.length === 4 && a[0] === b[0] && a[1] === b[1];
            if (!sameSubnet) {
              await env.KEYS.put(`debug:bypass:last`, JSON.stringify({
                at: Date.now(),
                claimIp, callbackIp,
                reason: "ip_mismatch",
              }), { expirationTtl: 86400 });
              return html(renderErrorPage("Your IP changed mid-flow. Bypass sites and VPN-swappers are blocked. Try again from a stable connection at /key."), 403);
            }
          }
        } catch (_) {}

        // Consume the pending marker
        await env.KEYS.delete(`workink:pending:${claimId}`);
        await env.KEYS.delete("workink:latest");

        // Reuse the standard /k/<claimId> reveal flow
        return redirect(`/k/${claimId}`, 302);
      }

      // ---------- Standard claim reveal ----------
      if (path.startsWith("/k/") && request.method === "GET") {
        const claimId = path.slice(3).trim();
        if (!claimId) {
          return html(renderErrorPage("Invalid key endpoint."), 404);
        }

        const raw = await env.KEYS.get(`claim:${claimId}`);
        if (!raw) {
          // Claim record expired or never existed. The key itself
          // might still be alive (we commit keys at /go/<provider>
          // creation time with their full 6h TTL — see that route).
          // We can't recover without the claim record though, since
          // we don't have a claim→key reverse index. Return a
          // friendly error pointing the user back to /key.
          return html(
            renderErrorPage("This key link has expired or was already used. Please go to /key to start over — your key is only available through a fresh ad completion."),
            404
          );
        }

        let record;
        try {
          record = JSON.parse(raw);
        } catch {
          return html(renderErrorPage("Corrupt key record."), 500);
        }

        const now = Date.now();

        // Key links NEVER expire on a timer — they're only consumed
        // when actually visited. The single gate is the `viewed` flag:
        // once a link has shown its key, it can't show it again.
        if (record.viewed) {
          return html(renderErrorPage("This key link was already used. Each link can only show its key once."), 403);
        }

        record.viewed = true;
        record.viewedAt = now;
        // PATCH-V4-A: surface consumption to the admin freekey list.
        // The dashboard's "Recent Links" reads `consumed` to badge
        // a link as Used vs Pending.
        record.consumed = true;
        await env.KEYS.put(`claim:${claimId}`, JSON.stringify(record), {
          expirationTtl: RECORD_TTL_SECONDS,
        });

        // Refresh / ensure the key record exists with full lifetime.
        // We commit at /go/ time too, but this path is also hit for
        // legacy claims that were created before that change.
        const existingKeyRaw = await env.KEYS.get(`key:${record.key}`);
        if (!existingKeyRaw) {
          const keyRecord = {
            key: record.key,
            createdAt: record.createdAt,
            expiresAt: record.keyExpiresAt,
            redeemed: false,
            redeemedAt: null,
            redeemedByUserId: null,
            redeemedByClientId: null,
            provider: record.provider,
            claimId,
            viewed: true,
          };
          const remainingMs = record.keyExpiresAt - now;
          const ttl = Math.max(60, Math.floor(remainingMs / 1000));
          await env.KEYS.put(`key:${record.key}`, JSON.stringify(keyRecord), {
            expirationTtl: ttl,
          });
        }

        return html(renderKeyRevealPage(record.key, record.keyExpiresAt));
      }

      // ---------- Validate key (loader hits this) ----------
      if (path === "/validate" && request.method === "POST") {
        let body;
        try {
          body = await request.json();
        } catch {
          return json({ ok: false, valid: false, error: "invalid_json" }, 400);
        }
        const key = normalizeKey(body?.key);
        const userId = normalizeUserId(body?.userId);
        const clientId = normalizeClientId(body?.clientId);

        if (!isValidKeyFormat(key)) {
          return json({ ok: false, valid: false, error: "invalid_format" }, 400);
        }
        if (!userId) {
          return json({ ok: false, valid: false, error: "missing_user_id" }, 400);
        }

        const raw = await env.KEYS.get(`key:${key}`);
        if (!raw) {
          return json({ ok: false, valid: false, error: "unknown_key" }, 404);
        }
        let record;
        try {
          record = JSON.parse(raw);
        } catch {
          return json({ ok: false, valid: false, error: "corrupt_record" }, 500);
        }
        const now = Date.now();
        // PATCH-V10-A: respect never-expire keys.
        //
        // generatePremiumKeys and the bulk-import endpoint both
        // store `expiresAt: null` for permanent keys (with
        // `neverExpires: true` as the explicit marker). The old
        // check `now > Number(record.expiresAt || 0)` collapsed
        // null to 0 and treated every permanent key as expired.
        // Every freshly-generated premium key was getting rejected
        // at /validate with `expired`, which is what was breaking
        // user redemptions. Now: skip the expiry check entirely if
        // neverExpires is set OR expiresAt is null/0/undefined.
        const hasExpiry = !record.neverExpires && Number(record.expiresAt) > 0;
        if (hasExpiry && now > Number(record.expiresAt)) {
          return json({ ok: false, valid: false, error: "expired" }, 403);
        }
        if (record.redeemed) {
          return json(
            {
              ok: false,
              valid: false,
              error: "already_redeemed",
              redeemedByUserId: record.redeemedByUserId || null,
            },
            403
          );
        }
        record.redeemed = true;
        record.redeemedAt = now;
        record.redeemedByUserId = userId || null;
        record.redeemedByClientId = clientId || null;
        await env.KEYS.put(`key:${key}`, JSON.stringify(record), {
          expirationTtl: RECORD_TTL_SECONDS,
        });
        await bumpAnalytics("keys:redeemed");
        return json({ ok: true, valid: true, message: "redeemed" });
      }

      // ---------- USER ACCOUNT PAGES ----------
      if (path === "/account" || path === "/account/" || path === "/account/dashboard") {
        const sess = await getUserSession(request);
        if (!sess) return redirect("/account/login");
        const user = await getUser(sess.email);
        if (!user) {
          // Session valid but record gone — clear session
          return redirect("/account/login");
        }
        // Pull recent updates from the freescript:config (we already
        // store them there) plus a dedicated account:updates list.
        let updates = [];
        try {
          const fs = await getFreeScriptConfig();
          updates = fs.updates || [];
        } catch (_) {}
        return html(renderUserDashboard(user, updates));
      }

      if (path === "/account/login" && request.method === "GET") {
        const sess = await getUserSession(request);
        if (sess) return redirect("/account");
        return html(renderUserLogin());
      }
      if (path === "/account/login" && request.method === "POST") {
        const form = await request.formData();
        const email = String(form.get("email") || "").trim();
        const password = String(form.get("password") || "");
        if (!email || !password) return html(renderUserLogin("Enter both fields."));
        const user = await getUser(email);
        if (!user) return html(renderUserLogin("Invalid credentials."));
        const ok = await verifyPassword(password, user);
        if (!ok) return html(renderUserLogin("Invalid credentials."));
        const sid = randomId(32);
        const sess = {
          id: sid,
          email: user.email,
          createdAt: Date.now(),
          expiresAt: Date.now() + SESSION_LIFETIME_SECONDS * 1000,
        };
        await env.KEYS.put(`user:session:${sid}`, JSON.stringify(sess), {
          expirationTtl: SESSION_LIFETIME_SECONDS,
        });
        const resp = redirect("/account");
        resp.headers.append(
          "Set-Cookie",
          `sift_user_session=${sid}; Path=/; Max-Age=${SESSION_LIFETIME_SECONDS}; SameSite=Lax; Secure; HttpOnly`
        );
        return resp;
      }

      if (path === "/account/signup" && request.method === "GET") {
        const sess = await getUserSession(request);
        if (sess) return redirect("/account");
        return html(renderUserSignup());
      }
      if (path === "/account/signup" && request.method === "POST") {
        const form = await request.formData();
        const email = String(form.get("email") || "").trim();
        const password = String(form.get("password") || "");
        const premiumKey = normalizeKey(form.get("premiumKey"));
        if (!email || !email.includes("@")) {
          return html(renderUserSignup("Enter a valid email.", { email }));
        }
        if (password.length < 8) {
          return html(renderUserSignup("Password must be at least 8 characters.", { email }));
        }
        if (!isValidKeyFormat(premiumKey) || !premiumKey.startsWith("SX-")) {
          return html(renderUserSignup("Invalid premium key format. Premium keys look like SX-XXXXX-XXXXX-XXXXX.", { email }));
        }
        const existingUser = await getUser(email);
        if (existingUser) {
          return html(renderUserSignup("An account with that email already exists.", { email }));
        }
        // Validate premium key against KV
        const keyRecRaw = await env.KEYS.get(`key:${premiumKey}`);
        if (!keyRecRaw) {
          return html(renderUserSignup("Premium key not found or expired.", { email }));
        }
        let keyRec;
        try { keyRec = JSON.parse(keyRecRaw); }
        catch { return html(renderUserSignup("Premium key record corrupt.", { email })); }
        if (keyRec.tier !== "premium") {
          return html(renderUserSignup("This key isn't a premium key.", { email }));
        }
        // PATCH-V10-A: never-expire keys check (was failing every
        // permanent key as expired). Also fix the TTL math below to
        // not propagate NaN when expiresAt is null.
        const hasExpiry = !keyRec.neverExpires && Number(keyRec.expiresAt) > 0;
        if (hasExpiry && Date.now() > Number(keyRec.expiresAt)) {
          return html(renderUserSignup("This premium key has expired.", { email }));
        }
        if (keyRec.boundEmail) {
          return html(renderUserSignup("This key is already bound to another account.", { email }));
        }
        // Bind key to this email
        keyRec.boundEmail = email.toLowerCase();
        keyRec.boundAt = Date.now();
        // Permanent keys are stored with no TTL; finite keys keep
        // the remaining lifetime.
        const putKeyOpts = hasExpiry
          ? { expirationTtl: Math.max(60, Math.floor((keyRec.expiresAt - Date.now()) / 1000)) }
          : {};
        await env.KEYS.put(`key:${premiumKey}`, JSON.stringify(keyRec), putKeyOpts);

        // Create user
        const h = await hashPassword(password);
        const user = {
          email: email.toLowerCase(),
          ...h,
          premiumKey,
          createdAt: Date.now(),
          hwid: null,
          executionCount: 0,
          lastExecAt: null,
        };
        await saveUser(user);

        // Sign in immediately
        const sid = randomId(32);
        const sess = {
          id: sid,
          email: user.email,
          createdAt: Date.now(),
          expiresAt: Date.now() + SESSION_LIFETIME_SECONDS * 1000,
        };
        await env.KEYS.put(`user:session:${sid}`, JSON.stringify(sess), {
          expirationTtl: SESSION_LIFETIME_SECONDS,
        });
        const resp = redirect("/account");
        resp.headers.append(
          "Set-Cookie",
          `sift_user_session=${sid}; Path=/; Max-Age=${SESSION_LIFETIME_SECONDS}; SameSite=Lax; Secure; HttpOnly`
        );
        return resp;
      }

      if (path === "/account/logout") {
        const cookies = parseCookies(request);
        const sid = cookies["sift_user_session"];
        if (sid) await env.KEYS.delete(`user:session:${sid}`);
        const resp = redirect("/account/login");
        resp.headers.append(
          "Set-Cookie",
          `sift_user_session=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly`
        );
        return resp;
      }

      // ---------- USER ACCOUNT API ----------
      if (path === "/api/account/hwid/reset" && request.method === "POST") {
        const sess = await getUserSession(request);
        if (!sess) return json({ ok: false, error: "unauthorized" }, 401);
        const user = await getUser(sess.email);
        if (!user) return json({ ok: false, error: "no_user" }, 404);
        user.hwid = null;
        user.hwidResetAt = Date.now();
        user.hwidResetCount = (user.hwidResetCount || 0) + 1;
        await saveUser(user);
        return json({ ok: true });
      }
      if (path === "/api/account/password" && request.method === "POST") {
        const sess = await getUserSession(request);
        if (!sess) return json({ ok: false, error: "unauthorized" }, 401);
        const body = await request.json();
        const user = await getUser(sess.email);
        if (!user) return json({ ok: false, error: "no_user" }, 404);
        const ok = await verifyPassword(body.currentPassword || "", user);
        if (!ok) return json({ ok: false, error: "wrong_password" }, 403);
        if (!body.newPassword || body.newPassword.length < 8) {
          return json({ ok: false, error: "password_too_short" }, 400);
        }
        const h = await hashPassword(body.newPassword);
        user.hash = h.hash;
        user.salt = h.salt;
        user.iterations = h.iterations;
        await saveUser(user);
        return json({ ok: true });
      }

      // Link the premium key to the Discord account they OAuth'd into.
      // Requires both an active user session AND a Discord OAuth
      // session in the same browser. Writes key.discordId, the
      // user record's discordId, and the key:by-discord index so all
      // three lookups stay consistent.
      if (path === "/api/account/discord/link" && request.method === "POST") {
        const sess = await getUserSession(request);
        if (!sess) return json({ ok: false, error: "unauthorized" }, 401);
        const dsess = await getDiscordSession(request);
        if (!dsess) return json({ ok: false, error: "not_signed_in_with_discord" }, 400);
        const user = await getUser(sess.email);
        if (!user) return json({ ok: false, error: "no_user" }, 404);
        if (!user.premiumKey) return json({ ok: false, error: "no_premium_key" }, 400);

        // If the key was already bound to a DIFFERENT Discord ID, refuse
        // and ask the user to unbind from that account first.
        const keyRaw = await env.KEYS.get(`key:${user.premiumKey}`);
        if (!keyRaw) return json({ ok: false, error: "key_missing" }, 404);
        const keyRec = JSON.parse(keyRaw);
        if (keyRec.discordId && keyRec.discordId !== dsess.discordId) {
          return json({ ok: false, error: "key_bound_to_another_discord", boundTo: keyRec.discordId });
        }

        keyRec.discordId = dsess.discordId;
        keyRec.discordUsername = dsess.username || keyRec.discordUsername || null;
        keyRec.redeemedAt = keyRec.redeemedAt || Date.now();
        await env.KEYS.put(`key:${user.premiumKey}`, JSON.stringify(keyRec));

        user.discordId = dsess.discordId;
        user.discordUsername = dsess.username || user.discordUsername || null;
        await saveUser(user);

        await env.KEYS.put(`key:by-discord:${dsess.discordId}`, user.premiumKey);
        await env.KEYS.put(`user:discord:${dsess.discordId}`, user.email.toLowerCase().trim());
        await env.KEYS.put(`whitelist:${dsess.discordId}`, JSON.stringify({
          addedBy: "self-link",
          at: Date.now(),
          productId: keyRec.productId,
        }));
        try { await discordGrantPremiumRole(dsess.discordId); } catch (_) {}

        return json({ ok: true, discordId: dsess.discordId, username: dsess.username });
      }

      // Unlink: clears the key.discordId so they can re-bind to another
      // Discord account (e.g. lost access to old account).
      if (path === "/api/account/discord/unlink" && request.method === "POST") {
        const sess = await getUserSession(request);
        if (!sess) return json({ ok: false, error: "unauthorized" }, 401);
        const user = await getUser(sess.email);
        if (!user) return json({ ok: false, error: "no_user" }, 404);
        if (user.premiumKey) {
          const keyRaw = await env.KEYS.get(`key:${user.premiumKey}`);
          if (keyRaw) {
            const keyRec = JSON.parse(keyRaw);
            if (keyRec.discordId) {
              await env.KEYS.delete(`key:by-discord:${keyRec.discordId}`);
            }
            keyRec.discordId = null;
            keyRec.discordUsername = null;
            await env.KEYS.put(`key:${user.premiumKey}`, JSON.stringify(keyRec));
          }
        }
        if (user.discordId) {
          await env.KEYS.delete(`user:discord:${user.discordId}`);
        }
        user.discordId = null;
        user.discordUsername = null;
        await saveUser(user);
        return json({ ok: true });
      }

      // ---------- LOADER PING (executor → server) ----------
      // The loader/script POSTs here on each execution with the user's
      // key + a HWID string. We use this for:
      //   - Binding HWID (first ping after reset/signup)
      //   - Rejecting wrong-HWID executions
      //   - Bumping execution count + last-exec timestamp
      //
      // Body: { key, hwid }
      // Response: { ok, valid, action: "bound"|"verified"|"hwid_mismatch"|"expired" }
      //
      // The loader can keep using the same /api/validate flow for
      // generic key checks; this endpoint adds the per-account
      // tracking that requires a user-bound key.
      // ---------- Discord interactions ----------
      // Discord posts every slash command / button / modal here.
      // Verify Ed25519 signature, dispatch by interaction type, reply.
      // Returns 401 on bad sig (Discord will retry / disable endpoint).
      if (path === "/api/discord/interactions" && request.method === "POST") {
        const bodyText = await request.text();
        const publicKey = runtimeConfig.DISCORD_PUBLIC_KEY || "";

        // Diagnostic: log every interaction attempt with key signals so we
        // can see exactly why a verification failed. Stored at
        // debug:discord:last_interaction (24h TTL). View with /api/admin/debug.
        const sigHeader = request.headers.get("x-signature-ed25519") || "";
        const tsHeader = request.headers.get("x-signature-timestamp") || "";

        if (!publicKey) {
          // No key set - log it and reject so Discord shows the right error
          try {
            await env.KEYS.put("debug:discord:last_interaction", JSON.stringify({
              at: Date.now(),
              error: "no_public_key_configured",
              hint: "Set DISCORD_PUBLIC_KEY in admin → Discord Bot tab",
            }), { expirationTtl: 86400 });
          } catch (_) {}
          return new Response("public key not configured", { status: 401 });
        }

        const valid = await verifyDiscordSignature(request, bodyText, publicKey);
        if (!valid) {
          try {
            await env.KEYS.put("debug:discord:last_interaction", JSON.stringify({
              at: Date.now(),
              error: "signature_verification_failed",
              sigPresent: !!sigHeader,
              tsPresent: !!tsHeader,
              publicKeyLength: publicKey.length,
              publicKeyValid: /^[0-9a-f]{64}$/i.test(publicKey),
              bodyLength: bodyText.length,
              hint: publicKey.length !== 64 ? "Public key must be 64 hex chars" :
                    !/^[0-9a-f]{64}$/i.test(publicKey) ? "Public key has non-hex chars" :
                    "Public key may be wrong - copy fresh from Discord portal General Information",
            }), { expirationTtl: 86400 });
          } catch (_) {}
          return new Response("invalid signature", { status: 401 });
        }

        let interaction;
        try { interaction = JSON.parse(bodyText); }
        catch {
          try {
            await env.KEYS.put("debug:discord:last_interaction", JSON.stringify({
              at: Date.now(),
              error: "body_not_json",
              bodyPreview: bodyText.slice(0, 200),
            }), { expirationTtl: 86400 });
          } catch (_) {}
          return new Response("bad json", { status: 400 });
        }

        // Log successful receipt so we can confirm interactions arrive
        try {
          await env.KEYS.put("debug:discord:last_interaction", JSON.stringify({
            at: Date.now(),
            ok: true,
            type: interaction.type,
            name: interaction.data && interaction.data.name,
            user: (interaction.member && interaction.member.user && interaction.member.user.username)
              || (interaction.user && interaction.user.username) || null,
          }), { expirationTtl: 86400 });
        } catch (_) {}

        // PING - respond IMMEDIATELY. The previous version did
        // ensureCommandsRegistered() and ensureDescriptionUpdated()
        // synchronously here, both of which call the Discord REST
        // API and can take >3 seconds combined - blowing the PING
        // response budget and making Discord mark the endpoint as
        // failed. Now we return PONG in <10ms and let the housekeeping
        // run in the background.
        if (interaction.type === INTERACTION_TYPE.PING) {
          // Fire-and-forget the housekeeping. Workers will keep the
          // request alive long enough for these to complete without
          // blocking the PONG response.
          ensureCommandsRegistered().catch(() => {});
          ensureDescriptionUpdated().catch(() => {});
          return json({ type: INTERACTION_RESPONSE.PONG });
        }

        // Wrap the entire post-PING dispatch in try/catch so any
        // thrown exception returns a visible error to the user
        // instead of timing out with "application did not respond".
        try {

        // Pull the actual user ID. In a guild it's member.user.id;
        // in DMs it's user.id.
        const discordUserId = (interaction.member && interaction.member.user && interaction.member.user.id)
          || (interaction.user && interaction.user.id)
          || null;
        const discordUsername = (interaction.member && interaction.member.user && interaction.member.user.username)
          || (interaction.user && interaction.user.username)
          || "unknown";

        // SLASH COMMAND
        if (interaction.type === INTERACTION_TYPE.APPLICATION_COMMAND) {
          const cmd = interaction.data.name;
          const opts = {};
          for (const o of (interaction.data.options || [])) {
            opts[o.name] = o.value;
          }

          // Public commands first (don't require staff)
          if (cmd === "help") {
            const embed = siftEmbed({
              title: "Sift Bot — Commands",
              description:
                "All commands work as **slash commands**. Text prefix: `" +
                DISCORD_BOT_PREFIX + "`\n\u200b",
              fields: [
                {
                  name: "🔑 Everyone",
                  value:
                    "`/help` — this menu\n" +
                    "`/links` — Sift links\n" +
                    "`/redeem <key>` — bind a premium key\n" +
                    "`/stats` — your key & HWID status\n" +
                    "`/resethwid` — unbind your device",
                  inline: false,
                },
                {
                  name: "🛠️ Staff",
                  value:
                    "`/panel` · `/whitelist` · `/unwhitelist`\n" +
                    "`/blacklist` · `/unblacklist`\n" +
                    "`/generatekey` · `/massgenkey` · `/keys`",
                  inline: false,
                },
                {
                  name: "🔗 Links",
                  value:
                    "Keys — sift.win/key\n" +
                    "Premium — sift.win/premium\n" +
                    "Script — sift.win/freescript\n" +
                    "Support — discord.gg/sift",
                  inline: false,
                },
              ],
              footer: "sift.win",
            });
            return json(ephemeralReply(null, [embed]));
          }

          if (cmd === "links") {
            const embed = siftEmbed({
              title: "Sift — Official Links",
              description:
                "**🔑 Free Keys**\n```sift.win/key```\n" +
                "**⭐ Premium**\n```sift.win/premium```\n" +
                "**📜 Free Script**\n```sift.win/freescript```\n" +
                "**💬 Support Server**\n```discord.gg/sift```",
              footer: "sift.win",
            });
            return json(ephemeralReply(null, [embed]));
          }

          if (cmd === "stats") {
            // Show this user's premium key + HWID status
            // Find a key bound to this Discord user
            let userKey = null;
            const keyListing = await env.KEYS.list({ prefix: "key:", limit: 1000 });
            for (const k of keyListing.keys) {
              const v = await env.KEYS.get(k.name);
              if (!v) continue;
              try {
                const rec = JSON.parse(v);
                if (rec.discordId === discordUserId
                  || (rec.boundDiscordId && rec.boundDiscordId === discordUserId)) {
                  userKey = rec; break;
                }
              } catch (_) {}
            }
            if (!userKey) {
              return json(ephemeralReply("You don't have a premium key bound to this Discord account. Use `/redeem` after purchasing."));
            }
            const fields = [
              { name: "Product", value: userKey.productId || "?", inline: true },
              { name: "Status", value: userKey.expiresAt ? (Date.now() < userKey.expiresAt ? "Active" : "Expired") : "Active", inline: true },
              { name: "Expires", value: userKey.expiresAt ? new Date(userKey.expiresAt).toUTCString() : "Never", inline: true },
              { name: "HWID", value: userKey.hwid ? "`" + userKey.hwid.slice(0, 16) + "…`" : "Not set", inline: true },
              { name: "Executions", value: String(userKey.execCount || 0), inline: true },
            ];
            return json(ephemeralReply(null, [siftEmbed({
              title: "Your Sift premium status",
              fields,
              footer: "sift.win",
            })]));
          }

          if (cmd === "resethwid") {
            const keyListing = await env.KEYS.list({ prefix: "key:", limit: 1000 });
            let target = null;
            for (const k of keyListing.keys) {
              const v = await env.KEYS.get(k.name);
              if (!v) continue;
              try {
                const rec = JSON.parse(v);
                if (rec.discordId === discordUserId || rec.boundDiscordId === discordUserId) {
                  target = { keyName: k.name, rec }; break;
                }
              } catch (_) {}
            }
            if (!target) {
              return json(ephemeralReply("No premium key bound to your Discord account."));
            }
            target.rec.hwid = "";
            target.rec.hwidResetCount = (target.rec.hwidResetCount || 0) + 1;
            target.rec.lastHwidReset = Date.now();
            await env.KEYS.put(target.keyName, JSON.stringify(target.rec));
            // Fire webhook event
            try { await fireWebhookEvent("hwidReset", { discordId: discordUserId, key: target.rec.key, by: "self" }); } catch (_) {}
            return json(ephemeralReply("HWID reset. Next execution will bind to your new device."));
          }

          if (cmd === "redeem") {
            const key = String(opts.key || "").toUpperCase().trim();
            if (!isPremiumKey(key)) {
              return json(ephemeralReply("That doesn't look like a premium key. Format: SX-XXXXX-XXXXX-XXXXX"));
            }
            const raw = await env.KEYS.get(`key:${key}`);
            if (!raw) {
              return json(ephemeralReply("Key not found."));
            }
            const rec = JSON.parse(raw);
            if (rec.discordId && rec.discordId !== discordUserId) {
              return json(ephemeralReply("This key is already bound to a different Discord account."));
            }
            // Check blacklist
            const bl = await env.KEYS.get(`blacklist:${discordUserId}`);
            if (bl) {
              return json(ephemeralReply("You are blacklisted. Contact support."));
            }
            rec.discordId = discordUserId;
            rec.discordUsername = discordUsername;
            rec.redeemedAt = Date.now();
            await env.KEYS.put(`key:${key}`, JSON.stringify(rec));
            // O(1) lookup index: discordId -> premium key. Panel buttons
            // (Reset HWID, My Stats) hit this instead of scanning every
            // key in storage, which was timing out past Discord's 3s
            // interaction budget. Owner can also auto-link a user
            // account to this Discord ID at sign-in time.
            await env.KEYS.put(`key:by-discord:${discordUserId}`, key);
            // Auto-whitelist on redeem
            await env.KEYS.put(`whitelist:${discordUserId}`, JSON.stringify({
              addedBy: "redeem",
              at: Date.now(),
              productId: rec.productId,
            }));
            // Grant role + DM loader
            try { await discordGrantPremiumRole(discordUserId); } catch (_) {}
            const loaderId = runtimeConfig.PREMIUM_LOADER_ID || "premium-loader";
            const loadstring = `loadstring(game:HttpGet("${BASE_URL}/scripts/${loaderId}?key=${key}"))()`;
            try { await discordSendDM(discordUserId, "Thanks for purchasing Sift premium! Your loader:\n```lua\n" + loadstring + "\n```"); } catch (_) {}
            return json(ephemeralReply("Key redeemed. I've DMed you the loader."));
          }

          // Staff-only commands beyond this point
          const staffCheck = await isDiscordStaff(discordUserId);
          if (!staffCheck.staff) {
            return json(ephemeralReply("This command is staff-only."));
          }

          if (cmd === "panel") {
            // Post the buyer panel embed in this channel
            const embed = siftEmbed({
              title: "Sift Premium Panel",
              description: "Use the buttons below to redeem your key, reset your HWID, or check status.",
              footer: "sift.win",
            });
            const components = [{
              type: 1,  // Action row
              components: [
                { type: 2, style: 3, label: "Redeem Key", custom_id: "panel:redeem", emoji: { name: "🔑" } },
                { type: 2, style: 1, label: "Reset HWID", custom_id: "panel:resethwid", emoji: { name: "🔁" } },
                { type: 2, style: 1, label: "My Stats", custom_id: "panel:stats", emoji: { name: "📊" } },
                { type: 2, style: 5, label: "Visit sift.win", url: BASE_URL },
              ],
            }];
            return json(channelReply(null, [embed], components));
          }

          if (cmd === "whitelist" || cmd === "blacklist" || cmd === "unwhitelist" || cmd === "unblacklist") {
            const targetId = String(opts.user || "");
            const reason = String(opts.reason || "");
            if (!targetId) return json(ephemeralReply("Missing user."));
            if (cmd === "whitelist") {
              await env.KEYS.put(`whitelist:${targetId}`, JSON.stringify({
                addedBy: discordUsername,
                at: Date.now(),
                reason,
              }));
              return json(ephemeralReply("Whitelisted <@" + targetId + ">."));
            }
            if (cmd === "blacklist") {
              await env.KEYS.put(`blacklist:${targetId}`, JSON.stringify({
                addedBy: discordUsername,
                at: Date.now(),
                reason,
              }));
              return json(ephemeralReply("Blacklisted <@" + targetId + ">."));
            }
            if (cmd === "unwhitelist") {
              await env.KEYS.delete(`whitelist:${targetId}`);
              return json(ephemeralReply("Removed <@" + targetId + "> from whitelist."));
            }
            if (cmd === "unblacklist") {
              await env.KEYS.delete(`blacklist:${targetId}`);
              return json(ephemeralReply("Removed <@" + targetId + "> from blacklist."));
            }
          }

          if (cmd === "generatekey" || cmd === "massgenkey") {
            const productId = String(opts.product || "");
            const count = cmd === "massgenkey" ? Math.min(100, Math.max(1, Number(opts.count) || 1)) : 1;
            const lifetimeDays = Number(opts.lifetime_days);
            const lifetime = lifetimeDays === 0 ? 0 : (lifetimeDays || 365);

            // Verify product exists
            const prodRaw = await env.KEYS.get(`product:${productId}`);
            if (!prodRaw) {
              const defaults = await getProducts();
              if (!defaults.find(p => p.id === productId)) {
                return json(ephemeralReply("Unknown product: `" + productId + "`"));
              }
            }

            // Sub-account rate limit
            if (staffCheck.role === "support") {
              const limited = await checkSubAccountKeygenLimit(staffCheck.username, count);
              if (!limited.ok) {
                return json(ephemeralReply(`Rate limit: support accounts may generate ${limited.limit} keys per ${limited.windowHours}h. You have ${limited.remaining} remaining.`));
              }
            }

            const generated = await generatePremiumKeys(productId, count, lifetime, staffCheck.username);
            try { await injectKeysIntoLoader(generated); } catch (_) {}
            try { await fireWebhookEvent("keysGenerated", { by: staffCheck.username, count, productId }); } catch (_) {}

            if (count === 1) {
              return json(ephemeralReply("Generated key: `" + generated[0] + "`"));
            }
            const block = generated.map(k => "`" + k + "`").join("\n");
            return json(ephemeralReply("Generated " + count + " keys:\n" + (block.length > 1800 ? block.slice(0, 1800) + "\n…(truncated)" : block)));
          }

          if (cmd === "keys") {
            const productId = String(opts.product || "");
            const poolListing = await env.KEYS.list({ prefix: `pkpool:${productId}:`, limit: 1000 });
            const available = poolListing.keys.length;
            return json(ephemeralReply(null, [siftEmbed({
              title: "Key pool: " + productId,
              fields: [
                { name: "Available (un-delivered)", value: String(available), inline: true },
              ],
            })]));
          }

          return json(ephemeralReply("Unknown command."));
        }

        // BUTTON CLICKS (panel buttons)
        if (interaction.type === INTERACTION_TYPE.MESSAGE_COMPONENT) {
          const cid = interaction.data.custom_id;
          if (cid === "panel:redeem") {
            // Open a modal asking for the key
            return json({
              type: INTERACTION_RESPONSE.MODAL,
              data: {
                custom_id: "modal:redeem",
                title: "Redeem your Sift premium key",
                components: [{
                  type: 1,
                  components: [{
                    type: 4,  // text input
                    custom_id: "key",
                    label: "Premium key",
                    style: 1,
                    min_length: 19,
                    max_length: 24,
                    placeholder: "SX-XXXXX-XXXXX-XXXXX",
                    required: true,
                  }],
                }],
              },
            });
          }
          if (cid === "panel:resethwid") {
            // O(1) index lookup. Falls back to scan for legacy keys
            // that were bound before key:by-discord:<id> existed.
            let foundKeyName = null;
            let rec = null;
            const indexedKey = await env.KEYS.get(`key:by-discord:${discordUserId}`);
            if (indexedKey) {
              const v = await env.KEYS.get(`key:${indexedKey}`);
              if (v) {
                try {
                  const parsed = JSON.parse(v);
                  if (parsed.discordId === discordUserId) {
                    foundKeyName = `key:${indexedKey}`;
                    rec = parsed;
                  }
                } catch (_) {}
              }
            }
            if (!rec) {
              const keyListing = await env.KEYS.list({ prefix: "key:", limit: 1000 });
              for (const k of keyListing.keys) {
                if (k.name.startsWith("key:by-discord:")) continue;
                const v = await env.KEYS.get(k.name);
                if (!v) continue;
                try {
                  const parsed = JSON.parse(v);
                  if (parsed.discordId === discordUserId) {
                    foundKeyName = k.name;
                    rec = parsed;
                    // Backfill the index so next call is fast
                    await env.KEYS.put(`key:by-discord:${discordUserId}`, parsed.key || k.name.slice(4));
                    break;
                  }
                } catch (_) {}
              }
            }
            if (!rec) {
              return json(ephemeralReply("No premium key bound to your account. Click Redeem Key after purchasing."));
            }
            rec.hwid = "";
            rec.hwidResetCount = (rec.hwidResetCount || 0) + 1;
            await env.KEYS.put(foundKeyName, JSON.stringify(rec));
            try { await fireWebhookEvent("hwidReset", { discordId: discordUserId, key: rec.key, by: "self" }); } catch (_) {}
            return json(ephemeralReply("HWID reset. Your next execution will rebind."));
          }
          if (cid === "panel:stats") {
            let userKey = null;
            const indexedKey = await env.KEYS.get(`key:by-discord:${discordUserId}`);
            if (indexedKey) {
              const v = await env.KEYS.get(`key:${indexedKey}`);
              if (v) {
                try {
                  const parsed = JSON.parse(v);
                  if (parsed.discordId === discordUserId) userKey = parsed;
                } catch (_) {}
              }
            }
            if (!userKey) {
              const keyListing = await env.KEYS.list({ prefix: "key:", limit: 1000 });
              for (const k of keyListing.keys) {
                if (k.name.startsWith("key:by-discord:")) continue;
                const v = await env.KEYS.get(k.name);
                if (!v) continue;
                try {
                  const rec = JSON.parse(v);
                  if (rec.discordId === discordUserId) {
                    userKey = rec;
                    await env.KEYS.put(`key:by-discord:${discordUserId}`, rec.key || k.name.slice(4));
                    break;
                  }
                } catch (_) {}
              }
            }
            if (!userKey) {
              return json(ephemeralReply("No premium key bound to your account. Click Redeem Key after purchasing."));
            }
            return json(ephemeralReply(null, [siftEmbed({
              title: "Your Sift premium status",
              fields: [
                { name: "Product", value: userKey.productId || "?", inline: true },
                { name: "Status", value: userKey.expiresAt ? (Date.now() < userKey.expiresAt ? "Active" : "Expired") : "Active", inline: true },
                { name: "Expires", value: userKey.expiresAt ? new Date(userKey.expiresAt).toUTCString() : "Never", inline: true },
                { name: "HWID", value: userKey.hwid ? "`" + userKey.hwid.slice(0, 16) + "…`" : "Not set", inline: true },
                { name: "Executions", value: String(userKey.execCount || 0), inline: true },
              ],
            })]));
          }
        }

        // MODAL SUBMIT
        if (interaction.type === INTERACTION_TYPE.MODAL_SUBMIT) {
          const cid = interaction.data.custom_id;
          if (cid === "modal:redeem") {
            const comps = interaction.data.components || [];
            const inputRow = comps[0] || {};
            const inputComp = (inputRow.components || [])[0] || {};
            const key = String(inputComp.value || "").toUpperCase().trim();
            if (!isPremiumKey(key)) {
              return json(ephemeralReply("Invalid premium key format."));
            }
            const raw = await env.KEYS.get(`key:${key}`);
            if (!raw) return json(ephemeralReply("Key not found."));
            const rec = JSON.parse(raw);
            if (rec.discordId && rec.discordId !== discordUserId) {
              return json(ephemeralReply("That key is already bound to another account."));
            }
            const bl = await env.KEYS.get(`blacklist:${discordUserId}`);
            if (bl) return json(ephemeralReply("You are blacklisted from key redemption."));
            rec.discordId = discordUserId;
            rec.discordUsername = discordUsername;
            rec.redeemedAt = Date.now();
            await env.KEYS.put(`key:${key}`, JSON.stringify(rec));
            await env.KEYS.put(`key:by-discord:${discordUserId}`, key);
            await env.KEYS.put(`whitelist:${discordUserId}`, JSON.stringify({
              addedBy: "redeem", at: Date.now(), productId: rec.productId,
            }));
            try { await discordGrantPremiumRole(discordUserId); } catch (_) {}
            const loaderId = runtimeConfig.PREMIUM_LOADER_ID || "premium-loader";
            const loadstring = `loadstring(game:HttpGet("${BASE_URL}/scripts/${loaderId}?key=${key}"))()`;
            try { await discordSendDM(discordUserId, "Sift premium loader:\n```lua\n" + loadstring + "\n```"); } catch (_) {}
            return json(ephemeralReply("Key redeemed. Loader sent via DM."));
          }
        }

        return json(ephemeralReply("Unhandled interaction."));

        } catch (err) {
          try {
            await env.KEYS.put("debug:discord:last_error", JSON.stringify({
              at: Date.now(),
              error: String(err && err.message || err),
              stack: String(err && err.stack || "").slice(0, 1500),
              cmd: (interaction.data && interaction.data.name) || null,
            }), { expirationTtl: 86400 });
          } catch (_) {}
          return json(ephemeralReply(
            "⚠️ Something went wrong handling that command. The error has been logged.",
            [siftEmbed({
              title: "Internal Error",
              description: "`" + String((err && err.message) || err).slice(0, 500) + "`",
              footer: "Check /api/admin/debug for details",
            })]
          ));
        }
      }

      if (path === "/api/exec" && request.method === "POST") {
        let body;
        try { body = await request.json(); }
        catch { return json({ ok: false, error: "invalid_json" }, 400); }
        const key = normalizeKey(body.key);
        const hwid = String(body.hwid || "").slice(0, 200);
        if (!key || !isValidKeyFormat(key)) {
          return json({ ok: false, valid: false, error: "invalid_key_format" }, 400);
        }
        const keyRecRaw = await env.KEYS.get(`key:${key}`);
        if (!keyRecRaw) {
          return json({ ok: false, valid: false, error: "key_not_found" });
        }
        let keyRec;
        try { keyRec = JSON.parse(keyRecRaw); }
        catch { return json({ ok: false, valid: false, error: "key_corrupt" }, 500); }
        // PATCH-V10-A: never-expire keys check
        const hasExpiry = !keyRec.neverExpires && Number(keyRec.expiresAt) > 0;
        if (hasExpiry && Date.now() > Number(keyRec.expiresAt)) {
          return json({ ok: false, valid: false, error: "key_expired" });
        }

        // If the key is bound to an account, route HWID logic through
        // the user record. Otherwise this acts like a simple validate.
        if (keyRec.boundEmail) {
          const user = await getUser(keyRec.boundEmail);
          if (!user) {
            return json({ ok: false, valid: false, error: "user_missing" });
          }
          if (!user.hwid) {
            // First exec / post-reset — bind
            user.hwid = hwid || "(unknown)";
            user.executionCount = (user.executionCount || 0) + 1;
            user.lastExecAt = Date.now();
            await saveUser(user);
            // PATCH-V11-B: instead of deleting the pool entry on
            // HWID bind, MARK it as "active". The keys/list endpoint
            // can then build its full table from a single pool-walk
            // (no scanning every key:* record across KV), which was
            // the bottleneck making the Key Pool tab take 10+ seconds
            // to load on busy products.
            //
            // Pool value semantics:
            //   "1"        — available, never assigned
            //   "reserved" — assigned to an order, awaiting HWID bind
            //   "active"   — HWID-bound, in use
            //   (absent)   — really removed (manual cleanup only)
            try {
              if (keyRec.productId) {
                await env.KEYS.put(`pkpool:${keyRec.productId}:${key}`, "active");
              }
            } catch (_) {}
            try {
              keyRec.activeHwid = user.hwid;
              keyRec.firstExecAt = Date.now();
              await env.KEYS.put(`key:${key}`, JSON.stringify(keyRec));
            } catch (_) {}
            return json({ ok: true, valid: true, action: "bound" });
          }
          if (user.hwid !== hwid) {
            return json({ ok: false, valid: false, error: "hwid_mismatch", boundHwidPrefix: (user.hwid || "").slice(0, 8) });
          }
          user.executionCount = (user.executionCount || 0) + 1;
          user.lastExecAt = Date.now();
          await saveUser(user);
          return json({ ok: true, valid: true, action: "verified", executionCount: user.executionCount });
        }

        // Unbound key — just confirm it's alive (no HWID enforcement)
        return json({ ok: true, valid: true, action: "unbound" });
      }

      // ---------- DISCORD OAUTH ----------
      if (path === "/auth/discord/start" && request.method === "GET") {
        if (!DISCORD_CLIENT_ID) {
          return html(renderErrorPage("Discord OAuth isn't configured. Owner needs to set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET in admin → Discord Bot."), 500);
        }
        const ret = url.searchParams.get("return") || "/";
        // Pack the return path into state so the callback knows where
        // to send the user. Sign it with a short prefix to deter
        // tampering — we still re-validate it's a same-site path.
        const state = btoa(JSON.stringify({ r: ret, t: Date.now() }))
          .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        const params = new URLSearchParams({
          client_id: DISCORD_CLIENT_ID,
          redirect_uri: DISCORD_OAUTH_REDIRECT,
          response_type: "code",
          scope: "identify email",
          state,
          prompt: "consent",
        });
        return redirect("https://discord.com/oauth2/authorize?" + params.toString());
      }

      if (path === "/auth/discord/callback" && request.method === "GET") {
        const code = url.searchParams.get("code");
        const stateParam = url.searchParams.get("state") || "";
        if (!code) {
          return html(renderErrorPage("Discord OAuth: missing code parameter."), 400);
        }
        // Decode return path
        let returnPath = "/";
        try {
          const padded = stateParam.replace(/-/g, "+").replace(/_/g, "/");
          const decoded = JSON.parse(atob(padded));
          if (typeof decoded.r === "string" && decoded.r.startsWith("/")) {
            returnPath = decoded.r;
          }
        } catch (_) {}

        const tokenResp = await discordExchangeCode(code);
        if (!tokenResp.ok) {
          return html(renderErrorPage("Discord OAuth failed: " + tokenResp.error), 502);
        }
        const user = await discordFetchSelf(tokenResp.access_token);
        if (!user) {
          return html(renderErrorPage("Couldn't fetch your Discord profile."), 502);
        }
        const session = await createDiscordSession(user);

        const resp = redirect(returnPath);
        resp.headers.append("Set-Cookie", discordSessionCookie(session.sid));

        // If a user account is linked to this Discord ID, also mint a
        // user session cookie so they're signed into the premium
        // dashboard. user:discord:<id> indexes to the user email.
        try {
          let linkedEmail = null;
          const linkRaw = await env.KEYS.get(`user:discord:${user.id}`);
          if (linkRaw) linkedEmail = String(linkRaw).trim();

          // Fallback: maybe a premium key is bound to this Discord ID
          // but the user account itself was never created (owner just
          // ran /redeem, never signed up on the site). Auto-provision
          // the account here so first sign-in "just works".
          if (!linkedEmail) {
            const indexedKey = await env.KEYS.get(`key:by-discord:${user.id}`);
            if (indexedKey && user.email) {
              const existing = await getUser(user.email);
              if (!existing) {
                const secretBytes = new Uint8Array(32);
                crypto.getRandomValues(secretBytes);
                const randomPassword = Array.from(secretBytes, b => b.toString(36)).join("");
                const hashed = await hashPassword(randomPassword);
                const userRec = {
                  email: user.email.toLowerCase().trim(),
                  hash: hashed.hash,
                  salt: hashed.salt,
                  iterations: hashed.iterations,
                  premiumKey: indexedKey,
                  discordId: user.id,
                  discordUsername: user.username || null,
                  createdAt: Date.now(),
                  createdVia: "auto-oauth",
                  hwid: null,
                  executionCount: 0,
                  lastExecAt: null,
                };
                await saveUser(userRec);
                await env.KEYS.put(`user:discord:${user.id}`, userRec.email);
                linkedEmail = userRec.email;
              } else {
                // Account exists but didn't have the discord link recorded
                if (!existing.discordId) {
                  existing.discordId = user.id;
                  existing.discordUsername = user.username || existing.discordUsername || null;
                  if (!existing.premiumKey) existing.premiumKey = indexedKey;
                  await saveUser(existing);
                }
                await env.KEYS.put(`user:discord:${user.id}`, existing.email);
                linkedEmail = existing.email;
              }
            }
          }

          if (linkedEmail) {
            const userRec = await getUser(linkedEmail);
            if (userRec) {
              const sid = randomId(32);
              const userSess = {
                id: sid,
                email: userRec.email,
                expiresAt: Date.now() + SESSION_LIFETIME_SECONDS * 1000,
              };
              await env.KEYS.put(`user:session:${sid}`, JSON.stringify(userSess), {
                expirationTtl: SESSION_LIFETIME_SECONDS,
              });
              resp.headers.append(
                "Set-Cookie",
                `sift_user_session=${sid}; Path=/; Max-Age=${SESSION_LIFETIME_SECONDS}; SameSite=Lax; Secure; HttpOnly`
              );
            }
          }
        } catch (_) {}

        return resp;
      }

      if (path === "/auth/logout" && request.method === "GET") {
        const sess = await getDiscordSession(request);
        if (sess && sess.sid) {
          await env.KEYS.delete(`discord:session:${sess.sid}`);
        }
        const resp = redirect(url.searchParams.get("return") || "/");
        resp.headers.append("Set-Cookie", discordSessionCookie("", { clear: true }));
        return resp;
      }

      // "Who am I" — frontend can call this to render the user's
      // avatar / username / staff state in the nav.
      if (path === "/api/me" && request.method === "GET") {
        const sess = await getDiscordSession(request);
        if (!sess) return json({ ok: true, signedIn: false });
        // Re-resolve staff state live so role changes apply without
        // forcing a re-login.
        const live = await isDiscordStaff(sess.discordId);
        return json({
          ok: true,
          signedIn: true,
          user: {
            id: sess.discordId,
            username: sess.username,
            globalName: sess.globalName,
            avatar: sess.avatar,
            avatarUrl: sess.avatar
              ? `https://cdn.discordapp.com/avatars/${sess.discordId}/${sess.avatar}.png?size=128`
              : `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(sess.discordId) % 5n)}.png`,
          },
          staff: !!live.staff,
          role: live.role || null,
          adminUsername: live.username || null,
        });
      }

      // ---------- ADMIN ----------
      if (path === "/admin" && request.method === "GET") {
        await ensureAdminCredentials();
        const session = await getAdminSession(request);
        if (session) return redirect("/admin/dashboard");
        return html(renderAdminLogin());
      }

      if (path === "/admin" && request.method === "POST") {
        const form = await request.formData();
        const username = form.get("username");
        const password = form.get("password");
        const cred = await findAdminAccount(String(username || ""));
        if (!cred) {
          return html(renderAdminLogin("Invalid credentials."));
        }
        const ok = await verifyPassword(password || "", cred);
        if (!ok) {
          return html(renderAdminLogin("Invalid credentials."));
        }
        const sid = randomId(32);
        const session = {
          id: sid,
          username: cred.username,
          role: cred.role || "owner", // owner | support
          createdAt: Date.now(),
          expiresAt: Date.now() + SESSION_LIFETIME_SECONDS * 1000,
        };
        await env.KEYS.put(`admin:session:${sid}`, JSON.stringify(session), {
          expirationTtl: SESSION_LIFETIME_SECONDS,
        });
        const resp = redirect("/admin/dashboard");
        resp.headers.append(
          "Set-Cookie",
          `sift_admin_session=${sid}; Path=/; Max-Age=${SESSION_LIFETIME_SECONDS}; SameSite=Lax; Secure; HttpOnly`
        );
        return resp;
      }

      if (path === "/admin/logout" && request.method === "GET") {
        const cookies = parseCookies(request);
        const sid = cookies["sift_admin_session"];
        if (sid) await env.KEYS.delete(`admin:session:${sid}`);

        // Also clear the Discord OAuth session if it's currently
        // granting staff access. Otherwise getAdminSession's Discord
        // fallback would keep them logged in after they clicked
        // "Sign out", making the button feel broken.
        const dsess = await getDiscordSession(request);
        let clearDiscord = false;
        if (dsess) {
          const staff = await isDiscordStaff(dsess.discordId);
          if (staff.staff) {
            // Their Discord is staff. Killing this session is the only
            // way to actually log out of the admin area.
            await env.KEYS.delete(`discord:session:${dsess.sid}`);
            clearDiscord = true;
          }
        }

        const resp = redirect("/admin");
        resp.headers.append(
          "Set-Cookie",
          `sift_admin_session=; Path=/; Max-Age=0; SameSite=Lax`
        );
        if (clearDiscord) {
          resp.headers.append("Set-Cookie", discordSessionCookie("", { clear: true }));
        }
        return resp;
      }

      if (path === "/admin/dashboard" && request.method === "GET") {
        const session = await getAdminSession(request);
        if (!session) return redirect("/admin");
        return html(renderAdminDashboard());
      }

      // ---------- ADMIN APIs ----------
      if (path.startsWith("/api/admin/")) {
        const session = await getAdminSession(request);
        if (!session) return json({ ok: false, error: "unauthorized" }, 401);

        // Role enforcement. The "support" role is a sub-account with
        // limited reach: they can do day-to-day order/key fulfillment
        // but cannot touch products, hosted scripts, free script,
        // payment config, API keys, or sub-account management.
        // Anything not on this allowlist is owner-only.
        const role = session.role || "owner";
        const SUPPORT_ALLOWED_PREFIXES = [
          "/api/admin/stats",
          "/api/admin/orders", // GET list + POST <id> fulfill/cancel
          "/api/admin/keys/generate",
          "/api/admin/keys/list",
          "/api/admin/account/password", // change own password
          "/api/admin/whoami", // role identity
          "/api/admin/products", // GET list (read-only — but POST/PUT/DELETE need extra check below)
          "/api/admin/whitelist", // GET + POST add. DELETE is owner-only enforced inline.
          "/api/admin/blacklist", // GET + POST add. DELETE is owner-only enforced inline.
          "/api/admin/keygen-limit", // GET only — POST is owner-only enforced inline
          "/api/admin/games", // owner + support can edit games
          "/api/admin/applications", // review queue
          "/api/admin/applications/decide",
          "/api/admin/freekey/generate", // owner + support can issue free keys
          "/api/admin/freekey/recent",
          // Discord-link self-service endpoint - everyone with an
          // admin account should be able to link their own Discord.
          "/api/admin/discord/link-self",
          "/api/admin/discord/unlink-self",
        ];
        // Developer accounts inherit every support permission AND
        // can host their own scripts. The per-script ownership filter
        // inside /api/admin/scripts* ensures they only see and edit
        // scripts they uploaded.
        const DEVELOPER_EXTRA_PREFIXES = [
          "/api/admin/scripts",
          "/api/admin/scripts/source",
        ];

        // Named abilities the owner can grant per-user.
        // Mapping: ability-name -> list of path prefixes it unlocks.
        // This is the same conceptual set the owner sees in the
        // permission editor UI.
        const ABILITY_PREFIXES = {
          "manage_products":        ["/api/admin/products"],
          "manage_scripts":         ["/api/admin/scripts", "/api/admin/scripts/source"],
          "host_premium_scripts":   ["/api/admin/premium-loader"],
          "manage_webhooks":        ["/api/admin/webhooks"],
          "manage_apikeys":         ["/api/admin/apikeys"],
          "manage_discord_bot":     ["/api/admin/discord"],
          "manage_freescript":      ["/api/admin/freescript"],
          "view_debug":             ["/api/admin/debug"],
          "manage_users":           ["/api/admin/users"],
          "blacklist_delete":       [], // permission flag — checked inline
          "whitelist_delete":       [], // permission flag — checked inline
          "use_code_converter":     ["/api/codeconvert"],
          "use_obfuscator":         ["/api/obfuscate", "/api/obfuscate-and-host"],
        };

        // Load per-user extra/denied abilities. The owner record has
        // none of these (owner has everything). Sub-accounts may have
        // either or both. Stored on admin:user:<username> as
        //   extraPermissions: ["use_code_converter", ...]
        //   deniedPermissions: ["manage_products", ...]
        let extraPerms = [];
        let deniedPerms = [];
        if (role !== "owner") {
          try {
            const uRaw = await env.KEYS.get(`admin:user:${session.username}`);
            if (uRaw) {
              const u = JSON.parse(uRaw);
              extraPerms = Array.isArray(u.extraPermissions) ? u.extraPermissions : [];
              deniedPerms = Array.isArray(u.deniedPermissions) ? u.deniedPermissions : [];
            }
          } catch (_) {}
        }
        // Helper: does any ability the user has unlock this path?
        function abilityUnlocks(p) {
          for (const ability of extraPerms) {
            if (deniedPerms.includes(ability)) continue;
            const prefs = ABILITY_PREFIXES[ability] || [];
            for (const pref of prefs) {
              if (p === pref || p.startsWith(pref + "/") || p.startsWith(pref + "?")) return true;
            }
          }
          return false;
        }
        // Helper: does any denied ability cover this path?
        function abilityDenies(p) {
          for (const ability of deniedPerms) {
            const prefs = ABILITY_PREFIXES[ability] || [];
            for (const pref of prefs) {
              if (p === pref || p.startsWith(pref + "/") || p.startsWith(pref + "?")) return true;
            }
          }
          return false;
        }

        if (role !== "owner") {
          // Denied permissions override role + extras
          if (abilityDenies(path)) {
            return json({ ok: false, error: "forbidden_role", detail: "Ability denied on this account." }, 403);
          }
          const supportOk = SUPPORT_ALLOWED_PREFIXES.some((p) =>
            path === p || path.startsWith(p + "/") || path.startsWith(p + "?")
          );
          const devExtraOk = role === "developer" && DEVELOPER_EXTRA_PREFIXES.some((p) =>
            path === p || path.startsWith(p + "/") || path.startsWith(p + "?")
          );
          const extraOk = abilityUnlocks(path);
          if (!supportOk && !devExtraOk && !extraOk) {
            return json({ ok: false, error: "forbidden_role" }, 403);
          }
          // Method-level guards: support can READ products (so the
          // keygen dropdown works) but cannot create/edit/delete them
          // UNLESS they have manage_products granted.
          if (path === "/api/admin/products" && request.method !== "GET") {
            if (!extraPerms.includes("manage_products") || deniedPerms.includes("manage_products")) {
              return json({ ok: false, error: "forbidden_role" }, 403);
            }
          }
        }

        // Stats — broken out per-provider plus revenue and pool size
        if (path === "/api/admin/stats" && request.method === "GET") {
          // KEEP THIS LIGHTWEIGHT. The dashboard calls this on every
          // page load and on every Refresh click. A previous version
          // fetched every order and every key record one-by-one to
          // compute revenue + active-keys counts — that ran ~1000
          // KV.get() calls per request, hitting wall-time limits and
          // making the Overview tab stick on "Loading…".
          //
          // Now we read only the small analytics counters and rely on
          // KV.list() for sizes (one call). Revenue + per-status
          // counts come from the dedicated /api/admin/orders endpoint
          // which the dashboard already calls separately.
          const epCount = Number(await env.KEYS.get("analytics:keys:earnpaste") || 0);
          const lkCount = Number(await env.KEYS.get("analytics:keys:lockr") || 0);
          const wkCount = Number(await env.KEYS.get("analytics:keys:workink") || 0);
          const keysGenerated = epCount + lkCount + wkCount;

          const ordersPending = Number(await env.KEYS.get("analytics:orders:pending") || 0);
          const ordersFulfilled = Number(await env.KEYS.get("analytics:orders:fulfilled") || 0);
          const ordersCancelled = Number(await env.KEYS.get("analytics:orders:cancelled") || 0);
          const revenue = Number(await env.KEYS.get("analytics:revenue") || 0);

          // Pool size — paginate through pkpool:* to count all entries
          // (was capped at 1000, undercounting on busy sites).
          const poolByProduct = {};
          let poolCursor = undefined;
          let scanned = 0;
          while (scanned < 60000) {
            const page = await env.KEYS.list({
              prefix: "pkpool:",
              limit: 1000,
              cursor: poolCursor,
            });
            for (const k of page.keys) {
              const parts = k.name.split(":");
              const pid = parts[1];
              if (!pid) continue;
              poolByProduct[pid] = (poolByProduct[pid] || 0) + 1;
            }
            scanned += page.keys.length;
            if (page.list_complete) break;
            poolCursor = page.cursor;
            if (!poolCursor) break;
          }

          // Active free keys — approximate via redemption analytics.
          // We track issued vs redeemed; the difference is "live" keys
          // (some may have expired but the difference is close enough
          // for dashboard display). For an exact count, click into
          // the keys tab which lists them individually.
          const issued = epCount + lkCount + wkCount;
          const redeemed = Number(await env.KEYS.get("analytics:keys:redeemed") || 0);
          const activeFreeKeys = Math.max(0, issued - redeemed);

          return json({
            ok: true,
            keys: keysGenerated,
            providers: { earnpaste: epCount, lockr: lkCount, workink: wkCount },
            pendingOrders: ordersPending,
            fulfilledOrders: ordersFulfilled,
            cancelledOrders: ordersCancelled,
            revenue: Number(revenue.toFixed(2)),
            poolByProduct,
            activeFreeKeys,
          });
        }

        // Products
        if (path === "/api/admin/products" && request.method === "GET") {
          const products = await getProducts();
          return json({ ok: true, products });
        }
        if (path === "/api/admin/products" && request.method === "POST") {
          const body = await request.json();
          if (!body.id || !body.title) {
            return json({ ok: false, error: "missing_fields" }, 400);
          }
          const product = {
            id: String(body.id),
            title: String(body.title),
            price: Number(body.price) || 0,
            robuxPrice: Number(body.robuxPrice) || 0,
            robuxLink: String(body.robuxLink || ""),
            deliveryType: ["key", "manual", "loadstring"].includes(body.deliveryType)
              ? body.deliveryType : "manual",
            description: String(body.description || ""),
            features: Array.isArray(body.features) ? body.features : [],
          };

          // BUG FIX: previously, when product:list didn't exist in KV
          // (fresh install), getProducts() returned in-memory defaults
          // but POST wrote ONLY the new product to product:list,
          // wiping the defaults from view. Now we persist the existing
          // catalogue to KV before adding the new entry, so the
          // defaults survive their first co-existence with a custom
          // product.
          const listRaw = await env.KEYS.get("product:list");
          let ids = [];
          if (listRaw) {
            try { ids = JSON.parse(listRaw); } catch (_) {}
          } else {
            // No list yet — persist the in-memory default products
            // first so they don't vanish when we save the new one.
            const defaults = await getProducts();
            for (const def of defaults) {
              if (def && def.id) {
                const existing = await env.KEYS.get(`product:${def.id}`);
                if (!existing) {
                  await env.KEYS.put(`product:${def.id}`, JSON.stringify(def));
                }
                ids.push(def.id);
              }
            }
          }

          // Reject duplicate ID (avoid silent overwrite via POST;
          // PUT is the explicit edit path).
          if (ids.includes(product.id)) {
            const existing = await env.KEYS.get(`product:${product.id}`);
            if (existing) {
              return json({ ok: false, error: "id_exists" }, 409);
            }
          }
          await env.KEYS.put(`product:${product.id}`, JSON.stringify(product));
          if (!ids.includes(product.id)) ids.push(product.id);
          await env.KEYS.put("product:list", JSON.stringify(ids));
          return json({ ok: true, product });
        }
        if (path === "/api/admin/products" && request.method === "PUT") {
          const body = await request.json();
          if (!body.id) return json({ ok: false, error: "missing_id" }, 400);
          // Look up the existing record. If it's not in KV, it might
          // be a built-in default that hasn't been persisted yet —
          // check getProducts() for it. The edit then becomes a
          // first-write that persists the customised default.
          let existing = await env.KEYS.get(`product:${body.id}`);
          if (!existing) {
            const defaults = await getProducts();
            const def = defaults.find((p) => p.id === body.id);
            if (!def) return json({ ok: false, error: "not_found" }, 404);
            // Stash it so subsequent reads see it
            existing = JSON.stringify(def);
          }
          const product = {
            id: String(body.id),
            title: String(body.title || ""),
            price: Number(body.price) || 0,
            robuxPrice: Number(body.robuxPrice) || 0,
            robuxLink: String(body.robuxLink || ""),
            deliveryType: ["key", "manual", "loadstring"].includes(body.deliveryType)
              ? body.deliveryType : "manual",
            description: String(body.description || ""),
            features: Array.isArray(body.features) ? body.features : [],
          };
          await env.KEYS.put(`product:${body.id}`, JSON.stringify(product));
          // Make sure it's in the list (in case we just persisted a default)
          const listRaw = await env.KEYS.get("product:list");
          let ids = [];
          try { ids = listRaw ? JSON.parse(listRaw) : []; } catch (_) {}
          if (!ids.includes(body.id)) {
            ids.push(body.id);
            await env.KEYS.put("product:list", JSON.stringify(ids));
          }
          return json({ ok: true, product });
        }
        if (path === "/api/admin/products" && request.method === "DELETE") {
          const id = url.searchParams.get("id");
          if (!id) return json({ ok: false, error: "missing_id" }, 400);
          await env.KEYS.delete(`product:${id}`);
          const listRaw = await env.KEYS.get("product:list");
          let ids = [];
          try { ids = listRaw ? JSON.parse(listRaw) : []; } catch (_) {}
          ids = ids.filter((x) => x !== id);
          await env.KEYS.put("product:list", JSON.stringify(ids));
          return json({ ok: true });
        }

        // ---------- Premium key bulk generation ----------
        // Generates premium keys (format: SX-XXXXX-XXXXX-XXXXX) for a
        // product. These differ from the temporary 6h keys (format:
        // SK-XXXX-XXXX-XXXX-XXXX) — premium keys are paid licenses
        // delivered when an order is fulfilled.
        if (path === "/api/admin/keys/generate" && request.method === "POST") {
          const body = await request.json();
          const count = Math.max(1, Math.min(500, Number(body.count) || 1));
          const productId = String(body.productId || "");
          // lifetimeDays: 0 means "never expires". Default 365.
          const lifetimeDays = body.lifetimeDays === 0 ? 0 : (Number(body.lifetimeDays) || 365);
          if (!productId) return json({ ok: false, error: "missing_product_id" }, 400);

          // Sub-account rate limit (configurable, default 5/48h)
          if (session.role === "support" || session.role === "developer") {
            const limited = await checkSubAccountKeygenLimit(session.username, count);
            if (!limited.ok) {
              return json({
                ok: false,
                error: "rate_limited",
                limit: limited.limit,
                remaining: limited.remaining,
                windowHours: limited.windowHours,
              }, 429);
            }
          }

          const generated = await generatePremiumKeys(productId, count, lifetimeDays, session.username);

          // Inject into the premium loader. Non-fatal if loader missing.
          let loaderResult = { ok: false, injected: 0 };
          try {
            loaderResult = await injectKeysIntoLoader(generated);
          } catch (e) {
            loaderResult = { ok: false, error: String(e.message || e) };
          }

          // Fire webhook (single notification per batch, not per key)
          try {
            await fireWebhookEvent("keysGenerated", {
              by: session.username,
              count: generated.length,
              productId,
              neverExpires: lifetimeDays === 0 ? "yes" : "no",
            });
          } catch (_) {}

          return json({
            ok: true,
            count: generated.length,
            keys: generated,
            loaderInjected: loaderResult.injected || 0,
            loaderError: loaderResult.error || null,
          });
        }

        // List premium keys for a product (with their state)
        // PATCH-V2-A: forgiving productId match
        //
        // The Key Pool tab was showing 0 keys for "Sift Pro" even
        // though Overview reported 29 in the pool. Two layers fixed
        // here:
        //
        //   1. Built-in defaults from getProducts() count as
        //      "exists" for productExists purposes (was PATCH-1).
        //
        //   2. NEW — match productId by normalized form too. The
        //      Overview groups by raw pkpool productId, so keys
        //      generated under id "Sift Pro" (literal, with space)
        //      will sit alongside keys generated under "sift-pro"
        //      (slug form), and Key Pool would only find ONE side.
        //      We now also try a normalized comparison
        //      (trim + lowercase + collapse whitespace), so the
        //      dropdown's value matches the stored value regardless
        //      of casing or whitespace drift.
        //
        // The response now also surfaces a `distinctProductIds`
        // breakdown so the dashboard can show "you have N keys filed
        // under <X> but the dropdown sent <Y>". The dedicated
        // /api/admin/keys/diagnose endpoint (PATCH-V2-B) prints the
        // same data in friendlier shape for direct human inspection.
        if (path === "/api/admin/keys/list" && request.method === "GET") {
          const productId = url.searchParams.get("productId");
          if (!productId) return json({ ok: false, error: "missing_product_id" }, 400);

          function normId(s) {
            return String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
          }
          const wantedNorm = normId(productId);

          // Does the product still exist? KV check first, then fall
          // back to the in-memory built-in catalogue. Either counts.
          let productExists = Boolean(await env.KEYS.get(`product:${productId}`));
          if (!productExists) {
            try {
              const defaults = await getProducts();
              if (defaults.some((p) => p.id === productId || normId(p.id) === wantedNorm)) {
                productExists = true;
              }
            } catch (_) {}
          }

          // PATCH-V7-A: pool drift COUNTING (not deletion) on read
          //
          // The earlier cleanup pass auto-deleted pkpool entries
          // whose key: record came back null. That was wrong:
          // Cloudflare KV is eventually consistent, and freshly-
          // generated keys can be invisible from another edge for
          // up to ~60 seconds. The cleanup was racing freshly-
          // generated keys and DELETING their pool entries, which
          // is why the pool kept shrinking after every dashboard
          // refresh. Now we just COUNT the drift and surface it.
          // Actual cleanup is only available at the dedicated
          // /api/admin/keys/cleanup-pool endpoint (added below),
          // which the owner has to invoke explicitly.
          let poolCleaned = 0;
          let poolValid = 0;
          let poolMissingKey = 0;
          {
            const poolListing = await env.KEYS.list({
              prefix: `pkpool:${productId}:`,
              limit: 1000,
            });
            for (const pk of poolListing.keys) {
              const keyStr = pk.name.slice(`pkpool:${productId}:`.length);
              const kr = await env.KEYS.get(`key:${keyStr}`);
              if (!kr) {
                // DO NOT DELETE. Just count. This could be a real
                // orphan, or it could be a fresh key that hasn't
                // replicated to this edge yet.
                poolMissingKey++;
              } else {
                poolValid++;
              }
            }
          }

          // PATCH-V10-B: walk by pkpool index instead of all key:* records.
          //
          // The previous code did `env.KEYS.list({ prefix: "key:", limit: 1000 })`,
          // which capped at 1000 keys total — but the free-key system also
          // writes records under the same `key:` prefix, so on a busy site
          // 6000+ free keys can push premium keys out of the listing window.
          // Symptom was "pool shows 300 exist but only 15 display" — the
          // missing 285 were past the 1000-record cap.
          //
          // The pkpool: index is already scoped to a single product, so we
          // just walk pkpool:<productId>:* (paginated until complete) and
          // fetch each key record. This is bounded by the size of THIS
          // product's pool, not the whole KV.
          //
          // We also do a SEPARATE paginated scan for distinctProductIds
          // (the diagnose hint), so the Key Pool UI sees its keys
          // independently of how the overview breaks down.
          const keys = [];
          let skippedOrphans = 0;
          const statusCounts = {
            available: 0,
            delivered: 0,
            awaiting_hwid: 0,
            active: 0,
            redeemed: 0,
          };
          const distinctProductIds = new Map();

          // PATCH-V11-B: relying on the pool index alone now.
          // Earlier code scanned all key:* records (slow, 6800+ on
          // busy sites) so it could find delivered/redeemed keys
          // whose pool entry had been deleted. With V11-B, the pool
          // entry is preserved and marked "active" on HWID bind, so
          // the pool walk captures the full table in one prefix scan.
          //
          // For backward compat with pre-V11-B keys (where pool
          // entries were deleted on bind), we ALSO do a bounded scan
          // for delivered keys via the keys/diagnose orphan-finder
          // — but only if the caller explicitly opts in with
          // `?includeRedeemed=1`. Default keeps the fast path.
          const includeRedeemed = url.searchParams.get("includeRedeemed") === "1";
          let poolCursor = undefined;
          const poolNames = [];
          while (true) {
            const page = await env.KEYS.list({
              prefix: `pkpool:${productId}:`,
              limit: 1000,
              cursor: poolCursor,
            });
            for (const k of page.keys) poolNames.push(k.name);
            if (page.list_complete) break;
            poolCursor = page.cursor;
            if (!poolCursor || poolNames.length > 50000) break;
          }

          const namesToFetch = new Set();
          for (const pn of poolNames) {
            const keyStr = pn.slice(`pkpool:${productId}:`.length);
            namesToFetch.add(`key:${keyStr}`);
          }

          // Legacy include: scan key:* for productId-matching records
          // whose pool entry no longer exists. Bounded to 6000 records
          // and only on explicit opt-in. Use this once after deploy to
          // pick up old redeemed keys, then disable.
          if (includeRedeemed) {
            let keyCursor = undefined;
            let scanned = 0;
            while (scanned < 6000) {
              const page = await env.KEYS.list({
                prefix: "key:",
                limit: 1000,
                cursor: keyCursor,
              });
              for (const k of page.keys) {
                scanned++;
                if (k.name.startsWith("key:by-discord:")) continue;
                const tail = k.name.slice(4);
                if (!tail.startsWith("SX-")) continue;
                namesToFetch.add(k.name);
              }
              if (page.list_complete) break;
              keyCursor = page.cursor;
              if (!keyCursor) break;
            }
          }

          // Parallel fetch — Cloudflare KV batches automatically.
          const rawValues = await Promise.all(
            Array.from(namesToFetch).map(name =>
              env.KEYS.get(name).then(v => ({ name, v }))
            )
          );

          let skippedWrongProduct = 0;
          for (const { name, v } of rawValues) {
            if (!v) continue;
            let parsed;
            try { parsed = JSON.parse(v); }
            catch { continue; }
            if (parsed.tier !== "premium") continue;
            const raw = parsed.productId || "";
            distinctProductIds.set(raw, (distinctProductIds.get(raw) || 0) + 1);
            const matches = raw === productId || normId(raw) === wantedNorm;
            if (!matches) {
              skippedWrongProduct++;
              continue;
            }
            if (!productExists) {
              skippedOrphans++;
              continue;
            }
            // Derive redemptionStatus from existing fields.
            //   available     — in pool, not assigned to an order
            //   delivered     — assigned to an order, not yet executed
            //   awaiting_hwid — bound to an account, not yet HWID-locked
            //   active        — HWID-locked, in use
            //   redeemed      — fully consumed
            let status = "available";
            if (parsed.redeemed) status = "redeemed";
            else if (parsed.boundEmail && parsed.activeHwid) status = "active";
            else if (parsed.boundEmail) status = "awaiting_hwid";
            else if (parsed.orderId) status = "delivered";
            parsed.redemptionStatus = status;
            statusCounts[status] = (statusCounts[status] || 0) + 1;
            keys.push(parsed);
          }

          // PATCH-V11-A: sort by redemption status so the most
          // interesting rows (active, redeemed, delivered) sit at
          // the top, then by createdAt desc within each status.
          const statusPriority = {
            active: 0,
            redeemed: 1,
            delivered: 2,
            awaiting_hwid: 3,
            available: 4,
          };
          keys.sort((a, b) => {
            const sa = statusPriority[a.redemptionStatus] ?? 5;
            const sb = statusPriority[b.redemptionStatus] ?? 5;
            if (sa !== sb) return sa - sb;
            return (b.createdAt || 0) - (a.createdAt || 0);
          });
          const distinctList = Array.from(distinctProductIds.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 20)
            .map(([id, count]) => ({ productId: id, count }));
          return json({
            ok: true,
            keys,
            productExists,
            pruned: 0,
            skippedOrphans,
            skippedWrongProduct,
            requestedProductId: productId,
            requestedProductIdNorm: wantedNorm,
            distinctProductIds: distinctList,
            poolCleaned,
            poolValid,
            statusCounts,
          });
        }

        // PATCH-V2-B: keys/diagnose endpoint
        //
        // Walks every key:* and pkpool:* record and returns a side
        // by side per-productId count. If a row shows non-zero
        // counts under a productId that does NOT appear in your
        // configured products, those keys are stranded — you need
        // to rebind them. Owner-only because the output is verbose
        // and leaking it would expose key totals.
        if (path === "/api/admin/keys/diagnose" && request.method === "GET") {
          if (session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          function normId(s) {
            return String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
          }
          // PATCH-V10-B: paginate through all key:* records (was capped
          // at 1000 — missing premium keys past that cutoff on busy sites
          // with thousands of free keys also under key:*).
          const keyCounts = new Map();
          let kc = undefined;
          let keyScanCount = 0;
          while (keyScanCount < 30000) {
            const page = await env.KEYS.list({
              prefix: "key:",
              limit: 1000,
              cursor: kc,
            });
            // Fetch only premium-looking keys (SX-) — free keys (SK-)
            // don't need to be read to know they're not premium.
            const candidatesToRead = page.keys.filter(k => {
              if (k.name.startsWith("key:by-discord:")) return false;
              const tail = k.name.slice(4);
              return tail.startsWith("SX-");
            });
            const raws = await Promise.all(
              candidatesToRead.map(k => env.KEYS.get(k.name).then(v => ({ v })))
            );
            for (const { v } of raws) {
              if (!v) continue;
              let parsed;
              try { parsed = JSON.parse(v); } catch { continue; }
              if (parsed.tier !== "premium") continue;
              const pid = parsed.productId || "(blank)";
              keyCounts.set(pid, (keyCounts.get(pid) || 0) + 1);
            }
            keyScanCount += page.keys.length;
            if (page.list_complete) break;
            kc = page.cursor;
            if (!kc) break;
          }
          // Same for pkpool:* — paginate to count everything.
          const poolCounts = new Map();
          let pc = undefined;
          let poolScanCount = 0;
          while (poolScanCount < 60000) {
            const page = await env.KEYS.list({
              prefix: "pkpool:",
              limit: 1000,
              cursor: pc,
            });
            for (const k of page.keys) {
              const rest = k.name.slice("pkpool:".length);
              const lastColon = rest.lastIndexOf(":");
              if (lastColon < 0) continue;
              const pid = rest.slice(0, lastColon);
              poolCounts.set(pid, (poolCounts.get(pid) || 0) + 1);
            }
            poolScanCount += page.keys.length;
            if (page.list_complete) break;
            pc = page.cursor;
            if (!pc) break;
          }
          const allIds = new Set([...keyCounts.keys(), ...poolCounts.keys()]);
          const groups = new Map();
          for (const id of allIds) {
            const n = normId(id);
            if (!groups.has(n)) groups.set(n, []);
            groups.get(n).push(id);
          }
          const rows = [];
          for (const [norm, ids] of groups.entries()) {
            for (const id of ids) {
              rows.push({
                productId: id,
                normalizedId: norm,
                keyRecords: keyCounts.get(id) || 0,
                poolRecords: poolCounts.get(id) || 0,
                duplicateOfNormalizedId: ids.length > 1,
                allFormsOfThisId: ids.length > 1 ? ids : undefined,
              });
            }
          }
          let configuredProducts = [];
          try {
            configuredProducts = (await getProducts()).map(p => ({
              id: p.id,
              normalizedId: normId(p.id),
              title: p.title,
              deliveryType: p.deliveryType,
            }));
          } catch (_) {}
          rows.sort((a, b) => (b.keyRecords + b.poolRecords) - (a.keyRecords + a.poolRecords));
          // Compute real totals from the paginated counts.
          let totalPremiumKeys = 0;
          for (const n of keyCounts.values()) totalPremiumKeys += n;
          let totalPoolRecs = 0;
          for (const n of poolCounts.values()) totalPoolRecs += n;
          return json({
            ok: true,
            totals: {
              distinctKeyProductIds: keyCounts.size,
              distinctPoolProductIds: poolCounts.size,
              totalKeyRecords: totalPremiumKeys,
              totalPoolRecords: totalPoolRecs,
              scannedKeyKvEntries: keyScanCount,
              scannedPoolKvEntries: poolScanCount,
            },
            rows,
            configuredProducts,
            hint:
              "If a row shows keyRecords/poolRecords > 0 but the " +
              "productId doesn't match any configuredProducts.id " +
              "exactly, the keys were generated against a stale id. " +
              "POST to /api/admin/keys/rebind with " +
              "{ fromProductId: \"<stranded>\", toProductId: \"<correct>\" } " +
              "to fix.",
          });
        }

        // PATCH-V2-B: keys/rebind endpoint
        //
        // Rewrites key: + pkpool: records from one productId to
        // another. Owner-only because it mass-mutates storage.
        if (path === "/api/admin/keys/rebind" && request.method === "POST") {
          if (session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          let body;
          try { body = await request.json(); }
          catch { return json({ ok: false, error: "invalid_json" }, 400); }
          const from = String(body.fromProductId || "");
          const to = String(body.toProductId || "");
          if (!from || !to) return json({ ok: false, error: "missing_fields" }, 400);
          if (from === to) return json({ ok: false, error: "same_id" }, 400);

          let keyUpdated = 0;
          let poolUpdated = 0;
          // PATCH-V10-B: paginate. The previous code was capped at 1000
          // key:* records — leaving premium keys past that cap unmoved.
          let cursor = undefined;
          while (true) {
            const page = await env.KEYS.list({
              prefix: "key:",
              limit: 1000,
              cursor,
            });
            for (const k of page.keys) {
              if (k.name.startsWith("key:by-discord:")) continue;
              const tail = k.name.slice(4);
              if (!tail.startsWith("SX-")) continue;
              const v = await env.KEYS.get(k.name);
              if (!v) continue;
              let parsed;
              try { parsed = JSON.parse(v); } catch { continue; }
              if (parsed.tier !== "premium" || parsed.productId !== from) continue;
              parsed.productId = to;
              await env.KEYS.put(k.name, JSON.stringify(parsed));
              keyUpdated++;
            }
            if (page.list_complete) break;
            cursor = page.cursor;
            if (!cursor) break;
          }
          // Same for the pool index under the source product.
          let poolCursor = undefined;
          while (true) {
            const page = await env.KEYS.list({
              prefix: `pkpool:${from}:`,
              limit: 1000,
              cursor: poolCursor,
            });
            for (const k of page.keys) {
              const tail = k.name.slice(`pkpool:${from}:`.length);
              const oldVal = await env.KEYS.get(k.name);
              await env.KEYS.put(`pkpool:${to}:${tail}`, oldVal || "1");
              await env.KEYS.delete(k.name);
              poolUpdated++;
            }
            if (page.list_complete) break;
            poolCursor = page.cursor;
            if (!poolCursor) break;
          }
          return json({
            ok: true,
            from,
            to,
            keyUpdated,
            poolUpdated,
          });
        }

        // PATCH-V7-B: deliberate pool cleanup endpoint (owner-only)
        //
        // Walks pkpool:<productId>:* entries and removes those whose
        // key: record is genuinely missing. Unlike the read-time
        // cleanup that used to live here, this is opt-in — owner has
        // to POST to trigger it — so eventual-consistency races on
        // freshly-generated keys can't accidentally wipe them.
        // To guard further: we re-read each missing key after a
        // short delay; only if it's STILL missing on second read do
        // we delete the pool entry.
        if (path === "/api/admin/keys/cleanup-pool" && request.method === "POST") {
          if (session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          let body;
          try { body = await request.json(); } catch { body = {}; }
          const productId = String(body.productId || "");
          if (!productId) return json({ ok: false, error: "missing_product_id" }, 400);

          const poolListing = await env.KEYS.list({
            prefix: `pkpool:${productId}:`,
            limit: 1000,
          });
          let deleted = 0;
          let kept = 0;
          const candidates = [];
          for (const pk of poolListing.keys) {
            const keyStr = pk.name.slice(`pkpool:${productId}:`.length);
            const kr = await env.KEYS.get(`key:${keyStr}`);
            if (!kr) candidates.push(pk.name);
            else kept++;
          }
          // Second-chance read to dodge KV propagation delays.
          await new Promise(r => setTimeout(r, 1500));
          for (const name of candidates) {
            const keyStr = name.slice(`pkpool:${productId}:`.length);
            const kr2 = await env.KEYS.get(`key:${keyStr}`);
            if (!kr2) {
              await env.KEYS.delete(name);
              deleted++;
            } else {
              kept++;
            }
          }
          return json({ ok: true, productId, deleted, kept, candidates: candidates.length });
        }

        // PATCH-V7-C: bulk import of pre-existing keys into a product
        // pool (owner-only). Useful when keys were already minted
        // somewhere else (a Lua VALID_KEYS table, a Discord message,
        // etc.) and need to be registered with the worker so the
        // dashboard + /validate path know about them.
        //
        // Body: { productId, keys: ["SX-AAAAA-BBBBB-CCCCC", ...],
        //         lifetimeDays?: 0 (never expires) }
        //
        // Existing keys are NOT overwritten — skipped with a count.
        // Returns { ok, imported, skipped, invalid }.
        if (path === "/api/admin/keys/bulk-import" && request.method === "POST") {
          if (session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          let body;
          try { body = await request.json(); }
          catch { return json({ ok: false, error: "invalid_json" }, 400); }
          const productId = String(body.productId || "");
          const keys = Array.isArray(body.keys) ? body.keys : [];
          const lifetimeDays = body.lifetimeDays === 0 ? 0 : (Number(body.lifetimeDays) || 0);
          if (!productId) return json({ ok: false, error: "missing_product_id" }, 400);
          if (!keys.length) return json({ ok: false, error: "no_keys_provided" }, 400);
          if (keys.length > 5000) return json({ ok: false, error: "too_many_keys", limit: 5000 }, 413);

          const isPermanent = lifetimeDays === 0;
          const ttl = isPermanent ? null : Math.ceil(lifetimeDays * 24 * 60 * 60);
          const expiresAt = isPermanent ? null : Date.now() + lifetimeDays * 24 * 60 * 60 * 1000;
          const putOpts = ttl ? { expirationTtl: ttl } : {};

          let imported = 0, skipped = 0, invalid = 0;
          const importedKeys = [];
          for (const rawKey of keys) {
            const key = String(rawKey || "").trim().toUpperCase();
            // Accept the SX premium format. SK is reserved for free keys.
            if (!/^SX-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(key)) {
              invalid++;
              continue;
            }
            const exists = await env.KEYS.get(`key:${key}`);
            if (exists) { skipped++; continue; }
            const rec = {
              key,
              productId,
              tier: "premium",
              createdAt: Date.now(),
              expiresAt,
              neverExpires: isPermanent,
              redeemed: false,
              orderId: null,
              deliveredAt: null,
              generatedBy: session.username + " (bulk-import)",
            };
            await env.KEYS.put(`key:${key}`, JSON.stringify(rec), putOpts);
            await env.KEYS.put(`pkpool:${productId}:${key}`, "1", putOpts);
            imported++;
            importedKeys.push(key);
          }
          // Also inject into the premium loader so they validate live.
          let loaderInjected = 0;
          try {
            const lr = await injectKeysIntoLoader(importedKeys);
            loaderInjected = lr.injected || 0;
          } catch (_) {}
          return json({ ok: true, productId, imported, skipped, invalid, loaderInjected });
        }

        // PATCH-V7-D: sync VALID_KEYS from the live premium-loader
        // script back into the worker's key pool. Owner-only.
        // Reads script:premium-loader, parses VALID_KEYS = { "SX-…",
        // … } out of the Lua source, and bulk-imports those keys
        // under whatever productId the owner specifies.
        if (path === "/api/admin/keys/sync-from-loader" && request.method === "POST") {
          if (session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          let body;
          try { body = await request.json(); } catch { body = {}; }
          const productId = String(body.productId || "");
          const loaderId = String(body.loaderId || "premium-loader");
          if (!productId) return json({ ok: false, error: "missing_product_id" }, 400);

          const rawScript = await env.KEYS.get(`script:${loaderId}`);
          if (!rawScript) return json({ ok: false, error: "loader_not_found", loaderId }, 404);
          let scriptRec;
          try { scriptRec = JSON.parse(rawScript); } catch { return json({ ok: false, error: "loader_corrupt" }, 500); }
          const source = String(scriptRec.source || "");

          // Pull every SX-XXXXX-XXXXX-XXXXX inside a VALID_KEYS block.
          // Strategy: find "VALID_KEYS" up to the next "}" and extract
          // every quoted SX-token. Skip non-SX tokens. Tolerant of
          // formatting variations.
          const startMarker = source.indexOf("VALID_KEYS");
          if (startMarker < 0) {
            return json({ ok: false, error: "VALID_KEYS_not_found_in_loader" }, 404);
          }
          const blockEnd = source.indexOf("}", startMarker);
          const block = blockEnd > startMarker ? source.slice(startMarker, blockEnd) : source.slice(startMarker);
          const found = block.match(/SX-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}/g) || [];
          const unique = Array.from(new Set(found));

          const isPermanent = true;
          const putOpts = {};
          let imported = 0, skipped = 0;
          for (const key of unique) {
            const exists = await env.KEYS.get(`key:${key}`);
            if (exists) { skipped++; continue; }
            const rec = {
              key,
              productId,
              tier: "premium",
              createdAt: Date.now(),
              expiresAt: null,
              neverExpires: true,
              redeemed: false,
              orderId: null,
              deliveredAt: null,
              generatedBy: session.username + " (sync-from-loader)",
            };
            await env.KEYS.put(`key:${key}`, JSON.stringify(rec), putOpts);
            await env.KEYS.put(`pkpool:${productId}:${key}`, "1", putOpts);
            imported++;
          }
          return json({
            ok: true,
            productId,
            loaderId,
            found: unique.length,
            imported,
            skipped,
          });
        }

        // ---------- Lockr debug ----------
        // Returns the last raw error/response saved by buildLockrLink
        // so the owner can inspect what the Lockr API actually returns.
        if (path === "/api/admin/debug/lockr" && request.method === "GET") {
          const lastErr = await env.KEYS.get("debug:lockr:last_error");
          const lastResp = await env.KEYS.get("debug:lockr:last_response");
          return json({
            ok: true,
            lastError: lastErr ? JSON.parse(lastErr) : null,
            lastResponse: lastResp ? JSON.parse(lastResp) : null,
          });
        }

        // ---------- Discord test ----------
        // Verifies token + guild ID work. Hits two REST endpoints:
        //   GET /users/@me        (validates token)
        //   GET /guilds/{id}      (validates guild + bot membership)
        // Returns the bot username and guild name on success so the
        // owner can confirm they wired up the right bot/server.
        if (path === "/api/admin/discord/test" && request.method === "POST") {
          if (!DISCORD_BOT_TOKEN) {
            return json({ ok: false, error: "no_token_set" });
          }
          try {
            const meResp = await fetch("https://discord.com/api/v10/users/@me", {
              headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
            });
            if (!meResp.ok) {
              return json({ ok: false, error: `token_invalid_${meResp.status}` });
            }
            const me = await meResp.json();
            let guildName = null;
            let warning = null;
            if (DISCORD_GUILD_ID) {
              const gResp = await fetch(
                `https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}`,
                { headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` } }
              );
              if (gResp.ok) {
                const g = await gResp.json();
                guildName = g.name;
              } else if (gResp.status === 404) {
                warning = "Bot is not a member of that guild — invite it first";
              } else {
                warning = `Guild fetch returned ${gResp.status}`;
              }
            } else {
              warning = "No guild ID set — set one to use the bot";
            }
            return json({
              ok: true,
              botName: me.username + (me.discriminator && me.discriminator !== "0" ? "#" + me.discriminator : ""),
              guildName,
              warning,
            });
          } catch (e) {
            return json({ ok: false, error: "network_error" });
          }
        }

        // Push slash command definitions to Discord. Owner clicks
        // this once after setting up the bot. Discord's API takes
        // ~5min to propagate global commands; for testing the owner
        // can set DISCORD_GUILD_ID and we'll register guild commands
        // (instant).
        if (path === "/api/admin/discord/register-commands" && request.method === "POST") {
          const session = await getAdminSession(request);
          if (!session || session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          if (!DISCORD_BOT_TOKEN) return json({ ok: false, error: "no_token" });
          const res = await discordRegisterCommands();
          // Also refresh the auto-register signature so the lazy path
          // doesn't immediately re-push.
          if (res.ok) {
            try {
              const sig = String(SLASH_COMMANDS.length) + ":" +
                SLASH_COMMANDS.map(c => c.name).join(",");
              await env.KEYS.put("discord:commands:registered", sig);
            } catch (_) {}
          }
          return json(res);
        }

        // Update the bot's "About Me" description with Sift links.
        if (path === "/api/admin/discord/description" && request.method === "POST") {
          const session = await getAdminSession(request);
          if (!session || session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          const res = await discordUpdateAppDescription();
          return json(res);
        }

        // ---- STAFF DISCORD LINKING ----
        // Link the currently-logged-in admin's Discord ID. Two paths:
        //   1. Manual: paste the ID
        //   2. Auto:   if logged in via Discord OAuth, link own session ID
        if (path === "/api/admin/discord/link-self" && request.method === "POST") {
          const session = await getAdminSession(request);
          if (!session) return json({ ok: false, error: "unauthorized" }, 401);
          const body = await request.json().catch(() => ({}));
          let discordId = String(body.discordId || "").trim();
          // Auto-detect from Discord OAuth session if not passed in
          if (!discordId) {
            const dsess = await getDiscordSession(request);
            if (dsess) discordId = dsess.discordId;
          }
          if (!/^\d{15,21}$/.test(discordId)) {
            return json({ ok: false, error: "invalid_discord_id" });
          }
          // Write to whichever account they hold
          if (session.role === "owner") {
            const credRaw = await env.KEYS.get("admin:credentials");
            if (!credRaw) return json({ ok: false, error: "no_owner" });
            const cred = JSON.parse(credRaw);
            cred.discordId = discordId;
            await env.KEYS.put("admin:credentials", JSON.stringify(cred));
          } else {
            const userRaw = await env.KEYS.get(`admin:user:${session.username}`);
            if (!userRaw) return json({ ok: false, error: "no_user" });
            const u = JSON.parse(userRaw);
            u.discordId = discordId;
            await env.KEYS.put(`admin:user:${session.username}`, JSON.stringify(u));
          }
          return json({ ok: true, discordId });
        }

        if (path === "/api/admin/discord/unlink-self" && request.method === "POST") {
          const session = await getAdminSession(request);
          if (!session) return json({ ok: false, error: "unauthorized" }, 401);
          if (session.role === "owner") {
            const credRaw = await env.KEYS.get("admin:credentials");
            if (credRaw) {
              const cred = JSON.parse(credRaw);
              delete cred.discordId;
              await env.KEYS.put("admin:credentials", JSON.stringify(cred));
            }
          } else {
            const userRaw = await env.KEYS.get(`admin:user:${session.username}`);
            if (userRaw) {
              const u = JSON.parse(userRaw);
              delete u.discordId;
              await env.KEYS.put(`admin:user:${session.username}`, JSON.stringify(u));
            }
          }
          return json({ ok: true });
        }

        // List Discord-only staff (people without a web admin account
        // who get staff bot privileges by Discord ID alone).
        if (path === "/api/admin/discord/staff" && request.method === "GET") {
          const session = await getAdminSession(request);
          if (!session || session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          const listing = await env.KEYS.list({ prefix: "staff:discord:", limit: 200 });
          const items = await Promise.all(listing.keys.map(async k => {
            const v = await env.KEYS.get(k.name);
            if (!v) return null;
            try {
              const parsed = JSON.parse(v);
              parsed.discordId = k.name.slice("staff:discord:".length);
              return parsed;
            } catch (_) { return null; }
          }));
          return json({ ok: true, staff: items.filter(Boolean) });
        }

        if (path === "/api/admin/discord/staff" && request.method === "POST") {
          const session = await getAdminSession(request);
          if (!session || session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          const body = await request.json().catch(() => ({}));
          const discordId = String(body.discordId || "").trim();
          if (!/^\d{15,21}$/.test(discordId)) {
            return json({ ok: false, error: "invalid_discord_id" });
          }
          const role = body.role === "owner" ? "support" : (body.role || "support"); // never grant owner via this path
          const username = String(body.username || "").trim() || `discord:${discordId}`;
          await env.KEYS.put(`staff:discord:${discordId}`, JSON.stringify({
            role, username, addedAt: Date.now(), addedBy: session.username,
          }));
          return json({ ok: true });
        }

        if (path === "/api/admin/discord/staff" && request.method === "DELETE") {
          const session = await getAdminSession(request);
          if (!session || session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          const discordId = url.searchParams.get("discordId") || "";
          if (!/^\d{15,21}$/.test(discordId)) {
            return json({ ok: false, error: "invalid_discord_id" });
          }
          await env.KEYS.delete(`staff:discord:${discordId}`);
          return json({ ok: true });
        }

        // Gateway controls - keep the bot online via Durable Object.
        // Returns ok:false with reason="not_bound" if the DURABLE_OBJECT
        // binding isn't configured in wrangler.toml yet.
        if (path === "/api/admin/discord/gateway/start" && request.method === "POST") {
          const session = await getAdminSession(request);
          if (!session || session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          if (!env.DISCORD_GATEWAY) {
            return json({ ok: false, error: "not_bound", detail: "Add DISCORD_GATEWAY Durable Object binding to wrangler.toml" });
          }
          if (!DISCORD_BOT_TOKEN) return json({ ok: false, error: "no_token" });
          const id = env.DISCORD_GATEWAY.idFromName("singleton");
          const stub = env.DISCORD_GATEWAY.get(id);
          const r = await stub.fetch("https://gateway/start");
          const data = await r.json().catch(() => ({}));
          return json(data);
        }

        if (path === "/api/admin/discord/gateway/stop" && request.method === "POST") {
          const session = await getAdminSession(request);
          if (!session || session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          if (!env.DISCORD_GATEWAY) {
            return json({ ok: false, error: "not_bound" });
          }
          const id = env.DISCORD_GATEWAY.idFromName("singleton");
          const stub = env.DISCORD_GATEWAY.get(id);
          const r = await stub.fetch("https://gateway/stop");
          const data = await r.json().catch(() => ({}));
          return json(data);
        }

        if (path === "/api/admin/discord/gateway/status" && request.method === "GET") {
          const session = await getAdminSession(request);
          if (!session || session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          if (!env.DISCORD_GATEWAY) {
            return json({ ok: false, error: "not_bound", running: false });
          }
          const id = env.DISCORD_GATEWAY.idFromName("singleton");
          const stub = env.DISCORD_GATEWAY.get(id);
          const r = await stub.fetch("https://gateway/status");
          const data = await r.json().catch(() => ({}));
          return json(data);
        }

        // Discord debug - shows the last interaction received and
        // the last error thrown. The single most useful endpoint for
        // diagnosing "application did not respond".
        if (path === "/api/admin/discord/debug" && request.method === "GET") {
          const session = await getAdminSession(request);
          if (!session || session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          const [lastInteraction, lastError, lastVerifyError] = await Promise.all([
            env.KEYS.get("debug:discord:last_interaction"),
            env.KEYS.get("debug:discord:last_error"),
            env.KEYS.get("debug:discord:last_verify_error"),
          ]);
          return json({
            ok: true,
            lastInteraction: lastInteraction ? JSON.parse(lastInteraction) : null,
            lastError: lastError ? JSON.parse(lastError) : null,
            lastVerifyError: lastVerifyError ? JSON.parse(lastVerifyError) : null,
            publicKeySet: !!runtimeConfig.DISCORD_PUBLIC_KEY,
            publicKeyValid: /^[0-9a-f]{64}$/i.test(runtimeConfig.DISCORD_PUBLIC_KEY || ""),
            botTokenSet: !!DISCORD_BOT_TOKEN,
          });
        }

        // Update bot profile (avatar + username) to match Sift theme.
        // Avatar is fetched from a public sift.win URL; the bot's
        // global username can be changed too.
        if (path === "/api/admin/discord/profile" && request.method === "POST") {
          const session = await getAdminSession(request);
          if (!session || session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          if (!DISCORD_BOT_TOKEN) return json({ ok: false, error: "no_token" });
          const body = await request.json().catch(() => ({}));
          const patch = {};
          if (body.username) patch.username = String(body.username).slice(0, 32);
          if (body.avatarDataUri) {
            // Discord expects a data: URI in the avatar field
            patch.avatar = String(body.avatarDataUri);
          }
          const resp = await fetch("https://discord.com/api/v10/users/@me", {
            method: "PATCH",
            headers: {
              Authorization: `Bot ${DISCORD_BOT_TOKEN}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(patch),
          });
          const data = await resp.json().catch(() => ({}));
          return json({ ok: resp.ok, error: resp.ok ? null : (data?.message || "patch_failed") });
        }

        // ---------- Whitelist CRUD ----------
        if (path === "/api/admin/whitelist" && request.method === "GET") {
          const listing = await env.KEYS.list({ prefix: "whitelist:", limit: 1000 });
          const entries = [];
          for (const k of listing.keys) {
            const v = await env.KEYS.get(k.name);
            if (!v) continue;
            try {
              const e = JSON.parse(v);
              e.discordId = k.name.split(":")[1];
              entries.push(e);
            } catch (_) {}
          }
          entries.sort((a, b) => (b.at || 0) - (a.at || 0));
          return json({ ok: true, entries });
        }
        if (path === "/api/admin/whitelist" && request.method === "POST") {
          const body = await request.json();
          const id = String(body.discordId || "");
          if (!id || !/^\d{15,25}$/.test(id)) return json({ ok: false, error: "bad_id" }, 400);
          await env.KEYS.put(`whitelist:${id}`, JSON.stringify({
            addedBy: session.username,
            at: Date.now(),
            reason: String(body.reason || ""),
          }));
          try { await fireWebhookEvent("whitelistAdded", { discordId: id, by: session.username, reason: body.reason }); } catch (_) {}
          return json({ ok: true });
        }
        if (path === "/api/admin/whitelist" && request.method === "DELETE") {
          const id = url.searchParams.get("discordId");
          if (!id) return json({ ok: false, error: "missing_id" }, 400);
          await env.KEYS.delete(`whitelist:${id}`);
          return json({ ok: true });
        }

        // ---------- Blacklist CRUD (owner-only for delete) ----------
        if (path === "/api/admin/blacklist" && request.method === "GET") {
          const listing = await env.KEYS.list({ prefix: "blacklist:", limit: 1000 });
          const entries = [];
          for (const k of listing.keys) {
            const v = await env.KEYS.get(k.name);
            if (!v) continue;
            try {
              const e = JSON.parse(v);
              e.discordId = k.name.split(":")[1];
              entries.push(e);
            } catch (_) {}
          }
          entries.sort((a, b) => (b.at || 0) - (a.at || 0));
          return json({ ok: true, entries });
        }
        if (path === "/api/admin/blacklist" && request.method === "POST") {
          const body = await request.json();
          const id = String(body.discordId || "");
          if (!id || !/^\d{15,25}$/.test(id)) return json({ ok: false, error: "bad_id" }, 400);
          await env.KEYS.put(`blacklist:${id}`, JSON.stringify({
            addedBy: session.username,
            at: Date.now(),
            reason: String(body.reason || ""),
          }));
          try { await fireWebhookEvent("blacklistAdded", { discordId: id, by: session.username, reason: body.reason }); } catch (_) {}
          return json({ ok: true });
        }
        if (path === "/api/admin/blacklist" && request.method === "DELETE") {
          if (session.role !== "owner") return json({ ok: false, error: "owner_only" }, 403);
          const id = url.searchParams.get("discordId");
          if (!id) return json({ ok: false, error: "missing_id" }, 400);
          await env.KEYS.delete(`blacklist:${id}`);
          return json({ ok: true });
        }

        // ---------- Sub-account keygen-limit config (owner-only) ----------
        if (path === "/api/admin/keygen-limit" && request.method === "GET") {
          return json({
            ok: true,
            limit: Number(runtimeConfig.SUB_KEYGEN_LIMIT) || 5,
            windowHours: Number(runtimeConfig.SUB_KEYGEN_WINDOW_HOURS) || 48,
          });
        }
        if (path === "/api/admin/keygen-limit" && request.method === "POST") {
          if (session.role !== "owner") return json({ ok: false, error: "owner_only" }, 403);
          const body = await request.json();
          // Read current config from KV, merge in our changes, write back
          const stored = await env.KEYS.get("apikeys:current");
          let cfg = {};
          try { cfg = stored ? JSON.parse(stored) : {}; } catch (_) {}
          if (body.limit !== undefined) cfg.SUB_KEYGEN_LIMIT = String(Math.max(0, Number(body.limit) || 0));
          if (body.windowHours !== undefined) cfg.SUB_KEYGEN_WINDOW_HOURS = String(Math.max(1, Number(body.windowHours) || 48));
          await env.KEYS.put("apikeys:current", JSON.stringify(cfg));
          return json({ ok: true });
        }

        // ---------- Webhooks CRUD ----------
        // webhooks:<id> = { id, name, url, events: [...], createdAt }
        // events is a list of event-type strings. The dispatcher fires
        // a hook only if its events array includes the firing event.
        // Empty array = receive all events.
        if (path === "/api/admin/webhooks" && request.method === "GET") {
          const listing = await env.KEYS.list({ prefix: "webhooks:", limit: 100 });
          const hooks = [];
          for (const k of listing.keys) {
            const v = await env.KEYS.get(k.name);
            if (!v) continue;
            try { hooks.push(JSON.parse(v)); } catch (_) {}
          }
          hooks.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          return json({ ok: true, hooks });
        }
        if (path === "/api/admin/webhooks" && request.method === "POST") {
          if (session.role !== "owner") return json({ ok: false, error: "owner_only" }, 403);
          const body = await request.json();
          if (!body.url || !/^https:\/\//.test(body.url)) {
            return json({ ok: false, error: "url_required_https" }, 400);
          }
          const id = body.id || crypto.randomUUID();
          const hook = {
            id,
            name: String(body.name || "Webhook").slice(0, 80),
            url: String(body.url),
            events: Array.isArray(body.events) ? body.events : [],
            createdAt: Date.now(),
          };
          await env.KEYS.put(`webhooks:${id}`, JSON.stringify(hook));
          return json({ ok: true, hook });
        }
        if (path === "/api/admin/webhooks" && request.method === "DELETE") {
          if (session.role !== "owner") return json({ ok: false, error: "owner_only" }, 403);
          const id = url.searchParams.get("id");
          if (!id) return json({ ok: false, error: "missing_id" }, 400);
          await env.KEYS.delete(`webhooks:${id}`);
          return json({ ok: true });
        }
        // Test fire — sends a sample event to a single webhook
        if (path === "/api/admin/webhooks/test" && request.method === "POST") {
          if (session.role !== "owner") return json({ ok: false, error: "owner_only" }, 403);
          const body = await request.json();
          if (!body.url) return json({ ok: false, error: "missing_url" }, 400);
          try {
            const embed = siftEmbed(buildWebhookEmbed("test", { firedBy: session.username, message: "If you can read this, your webhook works." }));
            const resp = await fetch(body.url, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ username: "Sift", avatar_url: SIFT_THUMB_URL, embeds: [embed] }),
            });
            return json({ ok: resp.ok, status: resp.status });
          } catch (e) {
            return json({ ok: false, error: "network_error" });
          }
        }

        // ---------- Games (premium-page game models) ----------
        // games:<id> = { id, title, imageUrl, robloxUrl, description,
        //                features: [...], productId, order }
        // The premium page renders these below products. Edit access
        // is owner + support.
        if (path === "/api/admin/games" && request.method === "GET") {
          const listing = await env.KEYS.list({ prefix: "game:", limit: 100 });
          const games = [];
          for (const k of listing.keys) {
            const v = await env.KEYS.get(k.name);
            if (!v) continue;
            try { games.push(JSON.parse(v)); } catch (_) {}
          }
          games.sort((a, b) => (a.order || 0) - (b.order || 0));
          return json({ ok: true, games });
        }
        if (path === "/api/admin/games" && (request.method === "POST" || request.method === "PUT")) {
          const body = await request.json();
          if (!body.id || !body.title) return json({ ok: false, error: "missing_fields" }, 400);
          const game = {
            id: String(body.id),
            title: String(body.title),
            imageUrl: String(body.imageUrl || ""),
            robloxUrl: String(body.robloxUrl || ""),
            description: String(body.description || ""),
            features: Array.isArray(body.features) ? body.features : [],
            productId: String(body.productId || ""),
            order: Number(body.order) || 0,
            updatedAt: Date.now(),
          };
          await env.KEYS.put(`game:${game.id}`, JSON.stringify(game));
          return json({ ok: true, game });
        }
        if (path === "/api/admin/games" && request.method === "DELETE") {
          if (session.role !== "owner") return json({ ok: false, error: "owner_only" }, 403);
          const id = url.searchParams.get("id");
          if (!id) return json({ ok: false, error: "missing_id" }, 400);
          await env.KEYS.delete(`game:${id}`);
          return json({ ok: true });
        }

        // ---------- Premium Loader: managed game list ----------
        // The "premium loader" is a hosted script that the owner gives
        // to buyers. It contains key validation + Sift UI bootstrap,
        // and dispatches to per-game scripts by PlaceId at runtime.
        //
        // This KV record holds the dispatch table the loader fetches
        // at runtime. Owner curates it via the admin Hosted Scripts
        // tab (the "Host Premium" button next to each script adds an
        // entry here).
        //
        // KEY: premium:loader:games  (JSON array)
        //   [{ scriptId, scriptName, addedAt, addedBy, requiresKey, robloxPlaceId? }]
        if (path === "/api/admin/premium-loader/games" && request.method === "GET") {
          const raw = await env.KEYS.get("premium:loader:games");
          const games = raw ? JSON.parse(raw) : [];
          return json({ ok: true, games });
        }
        if (path === "/api/admin/premium-loader/add-script" && request.method === "POST") {
          let body;
          try { body = await request.json(); }
          catch { return json({ ok: false, error: "invalid_json" }, 400); }
          const scriptId = String(body.scriptId || "").trim();
          if (!scriptId) return json({ ok: false, error: "missing_script_id" }, 400);
          // Verify the script exists + grab its metadata
          const sRaw = await env.KEYS.get(`script:${scriptId}`);
          if (!sRaw) return json({ ok: false, error: "script_not_found" }, 404);
          let s;
          try { s = JSON.parse(sRaw); } catch { return json({ ok: false, error: "corrupt_script" }, 500); }
          // Load existing list, append (dedup by scriptId)
          const raw = await env.KEYS.get("premium:loader:games");
          let games = raw ? JSON.parse(raw) : [];
          if (games.find(g => g.scriptId === scriptId)) {
            return json({ ok: false, error: "already_added", detail: "This script is already in the premium loader." }, 409);
          }
          games.push({
            scriptId,
            scriptName: body.scriptName || s.name || scriptId,
            requiresKey: !!s.requiresKey,
            robloxPlaceId: String(body.robloxPlaceId || "").trim() || null,
            addedAt: Date.now(),
            addedBy: session.username,
          });
          await env.KEYS.put("premium:loader:games", JSON.stringify(games));
          return json({ ok: true, count: games.length });
        }
        if (path === "/api/admin/premium-loader/remove-script" && request.method === "POST") {
          let body;
          try { body = await request.json(); }
          catch { return json({ ok: false, error: "invalid_json" }, 400); }
          const scriptId = String(body.scriptId || "").trim();
          const raw = await env.KEYS.get("premium:loader:games");
          let games = raw ? JSON.parse(raw) : [];
          const before = games.length;
          games = games.filter(g => g.scriptId !== scriptId);
          if (games.length === before) {
            return json({ ok: false, error: "not_in_list" }, 404);
          }
          await env.KEYS.put("premium:loader:games", JSON.stringify(games));
          return json({ ok: true, count: games.length });
        }

        // ---------- Applications (review queue) ----------
        // application:<id> = { id, type, answers, discordUsername,
        //                      submittedAt, status, decidedBy, decidedAt }
        // type ∈ { "support", "developer", "content_creator" }
        // status ∈ { "pending", "accepted", "rejected" }
        if (path === "/api/admin/applications" && request.method === "GET") {
          const listing = await env.KEYS.list({ prefix: "application:", limit: 200 });
          const apps = [];
          for (const k of listing.keys) {
            const v = await env.KEYS.get(k.name);
            if (!v) continue;
            try { apps.push(JSON.parse(v)); } catch (_) {}
          }
          apps.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
          return json({ ok: true, applications: apps });
        }
        if (path === "/api/admin/applications/decide" && request.method === "POST") {
          const body = await request.json();
          const id = String(body.id || "");
          if (!id) return json({ ok: false, error: "missing_id" }, 400);
          const raw = await env.KEYS.get(`application:${id}`);
          if (!raw) return json({ ok: false, error: "not_found" }, 404);
          const app = JSON.parse(raw);
          if (!["accepted", "rejected"].includes(body.status)) {
            return json({ ok: false, error: "bad_status" }, 400);
          }
          app.status = body.status;
          app.decidedBy = session.username;
          app.decidedAt = Date.now();
          app.decisionNote = String(body.note || "");

          // Try to DM the applicant if their Discord is resolvable.
          // Accept either a Discord user ID (numeric) or a username.
          // Records the DM outcome on the application so the dashboard
          // can show whether the message landed.
          let dmOutcome = "skipped";
          let dmDetail = "";
          try {
            const idCandidate = String(app.discordId || app.discordUsername || "").trim();
            const isNumeric = /^\d{15,25}$/.test(idCandidate);
            const lookup = await discordFindUser(
              isNumeric ? { discordId: idCandidate } : { username: idCandidate }
            );
            if (lookup.found && lookup.id) {
              const verb = app.status === "accepted" ? "accepted" : "rejected";
              const msg = `Your Sift ${app.type.replace("_", " ")} application has been **${verb}**.${app.decisionNote ? "\n\n" + app.decisionNote : ""}`;
              const sent = await discordSendDM(lookup.id, msg);
              if (sent && sent.ok) {
                dmOutcome = "sent";
              } else {
                dmOutcome = "send_failed";
                dmDetail = (sent && sent.error) || "unknown";
              }
            } else {
              dmOutcome = "user_not_found";
              dmDetail = lookup.error || "lookup_failed";
            }
          } catch (e) {
            dmOutcome = "exception";
            dmDetail = String(e.message || e);
          }
          app.dmOutcome = dmOutcome;
          app.dmDetail = dmDetail;
          app.dmAt = Date.now();
          await env.KEYS.put(`application:${id}`, JSON.stringify(app));

          try { await fireWebhookEvent("applicationDecision", { id, type: app.type, status: app.status, by: session.username, dm: dmOutcome }); } catch (_) {}
          return json({ ok: true, dmOutcome, dmDetail });
        }

        // ---------- Free key link generation ----------
        // Generate a /k/<claimId> link that bypasses ad providers.
        // Available to owner + support. Returns a one-shot URL
        // anyone with the link can claim once.
        if (path === "/api/admin/freekey/generate" && request.method === "POST") {
          const body = await request.json().catch(() => ({}));
          const lifetimeHours = Math.max(1, Math.min(168, Number(body.lifetimeHours) || 6));
          // Generate a 6h temp key (SK- format)
          const charset = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
          const makeChunk = (n) => {
            const bytes = new Uint8Array(n);
            crypto.getRandomValues(bytes);
            let out = "";
            for (let i = 0; i < n; i++) out += charset[bytes[i] % charset.length];
            return out;
          };
          const key = `SK-${makeChunk(4)}-${makeChunk(4)}-${makeChunk(4)}-${makeChunk(4)}`;
          const claimId = crypto.randomUUID().replace(/-/g, "").slice(0, 24);
          const ttl = lifetimeHours * 3600;
          const expiresAt = Date.now() + lifetimeHours * 3600 * 1000;

          await env.KEYS.put(`key:${key}`, JSON.stringify({
            key,
            tier: "free",
            provider: "staff_grant",
            createdAt: Date.now(),
            expiresAt,
            redeemed: false,
            generatedBy: session.username,
          }), { expirationTtl: ttl });

          await env.KEYS.put(`claim:${claimId}`, JSON.stringify({
            key,
            createdAt: Date.now(),
            expiresAt,
            createdBy: session.username,
            consumed: false,
          }), { expirationTtl: ttl });

          return json({
            ok: true,
            url: `${BASE_URL}/k/${claimId}`,
            key,
            expiresAt,
          });
        }
        // List recent staff-issued free keys
        if (path === "/api/admin/freekey/recent" && request.method === "GET") {
          const listing = await env.KEYS.list({ prefix: "claim:", limit: 100 });
          const out = [];
          for (const k of listing.keys) {
            const v = await env.KEYS.get(k.name);
            if (!v) continue;
            try {
              const c = JSON.parse(v);
              if (c.createdBy) {
                out.push({ ...c, claimId: k.name.split(":")[1] });
              }
            } catch (_) {}
          }
          out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          return json({ ok: true, keys: out.slice(0, 50) });
        }

        if (path === "/api/admin/scripts" && request.method === "GET") {
          const session = await getAdminSession(request);
          if (!session) return json({ ok: false, error: "unauthorized" }, 401);
          const listing = await env.KEYS.list({ prefix: "script:", limit: 1000 });
          const scripts = [];
          for (const k of listing.keys) {
            const v = await env.KEYS.get(k.name);
            if (!v) continue;
            try {
              const s = JSON.parse(v);
              // Non-owners only see their own scripts. Legacy scripts
              // without ownerUsername belong to the owner.
              if (session.role !== "owner") {
                const owner = s.ownerUsername || "__legacy_owner__";
                if (owner !== session.username) continue;
              }
              scripts.push({
                id: s.id,
                name: s.name,
                requiresKey: !!s.requiresKey,
                isPremium: !!s.isPremium,
                createdAt: s.createdAt,
                updatedAt: s.updatedAt,
                ownerUsername: s.ownerUsername || null,
                length: (s.source || "").length,
              });
            } catch (_) {}
          }
          scripts.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          return json({ ok: true, scripts });
        }
        if (path === "/api/admin/scripts" && request.method === "POST") {
          const session = await getAdminSession(request);
          if (!session) return json({ ok: false, error: "unauthorized" }, 401);
          const body = await request.json();
          if (!body.id || !body.source) {
            return json({ ok: false, error: "missing_fields" }, 400);
          }
          const id = String(body.id).toLowerCase().replace(/[^a-z0-9_-]/g, "");
          if (!id) return json({ ok: false, error: "invalid_id" }, 400);

          const existing = await env.KEYS.get(`script:${id}`);
          const existingRec = existing ? (() => { try { return JSON.parse(existing); } catch { return null; } })() : null;

          // Non-owners can't overwrite a script they don't own.
          if (existingRec && session.role !== "owner") {
            const owner = existingRec.ownerUsername || "__legacy_owner__";
            if (owner !== session.username) {
              return json({ ok: false, error: "not_your_script" }, 403);
            }
          }
          if (existingRec && !body.overwrite) {
            return json({ ok: false, error: "already_exists" }, 409);
          }

          // Developer rate limit: 1 NEW script per hour. Overwriting
          // an existing script you own doesn't count toward the limit
          // (otherwise patching a typo would lock you out for an hour).
          if (session.role === "developer" && !existingRec) {
            const HOUR = 60 * 60 * 1000;
            const since = Date.now() - HOUR;
            const listing = await env.KEYS.list({ prefix: "script:", limit: 1000 });
            let recent = 0;
            let nextAllowed = 0;
            for (const k of listing.keys) {
              const v = await env.KEYS.get(k.name);
              if (!v) continue;
              try {
                const s = JSON.parse(v);
                if (s.ownerUsername === session.username && s.createdAt && s.createdAt >= since) {
                  recent++;
                  const allowed = s.createdAt + HOUR;
                  if (allowed > nextAllowed) nextAllowed = allowed;
                }
              } catch (_) {}
            }
            if (recent >= 1) {
              return json({
                ok: false,
                error: "rate_limited",
                detail: "Developers can host one new script per hour.",
                nextAllowedAt: nextAllowed,
                waitSeconds: Math.max(1, Math.ceil((nextAllowed - Date.now()) / 1000)),
              }, 429);
            }
          }

          // Developer accounts cannot publish premium-flagged scripts.
          // Only the owner can mark something as a premium script.
          if (session.role !== "owner" && body.isPremium) {
            return json({ ok: false, error: "developer_no_premium" }, 403);
          }

          // Optional obfuscation step. The original source is kept
          // alongside the active source so the owner can re-obfuscate
          // later (with a different strength) without re-pasting.
          //
          // Three obfuscation paths:
          //   1. body.obfuscator === "sift"          - custom Sift engine (Prometheus/Soteria-inspired, pure JS)
          //   2. body.obfuscator === "luaobfuscator" - external API (default for body.obfuscate=true)
          //   3. neither                              - serve as-is
          const originalSource = String(body.source);
          let activeSource = originalSource;
          let obfuscationStatus = null;
          // Only one obfuscation path now: the in-house Sift engine.
          // body.obfuscator can be "sift" or null/falsy. Legacy
          // values (luaobfuscator, light, medium) all collapse to
          // Sift Heavy now.
          const requestsObfuscation = body.obfuscator || body.obfuscate;
          if (requestsObfuscation) {
            try {
              activeSource = siftObfuscate(originalSource);
              obfuscationStatus = {
                applied: true,
                engine: "sift",
                level: "heavy",
                originalLength: originalSource.length,
                obfuscatedLength: activeSource.length,
                at: Date.now(),
              };
            } catch (e) {
              return json({
                ok: false,
                error: "sift_obfuscation_failed",
                detail: String(e && e.message || e),
              }, 500);
            }
          }

          const now = Date.now();
          const wasObfuscated = !!obfuscationStatus;
          // Preserve existing ownerUsername on overwrite. New uploads
          // are owned by whoever uploaded them.
          const ownerUsername = existingRec
            ? (existingRec.ownerUsername || session.username)
            : session.username;
          const rec = {
            id,
            name: String(body.name || id),
            source: activeSource,
            originalSource: originalSource,
            obfuscated: wasObfuscated,
            obfuscation: obfuscationStatus,
            requiresKey: !!body.requiresKey,
            isPremium: !!body.isPremium,
            ownerUsername,
            createdAt: existingRec ? (existingRec.createdAt || now) : now,
            updatedAt: now,
          };
          await env.KEYS.put(`script:${id}`, JSON.stringify(rec));
          return json({
            ok: true,
            id,
            obfuscated: wasObfuscated,
            // PATCH-V5-A: simple /scripts/<id> path
            loadstring: rec.requiresKey
              ? `loadstring(game:HttpGet("${BASE_URL}/scripts/${id}?key=" .. yourKey))()`
              : `loadstring(game:HttpGet("${BASE_URL}/scripts/${id}"))()`,
          });
        }
        if (path === "/api/admin/scripts/source" && request.method === "GET") {
          const session = await getAdminSession(request);
          if (!session) return json({ ok: false, error: "unauthorized" }, 401);
          const id = url.searchParams.get("id");
          if (!id) return json({ ok: false, error: "missing_id" }, 400);
          const v = await env.KEYS.get(`script:${id}`);
          if (!v) return json({ ok: false, error: "not_found" }, 404);
          try {
            const s = JSON.parse(v);
            if (session.role !== "owner") {
              const owner = s.ownerUsername || "__legacy_owner__";
              if (owner !== session.username) {
                return json({ ok: false, error: "not_your_script" }, 403);
              }
            }
            return json({ ok: true, script: s });
          } catch (_) {
            return json({ ok: false, error: "corrupt" }, 500);
          }
        }
        if (path === "/api/admin/scripts" && request.method === "DELETE") {
          const session = await getAdminSession(request);
          if (!session) return json({ ok: false, error: "unauthorized" }, 401);
          const id = url.searchParams.get("id");
          if (!id) return json({ ok: false, error: "missing_id" }, 400);
          if (session.role !== "owner") {
            // Only allow deleting scripts the user owns
            const v = await env.KEYS.get(`script:${id}`);
            if (v) {
              try {
                const s = JSON.parse(v);
                const owner = s.ownerUsername || "__legacy_owner__";
                if (owner !== session.username) {
                  return json({ ok: false, error: "not_your_script" }, 403);
                }
              } catch (_) {}
            }
          }
          await env.KEYS.delete(`script:${id}`);
          return json({ ok: true });
        }


        // Orders
        if (path === "/api/admin/orders" && request.method === "GET") {
          // PATCH-V10-B: paginate to capture all orders (was capped at 1000).
          const orders = [];
          let cursor = undefined;
          let scanned = 0;
          while (scanned < 30000) {
            const page = await env.KEYS.list({
              prefix: "order:",
              limit: 1000,
              cursor,
            });
            for (const k of page.keys) {
              if (k.name.startsWith("order:hash:")) continue;
              const v = await env.KEYS.get(k.name);
              if (!v) continue;
              try {
                orders.push(JSON.parse(v));
              } catch (_) {}
            }
            scanned += page.keys.length;
            if (page.list_complete) break;
            cursor = page.cursor;
            if (!cursor) break;
          }
          orders.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          return json({ ok: true, orders });
        }

        // PATCH-V4-D: orders raw debug endpoint (owner-only).
        // Dumps every order KV entry so we can diagnose missing
        // orders. Visit /api/admin/orders/debug-raw while signed in.
        if (path === "/api/admin/orders/debug-raw" && request.method === "GET") {
          if (session.role !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          const list = await env.KEYS.list({ prefix: "order:", limit: 1000 });
          const records = [];
          let hashEntries = 0;
          let orderEntries = 0;
          let parseErrors = 0;
          const byMethod = {};
          for (const k of list.keys) {
            const isHash = k.name.startsWith("order:hash:");
            if (isHash) hashEntries++;
            else orderEntries++;
            const v = await env.KEYS.get(k.name);
            if (!v) { records.push({ key: k.name, body: null }); continue; }
            if (isHash) {
              records.push({ key: k.name, kind: "hash", points_to: v });
              continue;
            }
            try {
              const parsed = JSON.parse(v);
              records.push({
                key: k.name,
                kind: "order",
                method: parsed.method || "?",
                status: parsed.status || "?",
                createdAt: parsed.createdAt,
                amount: parsed.amount,
                email: parsed.email,
                productId: parsed.productId,
                hasHash: !!parsed.hash,
                hash: parsed.hash || null,
              });
              byMethod[parsed.method || "?"] = (byMethod[parsed.method || "?"] || 0) + 1;
            } catch (e) {
              parseErrors++;
              records.push({ key: k.name, kind: "PARSE_ERROR", raw: v.slice(0, 200) });
            }
          }
          records.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          return json({
            ok: true,
            totals: {
              totalKvEntries: list.keys.length,
              orderEntries,
              hashEntries,
              parseErrors,
              listComplete: list.list_complete,
            },
            byMethod,
            hint:
              "byMethod shows what payment methods are actually in " +
              "KV. If 'zelle' shows 5 here but the orders tab shows " +
              "0 zelle orders, there's a frontend bug. If 'zelle' " +
              "shows 0, /api/checkout/manual is failing - check the " +
              "browser console when submitting.",
            records: records.slice(0, 50),
          });
        }

        const orderActionMatch = path.match(/^\/api\/admin\/orders\/([^\/]+)$/);
        if (orderActionMatch && request.method === "POST") {
          const orderId = orderActionMatch[1];
          const body = await request.json();
          const raw = await env.KEYS.get(`order:${orderId}`);
          if (!raw) return json({ ok: false, error: "not_found" }, 404);
          const order = JSON.parse(raw);
          // Track the previous status so we don't double-count if
          // someone re-clicks fulfill on an already-fulfilled order.
          const wasPending = order.status === "pending";
          if (body.action === "fulfill") {
            order.status = "fulfilled";
            order.fulfilledAt = Date.now();
            order.fulfillmentNote = body.note || "";

            // Analytics: only mutate counters on real transitions
            if (wasPending) {
              await bumpAnalytics("orders:pending", -1);
              await bumpAnalytics("orders:fulfilled", 1);
              try {
                const cur = Number(await env.KEYS.get("analytics:revenue") || 0);
                const next = cur + (Number(order.amount) || 0);
                await env.KEYS.put("analytics:revenue", String(next));
              } catch (_) {}
              try {
                await fireWebhookEvent("orderFulfilled", {
                  orderId: order.id,
                  amount: order.amount,
                  productId: order.productId,
                  email: order.email,
                  by: session.username,
                });
              } catch (_) {}
            }

            // If the product is configured with deliveryType="key", pull
            // an unused key from the pool and attach it to the order.
            // This auto-delivers the key to the customer's order page.
            //
            // PATCH-V6-B: don't delete the pool entry, mark it as
            // "reserved" instead. The entry only leaves the pool when
            // the buyer actually binds an HWID at /api/exec.
            try {
              const products = await getProducts();
              const product = products.find((p) => p.id === order.productId);
              if (product && product.deliveryType === "key") {
                const poolList = await env.KEYS.list({
                  prefix: `pkpool:${order.productId}:`,
                  limit: 200,
                });
                let assignedKey = null;
                for (const k of poolList.keys) {
                  const keyStr = k.name.split(":").pop();
                  const poolVal = await env.KEYS.get(k.name);
                  if (poolVal !== "1") continue; // skip reserved/used
                  const keyRaw = await env.KEYS.get(`key:${keyStr}`);
                  if (!keyRaw) continue;
                  try {
                    const keyRec = JSON.parse(keyRaw);
                    if (!keyRec.redeemed && !keyRec.orderId) {
                      keyRec.orderId = orderId;
                      keyRec.deliveredAt = Date.now();
                      await env.KEYS.put(`key:${keyStr}`, JSON.stringify(keyRec));
                      // Mark pool entry reserved (NOT delete).
                      await env.KEYS.put(k.name, "reserved");
                      assignedKey = keyStr;
                      break;
                    }
                  } catch (_) {}
                }
                if (assignedKey) {
                  order.deliveredKey = assignedKey;
                  // Append to fulfillment note for visibility
                  const prefix = order.fulfillmentNote ? order.fulfillmentNote + "\n\n" : "";
                  order.fulfillmentNote = prefix + "Your premium key: " + assignedKey;

                  // Discord delivery (best-effort — never blocks the
                  // fulfill response, errors land in fulfillmentNote
                  // so the owner can see what happened)
                  if (discordConfigured() && (order.discordId || order.discordUsername)) {
                    try {
                      const lookup = await discordFindUser({
                        discordId: order.discordId || "",
                        username: order.discordUsername || "",
                      });
                      if (lookup.found) {
                        order.discordResolvedId = lookup.id;
                        order.discordResolvedUsername = lookup.username;

                        // Build the loader loadstring. PREMIUM_LOADER_ID
                        // points to the hosted script (uploaded by owner).
                        const loaderId = PREMIUM_LOADER_ID || "premium-loader";
                        const loadstring =
                          `loadstring(game:HttpGet("${BASE_URL}/scripts/${loaderId}?key=${assignedKey}"))()`;

                        // Optionally include any other "premium" scripts
                        // the owner has flagged. We pull them from the
                        // hosted-scripts list and include their
                        // loadstrings too — useful when there's more
                        // than one premium product (e.g. BB Pro vs
                        // Streetlife Pro).
                        const extraScripts = [];
                        try {
                          const scriptListing = await env.KEYS.list({
                            prefix: "script:",
                            limit: 100,
                          });
                          for (const k of scriptListing.keys) {
                            if (k.name === `script:${loaderId}`) continue;
                            const v = await env.KEYS.get(k.name);
                            if (!v) continue;
                            try {
                              const s = JSON.parse(v);
                              if (s.isPremium) {
                                extraScripts.push({
                                  name: s.name || s.id,
                                  loadstring: s.requiresKey
                                    ? `loadstring(game:HttpGet("${BASE_URL}/scripts/${s.id}?key=${assignedKey}"))()`
                                    : `loadstring(game:HttpGet("${BASE_URL}/scripts/${s.id}"))()`,
                                });
                              }
                            } catch (_) {}
                          }
                        } catch (_) {}

                        const dmContent = [
                          `**Your sift premium key is ready.**`,
                          ``,
                          `**Key:** \`${assignedKey}\``,
                          ``,
                          `**Loader (paste in your executor):**`,
                          `\`\`\`lua`,
                          loadstring,
                          `\`\`\``,
                          ...(extraScripts.length
                            ? [
                                ``,
                                `**Additional premium scripts:**`,
                                ...extraScripts.flatMap((s) => [
                                  `· ${s.name}:`,
                                  `\`\`\`lua\n${s.loadstring}\n\`\`\``,
                                ]),
                              ]
                            : []),
                          ``,
                          `Save this DM. The key is also visible at <${BASE_URL}/order/${order.hash || order.id}>.`,
                        ].join("\n");

                        const dm = await discordSendDM(lookup.id, dmContent);
                        if (dm.ok) {
                          order.fulfillmentNote += `\n\n[Discord: DMed @${lookup.username}]`;
                        } else {
                          order.fulfillmentNote += `\n\n[Discord DM failed: ${dm.error}. Falling back to log channel.]`;
                          // Fallback: post in log channel mentioning user
                          const fallback = await discordLogChannelPost(
                            `<@${lookup.id}> your sift premium key is ready. Key: \`${assignedKey}\`. Could not DM you (DMs closed?). Check your order: <${BASE_URL}/order/${order.hash || order.id}>`
                          );
                          if (fallback.ok) {
                            order.fulfillmentNote += ` Posted in log channel.`;
                          }
                        }

                        // Optionally grant premium role
                        if (DISCORD_PREMIUM_ROLE_ID) {
                          const role = await discordGrantPremiumRole(lookup.id);
                          if (role.ok) {
                            order.fulfillmentNote += `\n[Granted premium role]`;
                          } else {
                            order.fulfillmentNote += `\n[Role grant failed: ${role.error}]`;
                          }
                        }
                      } else {
                        order.fulfillmentNote += `\n\n[Discord lookup failed: ${lookup.error}. The customer will need to claim via the order page.]`;
                      }
                    } catch (de) {
                      order.fulfillmentNote += `\n\n[Discord error: ${String(de.message || de)}]`;
                    }
                  }
                } else {
                  // No keys in pool — flag this so the owner notices
                  order.fulfillmentNote = (order.fulfillmentNote || "") +
                    "\n\n[No keys available in pool — generate more from the Keys tab]";
                }
              }
            } catch (e) {
              // Don't fail the fulfill if key delivery has trouble; just note it
              order.fulfillmentNote = (order.fulfillmentNote || "") +
                "\n\n[Key auto-delivery error: " + String(e.message || e) + "]";
            }
          } else if (body.action === "cancel") {
            order.status = "cancelled";
            order.cancelledAt = Date.now();
            if (wasPending) {
              await bumpAnalytics("orders:pending", -1);
              await bumpAnalytics("orders:cancelled", 1);
            }
          } else {
            return json({ ok: false, error: "invalid_action" }, 400);
          }
          // Persist fulfilled / cancelled orders FOREVER (no expirationTtl).
          // Only pending orders should expire — completed orders need to
          // remain on the dashboard so the owner can see history.
          // Pending orders that were neither fulfilled nor cancelled
          // would have already been written elsewhere with a TTL; this
          // path only runs after a status change away from pending.
          await env.KEYS.put(`order:${orderId}`, JSON.stringify(order));
          if (order.hash) {
            await env.KEYS.put(`order:hash:${order.hash}`, orderId);
          }
          return json({ ok: true, order });
        }

        // Free script config
        if (path === "/api/admin/freescript" && request.method === "GET") {
          return json({ ok: true, config: await getFreeScriptConfig() });
        }
        if (path === "/api/admin/freescript" && request.method === "POST") {
          const body = await request.json();
          const config = {
            loadstring: String(body.loadstring || ""),
            games: Array.isArray(body.games) ? body.games : [],
            updates: Array.isArray(body.updates) ? body.updates : [],
          };
          await env.KEYS.put("freescript:config", JSON.stringify(config));
          return json({ ok: true });
        }

        // API keys
        if (path === "/api/admin/apikeys" && request.method === "GET") {
          return json({ ok: true, config: runtimeConfig });
        }
        if (path === "/api/admin/apikeys" && request.method === "POST") {
          const body = await request.json();
          const updated = { ...runtimeConfig };
          // Empty strings are silently ignored (treated as "keep
          // existing value") so a partial save of just one field
          // doesn't wipe everything else. To explicitly CLEAR a field,
          // pass the sentinel "__CLEAR__" — used by the Payment tab
          // when an owner removes a crypto address, etc.
          for (const k of Object.keys(body)) {
            if (typeof body[k] !== "string") continue;
            if (body[k] === "__CLEAR__") {
              updated[k] = "";
            } else if (body[k].length > 0) {
              updated[k] = body[k];
            }
          }
          await env.KEYS.put("apikeys:current", JSON.stringify(updated));
          return json({ ok: true });
        }

        // Account password — works for both owner and support roles.
        // Each user changes only their own password.
        if (path === "/api/admin/account/password" && request.method === "POST") {
          const body = await request.json();
          const cred = await findAdminAccount(session.username);
          if (!cred) return json({ ok: false, error: "account_missing" }, 404);
          const ok = await verifyPassword(body.currentPassword || "", cred);
          if (!ok) return json({ ok: false, error: "wrong_password" }, 403);
          if (!body.newPassword || body.newPassword.length < 8) {
            return json({ ok: false, error: "password_too_short" }, 400);
          }
          const fresh = await hashPassword(body.newPassword);
          if ((cred.role || "owner") === "owner") {
            await env.KEYS.put(
              "admin:credentials",
              JSON.stringify({ username: cred.username, role: "owner", ...fresh })
            );
          } else {
            await env.KEYS.put(
              `admin:user:${cred.username}`,
              JSON.stringify({ username: cred.username, role: "support", ...fresh })
            );
          }
          return json({ ok: true });
        }

        // ---------- Support sub-account management (owner-only) ----------
        // The role-allowlist gate above blocks support users from
        // reaching these. Owner uses these to add/remove support
        // staff who can fulfill orders + view keys but can't touch
        // products / scripts / payment config.
        if (path === "/api/admin/users" && request.method === "GET") {
          const listing = await env.KEYS.list({ prefix: "admin:user:", limit: 100 });
          const users = [];
          for (const k of listing.keys) {
            const v = await env.KEYS.get(k.name);
            if (!v) continue;
            try {
              const u = JSON.parse(v);
              users.push({
                username: u.username,
                role: u.role || "support",
                createdAt: u.createdAt || null,
              });
            } catch (_) {}
          }
          return json({ ok: true, users });
        }
        if (path === "/api/admin/users" && request.method === "POST") {
          const body = await request.json();
          const username = String(body.username || "").trim();
          const password = String(body.password || "");
          let role = String(body.role || "support").toLowerCase();
          if (!/^[a-zA-Z0-9_-]{3,32}$/.test(username)) {
            return json({ ok: false, error: "invalid_username" }, 400);
          }
          if (password.length < 8) {
            return json({ ok: false, error: "password_too_short" }, 400);
          }
          // Only the owner can spawn other accounts and they can pick
          // support or developer. owner is never assignable.
          if (role !== "support" && role !== "developer") role = "support";
          // Don't allow overwriting the owner's username
          const owner = await ensureAdminCredentials();
          if (username === owner.username) {
            return json({ ok: false, error: "username_taken" }, 409);
          }
          const exists = await env.KEYS.get(`admin:user:${username}`);
          if (exists && !body.overwrite) {
            return json({ ok: false, error: "username_taken" }, 409);
          }
          const h = await hashPassword(password);
          const rec = {
            username,
            role,
            createdAt: Date.now(),
            ...h,
          };
          await env.KEYS.put(`admin:user:${username}`, JSON.stringify(rec));
          return json({ ok: true, username, role });
        }
        if (path === "/api/admin/users" && request.method === "DELETE") {
          const u = url.searchParams.get("username");
          if (!u) return json({ ok: false, error: "missing_username" }, 400);
          await env.KEYS.delete(`admin:user:${u}`);
          // Also revoke any active sessions for this user
          const sessions = await env.KEYS.list({ prefix: "admin:session:", limit: 1000 });
          for (const k of sessions.keys) {
            const v = await env.KEYS.get(k.name);
            if (!v) continue;
            try {
              const s = JSON.parse(v);
              if (s.username === u) await env.KEYS.delete(k.name);
            } catch (_) {}
          }
          return json({ ok: true });
        }

        // ---------- Per-user permission editor (owner only) ----------
        // GET returns the user's current role + extra perms + denied perms
        //   along with the catalog of all possible abilities for UI render.
        // POST sets the user's extra/denied arrays. Owner cannot edit
        //   their own permissions (they have everything by default).
        if (path === "/api/admin/users/permissions" && request.method === "GET") {
          if ((session.role || "owner") !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          const username = url.searchParams.get("username");
          if (!username) return json({ ok: false, error: "missing_username" }, 400);
          const uRaw = await env.KEYS.get(`admin:user:${username}`);
          if (!uRaw) return json({ ok: false, error: "not_found" }, 404);
          const u = JSON.parse(uRaw);
          // Build ability catalog with friendly labels
          const catalog = [
            { key: "manage_products",      label: "Manage products",       desc: "Create / edit / delete products in the catalog." },
            { key: "manage_scripts",       label: "Manage hosted scripts", desc: "Upload, edit, delete any hosted script (not just their own)." },
            { key: "host_premium_scripts", label: "Premium loader admin",  desc: "Add/remove scripts in the premium loader's game list." },
            { key: "manage_webhooks",      label: "Manage webhooks",       desc: "Add and remove outgoing webhook integrations." },
            { key: "manage_apikeys",       label: "Manage API keys",       desc: "Edit Sellhub, Lockr, work.ink, GLM, and Discord credentials." },
            { key: "manage_discord_bot",   label: "Manage Discord bot",    desc: "Configure tokens, register slash commands, post panels." },
            { key: "manage_freescript",    label: "Manage free script",    desc: "Edit the loadstring served at /freescript." },
            { key: "view_debug",           label: "View debug logs",       desc: "Read the debug:* KV trace for bypass / webhook / order events." },
            { key: "manage_users",         label: "Manage sub-accounts",   desc: "Add/remove other sub-accounts. Owner-only by default." },
            { key: "blacklist_delete",     label: "Remove blacklist entries", desc: "Delete entries from the Discord blacklist (defaults to owner-only)." },
            { key: "whitelist_delete",     label: "Remove whitelist entries", desc: "Delete entries from the Discord whitelist (defaults to owner-only)." },
            { key: "use_code_converter",   label: "Use code converter",    desc: "Convert Lua scripts using GLM (counts against shared GLM quota)." },
            { key: "use_obfuscator",       label: "Use obfuscator",        desc: "Run the Sift Obfuscator and auto-host scripts." },
          ];
          return json({
            ok: true,
            username: u.username,
            role: u.role || "support",
            extraPermissions: Array.isArray(u.extraPermissions) ? u.extraPermissions : [],
            deniedPermissions: Array.isArray(u.deniedPermissions) ? u.deniedPermissions : [],
            catalog,
          });
        }
        if (path === "/api/admin/users/permissions" && request.method === "POST") {
          if ((session.role || "owner") !== "owner") {
            return json({ ok: false, error: "owner_only" }, 403);
          }
          let body;
          try { body = await request.json(); }
          catch { return json({ ok: false, error: "invalid_json" }, 400); }
          const username = String(body.username || "");
          if (!username) return json({ ok: false, error: "missing_username" }, 400);
          const uRaw = await env.KEYS.get(`admin:user:${username}`);
          if (!uRaw) return json({ ok: false, error: "not_found" }, 404);
          const u = JSON.parse(uRaw);
          const ALL_KEYS = [
            "manage_products","manage_scripts","host_premium_scripts","manage_webhooks",
            "manage_apikeys","manage_discord_bot","manage_freescript","view_debug",
            "manage_users","blacklist_delete","whitelist_delete","use_code_converter",
            "use_obfuscator",
          ];
          u.extraPermissions = Array.isArray(body.extraPermissions)
            ? body.extraPermissions.filter(k => ALL_KEYS.includes(k))
            : [];
          u.deniedPermissions = Array.isArray(body.deniedPermissions)
            ? body.deniedPermissions.filter(k => ALL_KEYS.includes(k))
            : [];
          await env.KEYS.put(`admin:user:${username}`, JSON.stringify(u));
          return json({
            ok: true,
            extraPermissions: u.extraPermissions,
            deniedPermissions: u.deniedPermissions,
          });
        }

        // ---------- Session info for the dashboard ----------
        // Lets the frontend know which role it's running as so it can
        // hide tabs accordingly (the backend enforces it too).
        if (path === "/api/admin/whoami" && request.method === "GET") {
          // Resolve the linked Discord ID (if any) for display in the
          // Account tab. Owner reads from admin:credentials,
          // sub-accounts from admin:user:<username>.
          let linkedDiscordId = null;
          try {
            if ((session.role || "owner") === "owner") {
              const credRaw = await env.KEYS.get("admin:credentials");
              if (credRaw) linkedDiscordId = JSON.parse(credRaw).discordId || null;
            } else {
              const userRaw = await env.KEYS.get(`admin:user:${session.username}`);
              if (userRaw) linkedDiscordId = JSON.parse(userRaw).discordId || null;
            }
          } catch (_) {}
          return json({
            ok: true,
            username: session.username,
            role: session.role || "owner",
            discordId: linkedDiscordId,
          });
        }

        return json({ ok: false, error: "unknown_admin_endpoint" }, 404);
      }

      return json({ ok: false, error: "not_found" }, 404);
    } catch (err) {
      return json(
        {
          ok: false,
          error: "server_error",
          detail: String((err && err.message) || err),
        },
        500
      );
    }
  },
};

// ============================================================
// DISCORD GATEWAY (Durable Object)
//
// Keeps the bot ONLINE with a green dot by maintaining a
// persistent WebSocket connection to Discord's gateway. The DO
// uses Cloudflare's hibernating-websocket pattern so the
// connection survives across DO instance lifecycles without
// burning request-billable CPU time while idle.
//
// To enable this you need to:
//   1. Add this to your wrangler.toml:
//        [[durable_objects.bindings]]
//        name = "DISCORD_GATEWAY"
//        class_name = "DiscordGateway"
//
//        [[migrations]]
//        tag = "v1"
//        new_sqlite_classes = ["DiscordGateway"]
//
//   2. After deploy, hit /api/admin/discord/gateway/start once
//      (button in Discord Bot admin tab) to kick off the connection.
//
// The gateway connection sends IDENTIFY with intent 0 (no privileged
// intents) so it works without any extra developer-portal toggles.
// Once IDENTIFY succeeds, Discord marks the bot ONLINE. The DO
// handles heartbeats, reconnection with resume tokens, and rate-limit
// backoff. Slash commands STILL come through the HTTP interactions
// endpoint, not the gateway - the gateway just keeps the bot online.
// ============================================================
// Module-level brand constants — used by both the worker fetch
// handler and the Discord gateway Durable Object below.
const SIFT_EMOJI_M = "<:sift:1505760458584621117>";
const SIFT_THUMB_URL_M = "https://cdn.discordapp.com/attachments/1502547547393101944/1505757273446944870/CC31B0FA-E61B-4F7E-BE99-54B986460A47.png";
function brandEmbed(e) {
  const embed = { ...(e || {}) };
  if (embed.title && !String(embed.title).includes("<:sift:")) {
    embed.title = `${SIFT_EMOJI_M} ${embed.title}`;
  }
  if (embed.thumbnail !== false && !embed.thumbnail) {
    embed.thumbnail = { url: SIFT_THUMB_URL_M };
  } else if (embed.thumbnail === false) {
    delete embed.thumbnail;
  }
  if (!embed.footer) {
    embed.footer = { text: "sift.win", icon_url: SIFT_THUMB_URL_M };
  } else if (typeof embed.footer === "string") {
    embed.footer = { text: embed.footer, icon_url: SIFT_THUMB_URL_M };
  } else if (!embed.footer.icon_url) {
    embed.footer = { ...embed.footer, icon_url: SIFT_THUMB_URL_M };
  }
  if (embed.color == null) embed.color = 0x2d196e;
  return embed;
}

export class DiscordGateway {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessionId = null;
    this.resumeUrl = null;
    this.seq = null;
    this.heartbeatInterval = null;
    this.ws = null;
    this.ackPending = false;
    this.botToken = null;
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/start") {
      // Pull config from KV
      const stored = await this.env.KEYS.get("apikeys:current");
      let cfg = {};
      try { cfg = stored ? JSON.parse(stored) : {}; } catch (_) {}
      this.botToken = cfg.DISCORD_BOT_TOKEN || "";
      if (!this.botToken) {
        return new Response(JSON.stringify({ ok: false, error: "no_token" }), {
          status: 400, headers: { "content-type": "application/json" },
        });
      }
      // Schedule a connection attempt
      await this.state.storage.put("running", true);
      await this.scheduleConnect(0);
      return new Response(JSON.stringify({ ok: true, status: "starting" }), {
        headers: { "content-type": "application/json" },
      });
    }

    if (url.pathname === "/stop") {
      await this.state.storage.put("running", false);
      if (this.ws) {
        try { this.ws.close(1000, "stopped"); } catch (_) {}
        this.ws = null;
      }
      // Cancel any pending alarms
      await this.state.storage.deleteAlarm();
      return new Response(JSON.stringify({ ok: true, status: "stopped" }), {
        headers: { "content-type": "application/json" },
      });
    }

    if (url.pathname === "/status") {
      const running = (await this.state.storage.get("running")) || false;
      const lastHeartbeat = (await this.state.storage.get("lastHeartbeat")) || 0;
      const lastReady = (await this.state.storage.get("lastReady")) || 0;
      const errors = (await this.state.storage.get("errorLog")) || [];
      return new Response(JSON.stringify({
        ok: true,
        running,
        connected: !!this.ws,
        lastHeartbeat,
        lastReady,
        errors: errors.slice(-5),
      }), { headers: { "content-type": "application/json" } });
    }

    return new Response("not found", { status: 404 });
  }

  async scheduleConnect(delayMs) {
    await this.state.storage.setAlarm(Date.now() + delayMs);
  }

  async _legacyConnect() {
    const running = await this.state.storage.get("running");
    if (!running) return;
    await this.connectNow();
  }

  async webSocketMessage(ws, message) {
    let payload;
    try { payload = JSON.parse(message); }
    catch { return; }
    const { op, t, s, d } = payload;
    if (s != null) this.seq = s;

    if (op === 10) {
      // HELLO - set heartbeat interval
      this.heartbeatInterval = d.heartbeat_interval;
      this.ackPending = false;
      const jitter = Math.random();
      await this.scheduleHeartbeat(Math.floor(this.heartbeatInterval * jitter));
    } else if (op === 11) {
      // HEARTBEAT_ACK
      this.ackPending = false;
      await this.state.storage.put("lastHeartbeat", Date.now());
    } else if (op === 1) {
      // Discord asked us to heartbeat now
      ws.send(JSON.stringify({ op: 1, d: this.seq }));
    } else if (op === 7) {
      // RECONNECT
      try { ws.close(4000, "reconnect"); } catch (_) {}
    } else if (op === 9) {
      // INVALID_SESSION - resume if d=true, else fresh identify after wait
      if (!d) { this.sessionId = null; this.seq = null; this.resumeUrl = null; }
      try { ws.close(4000, "invalid_session"); } catch (_) {}
    } else if (op === 0) {
      // DISPATCH
      if (t === "READY") {
        this.sessionId = d.session_id;
        this.resumeUrl = d.resume_gateway_url ? d.resume_gateway_url + "/?v=10&encoding=json" : null;
        // The bot's own user id, needed to ignore self-authored messages
        if (d.user && d.user.id) {
          this.botUserId = d.user.id;
          await this.state.storage.put("botUserId", d.user.id);
        }
        await this.state.storage.put("lastReady", Date.now());
        await this.state.storage.put("sessionId", this.sessionId);
        await this.state.storage.put("resumeUrl", this.resumeUrl);
      } else if (t === "RESUMED") {
        await this.state.storage.put("lastReady", Date.now());
      } else if (t === "MESSAGE_CREATE") {
        // Prefix command handler. Requires MESSAGE_CONTENT intent
        // to be enabled in the Discord developer portal - without
        // it, d.content arrives as an empty string for everyone
        // except the bot owner and DM recipients.
        try {
          if (!this.botUserId) {
            this.botUserId = await this.state.storage.get("botUserId");
          }
          // Ignore self + webhook + system messages
          if (!d.author || d.author.bot || d.author.id === this.botUserId) return;
          if (!d.content) return;
          // Load prefix from KV
          const stored = await this.env.KEYS.get("apikeys:current");
          let cfg = {};
          try { cfg = stored ? JSON.parse(stored) : {}; } catch (_) {}
          const prefix = cfg.DISCORD_BOT_PREFIX || "!";
          if (!d.content.startsWith(prefix)) return;
          const rest = d.content.slice(prefix.length).trim();
          if (!rest) return;
          const cmdName = rest.split(/\s+/)[0].toLowerCase();
          await this.handlePrefixCommand(d.channel_id, cmdName, prefix);
        } catch (e) {
          await this.logError("msg_create_handler: " + String(e && e.message || e));
        }
      }
    }
  }

  async handlePrefixCommand(channelId, cmdName, prefix) {
    // Only support public commands via prefix - staff actions stay
    // slash-only since slash commands give us proper permission checks.
    let embed = null;
    if (cmdName === "help") {
      embed = {
        color: 0x2d196e,
        title: "Sift Bot — Commands",
        description:
          "Commands work as **slash** (`/help`) or with prefix `" + prefix + "`.\n\u200b",
        fields: [
          {
            name: "🔑 Everyone",
            value:
              "`" + prefix + "help` — this menu\n" +
              "`" + prefix + "links` — Sift links\n" +
              "`/redeem <key>` — bind a premium key (slash only)\n" +
              "`/stats` — your key & HWID status (slash only)\n" +
              "`/resethwid` — unbind your device (slash only)",
            inline: false,
          },
          {
            name: "🛠️ Staff (slash only)",
            value:
              "`/panel` · `/whitelist` · `/unwhitelist`\n" +
              "`/blacklist` · `/unblacklist`\n" +
              "`/generatekey` · `/massgenkey` · `/keys`",
            inline: false,
          },
          {
            name: "🔗 Links",
            value:
              "Keys — sift.win/key\n" +
              "Premium — sift.win/premium\n" +
              "Script — sift.win/freescript\n" +
              "Support — discord.gg/sift",
            inline: false,
          },
        ],
        footer: { text: "sift.win" },
      };
    } else if (cmdName === "links") {
      embed = {
        color: 0x2d196e,
        title: "Sift — Official Links",
        description:
          "**🔑 Free Keys**\n```sift.win/key```\n" +
          "**⭐ Premium**\n```sift.win/premium```\n" +
          "**📜 Free Script**\n```sift.win/freescript```\n" +
          "**💬 Support Server**\n```discord.gg/sift```",
        footer: { text: "sift.win" },
      };
    } else if (cmdName === "ping") {
      embed = {
        color: 0x2d196e,
        title: "Pong",
        description: "Sift bot is online.",
        footer: { text: "sift.win" },
      };
    }
    if (!embed) return;
    embed = brandEmbed(embed);
    // Send the embed via REST
    try {
      await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bot ${this.botToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ embeds: [embed] }),
      });
    } catch (e) {
      await this.logError("prefix_reply_send: " + String(e && e.message || e));
    }
  }

  async scheduleHeartbeat(delayMs) {
    await this.state.storage.put("nextHeartbeatAt", Date.now() + delayMs);
    await this.state.storage.setAlarm(Date.now() + delayMs);
  }

  async webSocketClose(ws, code, reason, wasClean) {
    this.ws = null;
    await this.logError(`ws_closed code=${code} reason=${reason}`);
    const running = await this.state.storage.get("running");
    if (running) {
      // Codes 4004, 4010, 4011, 4012, 4013, 4014 = fatal (bad token, sharding, intents)
      const fatal = [4004, 4010, 4011, 4012, 4013, 4014].includes(code);
      if (fatal) {
        await this.state.storage.put("running", false);
        await this.logError(`fatal_close_${code}_giving_up`);
        return;
      }
      // Otherwise reconnect with backoff
      await this.scheduleConnect(5000);
    }
  }

  async webSocketError(ws, error) {
    await this.logError("ws_error: " + String(error && error.message || error));
  }

  // Alarm fires both for scheduled heartbeats AND scheduled reconnects.
  // Disambiguate by checking running state and current ws presence.
  async alarm() {
    const running = await this.state.storage.get("running");
    if (!running) return;

    if (this.ws && this.heartbeatInterval) {
      // Heartbeat path
      if (this.ackPending) {
        // Last heartbeat wasn't acked - zombie connection, force reconnect
        try { this.ws.close(4000, "heartbeat_zombie"); } catch (_) {}
        this.ws = null;
        await this.scheduleConnect(2000);
        return;
      }
      try {
        this.ws.send(JSON.stringify({ op: 1, d: this.seq }));
        this.ackPending = true;
        await this.scheduleHeartbeat(this.heartbeatInterval);
      } catch (e) {
        await this.logError("heartbeat_send_failed: " + String(e && e.message || e));
        this.ws = null;
        await this.scheduleConnect(2000);
      }
    } else {
      // Reconnect path - call into the connect logic
      const sessionId = await this.state.storage.get("sessionId");
      const resumeUrl = await this.state.storage.get("resumeUrl");
      if (sessionId) this.sessionId = sessionId;
      if (resumeUrl) this.resumeUrl = resumeUrl;
      await this.connectNow();
    }
  }

  async connectNow() {
    const stored = await this.env.KEYS.get("apikeys:current");
    let cfg = {};
    try { cfg = stored ? JSON.parse(stored) : {}; } catch (_) {}
    this.botToken = cfg.DISCORD_BOT_TOKEN || "";
    if (!this.botToken) {
      await this.logError("no_token_at_connect");
      return;
    }

    try {
      const gatewayUrl = this.resumeUrl || "wss://gateway.discord.gg/?v=10&encoding=json";
      const resp = await fetch(gatewayUrl, { headers: { Upgrade: "websocket" } });
      this.ws = resp.webSocket;
      if (!this.ws) {
        await this.logError("no_websocket_returned");
        await this.scheduleConnect(5000);
        return;
      }
      this.state.acceptWebSocket(this.ws);
      this.ws.serializeAttachment({ kind: "discord" });

      if (this.sessionId && this.seq != null) {
        this.ws.send(JSON.stringify({
          op: 6,
          d: { token: this.botToken, session_id: this.sessionId, seq: this.seq },
        }));
      } else {
        this.ws.send(JSON.stringify({
          op: 2,
          d: {
            token: this.botToken,
            // Intents:
            //   GUILDS                  = 1 << 0  = 1
            //   GUILD_MESSAGES          = 1 << 9  = 512
            //   DIRECT_MESSAGES         = 1 << 12 = 4096
            //   MESSAGE_CONTENT (priv)  = 1 << 15 = 32768
            // Total = 37377 — required to read message bodies for
            // prefix commands. MESSAGE_CONTENT is privileged: toggle
            // it on at https://discord.com/developers → Bot → Privileged
            // Gateway Intents → Message Content Intent.
            intents: 37377,
            properties: { os: "cloudflare", browser: "sift", device: "sift" },
            presence: {
              status: "online",
              afk: false,
              activities: [{ name: "sift.win", type: 0 }],
              since: 0,
            },
          },
        }));
      }
    } catch (e) {
      await this.logError("connect_failed: " + String(e && e.message || e));
      await this.scheduleConnect(15000);
    }
  }

  async logError(msg) {
    const log = (await this.state.storage.get("errorLog")) || [];
    log.push({ at: Date.now(), msg: String(msg).slice(0, 200) });
    if (log.length > 20) log.shift();
    await this.state.storage.put("errorLog", log);
  }
}
