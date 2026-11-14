// ==UserScript==
// @name         Adobe Firefly Credential Helper
// @namespace    chatgpt2api-firefly
// @version      5.33
// @description  Sync current Adobe login tokens without generating images.
// @match        https://firefly.adobe.com/*
// @match        https://auth.services.adobe.com/*
// @match        https://account.adobe.com/*
// @match        https://adobeid.services.adobe.com/*
// @match        https://*.identity.adobe.com/*
// @match        https://*.adobelogin.com/*
// @match        https://accounts.google.com/*
// @downloadURL  __CANVAS_ORIGIN__/api/internal/firefly/token-helper.user.js
// @updateURL    __CANVAS_ORIGIN__/api/internal/firefly/token-helper.user.js
// @run-at       document-start
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// ==/UserScript==

(() => {
  "use strict";

  const page = unsafeWindow;
  const API_BASE = "__CANVAS_ORIGIN__";
  const HELPER_VERSION = "5.33";
  const IS_FIREFLY_PAGE = location.hostname.toLowerCase() === "firefly.adobe.com";
  const IS_GOOGLE_ACCOUNT_PAGE = location.hostname.toLowerCase() === "accounts.google.com";
  const IS_ADOBE_UI_PAGE = IS_FIREFLY_PAGE
    || /(^|\.)adobe\.com$/i.test(location.hostname)
    || /(^|\.)adobelogin\.com$/i.test(location.hostname);
  const AUTO_LOGIN_CLICK_INTERVAL_MS = 2 * 1000;
  const AUTO_LOGIN_SAME_STAGE_INTERVAL_MS = 12 * 1000;
  const AUTO_LOGIN_FAST_RETRY_MS = 300;
  const AUTO_LOGIN_EMAIL_TRANSITION_MS = 5 * 1000;
  const AUTO_LOGIN_STORAGE_KEY = "firefly-auto-login-last-at";
  const AUTO_LOGIN_STATE_STORAGE_KEY = "firefly-auto-login-state";
  const AUTO_LOGIN_STAGE_STORAGE = Object.freeze({
    fingerprint: "firefly-auto-login-stage-fingerprint",
    clickedAt: "firefly-auto-login-stage-clicked-at",
  });
  const AUTO_LOGIN_TRANSITION_STORAGE = Object.freeze({
    fingerprint: "firefly-auto-login-transition-fingerprint",
    until: "firefly-auto-login-transition-until",
  });
  const NETWORK_HOOK_VERIFY_INTERVAL_MS = 2 * 1000;
  const POST_LOGIN_MODAL_DISMISS_WINDOW_MS = 3 * 60 * 1000;
  const POST_LOGIN_MODAL_SETTLE_MS = 1 * 1000;
  const POST_LOGIN_MODAL_STORAGE = Object.freeze({
    dismissUntil: "firefly-post-login-modal-dismiss-until",
    settleUntil: "firefly-post-login-modal-settle-until",
  });
  const AUTO_LOGIN_CREDENTIAL_STORAGE = Object.freeze({
    email: "firefly-auto-login-email",
    password: "firefly-auto-login-password",
    error: "firefly-auto-login-credential-error",
    userId: "firefly-auto-login-account-user-id",
    accountSwitchRequired: "firefly-auto-login-account-switch-required",
  });
  const AUTO_LOGIN_PROFILES_STORAGE_KEY = "firefly-auto-login-profiles";
  const ACTIVE_LOGIN_EMAIL_STORAGE_KEY = "firefly-active-login-email";
  const GENERATION_PATHS = new Set([
    "/v2/3p-images/generate-async",
    "/v2/images/generate-async",
  ]);
  const captured = {token: ""};
  let imsInstance = null;
  let observedAccessToken = "";
  let lastSyncAttemptToken = "";
  let lastSyncAttemptAt = 0;
  let syncInFlight = null;
  let pairVerified = false;
  let generationSequence = 0;
  const generationObservations = new Map();

  let serverArpUsageCount = 0;
  let serverThreshold = 0;
  let serverInflight = 0;
  let serverMaxConcurrency = 6;
  let serverPendingReason = "";
  let serverAccountMissing = false;
  let serverAccountStatuses = [];
  let serverSherlock = null;
  let lastAutoLoginAt = Math.max(0, Number(GM_getValue(AUTO_LOGIN_STORAGE_KEY, 0)) || 0);
  let autoLoginCredentialError = Boolean(GM_getValue(AUTO_LOGIN_CREDENTIAL_STORAGE.error, false));
  let autoLoginAccountSwitchRequired = Boolean(
    GM_getValue(AUTO_LOGIN_CREDENTIAL_STORAGE.accountSwitchRequired, false),
  );
  let postLoginModalDismissUntil = Math.max(
    0,
    Number(GM_getValue(POST_LOGIN_MODAL_STORAGE.dismissUntil, 0)) || 0,
  );
  let postLoginModalSettleUntil = Math.max(
    0,
    Number(GM_getValue(POST_LOGIN_MODAL_STORAGE.settleUntil, 0)) || 0,
  );
  let lastPostLoginModalDismissAttemptAt = 0;
  let lastGoogleAccountClickAt = 0;
  let lastGoogleAccountClickEmail = "";
  let pollInFlight = false;
  const escapeHtml = value => String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

  const safeError = error => String(error?.message || error || "未知错误")
    .replace(/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g, "[redacted-token]")
    .slice(0, 180);

  const stripBearer = value => String(value || "").replace(/^Bearer\s+/i, "").trim();

  const hasOAuthCallbackFragment = () => {
    const fragment = String(location.hash || "").replace(/^#/, "");
    if (!fragment) return false;
    try {
      const params = new URLSearchParams(fragment);
      return params.has("access_token") || params.has("id_token");
    } catch {
      return /(?:^|&)access_token=|(?:^|&)id_token=/i.test(fragment);
    }
  };

  const urlWithoutOAuthCallbackFragment = () => {
    try {
      const url = new URL(location.href);
      if (hasOAuthCallbackFragment()) url.hash = "";
      return url.href;
    } catch {
      return `${location.origin}${location.pathname}${location.search}`;
    }
  };

  const clearProcessedOAuthCallbackFragment = () => {
    if (!IS_FIREFLY_PAGE || !hasOAuthCallbackFragment()) return false;
    try {
      history.replaceState(history.state, document.title, `${location.pathname}${location.search}`);
      return true;
    } catch {
      return false;
    }
  };

  const normalizeLoginProfiles = raw => {
    if (!Array.isArray(raw)) return [];
    return raw
      .map(item => ({
        email: String(item?.email || "").trim(),
        password: String(item?.password || ""),
        userId: String(item?.userId || "").trim(),
      }))
      .filter(item => item.email && item.password)
      .filter((item, index, items) => items.findIndex(
        candidate => candidate.email.toLowerCase() === item.email.toLowerCase()
      ) === index);
  };

  const savedLoginProfiles = () => {
    const profiles = normalizeLoginProfiles(GM_getValue(AUTO_LOGIN_PROFILES_STORAGE_KEY, []));
    if (profiles.length) return profiles;
    const legacy = {
      email: String(GM_getValue(AUTO_LOGIN_CREDENTIAL_STORAGE.email, "") || "").trim(),
      password: String(GM_getValue(AUTO_LOGIN_CREDENTIAL_STORAGE.password, "") || ""),
      userId: String(GM_getValue(AUTO_LOGIN_CREDENTIAL_STORAGE.userId, "") || "").trim(),
    };
    return legacy.email && legacy.password ? [legacy] : [];
  };

  const saveLoginProfiles = profiles => {
    GM_setValue(AUTO_LOGIN_PROFILES_STORAGE_KEY, normalizeLoginProfiles(profiles));
  };

  const loginProfileForEmail = email => {
    const normalized = String(email || "").trim().toLowerCase();
    return savedLoginProfiles().find(item => item.email.toLowerCase() === normalized) || null;
  };

  const loginProfileForUser = userId => {
    const normalized = String(userId || "").trim();
    return savedLoginProfiles().find(item => item.userId === normalized) || null;
  };

  let activeLoginEmail = String(
    GM_getValue(ACTIVE_LOGIN_EMAIL_STORAGE_KEY, "") || "",
  ).trim();

  const getSavedLoginCredentials = () => {
    const profiles = savedLoginProfiles();
    if (!profiles.length) {
      return {email: "", password: "", userId: ""};
    }
    const currentUser = tokenUserId(captured.token);
    const currentProfile = loginProfileForUser(currentUser);
    if (currentUser && !currentProfile) {
      return {email: "", password: "", userId: currentUser};
    }
    return currentProfile || loginProfileForEmail(activeLoginEmail) || profiles[0];
  };

  const hasSavedLoginCredentials = () => {
    const credentials = getSavedLoginCredentials();
    return Boolean(credentials.email && credentials.password);
  };

  const autoLoginNeedsAccountReconfiguration = () => {
    const profiles = savedLoginProfiles();
    if (!profiles.length) return false;
    const currentUser = tokenUserId(captured.token);
    return Boolean(currentUser && !loginProfileForUser(currentUser));
  };

  const hasUsableSavedLoginCredentials = () => (
    hasSavedLoginCredentials() && !autoLoginNeedsAccountReconfiguration()
  );

  const activateLoginProfile = (userId = "", email = "") => {
    const nextEmail = String(email || "").trim();
    activeLoginEmail = nextEmail;
    GM_setValue(ACTIVE_LOGIN_EMAIL_STORAGE_KEY, activeLoginEmail);
    const profile = loginProfileForEmail(activeLoginEmail);
    autoLoginAccountSwitchRequired = false;
    GM_setValue(AUTO_LOGIN_CREDENTIAL_STORAGE.accountSwitchRequired, false);
    GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "configured");
    if (profile && userId && !profile.userId) rememberLoginProfileUserId(userId);
  };

  const rememberLoginProfileUserId = userId => {
    const next = String(userId || "").trim();
    if (!next) return;
    const profiles = savedLoginProfiles();
    const active = loginProfileForEmail(activeLoginEmail) || getSavedLoginCredentials();
    const index = profiles.findIndex(
      item => item.email.toLowerCase() === String(active.email || "").toLowerCase(),
    );
    if (index >= 0 && !profiles[index].userId) {
      profiles[index] = {...profiles[index], userId: next};
      saveLoginProfiles(profiles);
    }
    const currentProfile = loginProfileForUser(next);
    if (currentProfile) activeLoginEmail = currentProfile.email;
  };

  const clearLoginCredentialError = () => {
    if (!autoLoginCredentialError) return;
    autoLoginCredentialError = false;
    GM_setValue(AUTO_LOGIN_CREDENTIAL_STORAGE.error, false);
  };

  const armPostLoginModalDismissal = ({settle = false} = {}) => {
    const now = Date.now();
    postLoginModalDismissUntil = now + POST_LOGIN_MODAL_DISMISS_WINDOW_MS;
    GM_setValue(POST_LOGIN_MODAL_STORAGE.dismissUntil, postLoginModalDismissUntil);
    if (settle) {
      postLoginModalSettleUntil = now + POST_LOGIN_MODAL_SETTLE_MS;
      GM_setValue(POST_LOGIN_MODAL_STORAGE.settleUntil, postLoginModalSettleUntil);
    }
  };

  const clearPostLoginModalDismissal = () => {
    postLoginModalDismissUntil = 0;
    postLoginModalSettleUntil = 0;
    GM_setValue(POST_LOGIN_MODAL_STORAGE.dismissUntil, 0);
    GM_setValue(POST_LOGIN_MODAL_STORAGE.settleUntil, 0);
  };

  const payload = token => {
    try {
      const raw = stripBearer(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(atob(raw + "=".repeat((4 - raw.length % 4) % 4)));
    } catch {
      return {};
    }
  };

  const tokenUserId = token => {
    const claims = payload(token);
    return String(claims.user_id || claims.aa_id || "").trim();
  };

  const bindCurrentBrowserToLoginProfile = () => {
    const currentUser = tokenUserId(captured.token);
    if (!currentUser || loginProfileForUser(currentUser)) return false;
    const profiles = savedLoginProfiles();
    if (!profiles.length) return false;
    const activeProfile = loginProfileForEmail(activeLoginEmail);
    const unboundProfiles = profiles.filter(profile => !profile.userId);
    const target = activeProfile && !activeProfile.userId
      ? activeProfile
      : unboundProfiles.length === 1
        ? unboundProfiles[0]
        : null;
    if (!target) return false;
    const index = profiles.findIndex(
      profile => profile.email.toLowerCase() === target.email.toLowerCase(),
    );
    if (index < 0) return false;
    profiles[index] = {...profiles[index], userId: currentUser};
    saveLoginProfiles(profiles);
    activeLoginEmail = profiles[index].email;
    GM_setValue(ACTIVE_LOGIN_EMAIL_STORAGE_KEY, activeLoginEmail);
    GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "configured");
    return true;
  };

  const tokenClientId = token => String(payload(token).client_id || "").trim();

  const tokenCreatedAt = token => {
    const claims = payload(token);
    const raw = Number(claims.created_at || claims.iat || 0);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return raw >= 10_000_000_000 ? raw / 1000 : raw;
  };

  const tokenFingerprint = tokenValue => {
    const token = stripBearer(tokenValue);
    if (!token) return "";
    let hash = 2166136261;
    for (let index = 0; index < token.length; index += 1) {
      hash ^= token.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    const user = tokenUserId(token).slice(-8) || "unknown";
    const createdAt = Math.trunc(tokenCreatedAt(token) || 0);
    return `${user}:${createdAt}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
  };

  const shortFingerprint = value => {
    const text = String(value || "");
    if (!text) return "";
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  };

  page.addEventListener("onImsLibInstance", event => {
    if (event.detail?.clientId === "clio-playground-web") imsInstance = event.detail.instance;
  });

  const currentIMS = () => {
    page.dispatchEvent(new page.Event("getImsLibInstance"));
    const globalIMS = page.adobeIMS;
    if (!imsInstance && globalIMS?.adobeIdData?.client_id === "clio-playground-web") imsInstance = globalIMS;
    return imsInstance;
  };

  const currentAccessToken = () => {
    const ims = currentIMS();
    const info = ims?.getAccessToken?.();
    if (ims && (!info || info.isGuestToken)) return "";
    const token = stripBearer(info?.token || "");
    const observed = tokenClientId(observedAccessToken) === "clio-playground-web" ? observedAccessToken : "";
    if (tokenClientId(token) === "clio-playground-web" && tokenUserId(token)) {
      return observed && tokenUserId(observed) === tokenUserId(token) && tokenCreatedAt(observed) > tokenCreatedAt(token) ? observed : token;
    }
    return observed;
  };

  const copy = text => typeof GM_setClipboard === "function"
    ? GM_setClipboard(text)
    : navigator.clipboard?.writeText(text);

  const browserContext = () => {
    const nav = page.navigator || navigator;
    const uaData = nav?.userAgentData;
    const brands = [];
    try {
      for (const item of Array.from(uaData?.brands || []).slice(0, 8)) {
        const brand = String(item?.brand || "").trim();
        const version = String(item?.version || "").trim();
        if (brand && version) brands.push({brand, version});
      }
    } catch {}
    let languages = [];
    try {
      languages = Array.from(nav?.languages || [])
        .map(value => String(value || "").trim())
        .filter(Boolean)
        .slice(0, 10);
    } catch {}
    return {
      browser_user_agent: String(nav?.userAgent || "").trim(),
      browser_user_agent_data: {
        brands,
        mobile: Boolean(uaData?.mobile),
        platform: String(uaData?.platform || "").trim(),
      },
      browser_language: String(nav?.language || "").trim(),
      browser_languages: languages,
    };
  };

  const exportText = () => {
    const token = currentAccessToken();
    const claims = payload(token);
    return JSON.stringify({accounts: [{
      access_token: token,
      source_type: "adobe_firefly",
      type: "firefly",
      user_id: claims.user_id || claims.aa_id || "",
      client_id: claims.client_id || "clio-playground-web",
      image_quota_unknown: true,
    }]}, null, 2);
  };

  const statusFooter = `
    <div style="font-size:11px;color:#a8a29e;margin-top:5px;line-height:1.45">
      单账号最多 ${serverMaxConcurrency} 个并发。Sherlock 会话由画布后端每 5 分钟自动刷新，提交遇到 408 时自动更换并重试；本脚本只同步登录 Token，不会点击生成、修改提示词或自动重试生图。
    </div>`;

  const updateCounterDisplay = () => {
    const countVal = document.querySelector("#firefly-token-helper [data-count-val]");
    const countMax = document.querySelector("#firefly-token-helper [data-count-max]");
    const inflightVal = document.querySelector("#firefly-token-helper [data-inflight-val]");
    const concurrencyVal = document.querySelector("#firefly-token-helper [data-concurrency-val]");
    if (countVal) countVal.textContent = serverSherlock ? (serverSherlock.ready ? "可用" : serverSherlock.refreshing ? "刷新中" : "待刷新") : String(serverArpUsageCount);
    if (countMax) countMax.textContent = serverSherlock ? "自动刷新" : String(serverThreshold);
    if (inflightVal) inflightVal.textContent = String(serverInflight);
    if (concurrencyVal) concurrencyVal.textContent = String(serverMaxConcurrency);
  };

  const updateLoginCredentialDisplay = () => {
    const state = document.querySelector("#firefly-token-helper [data-login-state]");
    const clearButton = document.querySelector("#firefly-token-helper [data-login-clear]");
    if (state) {
      if (autoLoginNeedsAccountReconfiguration()) {
        state.textContent = "自动登录：当前浏览器账号未配置，请补充该 Adobe 账号的登录信息";
        state.style.color = "#fbbf24";
      } else if (autoLoginCredentialError) {
        state.textContent = "自动登录：Adobe 已拒绝当前密码，自动提交已暂停";
        state.style.color = "#fca5a5";
      } else if (hasSavedLoginCredentials()) {
        const profiles = savedLoginProfiles();
        state.textContent = `自动登录：已配置 ${profiles.length} 个 Adobe 账号${activeLoginEmail ? `，当前目标 ${activeLoginEmail}` : ""}`;
        state.style.color = "#86efac";
      } else {
        state.textContent = "自动登录：未配置";
        state.style.color = "#fcd34d";
      }
    }
    if (clearButton) clearButton.disabled = !hasSavedLoginCredentials();
  };

  const renderStatus = (customMessage = "", color = "#60a5fa") => {
    const status = document.querySelector("#firefly-token-helper [data-status]");
    if (!status) return;
    if (customMessage) {
      status.innerHTML = `<div style="color:${color};line-height:1.55">${escapeHtml(customMessage)}</div>${statusFooter}`;
      updateCounterDisplay();
      return;
    }
    if (!currentAccessToken()) {
      status.innerHTML = "<span style='color:#fbbf24'>⏳ 等待 Firefly 登录会话；登录后即可同步，不需要生图。</span>" + statusFooter;
      updateCounterDisplay();
      return;
    }
    if (serverAccountMissing) {
      status.innerHTML = `<span style='color:#fbbf24'>⏳ 当前账号尚未同步；读取网页登录 Token 后会通过只读接口验证并加入账号池。</span>${statusFooter}`;
      updateCounterDisplay();
      return;
    }
    if (serverSherlock && !serverPendingReason) {
      status.innerHTML = `<span style='color:#38bdf8'>${escapeHtml(serverSherlock.last_error || (serverSherlock.ready ? "✓ 后端 Sherlock 会话可用，408 将自动更换会话重试。" : "⏳ 后端正在获取 Sherlock 会话。"))}</span>${statusFooter}`;
      updateCounterDisplay();
      return;
    }
    if (pairVerified) {
      status.innerHTML = `<span style='color:#4ade80'>✓ 当前登录 Token 已通过 Adobe 只读接口校验，Sherlock 会话由后端自动维护。</span>${statusFooter}`;
      updateCounterDisplay();
      return;
    }
    status.innerHTML = `<span style='color:#38bdf8'>✓ 已保留账号凭据，后端将自动获取 Sherlock 会话用于生成。</span>${statusFooter}`;
    updateCounterDisplay();
  };

  const closeLoginCredentialDialog = () => {
    document.getElementById("firefly-login-credential-dialog")?.remove();
  };

  const openLoginCredentialDialog = () => {
    if (!document.body) return;
    closeLoginCredentialDialog();
    const resolvedCredentials = getSavedLoginCredentials();
    const activeProfile = loginProfileForEmail(activeLoginEmail);
    const current = resolvedCredentials.email
      ? resolvedCredentials
      : activeProfile || resolvedCredentials;
    const overlay = document.body.appendChild(document.createElement("div"));
    overlay.id = "firefly-login-credential-dialog";
    overlay.style.cssText = "position:fixed;z-index:2147483647;inset:0;background:#0009;display:flex;align-items:center;justify-content:center;padding:20px;font:14px system-ui";
    overlay.innerHTML = `
      <div role="dialog" aria-modal="true" aria-label="配置 Firefly 自动登录" style="width:min(430px,100%);padding:18px;background:#171717;color:#fff;border:1px solid #525252;border-radius:12px;box-shadow:0 16px 50px #000b">
        <div style="font-size:16px;font-weight:700;margin-bottom:12px">配置 Firefly 多账号自动登录</div>
        <label style="display:block;margin-bottom:10px">
          <span style="display:block;margin-bottom:5px;color:#d4d4d4">Adobe 邮箱</span>
          <input data-login-email type="email" autocomplete="off" spellcheck="false" style="width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #525252;border-radius:7px;background:#0a0a0a;color:#fff" />
        </label>
        <label style="display:block;margin-bottom:10px">
          <span style="display:block;margin-bottom:5px;color:#d4d4d4">Adobe 密码</span>
          <input data-login-password type="password" autocomplete="off" style="width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #525252;border-radius:7px;background:#0a0a0a;color:#fff" />
        </label>
        <div data-login-dialog-error style="display:none;margin-bottom:10px;color:#fca5a5"></div>
        <div style="font-size:11px;color:#a3a3a3;line-height:1.5;margin-bottom:10px">输入不同邮箱即可添加或更新对应账号；旧账号会保留。信息仅保存在当前浏览器的 Tampermonkey 脚本私有存储中，不会写入项目、后端账号文件、凭据导出框或日志。</div>
        <div data-login-profiles style="font-size:11px;color:#93c5fd;line-height:1.5;margin-bottom:14px"></div>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button data-login-cancel style="background:#404040;color:#fff;border:0;border-radius:7px;padding:7px 13px;cursor:pointer">取消</button>
          <button data-login-save style="background:#2563eb;color:#fff;border:0;border-radius:7px;padding:7px 13px;cursor:pointer">保存登录信息</button>
        </div>
      </div>`;
    const emailInput = overlay.querySelector("[data-login-email]");
    const passwordInput = overlay.querySelector("[data-login-password]");
    const errorBox = overlay.querySelector("[data-login-dialog-error]");
    const profilesBox = overlay.querySelector("[data-login-profiles]");
    const profiles = savedLoginProfiles();
    profilesBox.textContent = profiles.length
      ? `已保存：${profiles.map(item => item.email).join("、")}`
      : "尚未保存任何账号。";
    emailInput.value = current.email;
    passwordInput.placeholder = current.password ? "留空则保留已保存的密码" : "输入 Adobe 密码";
    overlay.querySelector("[data-login-cancel]").onclick = closeLoginCredentialDialog;
    overlay.addEventListener("click", event => {
      if (event.target === overlay) closeLoginCredentialDialog();
    });
    overlay.addEventListener("keydown", event => {
      if (event.key === "Escape") closeLoginCredentialDialog();
    });
    overlay.querySelector("[data-login-save]").onclick = () => {
      const email = String(emailInput.value || "").trim();
      const password = String(passwordInput.value || current.password || "");
      if (!email || !password) {
        errorBox.textContent = "请完整填写 Adobe 邮箱和密码。";
        errorBox.style.display = "block";
        (!email ? emailInput : passwordInput).focus();
        return;
      }
      const nextProfiles = savedLoginProfiles();
      const index = nextProfiles.findIndex(
        item => item.email.toLowerCase() === email.toLowerCase(),
      );
      const existing = index >= 0 ? nextProfiles[index] : null;
      const finalPassword = password || existing?.password || "";
      const currentBrowserUserId = tokenUserId(captured.token);
      const nextProfile = {
        email,
        password: finalPassword,
        userId: currentBrowserUserId
          || existing?.userId
          || (email === current.email ? current.userId : ""),
      };
      if (index >= 0) nextProfiles[index] = nextProfile;
      else nextProfiles.push(nextProfile);
      saveLoginProfiles(nextProfiles);
      GM_setValue(AUTO_LOGIN_CREDENTIAL_STORAGE.error, false);
      GM_setValue(AUTO_LOGIN_CREDENTIAL_STORAGE.accountSwitchRequired, false);
      GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "configured");
      GM_setValue(AUTO_LOGIN_STORAGE_KEY, 0);
      GM_setValue(AUTO_LOGIN_STAGE_STORAGE.fingerprint, "");
      GM_setValue(AUTO_LOGIN_STAGE_STORAGE.clickedAt, 0);
      lastAutoLoginAt = 0;
      autoLoginCredentialError = false;
      autoLoginAccountSwitchRequired = false;
      activateLoginProfile(nextProfile.userId, email);
      closeLoginCredentialDialog();
      updateLoginCredentialDisplay();
      renderStatus(`✓ 已保存 ${nextProfiles.length} 个 Adobe 账号；自动登录只会使用当前已登录账号。`, "#4ade80");
      setTimeout(tryAutoLogin, 0);
    };
    setTimeout(() => emailInput.focus(), 0);
  };

  const clearSavedLoginCredentials = () => {
    GM_setValue(AUTO_LOGIN_PROFILES_STORAGE_KEY, []);
    GM_setValue(AUTO_LOGIN_CREDENTIAL_STORAGE.email, "");
    GM_setValue(AUTO_LOGIN_CREDENTIAL_STORAGE.password, "");
    GM_setValue(AUTO_LOGIN_CREDENTIAL_STORAGE.error, false);
    GM_setValue(AUTO_LOGIN_CREDENTIAL_STORAGE.userId, "");
    GM_setValue(AUTO_LOGIN_CREDENTIAL_STORAGE.accountSwitchRequired, false);
    GM_setValue(ACTIVE_LOGIN_EMAIL_STORAGE_KEY, "");
    GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "credentials_cleared");
    autoLoginCredentialError = false;
    autoLoginAccountSwitchRequired = false;
    activeLoginEmail = "";
    updateLoginCredentialDisplay();
    renderStatus("已清除 Tampermonkey 中保存的 Adobe 登录信息。", "#fbbf24");
  };

  const show = (copyCredentials = false) => {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", () => show(copyCredentials), {once: true});
      return;
    }
    let box = document.getElementById("firefly-token-helper");
    if (!box) {
      box = document.body.appendChild(document.createElement("div"));
      box.id = "firefly-token-helper";
      box.style.cssText = "position:fixed;z-index:2147483647;right:16px;bottom:16px;width:460px;padding:16px;background:#111;color:#fff;border:1px solid #555;border-radius:12px;font:13px system-ui;box-shadow:0 8px 28px #0008";
      box.innerHTML = `
        <div style='display:flex;justify-content:space-between;align-items:center;margin-bottom:8px'>
          <b>Firefly 登录凭据同步（v${HELPER_VERSION}）</b>
          <button data-close style='background:#333;color:#fff;border:none;border-radius:4px;padding:2px 8px;cursor:pointer'>关闭</button>
        </div>
        <div data-status style='margin-bottom:8px;padding:8px;background:#1c1917;border:1px solid #333;border-radius:8px'></div>
        <div data-counter style='margin-bottom:8px;padding:6px 10px;background:#1e293b;border:1px solid #3b82f6;border-radius:6px;font-size:12px;color:#93c5fd;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:4px'>
          <span>Sherlock：<b data-count-val style="color:#67e8f9;font-size:13px">${serverArpUsageCount}</b> · <span data-count-max>自动刷新</span></span>
          <span>在途并发：<b data-inflight-val style="color:#fde047">${serverInflight}</b> / <b data-concurrency-val style="color:#a78bfa">${serverMaxConcurrency}</b></span>
        </div>
        <div style='display:flex;gap:8px;margin-bottom:8px'>
          <button data-sync style='background:#2563eb;color:#fff;border:none;border-radius:6px;padding:4px 10px;cursor:pointer'>立即同步</button>
          <button data-refresh-token style='background:#059669;color:#fff;border:none;border-radius:6px;padding:4px 10px;cursor:pointer'>刷新登录 Token</button>
        </div>
        <div style='margin-bottom:8px;padding:8px 10px;background:#262626;border:1px solid #404040;border-radius:7px'>
          <div data-login-state style='font-size:12px;margin-bottom:7px'></div>
          <div style='display:flex;gap:8px'>
            <button data-login-config style='background:#7c3aed;color:#fff;border:none;border-radius:6px;padding:4px 10px;cursor:pointer'>配置自动登录</button>
            <button data-login-clear style='background:#525252;color:#fff;border:none;border-radius:6px;padding:4px 10px;cursor:pointer'>清除登录信息</button>
          </div>
        </div>
        <textarea readonly style='width:100%;height:96px;box-sizing:border-box;background:#000;color:#22c55e;border:1px solid #333;border-radius:6px;font-family:monospace;font-size:11px;padding:6px'></textarea>`;
      box.querySelector("[data-close]").onclick = () => box.remove();
      box.querySelector("[data-sync]").onclick = async () => {
        try {
          await sync({manual: true});
        } catch {}
      };
      box.querySelector("[data-refresh-token]").onclick = async () => {
        try { await sync({manual: true, refresh: true}); } catch {}
      };
      box.querySelector("[data-login-config]").onclick = openLoginCredentialDialog;
      box.querySelector("[data-login-clear]").onclick = () => {
        if (confirm("清除 Tampermonkey 中保存的 Adobe 邮箱和密码？")) {
          clearSavedLoginCredentials();
        }
      };
    }
    const textarea = box.querySelector("textarea");
    textarea.value = currentAccessToken() ? exportText() : "尚未获得当前网页登录 Token，请先登录 Firefly。";
    if (copyCredentials) copy(exportText());
    updateLoginCredentialDisplay();
    renderStatus();
  };

  const requestJson = ({method, path, body}) => new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      method,
      url: `${API_BASE}${path}`,
      headers: {
        ...(body === undefined ? {} : {"Content-Type": "application/json"}),
      },
      data: body === undefined ? undefined : JSON.stringify(body),
      timeout: 45000,
      onload: response => {
        let result = {};
        try { result = JSON.parse(response.responseText || "{}") || {}; } catch {}
        if (response.status >= 200 && response.status < 300) {
          resolve(result);
          return;
        }
        const error = new Error(result.error?.message || `HTTP ${response.status}`);
        error.status = response.status;
        error.result = result;
        reject(error);
      },
      ontimeout: () => reject(new Error("连接画布后端超时")),
      onerror: () => reject(new Error("无法连接画布后端")),
    });
  });

  const sync = async ({manual = false, refresh = false} = {}) => {
    if (syncInFlight) return syncInFlight;
    const task = (async () => {
      try {
        if (refresh) {
          const ims = currentIMS();
          if (!ims?.refreshToken) throw new Error("登录组件尚未就绪，请先登录或刷新 Firefly 页面");
          renderStatus("正在刷新网页登录 Token，不会提交生图请求…");
          await ims.refreshToken();
          observedAccessToken = "";
        }
        const token = currentAccessToken();
        if (!token || !tokenUserId(token)) {
          captured.token = "";
          pairVerified = false;
          if (manual) throw new Error("尚未取得当前网页登录 Token，请先登录 Firefly");
          renderStatus();
          return;
        }
        if (!manual && pairVerified && captured.token === token && serverPendingReason !== "credentials_expired") return;
        if (!manual && lastSyncAttemptToken === token && Date.now() - lastSyncAttemptAt < 60000) return;
        lastSyncAttemptToken = token;
        lastSyncAttemptAt = Date.now();
        if (manual) renderStatus("正在通过 Adobe 只读接口验证并同步登录 Token…");
        const result = await requestJson({
          method: "POST", path: "/api/internal/accounts/firefly-context",
          body: {user_id: tokenUserId(token), access_token: token, ...browserContext(),
            allow_account_create: true, helper_version: HELPER_VERSION},
        });
        captured.token = token;
        GM_setValue("firefly-last-synced-token", token);
        rememberLoginProfileUserId(tokenUserId(token));
        pairVerified = true;
        serverAccountMissing = false;
        serverPendingReason = "";
        clearLoginCredentialError();
        updateLoginCredentialDisplay();
        show(false);
        renderStatus("✓ 当前登录 Token 已通过 Adobe 校验并同步。脚本不会自动生图。", "#4ade80");
        return result;
      } catch (error) {
        pairVerified = false;
        renderStatus(`同步失败：${safeError(error)}`, "#f87171");
        throw error;
      }
    })();
    syncInFlight = task;
    try { return await task; }
    finally { if (syncInFlight === task) syncInFlight = null; }
  };

  const querySelectorDeep = (selector, root = document) => {
    try {
      const el = root.querySelector(selector);
      if (el) return el;
    } catch {}
    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, null, false);
      let node = walker.nextNode();
      while (node) {
        if (node.shadowRoot) {
          const found = querySelectorDeep(selector, node.shadowRoot);
          if (found) return found;
        }
        node = walker.nextNode();
      }
    } catch {}
    return null;
  };

  const querySelectorAllDeep = (selector, root = document) => {
    const results = [];
    try {
      results.push(...root.querySelectorAll(selector));
    } catch {}
    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, null, false);
      let node = walker.nextNode();
      while (node) {
        if (node.shadowRoot) {
          results.push(...querySelectorAllDeep(selector, node.shadowRoot));
        }
        node = walker.nextNode();
      }
    } catch {}
    return results;
  };

  const isVisible = el => {
    if (!el) return false;
    try {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
    } catch {
      return true;
    }
  };

  const controlText = el => String(
    el?.textContent || el?.innerText || el?.getAttribute?.("aria-label") || el?.value || ""
  ).replace(/\s+/g, " ").trim();

  const visibleDeep = (selector, root = document) => querySelectorAllDeep(selector, root).filter(isVisible);

  const GOOGLE_LOGIN_CONTROL_PATTERN = /(?:(?:continue|sign\s*in|log\s*in)\s+with\s+google|(?:使用|用)\s*(?:google|谷歌)[^，。]{0,10}(?:继续|繼續|登录|登入)|(?:继续|繼續|登录|登入)\s*(?:google|谷歌)|(?:google|谷歌)\s*(?:账号|帳號|帐号)?\s*(?:继续|繼續|登录|登入))/i;
  const GOOGLE_ACCOUNT_EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
  const GOOGLE_ACCOUNT_ACTIONABLE_SELECTOR = 'button, a, [role="link"], [role="button"]';

  const extractGoogleAccountEmail = value => {
    const match = String(value || "").match(GOOGLE_ACCOUNT_EMAIL_PATTERN);
    return String(match?.[0] || "").trim().toLowerCase();
  };

  const listGoogleAccountChoices = () => {
    const candidates = visibleDeep([
      '[data-identifier]',
      '[data-email]',
      '[data-authuser]',
      '[role="link"]',
      '[role="button"]',
      'button',
      'a',
      'li',
      'div',
    ].join(","));
    const choices = [];
    for (const candidate of candidates) {
      if (candidate === document.body || candidate === document.documentElement) continue;
      const values = [
        candidate.getAttribute?.("data-identifier"),
        candidate.getAttribute?.("data-email"),
        candidate.getAttribute?.("data-authuser"),
        candidate.getAttribute?.("aria-label"),
        candidate.getAttribute?.("title"),
        controlText(candidate),
      ];
      const email = values.map(extractGoogleAccountEmail).find(Boolean);
      if (!email) continue;
      const control = candidate.matches?.(GOOGLE_ACCOUNT_ACTIONABLE_SELECTOR)
        ? candidate
        : querySelectorDeep(GOOGLE_ACCOUNT_ACTIONABLE_SELECTOR, candidate) || candidate;
      const rect = control.getBoundingClientRect();
      choices.push({email, control, area: rect.width * rect.height});
    }
    const byEmail = new Map();
    for (const choice of choices) {
      const current = byEmail.get(choice.email);
      if (!current || choice.area < current.area) byEmail.set(choice.email, choice);
    }
    return [...byEmail.values()];
  };

  const trySelectGoogleAccount = () => {
    if (!IS_GOOGLE_ACCOUNT_PAGE) return false;
    const credentials = getSavedLoginCredentials();
    const choices = listGoogleAccountChoices();
    if (!choices.length) {
      GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "google_account_choice");
      renderStatus("🔐 已进入 Google 账号选择页，正在等待账号列表加载…", "#38bdf8");
      return true;
    }
    const savedProfiles = savedLoginProfiles();
    const preferredEmails = [
      activeLoginEmail,
      credentials.email,
      ...savedProfiles.map(profile => profile.email),
    ].map(email => String(email || "").trim().toLowerCase()).filter(Boolean);
    let choice = preferredEmails
      .map(email => choices.find(candidate => candidate.email === email))
      .find(Boolean);
    if (!choice && choices.length === 1 && savedProfiles.length) {
      [choice] = choices;
    }
    if (!choice) {
      GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "google_account_choice_ambiguous");
      renderStatus(
        `⚠️ 找到 ${choices.length} 个 Google 账号，但没有匹配自动登录配置；请手动选择一次。`,
        "#fbbf24",
      );
      return true;
    }
    const email = choice.email;
    const now = Date.now();
    if (
      lastGoogleAccountClickEmail === email
      && now - lastGoogleAccountClickAt < 3000
    ) {
      return true;
    }
    lastGoogleAccountClickEmail = email;
    lastGoogleAccountClickAt = now;
    GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "google_account_selected");
    try {
      choice.control.focus?.();
      choice.control.click();
      renderStatus(`✓ 已选择 Google 登录账号 ${email}，正在返回 Adobe 完成登录…`, "#4ade80");
    } catch {
      renderStatus(`⚠️ Google 登录账号 ${email} 点击失败，稍后自动重试。`, "#fbbf24");
    }
    return true;
  };

  const FIREFLY_CONTINUE_MODAL_PATTERN = /使用\s*Firefly\s*(?:继续创作|繼續創作)|(?:continue|keep)\s+(?:creating|working)\s+with\s+Firefly/i;
  const GENERATIVE_AI_USAGE_MODAL_PATTERN = /请求\s*(?:增加|提高|提升|获取).{0,16}(?:生成式\s*AI|生成式AI|AI).{0,16}(?:使用|用量|额度|配额)|request(?:s|ing)?\s+(?:to\s+)?(?:increase|more|additional).{0,24}(?:generative\s*AI|AI).{0,24}(?:usage|use|credits|quota)/i;
  const POST_LOGIN_MODAL_TITLE_PATTERN = new RegExp(
    `${FIREFLY_CONTINUE_MODAL_PATTERN.source}|${GENERATIVE_AI_USAGE_MODAL_PATTERN.source}`,
    "i",
  );

  const isGenerativeAiUsageText = value => {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    if (!text) return false;
    return /(?:生成式\s*AI|生成式AI|generative\s*AI)/i.test(text)
      && /(?:请求|增加|提高|提升|获取|使用|用量|额度|配额|request|increase|more|additional|usage|use|credits|quota)/i.test(text);
  };

  const isPostLoginModalText = value => (
    FIREFLY_CONTINUE_MODAL_PATTERN.test(String(value || ""))
    || isGenerativeAiUsageText(value)
  );

  const findGenerativeAiUsageCancelControl = () => {
    const cancelControls = visibleDeep('button, sp-button, [role="button"]')
      .filter(control => !control.disabled && !control.hasAttribute?.("disabled"))
      .filter(control => (
        /^(?:cancel|取消|取消请求|取消請求|拒絕|拒绝|not now|暂不|暫不|稍后再说|稍後再說)$/i
          .test(controlText(control).replace(/[\u200b-\u200d\ufeff]/g, "").trim())
      ));
    for (const control of cancelControls) {
      let node = control;
      for (let depth = 0; node && depth < 10; depth += 1) {
        if (node === document.body || node === document.documentElement) break;
        if (isGenerativeAiUsageText(controlText(node))) return control;
        const root = node.getRootNode?.();
        node = node.parentElement || root?.host || null;
      }
    }
    return null;
  };

  const findPostLoginPlanDialog = () => {
    const candidates = visibleDeep([
      '[role="dialog"]',
      '[role="alertdialog"]',
      '[aria-modal="true"]',
      'sp-dialog',
      'sp-popover',
      'sp-overlay',
      '[class*="modal" i]',
      '[class*="dialog" i]',
      '[class*="popover" i]',
      '[class*="overlay" i]',
      '[class*="toast" i]',
    ].join(","));
    const matches = candidates.filter(candidate => isPostLoginModalText(controlText(candidate)));
    if (matches.length) {
      matches.sort((left, right) => {
        const leftRect = left.getBoundingClientRect();
        const rightRect = right.getBoundingClientRect();
        return (leftRect.width * leftRect.height) - (rightRect.width * rightRect.height);
      });
      return matches[0];
    }

    const cancelControl = findGenerativeAiUsageCancelControl();
    if (!cancelControl) return null;
    let node = cancelControl;
    for (let depth = 0; node && depth < 10; depth += 1) {
      if (node === document.body || node === document.documentElement) break;
      if (isGenerativeAiUsageText(controlText(node))) return node;
      const root = node.getRootNode?.();
      node = node.parentElement || root?.host || null;
    }
    return cancelControl.parentElement || cancelControl;
  };

  const findPostLoginPlanDialogClose = dialog => {
    if (!dialog) return null;
    const controls = visibleDeep('button, sp-button, [role="button"]', dialog)
      .filter(control => !control.disabled && !control.hasAttribute?.("disabled"));
    const prefersCancel = isGenerativeAiUsageText(controlText(dialog));
    if (prefersCancel) {
      const cancelControl = controls.find(control => (
        /^(?:cancel|取消|取消请求|取消請求|拒絕|拒绝|not now|暂不|暫不|稍后再说|稍後再說)$/i
          .test(controlText(control).replace(/[\u200b-\u200d\ufeff]/g, "").trim())
      ));
      if (cancelControl) return cancelControl;
    }

    const selectors = [
      'button[aria-label*="close" i]',
      'button[aria-label*="关闭" i]',
      'button[aria-label*="關閉" i]',
      'button[aria-label*="cancel" i]',
      'button[aria-label*="取消"]',
      '[role="button"][aria-label*="close" i]',
      '[role="button"][aria-label*="关闭" i]',
      '[role="button"][aria-label*="關閉" i]',
      '[role="button"][aria-label*="cancel" i]',
      '[role="button"][aria-label*="取消"]',
      'sp-button[aria-label*="cancel" i]',
      'sp-button[aria-label*="取消"]',
      'button[data-testid*="close" i]',
      'button[class*="close" i]',
    ];
    for (const selector of selectors) {
      const control = visibleDeep(selector, dialog)[0];
      if (control && !control.disabled && !control.hasAttribute?.("disabled")) return control;
    }

    for (const control of controls) {
      const text = controlText(control).replace(/[\u200b-\u200d\ufeff]/g, "").trim();
      if (/^(?:close|cancel|关闭|關閉|取消|取消请求|取消請求|×|✕|✖)$/i.test(text)) {
        return control;
      }
    }

    const dialogRect = dialog.getBoundingClientRect();
    return controls
      .map(control => ({control, rect: control.getBoundingClientRect()}))
      .filter(({rect}) => (
        rect.width > 0
        && rect.height > 0
        && rect.width <= 90
        && rect.height <= 90
        && rect.top <= dialogRect.top + 90
        && rect.right >= dialogRect.right - 90
      ))
      .sort((left, right) => (
        Math.abs(dialogRect.right - right.rect.right) + Math.abs(right.rect.top - dialogRect.top)
      ) - (
        Math.abs(dialogRect.right - left.rect.right) + Math.abs(left.rect.top - dialogRect.top)
      ))
      .at(-1)?.control || null;
  };

  const dismissBlockingFireflyModal = ({force = false} = {}) => {
    if (!IS_ADOBE_UI_PAGE) return "none";
    const now = Date.now();
    const dialog = findPostLoginPlanDialog();
    if (!dialog) return "none";
    const usesAlwaysDismiss = isGenerativeAiUsageText(controlText(dialog));
    if (!force && !usesAlwaysDismiss && now > postLoginModalDismissUntil) return "none";
    if (now - lastPostLoginModalDismissAttemptAt < 1000) return "blocked";
    const closeControl = findPostLoginPlanDialogClose(dialog);
    if (!closeControl) {
      renderStatus("⚠️ 已识别登录后的 Firefly 弹窗，但没有定位到关闭/取消按钮。", "#fbbf24");
      return "blocked";
    }
    lastPostLoginModalDismissAttemptAt = now;
    try {
      closeControl.focus?.();
      closeControl.click();
      renderStatus(
        usesAlwaysDismiss
          ? "✓ 已自动取消登录后的生成式 AI 使用请求弹窗，正在恢复生图流程。"
          : "✓ 已自动关闭登录后的 Firefly 套餐弹窗，正在恢复生图流程。",
        "#4ade80",
      );
      setTimeout(() => {
        if (!findPostLoginPlanDialog()) clearPostLoginModalDismissal();
      }, 500);
      return "clicked";
    } catch {
      renderStatus("⚠️ Firefly 套餐弹窗关闭失败，稍后自动重试。", "#fbbf24");
      return "blocked";
    }
  };

  const hasInteractiveLoginChallenge = () => visibleDeep([
    'input[autocomplete="one-time-code"]',
    'input[name*="otp" i]',
    'input[name*="code" i]',
    'iframe[src*="captcha" i]',
    '[class*="captcha" i]',
  ].join(",")).length > 0;

  const visibleCredentialInputs = () => visibleDeep([
    'input[type="email"]',
    'input[type="password"]',
    'input[name*="username" i]',
    'input[autocomplete="username"]',
    'input[autocomplete="current-password"]',
  ].join(","));

  const requiredCredentialInputs = inputs => {
    const required = inputs.filter(input => input.required || input.hasAttribute("required"));
    return required.length ? required : inputs;
  };

  const hasEmbeddedAdobeLogin = () => IS_FIREFLY_PAGE && visibleDeep([
    '#susi-light',
    'iframe[src*="identity.adobe.com" i]',
    'iframe[src*="adobelogin.com" i]',
    'iframe[title*="sign in" i]',
    'iframe[title*="登录" i]',
  ].join(",")).length > 0;

  const nudgeAutofilledCredentials = inputs => {
    for (const input of inputs) {
      if (!String(input.value || "").trim() || input.dataset?.fireflyAutofillNudged === "1") continue;
      try {
        input.dataset.fireflyAutofillNudged = "1";
        input.dispatchEvent(new Event("input", {bubbles: true, composed: true}));
        input.dispatchEvent(new Event("change", {bubbles: true, composed: true}));
      } catch {}
    }
  };

  const credentialInputKind = input => {
    const type = String(input?.type || "").toLowerCase();
    const descriptor = [
      input?.name,
      input?.id,
      input?.getAttribute?.("autocomplete"),
      input?.getAttribute?.("aria-label"),
      input?.getAttribute?.("placeholder"),
    ].map(value => String(value || "").toLowerCase()).join(" ");
    if (type === "password" || /password|current-password/.test(descriptor)) return "password";
    if (type === "email" || /email|e-mail|username|user-name/.test(descriptor)) return "email";
    return "";
  };

  const loginStageFingerprint = (control, inputs = []) => shortFingerprint([
    location.hostname.toLowerCase(),
    location.pathname,
    controlText(control).toLowerCase(),
    ...inputs.map(input => [
      credentialInputKind(input),
      String(input?.name || "").toLowerCase(),
      String(input?.getAttribute?.("autocomplete") || "").toLowerCase(),
    ].join(":")),
  ].join("|"));

  const loginTransitionFingerprint = () => shortFingerprint([
    location.hostname.toLowerCase(),
    location.pathname,
    location.search,
  ].join("|"));

  const isLoginTransitionPaused = () => {
    const until = Math.max(
      0,
      Number(GM_getValue(AUTO_LOGIN_TRANSITION_STORAGE.until, 0)) || 0,
    );
    if (!until || Date.now() >= until) return false;
    const fingerprint = String(
      GM_getValue(AUTO_LOGIN_TRANSITION_STORAGE.fingerprint, "") || "",
    );
    return Boolean(fingerprint) && fingerprint === loginTransitionFingerprint();
  };

  const setCredentialInputValue = (input, value) => {
    if (!input || !value || String(input.value || "") === value) return false;
    try {
      input.focus();
      const prototype = Object.getPrototypeOf(input);
      const descriptor = Object.getOwnPropertyDescriptor(prototype, "value")
        || Object.getOwnPropertyDescriptor(page.HTMLInputElement?.prototype || {}, "value");
      if (descriptor?.set) descriptor.set.call(input, value);
      else input.value = value;
      try {
        input.dispatchEvent(new InputEvent("input", {
          bubbles: true,
          composed: true,
          inputType: "insertText",
          data: null,
        }));
      } catch {
        input.dispatchEvent(new Event("input", {bubbles: true, composed: true}));
      }
      input.dispatchEvent(new Event("change", {bubbles: true, composed: true}));
      return String(input.value || "") === value;
    } catch {
      return false;
    }
  };

  const fillStoredCredentials = inputs => {
    if (autoLoginCredentialError || !hasUsableSavedLoginCredentials()) return false;
    const credentials = getSavedLoginCredentials();
    if (!credentials.email || !credentials.password) return false;
    let filled = false;
    for (const input of inputs) {
      const kind = credentialInputKind(input);
      const value = kind === "email"
        ? credentials.email
        : kind === "password"
          ? credentials.password
          : "";
      if (value) filled = setCredentialInputValue(input, value) || filled;
    }
    return filled;
  };

  const hasCredentialRejection = () => {
    const pattern = /(?:incorrect|invalid|wrong)\s+(?:(?:email|e-mail|username)\s+(?:or|and)\s+)?password|password\s+(?:is\s+)?(?:incorrect|invalid|wrong)|密码(?:不正确|错误|无效)|(?:不正确|错误|无效)的密码|邮箱或密码(?:不正确|错误|无效)/i;
    const candidates = visibleDeep([
      '[role="alert"]',
      '[aria-live="assertive"]',
      '[class*="error" i]',
      '[data-testid*="error" i]',
      '[id*="error" i]',
    ].join(","));
    return candidates.some(candidate => pattern.test(controlText(candidate)));
  };

  const findAutoLoginControl = () => {
    const authHost = !IS_FIREFLY_PAGE;
    const passkeyEnrollment = authHost && /passkey-enroll/i.test(location.href);
    const credentialInputs = visibleCredentialInputs();
    const relevantInputs = requiredCredentialInputs(credentialInputs);
    const credentialsReady = relevantInputs.length > 0
      && relevantInputs.every(input => String(input.value || "").trim());

    const controls = visibleDeep('button, a, input[type="submit"], sp-button, [role="button"]');
    const googleControls = [];
    for (const control of controls) {
      if (control.disabled || control.hasAttribute?.("disabled")) continue;
      const text = controlText(control);
      if (GOOGLE_LOGIN_CONTROL_PATTERN.test(text)) {
        googleControls.push(control);
        continue;
      }
      if (IS_FIREFLY_PAGE && /^(sign in|log in|登录|登入)$/i.test(text)) return control;
      if (!authHost) continue;
      if (passkeyEnrollment && /^(skip|not now|跳过|暂不|以后再说)$/i.test(text)) return control;
      if (!/^(sign in|log in|continue|next|登录|登入|继续|下一步)$/i.test(text)) continue;
      if (!credentialInputs.length || credentialsReady) return control;
    }
    // Google is a fallback only. A page that also offers email/password login
    // must complete that primary flow instead of being redirected to Google.
    return authHost ? googleControls[0] || null : null;
  };

  const tryAutoLogin = () => {
    if (trySelectGoogleAccount()) return true;
    if (!IS_FIREFLY_PAGE && isLoginTransitionPaused()) {
      GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "email_transition");
      renderStatus("🔐 邮箱已提交，正在等待 Adobe 登录页跳转到下一阶段…", "#38bdf8");
      return true;
    }
    const previousState = String(GM_getValue(AUTO_LOGIN_STATE_STORAGE_KEY, "") || "");
    if (IS_ADOBE_UI_PAGE) {
      const modalState = dismissBlockingFireflyModal();
      if (modalState !== "none") return true;
      if (IS_FIREFLY_PAGE && Date.now() < postLoginModalSettleUntil) {
        renderStatus("🔐 登录已恢复，正在等待 Firefly 登录后弹窗加载并自动关闭…", "#38bdf8");
        return true;
      }
    }
    if (!IS_FIREFLY_PAGE && autoLoginNeedsAccountReconfiguration()) {
      GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "account_switched");
      renderStatus("⚠️ 已检测到 Adobe 账号切换。旧账号登录信息不会自动填写，请在 Firefly 面板重新配置新账号。", "#fbbf24");
      return true;
    }
    if (!IS_FIREFLY_PAGE && hasCredentialRejection()) {
      autoLoginCredentialError = true;
      GM_setValue(AUTO_LOGIN_CREDENTIAL_STORAGE.error, true);
      GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "credential_error");
      renderStatus("⚠️ Adobe 拒绝了当前保存的密码，自动提交已暂停。请在 Firefly 面板重新配置登录信息。", "#f87171");
      return true;
    }
    if (hasInteractiveLoginChallenge()) {
      GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "manual_challenge");
      renderStatus("⚠️ Adobe 登录需要验证码或人机验证，请手动完成一次；完成后脚本会继续保活。", "#fbbf24");
      return true;
    }

    if (hasEmbeddedAdobeLogin()) {
      if (autoLoginCredentialError) {
        renderStatus("⚠️ 已暂停自动登录：保存的密码被 Adobe 拒绝。请重新配置登录信息。", "#f87171");
      } else if (previousState === "manual_challenge") {
        renderStatus("⚠️ Adobe 登录需要验证码或人机验证，请手动完成一次；完成后脚本会自动继续。", "#fbbf24");
      } else if (previousState === "awaiting_credentials") {
        renderStatus("🔐 Adobe 登录窗口已打开，正在等待浏览器自动填充邮箱/密码；若未自动填充，请手动填写一次。", "#fbbf24");
      } else {
        GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "auth_frame_open");
        renderStatus("🔐 Adobe 登录窗口已打开，正在接管登录流程…", "#fbbf24");
      }
      return true;
    }

    const credentialInputs = visibleCredentialInputs();
    const relevantInputs = requiredCredentialInputs(credentialInputs);
    if (!IS_FIREFLY_PAGE && autoLoginCredentialError) return true;
    if (!IS_FIREFLY_PAGE) fillStoredCredentials(relevantInputs);
    nudgeAutofilledCredentials(relevantInputs);
    const emptyCredential = relevantInputs.find(input => !String(input.value || "").trim());
    if (!IS_FIREFLY_PAGE && emptyCredential) {
      GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "awaiting_credentials");
      try { emptyCredential.focus(); } catch {}
      return true;
    }

    const control = findAutoLoginControl();
    if (!control) {
      if (
        IS_FIREFLY_PAGE
        && previousState
        && previousState !== "signed_in"
        && document.readyState === "complete"
      ) {
        GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "signed_in");
        clearLoginCredentialError();
        updateLoginCredentialDisplay();
        armPostLoginModalDismissal({settle: true});
        renderStatus("🔐 Adobe 登录已恢复，正在处理登录后的 Firefly 弹窗…", "#38bdf8");
        return true;
      }
      return false;
    }
    const now = Date.now();
    const persistedLastAutoLoginAt = Math.max(
      0,
      Number(GM_getValue(AUTO_LOGIN_STORAGE_KEY, 0)) || 0,
    );
    lastAutoLoginAt = Math.max(lastAutoLoginAt, persistedLastAutoLoginAt);
    const stageFingerprint = loginStageFingerprint(control, relevantInputs);
    const previousStageFingerprint = String(
      GM_getValue(AUTO_LOGIN_STAGE_STORAGE.fingerprint, "") || "",
    );
    const previousStageClickedAt = Math.max(
      0,
      Number(GM_getValue(AUTO_LOGIN_STAGE_STORAGE.clickedAt, 0)) || 0,
    );
    if (
      stageFingerprint
      && stageFingerprint === previousStageFingerprint
      && now - previousStageClickedAt < AUTO_LOGIN_SAME_STAGE_INTERVAL_MS
    ) return true;
    if (now - lastAutoLoginAt < AUTO_LOGIN_CLICK_INTERVAL_MS) return true;
    const isEmailStage = relevantInputs.some(
      input => credentialInputKind(input) === "email",
    ) && relevantInputs.every(
      input => credentialInputKind(input) !== "password",
    );
    lastAutoLoginAt = now;
    GM_setValue(AUTO_LOGIN_STORAGE_KEY, lastAutoLoginAt);
    GM_setValue(AUTO_LOGIN_STAGE_STORAGE.fingerprint, stageFingerprint);
    GM_setValue(AUTO_LOGIN_STAGE_STORAGE.clickedAt, now);
    GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "clicked");
    armPostLoginModalDismissal();
    if (isEmailStage) {
      GM_setValue(AUTO_LOGIN_TRANSITION_STORAGE.fingerprint, loginTransitionFingerprint());
      GM_setValue(AUTO_LOGIN_TRANSITION_STORAGE.until, now + AUTO_LOGIN_EMAIL_TRANSITION_MS);
      GM_setValue(AUTO_LOGIN_STATE_STORAGE_KEY, "email_transition");
      renderStatus("🔐 已提交 Adobe 邮箱，等待页面跳转到密码/验证阶段…", "#38bdf8");
    } else {
      renderStatus("🔐 检测到 Adobe 已掉登录，正在使用浏览器现有 SSO/密码管理器恢复登录…", "#fbbf24");
    }
    try {
      control.focus?.();
      control.click();
      if (!isEmailStage) {
        setTimeout(tryAutoLogin, AUTO_LOGIN_FAST_RETRY_MS);
        setTimeout(tryAutoLogin, AUTO_LOGIN_FAST_RETRY_MS * 4);
      }
    } catch {}
    return true;
  };

  const pollRotationStatus = async () => {
    if (pollInFlight) return;
    pollInFlight = true;
    try {
      const response = await requestJson({method: "GET", path: "/api/internal/accounts/firefly-rotation-status"});
      serverAccountStatuses = Array.isArray(response.accounts) ? response.accounts : [];
      const token = currentAccessToken();
      const status = serverAccountStatuses.find(item => String(item.user_id || "") === tokenUserId(token));
      serverAccountMissing = Boolean(token && !status);
      serverInflight = Number(status?.inflight || 0);
      serverMaxConcurrency = Number(response.max_concurrency || 6);
      serverPendingReason = status?.credentials_expired ? "credentials_expired" : "";
      serverSherlock = response.sherlock || status?.sherlock || null;
      updateCounterDisplay();
      await sync();
      if (serverPendingReason === "credentials_expired") {
        renderStatus("后端登录 Token 已失效。可点“刷新登录 Token”；仍失败时请重新登录。脚本不会生图续期。", "#fbbf24");
      } else if (pairVerified) renderStatus();
    } catch (error) {
      if (Number(error?.status || 0) !== 401) renderStatus(`无法同步账号：${safeError(error)}`, "#fbbf24");
    } finally { pollInFlight = false; }
  };

  const headerEntries = headers => {
    if (!headers) return [];
    try {
      if (typeof headers.forEach === "function") {
        const entries = [];
        headers.forEach((value, name) => entries.push([name, value]));
        return entries;
      }
    } catch {}
    try {
      if (Array.isArray(headers)) return headers;
      return Object.entries(headers);
    } catch {
      return [];
    }
  };

  const headersObjectFrom = headerSets => {
    const result = {};
    for (const headers of headerSets) {
      for (const [rawName, rawValue] of headerEntries(headers)) {
        const name = String(rawName || "").trim().toLowerCase();
        const value = String(rawValue || "").trim();
        if (name && value) result[name] = value;
      }
    }
    return result;
  };

  const requestLikeFrom = value => {
    if (!value || (typeof value !== "object" && typeof value !== "function")) return null;
    try {
      const url = String(value.url || "");
      if (!url) return null;
      return {
        url,
        method: String(value.method || "GET"),
        headers: value.headers,
      };
    } catch {
      return null;
    }
  };

  const isAdobeRequest = url => {
    try {
      const hostname = new URL(String(url || ""), location.href).hostname.toLowerCase();
      return hostname === "firefly.adobe.com"
        || hostname.endsWith(".ff.adobe.io")
        || hostname.endsWith(".adobe.io");
    } catch {
      return false;
    }
  };

  const isGenerationRequest = (url, method) => {
    if (String(method || "GET").toUpperCase() !== "POST") return false;
    try {
      const path = new URL(String(url || ""), location.href).pathname.replace(/\/$/, "");
      return GENERATION_PATHS.has(path);
    } catch {
      return false;
    }
  };

  const observeRequest = (url, method, ...headerSets) => {
    if (!isAdobeRequest(url)) return 0;
    const headers = headersObjectFrom(headerSets);
    const token = stripBearer(headers.authorization || "");
    if (tokenClientId(token) === "clio-playground-web" && tokenUserId(token)) {
      observedAccessToken = token;
      void sync().catch(() => {});
    }
    if (!token || !isGenerationRequest(url, method)) return 0;
    generationSequence += 1;
    generationObservations.set(generationSequence, token);
    while (generationObservations.size > 12) generationObservations.delete(generationObservations.keys().next().value);
    return generationSequence;
  };

  const observeGenerationStatus = async (statusValue, sequence) => {
    const token = generationObservations.get(sequence);
    generationObservations.delete(sequence);
    if (!token) return;
    const status = Number(statusValue || 0);
    if (status === 401 || status === 403) {
      renderStatus(`官网请求返回 HTTP ${status}，请刷新登录 Token 或重新登录。脚本不会重试生图。`, "#fbbf24");
    }
  };

  const NETWORK_HOOK_MARK = Symbol("chatgpt2api-firefly-credential-hook");
  let fetchHookDepth = 0;
  let xhrOpenHookDepth = 0;
  let xhrHeaderHookDepth = 0;
  let xhrSendHookDepth = 0;

  const markHook = (callback, kind) => {
    try { Object.defineProperty(callback, NETWORK_HOOK_MARK, {value: kind}); } catch {}
    return callback;
  };

  const ensureFetchHook = () => {
    const downstreamFetch = page.fetch;
    if (typeof downstreamFetch !== "function" || downstreamFetch[NETWORK_HOOK_MARK] === "fetch") return;
    const wrappedFetch = markHook(function (input, init = {}) {
      if (fetchHookDepth > 0) return downstreamFetch.apply(this, arguments);
      const request = requestLikeFrom(input);
      const requestInit = init && typeof init === "object" ? init : {};
      const url = request ? request.url : input;
      const method = requestInit.method || request?.method || "GET";
      const sequence = observeRequest(url, method, request?.headers, requestInit.headers);
      let responsePromise;
      fetchHookDepth += 1;
      try {
        responsePromise = downstreamFetch.apply(this, arguments);
      } finally {
        fetchHookDepth -= 1;
      }
      if (sequence) {
        void Promise.resolve(responsePromise)
          .then(response => observeGenerationStatus(response?.status, sequence))
          .catch(() => observeGenerationStatus(0, sequence));
      }
      return responsePromise;
    }, "fetch");
    try { page.fetch = wrappedFetch; } catch {}
  };

  const ensureXhrHooks = () => {
    const prototype = page.XMLHttpRequest?.prototype;
    if (!prototype) return;

    const downstreamOpen = prototype.open;
    if (typeof downstreamOpen === "function" && downstreamOpen[NETWORK_HOOK_MARK] !== "xhr-open") {
      const wrappedOpen = markHook(function (method, url) {
        if (xhrOpenHookDepth === 0) {
          this.__fireflyMethod = method;
          this.__fireflyUrl = url;
          this.__fireflyHeaders = {};
        }
        xhrOpenHookDepth += 1;
        try {
          return downstreamOpen.apply(this, arguments);
        } finally {
          xhrOpenHookDepth -= 1;
        }
      }, "xhr-open");
      try { prototype.open = wrappedOpen; } catch {}
    }

    const downstreamSetHeader = prototype.setRequestHeader;
    if (typeof downstreamSetHeader === "function" && downstreamSetHeader[NETWORK_HOOK_MARK] !== "xhr-header") {
      const wrappedSetHeader = markHook(function (name, value) {
        if (xhrHeaderHookDepth === 0) {
          this.__fireflyHeaders = this.__fireflyHeaders || {};
          this.__fireflyHeaders[name] = value;
        }
        xhrHeaderHookDepth += 1;
        try {
          return downstreamSetHeader.apply(this, arguments);
        } finally {
          xhrHeaderHookDepth -= 1;
        }
      }, "xhr-header");
      try { prototype.setRequestHeader = wrappedSetHeader; } catch {}
    }

    const downstreamSend = prototype.send;
    if (typeof downstreamSend === "function" && downstreamSend[NETWORK_HOOK_MARK] !== "xhr-send") {
      const wrappedSend = markHook(function () {
        if (xhrSendHookDepth > 0) return downstreamSend.apply(this, arguments);
        const sequence = observeRequest(
          this.__fireflyUrl,
          this.__fireflyMethod,
          this.__fireflyHeaders,
        );
        if (sequence) {
          this.addEventListener(
            "loadend",
            () => void observeGenerationStatus(this.status, sequence),
            {once: true},
          );
        }
        xhrSendHookDepth += 1;
        try {
          return downstreamSend.apply(this, arguments);
        } finally {
          xhrSendHookDepth -= 1;
        }
      }, "xhr-send");
      try { prototype.send = wrappedSend; } catch {}
    }
  };

  const ensureNetworkHooks = () => {
    ensureFetchHook();
    ensureXhrHooks();
  };

  bindCurrentBrowserToLoginProfile();
  tryAutoLogin();
  setInterval(tryAutoLogin, 1000);
  setInterval(dismissBlockingFireflyModal, 1000);
  if (!IS_FIREFLY_PAGE) return;

  ensureNetworkHooks();
  show(false);
  dismissBlockingFireflyModal();
  setInterval(ensureNetworkHooks, NETWORK_HOOK_VERIFY_INTERVAL_MS);
  void pollRotationStatus();
  setInterval(pollRotationStatus, 3000);
})();
