(() => {
  const CLOUD_API_BASE = "https://viafnreiigdfixkxaxey.supabase.co/functions/v1/nhaccon-api";
  const isLocalTvHost =
    window.location.protocol === "http:" &&
    (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|127\.|localhost$)/i.test(window.location.hostname));
  const API_BASE = isLocalTvHost ? "" : CLOUD_API_BASE;
  const IS_CLOUD = !isLocalTvHost;

  const TOKEN_KEY = IS_CLOUD ? "nhaccon_cloud_token" : "nhaccon_device_token";
  const TVID_KEY = "nhaccon_cloud_tv_id";
  const tabs = ["overview", "limits", "apps", "history", "security"];

  let authToken = "";
  let currentTvId = "";
  let authMode = "pin"; // "pin" or "pair"
  let pollTimer = null;
  let lastStatus = null;
  let settingsDirty = false;
  let pendingConfirmAction = null;

  const $ = (id) => document.getElementById(id);

  // ---- Theme Toggle (Modern Web Guidance + Clean UI Standard) ----
  function initThemeToggle() {
    const btn = $("btnThemeToggle");
    btn.addEventListener("click", () => {
      const meta = document.querySelector('meta[name="color-scheme"]');
      const osDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      const currentStored = localStorage.getItem("color-scheme");
      const currentlyDark = currentStored ? currentStored === "dark" : osDark;
      const target = currentlyDark ? "light" : "dark";
      const osScheme = osDark ? "dark" : "light";

      try {
        if (target === osScheme) {
          localStorage.removeItem("color-scheme");
          delete document.documentElement.dataset.theme;
          if (meta) meta.content = "light dark";
        } else {
          localStorage.setItem("color-scheme", target);
          document.documentElement.dataset.theme = target;
          if (meta) meta.content = target;
        }
      } catch {
        document.documentElement.dataset.theme = target;
        if (meta) meta.content = target;
      }
    });
  }

  // ---- API Helper ----
  async function api(path, options = {}) {
    const headers = Object.assign({ "Content-Type": "application/json; charset=utf-8" }, options.headers || {});
    if (authToken) headers["Authorization"] = `Bearer ${authToken}`;
    const res = await fetch(`${API_BASE}${path}`, {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      logoutLocal(data.error || "Phiên đăng nhập hết hạn hoặc điện thoại đã bị gỡ.");
      throw new Error(data.error || "Chưa đăng nhập");
    }
    if (!res.ok) {
      throw new Error(data.error || `Lỗi máy chủ (${res.status})`);
    }
    return data;
  }

  function showGlobalAlert(msg) {
    const el = $("globalAlert");
    if (!msg) {
      el.hidden = true;
      return;
    }
    el.textContent = msg;
    el.hidden = false;
  }

  function showGlobalStatus(msg) {
    const el = $("globalStatus");
    el.textContent = msg;
    el.hidden = false;
    setTimeout(() => { el.hidden = true; }, 4500);
  }

  function formatMinVi(m) {
    const safe = Math.max(0, Math.floor(m || 0));
    const h = Math.floor(safe / 60);
    const rem = safe % 60;
    if (h > 0 && rem > 0) return `${h}g ${rem}p`;
    if (h > 0) return `${h} giờ`;
    return `${rem} phút`;
  }

  function formatAgoVi(sec) {
    if (sec < 60) return `${sec} giây trước`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} phút trước`;
    const h = Math.floor(min / 60);
    return `${h} giờ trước`;
  }

  function reasonLabel(code) {
    switch (code) {
      case "youtube_limit": return "Hết giờ YouTube/SmartTube";
      case "daily_limit": return "Hết giờ Tivi hôm nay";
      case "bedtime": return "Đang trong giờ đi ngủ";
      case "quiet_hours": return "Đang giờ nghỉ / học bài";
      case "continuous_break": return "Đang nghỉ mắt giữa phiên";
      case "manual_lock": return "Bố mẹ đang khóa thủ công";
      default: return "Đang hoạt động";
    }
  }

  // ---- Confirm Native Dialog ----
  function askConfirm(title, message, okLabel, onConfirm) {
    const dlg = $("confirmDialog");
    $("confirmTitle").textContent = title;
    $("confirmBody").textContent = message;
    $("confirmOkBtn").textContent = okLabel;
    pendingConfirmAction = onConfirm;
    dlg.returnValue = "";
    dlg.showModal();
  }

  function initConfirmDialog() {
    const dlg = $("confirmDialog");
    dlg.addEventListener("close", () => {
      const val = dlg.returnValue;
      dlg.returnValue = "";
      const cb = pendingConfirmAction;
      pendingConfirmAction = null;
      if (val === "confirm" && typeof cb === "function") {
        cb();
      }
    });
  }

  // ---- Tabs + History URL Sync ----
  function setActiveTab(tabName, pushUrl = true) {
    const valid = tabs.includes(tabName) ? tabName : "overview";
    for (const t of tabs) {
      const btn = $(`tab-${t}`);
      const panel = $(`panel-${t}`);
      const selected = t === valid;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      panel.hidden = !selected;
    }
    if (pushUrl) {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", valid);
      url.searchParams.delete("pair");
      history.pushState({ tab: valid }, "", url.toString());
    }
    if (valid === "apps") loadAppsList();
    if (valid === "history") loadHistory();
    if (valid === "security") loadDevices();
  }

  function initTabs() {
    for (const t of tabs) {
      $(`tab-${t}`).addEventListener("click", () => setActiveTab(t, true));
    }
    window.addEventListener("popstate", () => {
      const p = new URLSearchParams(window.location.search).get("tab") || "overview";
      setActiveTab(p, false);
    });
  }

  // ---- Auth ----
  function setAuthMode(mode) {
    authMode = mode;
    const isPair = mode === "pair";
    $("pairCodeGroup").hidden = !isPair;
    $("pinLoginGroup").hidden = isPair;
    $("btnSwitchAuthMode").textContent = isPair ? "Đăng nhập bằng mã PIN bố mẹ" : "Dùng mã ghép nối 6 số";
  }

  function logoutLocal(reason) {
    authToken = "";
    try { localStorage.removeItem(TOKEN_KEY); } catch {}
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    $("appSection").hidden = true;
    $("hdrConnBadge").hidden = true;
    $("authSection").hidden = false;
    if (IS_CLOUD) {
      $("tvIdGroup").hidden = false;
      if (currentTvId) $("authTvId").value = currentTvId;
    }
    if (reason) {
      const a = $("authAlert");
      a.textContent = reason;
      a.hidden = false;
    }
  }

  function initAuthForm() {
    $("btnSwitchAuthMode").addEventListener("click", () => {
      setAuthMode(authMode === "pin" ? "pair" : "pin");
    });

    $("authForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const alertEl = $("authAlert");
      alertEl.hidden = true;
      const btn = $("btnAuthSubmit");
      btn.disabled = true;

      try {
        const deviceName = $("authDeviceName").value.trim() || "Điện thoại bố mẹ";
        const tvId = IS_CLOUD ? $("authTvId").value.trim().toUpperCase() : "";
        if (IS_CLOUD && !tvId) {
          throw new Error("Vui lòng nhập Mã Tivi hiển thị trên màn hình Nhắc Con TV (ví dụ: TV-8K4MP).");
        }
        let resp;
        if (authMode === "pair") {
          const code = $("authPairCode").value.trim();
          if (!code) throw new Error("Vui lòng nhập mã ghép nối hiển thị trên Tivi.");
          resp = await api("/api/auth/pair", { method: "POST", body: { tvId, code, deviceName } });
        } else {
          const pin = $("authPin").value.trim();
          if (!/^\d{4,6}$/.test(pin)) throw new Error("Mã PIN phải gồm 4 đến 6 chữ số.");
          resp = await api("/api/auth/login", { method: "POST", body: { tvId, pin, deviceName } });
        }
        authToken = resp.token;
        if (resp.tvId) currentTvId = resp.tvId;
        try {
          localStorage.setItem(TOKEN_KEY, authToken);
          if (currentTvId) localStorage.setItem(TVID_KEY, currentTvId);
        } catch {}
        $("authPin").value = "";
        enterDashboard();
      } catch (err) {
        alertEl.textContent = err.message || "Không thể kết nối Tivi.";
        alertEl.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ---- Dashboard Data & Rendering ----
  async function enterDashboard() {
    $("authSection").hidden = true;
    $("appSection").hidden = false;
    $("hdrConnBadge").hidden = false;

    const initialTab = new URLSearchParams(window.location.search).get("tab") || "overview";
    setActiveTab(initialTab, false);
    await refreshStatus(true);

    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => refreshStatus(false), 3500);
  }

  async function refreshStatus(populateForms) {
    try {
      const data = await api("/api/status");
      lastStatus = data;
      showGlobalAlert("");
      renderLiveStatus(data);
      if (populateForms || !settingsDirty) {
        if (data.config) populateSettingsForm(data.config);
      }
    } catch (err) {
      if (authToken) {
        showGlobalAlert(`Mất kết nối tạm thời: ${err.message}`);
      }
    }
  }

  function renderLiveStatus(data) {
    const u = data.usage || {};
    const c = data.config || {};
    const p = data.permissions || { overlayGranted: true, usageStatsGranted: true };
    const isCloudOnline = !IS_CLOUD || data.online !== false;

    $("hdrTvName").textContent = (c.tvName || "Xiaomi A55") + (data.tvId ? ` (${data.tvId})` : "");
    if (IS_CLOUD) {
      $("hdrConnBadge").textContent = isCloudOnline
        ? `${data.deviceName || "Bố mẹ"} • 4G/Cloud`
        : `Tivi tắt (${formatAgoVi(data.secondsSinceSeen || 0)})`;
    } else {
      $("hdrConnBadge").textContent = `${data.deviceName || "Bố mẹ"} • Wi-Fi`;
    }

    // Permissions health warning
    const permBox = $("permWarning");
    if (!p.overlayGranted || !p.usageStatsGranted) {
      const missing = [];
      if (!p.overlayGranted) missing.push("Hiển thị trên ứng dụng khác");
      if (!p.usageStatsGranted) missing.push("Truy cập sử dụng (để nhận diện SmartTube/YouTube)");
      permBox.textContent = `Tivi đang thiếu quyền: ${missing.join(", ")}. Hãy cấp trên Tivi hoặc chạy script install-to-tv.ps1.`;
      permBox.hidden = false;
    } else if (IS_CLOUD && !isCloudOnline) {
      permBox.textContent = `Tivi hiện không trực tuyến (đồng bộ lần cuối ${formatAgoVi(data.secondsSinceSeen || 0)}). Lệnh khóa/cài đặt bạn gửi sẽ tự áp dụng ngay khi Tivi bật lại.`;
      permBox.hidden = false;
    } else if (IS_CLOUD && (data.pendingCommandsCount || 0) > 0) {
      permBox.textContent = `Đang chờ Tivi nhận ${data.pendingCommandsCount} lệnh (thường mất 2–4 giây)...`;
      permBox.hidden = false;
    } else {
      permBox.hidden = true;
    }

    const isLocked = u.activeLockReason && u.activeLockReason !== "none";
    const board = $("liveStatusCard");
    const badge = $("liveStateBadge");

    if (!isCloudOnline) {
      board.className = "card status-board stripe-info";
      badge.className = "state-badge";
      badge.textContent = "Tivi đang tắt / ngoại tuyến";
      $("liveAppHeadline").textContent = "Tivi đang tắt hoặc mất Wi-Fi";
    } else {
      board.className = "card status-board " + (isLocked ? "stripe-danger" : (u.isWatchingYoutube ? "stripe-warn" : (u.isScreenOn ? "stripe-success" : "stripe-info")));
      badge.className = "state-badge " + (isLocked ? "state-badge-danger" : (u.isScreenOn ? "state-badge-success" : ""));
      badge.textContent = isLocked ? reasonLabel(u.activeLockReason) : (u.isScreenOn ? "Tivi đang mở" : "Tivi đang chờ");

      if (!u.isScreenOn) {
        $("liveAppHeadline").textContent = "Tivi đang tắt / chế độ chờ";
      } else if (u.currentAppLabel) {
        $("liveAppHeadline").textContent = `Đang mở: ${u.currentAppLabel}`;
      } else {
        $("liveAppHeadline").textContent = "Đang ở màn hình chính Tivi";
      }
    }

    const subParts = [];
    if (u.unlockedForToday) subParts.push("Đã mở khóa phần còn lại hôm nay");
    else if (u.bonusMinutesLeft > 0) subParts.push(`Đang cộng thêm: còn ${u.bonusMinutesLeft} phút`);
    if (c.bedtimeEnabled) subParts.push(`Giờ ngủ ${c.bedtimeStart}–${c.bedtimeEnd}`);
    subParts.push(c.strictLockMode ? "Chế độ khóa PIN cứng" : "Chế độ chỉ cảnh báo đỏ");
    $("liveSubline").textContent = subParts.join(" • ");

    // Progress metrics
    const dailyLim = Math.max(1, c.dailyLimitMinutes || 120);
    const totalPct = Math.min(100, Math.round(((u.totalMinutesToday || 0) / dailyLim) * 100));
    $("metricTotalVal").textContent = `${formatMinVi(u.totalMinutesToday)} / ${formatMinVi(dailyLim)}`;
    const barTotal = $("barTotal");
    barTotal.style.width = `${totalPct}%`;
    barTotal.className = "progress-fill" + (totalPct >= 100 ? " progress-fill-danger" : "");

    const ytLimit = c.youtubeSeparateLimit ? Math.max(1, c.youtubeLimitMinutes || 90) : dailyLim;
    const ytPct = Math.min(100, Math.round(((u.youtubeMinutesToday || 0) / ytLimit) * 100));
    $("metricYtVal").textContent = c.youtubeSeparateLimit
      ? `${formatMinVi(u.youtubeMinutesToday)} / ${formatMinVi(ytLimit)}`
      : `${formatMinVi(u.youtubeMinutesToday)} (dùng chung tổng TV)`;
    const barYt = $("barYt");
    barYt.style.width = `${ytPct}%`;
    barYt.className = "progress-fill " + (ytPct >= 100 ? "progress-fill-danger" : "progress-fill-accent");

    const lockBtn = $("btnToggleLock");
    if (u.manualLockActive || isLocked) {
      lockBtn.textContent = "Mở khóa Tivi";
      lockBtn.className = "btn btn-secondary";
    } else {
      lockBtn.textContent = "Khóa Tivi ngay";
      lockBtn.className = "btn btn-danger";
    }
  }

  function populateSettingsForm(c) {
    $("cfgDailyLimit").value = c.dailyLimitMinutes ?? 120;
    $("cfgReminderInterval").value = c.reminderIntervalMinutes ?? 30;
    $("cfgYtSeparate").checked = !!c.youtubeSeparateLimit;
    $("cfgYtLimit").value = c.youtubeLimitMinutes ?? 90;
    $("cfgTvName").value = c.tvName || "";
    $("cfgBedtimeEnabled").checked = !!c.bedtimeEnabled;
    $("cfgBedStart").value = c.bedtimeStart || "21:00";
    $("cfgBedEnd").value = c.bedtimeEnd || "06:30";
    $("cfgQuietEnabled").checked = !!c.quietEnabled;
    $("cfgQuietStart").value = c.quietStart || "12:00";
    $("cfgQuietEnd").value = c.quietEnd || "14:00";
    $("cfgBreakEnabled").checked = !!c.breakRuleEnabled;
    $("cfgContinuousLimit").value = c.continuousLimitMinutes || 45;
    $("cfgBreakDuration").value = c.breakDurationMinutes || 10;
    $("cfgStrictLock").checked = !!c.strictLockMode;
    $("cfgVoiceRemind").checked = !!c.voiceReminderEnabled;
    $("cfgCustomMsg").value = c.customLockMessage || "";
  }

  // ---- Actions ----
  function initQuickActions() {
    $("btnToggleLock").addEventListener("click", async () => {
      const currentlyLocked = lastStatus && lastStatus.usage && (lastStatus.usage.manualLockActive || lastStatus.usage.activeLockReason !== "none");
      try {
        if (currentlyLocked) {
          if (lastStatus.usage.manualLockActive) {
            await api("/api/action/lock", { method: "POST", body: { locked: false } });
          } else {
            await api("/api/action/bonus", { method: "POST", body: { minutes: 15 } });
          }
          showGlobalStatus(IS_CLOUD ? "Đã gửi lệnh mở khóa tới Tivi (áp dụng sau ~3 giây)." : "Đã gửi lệnh mở khóa Tivi.");
        } else {
          await api("/api/action/lock", { method: "POST", body: { locked: true } });
          showGlobalStatus(IS_CLOUD ? "Đã gửi lệnh KHÓA TIVI từ xa (áp dụng sau ~3 giây)." : "Đã khóa Tivi ngay lập tức.");
        }
        setTimeout(() => refreshStatus(false), IS_CLOUD ? 2000 : 300);
      } catch (err) {
        showGlobalAlert(err.message);
      }
    });

    $("btnBonus15").addEventListener("click", async () => {
      try {
        await api("/api/action/bonus", { method: "POST", body: { minutes: 15 } });
        showGlobalStatus("Đã gửi lệnh cộng thêm 15 phút xem cho con.");
        setTimeout(() => refreshStatus(false), IS_CLOUD ? 2000 : 300);
      } catch (err) { showGlobalAlert(err.message); }
    });

    $("btnBonus30").addEventListener("click", async () => {
      try {
        await api("/api/action/bonus", { method: "POST", body: { minutes: 30 } });
        showGlobalStatus("Đã gửi lệnh cộng thêm 30 phút xem cho con.");
        setTimeout(() => refreshStatus(false), IS_CLOUD ? 2000 : 300);
      } catch (err) { showGlobalAlert(err.message); }
    });

    $("btnUnlockToday").addEventListener("click", async () => {
      try {
        await api("/api/action/bonus", { method: "POST", body: { forToday: true } });
        showGlobalStatus("Đã gửi lệnh mở khóa phần còn lại hôm nay.");
        setTimeout(() => refreshStatus(false), IS_CLOUD ? 2000 : 300);
      } catch (err) { showGlobalAlert(err.message); }
    });

    $("btnTestLockFromPhone").addEventListener("click", async () => {
      try {
        await api("/api/action/test-lock", { method: "POST", body: {} });
        showGlobalStatus("Đã gửi lệnh hiện thử màn hình khóa đỏ lên Tivi (20 giây).");
      } catch (err) { showGlobalAlert(err.message); }
    });

    $("remindForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("remindText");
      const msg = input.value.trim();
      if (!msg) {
        input.focus();
        return;
      }
      const btn = $("btnSendRemind");
      btn.disabled = true;
      try {
        await api("/api/action/remind", { method: "POST", body: { message: msg } });
        input.value = "";
        showGlobalStatus(IS_CLOUD ? "Đã gửi lời nhắn lên Tivi (hiện sau ~3 giây)." : "Đã gửi lời nhắn lên màn hình Tivi.");
      } catch (err) {
        showGlobalAlert(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }

  function initSettingsForm() {
    const form = $("settingsForm");
    form.addEventListener("input", () => { settingsDirty = true; });
    form.addEventListener("change", () => { settingsDirty = true; });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("btnSaveSettings");
      btn.disabled = true;
      try {
        const payload = {
          tvName: $("cfgTvName").value.trim(),
          dailyLimitMinutes: Number($("cfgDailyLimit").value) || 120,
          youtubeSeparateLimit: $("cfgYtSeparate").checked,
          youtubeLimitMinutes: Number($("cfgYtLimit").value) || 90,
          reminderIntervalMinutes: Number($("cfgReminderInterval").value) || 0,
          bedtimeEnabled: $("cfgBedtimeEnabled").checked,
          bedtimeStart: $("cfgBedStart").value || "21:00",
          bedtimeEnd: $("cfgBedEnd").value || "06:30",
          quietEnabled: $("cfgQuietEnabled").checked,
          quietStart: $("cfgQuietStart").value || "12:00",
          quietEnd: $("cfgQuietEnd").value || "14:00",
          breakRuleEnabled: $("cfgBreakEnabled").checked,
          continuousLimitMinutes: Number($("cfgContinuousLimit").value) || 45,
          breakDurationMinutes: Number($("cfgBreakDuration").value) || 10,
          strictLockMode: $("cfgStrictLock").checked,
          voiceReminderEnabled: $("cfgVoiceRemind").checked,
          customLockMessage: $("cfgCustomMsg").value.trim()
        };
        await api("/api/settings", { method: "POST", body: payload });
        settingsDirty = false;
        showGlobalStatus("Đã gửi cài đặt giờ xem & lịch ngủ lên Tivi.");
        setTimeout(() => refreshStatus(true), IS_CLOUD ? 2500 : 300);
      } catch (err) {
        showGlobalAlert(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ---- Monitored Apps ----
  async function loadAppsList() {
    const container = $("appsListContainer");
    container.innerHTML = '<p class="muted">Đang tải danh sách ứng dụng trên Xiaomi A55...</p>';
    try {
      const data = await api("/api/apps");
      $("modeSelected").checked = data.monitorMode !== "ALL_TV";
      $("modeAllTv").checked = data.monitorMode === "ALL_TV";

      container.innerHTML = "";
      if (!data.apps || data.apps.length === 0) {
        container.innerHTML = '<p class="muted">Chưa có danh sách ứng dụng (Tivi đang đồng bộ, bấm Quét lại sau vài giây).</p>';
        return;
      }
      for (const app of data.apps) {
        const row = document.createElement("div");
        row.className = "app-item";

        const left = document.createElement("div");
        left.className = "app-item-left";

        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.id = `app_${app.packageName}`;
        cb.value = app.packageName;
        cb.dataset.yt = app.isYoutubeFamily ? "1" : "0";
        cb.checked = !!app.isMonitored;

        const meta = document.createElement("label");
        meta.className = "app-meta";
        meta.htmlFor = cb.id;

        const nameSpan = document.createElement("span");
        nameSpan.className = "app-name";
        nameSpan.textContent = app.label;

        const pkgSpan = document.createElement("span");
        pkgSpan.className = "app-pkg num";
        pkgSpan.textContent = app.packageName;

        meta.appendChild(nameSpan);
        meta.appendChild(pkgSpan);
        left.appendChild(cb);
        left.appendChild(meta);
        row.appendChild(left);

        if (app.isYoutubeFamily) {
          const tag = document.createElement("span");
          tag.className = "yt-tag";
          tag.textContent = "YouTube / SmartTube";
          row.appendChild(tag);
        }
        container.appendChild(row);
      }
    } catch (err) {
      container.innerHTML = `<p class="muted">Lỗi tải danh sách: ${err.message}</p>`;
    }
  }

  function initAppsForm() {
    $("btnReloadApps").addEventListener("click", loadAppsList);
    $("appsForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("btnSaveApps");
      btn.disabled = true;
      try {
        const mode = $("modeAllTv").checked ? "ALL_TV" : "SELECTED_APPS";
        const boxes = $("appsListContainer").querySelectorAll('input[type="checkbox"]');
        const monitored = [];
        const ytPkgs = [];
        for (const cb of boxes) {
          if (cb.checked) monitored.push(cb.value);
          if (cb.dataset.yt === "1") ytPkgs.push(cb.value);
        }
        await api("/api/apps", {
          method: "POST",
          body: { monitorMode: mode, monitoredPackages: monitored, youtubePackages: ytPkgs }
        });
        showGlobalStatus("Đã gửi danh sách ứng dụng kiểm soát lên Tivi.");
        setTimeout(() => refreshStatus(false), IS_CLOUD ? 2500 : 300);
      } catch (err) {
        showGlobalAlert(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ---- History ----
  async function loadHistory() {
    try {
      const data = await api("/api/history");
      const chart = $("historyChart");
      chart.innerHTML = "";
      const maxMin = Math.max(60, ...(data.days || []).map((d) => d.totalMinutes || 0));

      for (const day of (data.days || [])) {
        const row = document.createElement("div");
        row.className = "hist-row";

        const dateEl = document.createElement("div");
        dateEl.className = "num";
        dateEl.textContent = day.isToday ? "Hôm nay" : day.dateKey.slice(5);

        const stack = document.createElement("div");
        stack.className = "hist-bar-stack";

        const bTotal = document.createElement("div");
        bTotal.className = "hist-bar-total";
        bTotal.style.width = `${Math.max(3, Math.round((day.totalMinutes / maxMin) * 100))}%`;
        bTotal.title = `Tổng TV: ${day.totalMinutes} phút`;

        const bYt = document.createElement("div");
        bYt.className = "hist-bar-yt";
        bYt.style.width = `${Math.max(3, Math.round((day.youtubeMinutes / maxMin) * 100))}%`;
        bYt.title = `YouTube/SmartTube: ${day.youtubeMinutes} phút`;

        stack.appendChild(bTotal);
        stack.appendChild(bYt);

        const valEl = document.createElement("div");
        valEl.className = "num";
        valEl.textContent = `${day.totalMinutes}p (YT ${day.youtubeMinutes}p)`;

        row.appendChild(dateEl);
        row.appendChild(stack);
        row.appendChild(valEl);
        chart.appendChild(row);
      }

      const appList = $("todayAppList");
      appList.innerHTML = "";
      if (!data.todayByApp || data.todayByApp.length === 0) {
        appList.innerHTML = '<p class="muted">Hôm nay chưa ghi nhận thời gian xem nào.</p>';
      } else {
        for (const item of data.todayByApp) {
          const r = document.createElement("div");
          r.className = "row-item";
          const left = document.createElement("div");
          left.textContent = item.label + (item.isYoutube ? " (YouTube)" : "");
          const right = document.createElement("strong");
          right.className = "num";
          right.textContent = formatMinVi(item.minutes);
          r.appendChild(left);
          r.appendChild(right);
          appList.appendChild(r);
        }
      }
    } catch (err) {
      showGlobalAlert(err.message);
    }
  }

  // ---- Security & Paired Devices ----
  async function loadDevices() {
    try {
      const data = await api("/api/devices");
      const list = $("devicesList");
      list.innerHTML = "";
      for (const d of (data.devices || [])) {
        const row = document.createElement("div");
        row.className = "row-item";

        const info = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = d.name + (d.isCurrent ? " (Thiết bị này)" : "");
        info.appendChild(title);

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-secondary";
        btn.textContent = "Gỡ";
        btn.addEventListener("click", () => {
          askConfirm(
            "Gỡ kết nối điện thoại?",
            `Thiết bị "${d.name}" sẽ không thể điều khiển Tivi cho đến khi đăng nhập lại bằng mã PIN.`,
            "Gỡ thiết bị",
            async () => {
              await api("/api/devices/revoke", { method: "POST", body: { id: d.id } });
              showGlobalStatus(`Đã gỡ ${d.name}.`);
              loadDevices();
            }
          );
        });

        row.appendChild(info);
        row.appendChild(btn);
        list.appendChild(row);
      }
    } catch (err) {
      showGlobalAlert(err.message);
    }
  }

  function initSecurityForms() {
    $("btnRevokeAllDialog").addEventListener("click", () => {
      askConfirm(
        "Gỡ toàn bộ điện thoại?",
        "Tất cả điện thoại bố mẹ (bao gồm máy hiện tại) sẽ bị đăng xuất khỏi Tivi.",
        "Gỡ tất cả",
        async () => {
          await api("/api/devices/revoke", { method: "POST", body: { all: true } });
          logoutLocal("Đã gỡ toàn bộ điện thoại.");
        }
      );
    });

    $("btnResetTodayDialog").addEventListener("click", () => {
      askConfirm(
        "Đặt lại bộ đếm hôm nay về 0?",
        "Thời gian xem Tivi và YouTube/SmartTube hôm nay sẽ được đặt lại về 0 phút và mở khóa nếu đang hết giờ.",
        "Đặt lại về 0",
        async () => {
          await api("/api/action/reset-today", { method: "POST", body: {} });
          showGlobalStatus("Đã gửi lệnh đặt lại thời gian xem hôm nay về 0 phút.");
          setTimeout(() => refreshStatus(false), IS_CLOUD ? 2000 : 300);
        }
      );
    });

    $("pinForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("btnSavePin");
      btn.disabled = true;
      try {
        await api("/api/pin", {
          method: "POST",
          body: {
            currentPin: $("pinCurrent").value.trim(),
            newPin: $("pinNew").value.trim()
          }
        });
        $("pinCurrent").value = "";
        $("pinNew").value = "";
        showGlobalStatus("Đã cập nhật mã PIN bố mẹ thành công.");
      } catch (err) {
        showGlobalAlert(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ---- Bootstrap ----
  async function boot() {
    initThemeToggle();
    initConfirmDialog();
    initTabs();
    initAuthForm();
    initQuickActions();
    initSettingsForm();
    initAppsForm();
    initSecurityForms();

    const params = new URLSearchParams(window.location.search);
    const urlTv = (params.get("tv") || "").trim().toUpperCase();
    const pairParam = (params.get("pair") || "").trim();

    try {
      authToken = localStorage.getItem(TOKEN_KEY) || "";
      currentTvId = urlTv || localStorage.getItem(TVID_KEY) || "";
    } catch {}

    if (IS_CLOUD) {
      $("tvIdGroup").hidden = false;
      if (currentTvId) $("authTvId").value = currentTvId;
      $("authModeEyebrow").textContent = "Điều khiển từ xa qua 4G/5G & Wi-Fi";
    } else {
      $("tvIdGroup").hidden = true;
      $("authModeEyebrow").textContent = "Kết nối nội bộ Wi-Fi nhà";
    }

    try {
      const infoUrl = IS_CLOUD && currentTvId
        ? `${API_BASE}/api/info?tv=${encodeURIComponent(currentTvId)}`
        : `${API_BASE}/api/info`;
      const info = await fetch(infoUrl).then((r) => r.json());
      if (info.tvName) $("hdrTvName").textContent = info.tvName;
      if (info.defaultPinChanged) {
        $("authPinHint").textContent = "Nhập mã PIN bố mẹ đã thiết lập trên Tivi.";
      }
    } catch {}

    if (pairParam) {
      $("authPairCode").value = pairParam;
      setAuthMode("pair");
      $("authSection").hidden = false;
      $("appSection").hidden = true;
      return;
    }

    if (authToken) {
      await enterDashboard();
    } else {
      setAuthMode("pin");
      $("authSection").hidden = false;
    }
  }

  boot();
})();
