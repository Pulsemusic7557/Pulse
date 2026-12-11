(() => {
  const DATA = window.PULSE_DATA || { tracks: [], playlists: [] };
  const DEFAULT_MEGA_FOLDER = "https://mega.nz/folder/975iQDIK#Qj1LonNNgf6ehkGUACn7pQ";

  function makeCover(color = "#1db954", label = "PULSE") {
    const c = document.createElement("canvas");
    c.width = 300;
    c.height = 300;
    const ctx = c.getContext("2d");
    const grad = ctx.createLinearGradient(0, 0, 300, 300);
    grad.addColorStop(0, color);
    grad.addColorStop(1, "#121212");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 300, 300);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 24px sans-serif";
    ctx.fillText(String(label).slice(0, 14), 24, 270);
    return c.toDataURL("image/png");
  }

  DATA.tracks.forEach((t) => {
    if (!t.coverUrl) t.coverUrl = makeCover(t.color, t.title);
  });

  // Per-User Account & Library Storage
  const activeUser = JSON.parse(localStorage.getItem("pulse_active_user") || "null");
  const usersDb = JSON.parse(localStorage.getItem("pulse_users_db") || "{}");
  const uKey = activeUser ? activeUser.email.toLowerCase() : null;
  const uData = (uKey && usersDb[uKey]) ? usersDb[uKey] : { playlists: [], likedIds: [] };

  const state = {
    tracks: [...DATA.tracks],
    playlists: [...(uData.playlists || [])],
    likedIds: new Set(uData.likedIds || []),
    downloadedIds: new Set(uData.downloadedIds || []),
    selectedDlIds: new Set(),
    queue: [],
    queueIndex: -1,
    userQueue: [],
    selectedIndex: -1,
    isPlaying: false,
    shuffle: false,
    repeat: "off",
    volume: 0.1,
    history: [{ page: "home", param: null }],
    historyPos: 0,
    searchQuery: "",
    dockOpen: true
  };

  const $ = (sel) => document.querySelector(sel);
  const audio = $("#audio");
  const view = $("#view");

  $("#np-cover").src = makeCover("#282828", "PULSE");

  const SVG_CHECK = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#1db954"/><path d="M8 12.5l2.5 2.5 5.5-5.5" fill="none" stroke="#000" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const SVG_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>';
  const SVG_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
  const SVG_PAUSE = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>';
  const SVG_DL = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';

  const isTrackSaved = (id) => state.likedIds.has(id) || state.playlists.some((p) => p.trackIds.includes(id));

  const fmtTime = (sec) => {
    if (!Number.isFinite(sec) || sec <= 0) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return m + ":" + (s < 10 ? "0" : "") + s;
  };

  const getTrack = (id) => state.tracks.find((t) => t.id === id);
  const currentTrack = () => state.queue[state.queueIndex] || null;

  function saveState() {
    if (!uKey || !activeUser) return;
    const db = JSON.parse(localStorage.getItem("pulse_users_db") || "{}");
    db[uKey] = {
      displayName: activeUser.name,
      gender: activeUser.gender || "",
      password: db[uKey]?.password || "",
      provider: activeUser.provider || "email",
      playlists: state.playlists,
      likedIds: [...state.likedIds],
      downloadedIds: [...state.downloadedIds]
    };
    localStorage.setItem("pulse_users_db", JSON.stringify(db));
  }


  // Offline Audio & Metadata Storage (IndexedDB)
  const offlineDbPromise = new Promise((resolve) => {
    const req = indexedDB.open("PulseOfflineStore", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("tracks")) db.createObjectStore("tracks", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });

  async function fetchAudioBlob(tr) {
    const urls = [];
    if (tr._offlineUrl) urls.push(tr._offlineUrl);
    if (tr._rawUrl) urls.push(tr._rawUrl);
    if (tr.src && !urls.includes(tr.src)) urls.push(tr.src);
    if (tr._fileName) {
      const rawMirror = ["https:/", "githubusercontent.com", GITHUB_USER, GITHUB_REPO, "main", encodeURIComponent(tr._fileName)].join("/");
      if (!urls.includes(rawMirror)) urls.push(rawMirror);
    }

    for (const u of urls) {
      try {
        const res = await fetch(u);
        if (res.ok) return await res.blob();
      } catch (e) {}
    }
    throw new Error("All download mirrors failed");
  }

  async function saveTrackOffline(tr) {
    if (!tr || !tr.src) return;
    if (state.downloadedIds.has(tr.id)) {
      showToast('"' + tr.title + '" is already downloaded offline.');
      return;
    }
    showToast("Downloading for offline: " + tr.title + "...");
    try {
      const blob = await fetchAudioBlob(tr);
      const db = await offlineDbPromise;
      if (db) {
        await new Promise((resolve, reject) => {
          const tx = db.transaction("tracks", "readwrite");
          tx.objectStore("tracks").put({
            id: tr.id,
            title: tr.title,
            artist: tr.artist,
            album: tr.album,
            duration: tr.duration || 0,
            color: tr.color || "#1db954",
            coverUrl: tr.coverUrl,
            blob: blob
          });
          tx.oncomplete = resolve;
          tx.onerror = reject;
        });
      }
      tr._offlineUrl = URL.createObjectURL(blob);
      state.downloadedIds.add(tr.id);
      saveState();
      renderSidebar();
      document.querySelectorAll(`[data-dl-track="${tr.id}"]`).forEach((btn) => {
        btn.classList.add("is-on");
        btn.title = "Downloaded for offline (click to remove)";
        btn.innerHTML = SVG_CHECK;
      });
      showToast('Downloaded "' + tr.title + '" for offline playback!');
    } catch (err) {
      console.error("Offline download error:", err);
      showToast("Could not download track. Check your connection.");
    }
  }

  async function removeOfflineTrack(tid) {
    const db = await offlineDbPromise;
    if (db) {
      const tx = db.transaction("tracks", "readwrite");
      tx.objectStore("tracks").delete(tid);
    }
    const tr = getTrack(tid);
    if (tr && tr._offlineUrl) {
      URL.revokeObjectURL(tr._offlineUrl);
      delete tr._offlineUrl;
    }
    state.downloadedIds.delete(tid);
    saveState();
    renderSidebar();
    renderView();
    showToast("Removed from Downloads");
  }


  async function bulkRemoveOfflineTracks(tids) {
    const db = await offlineDbPromise;
    if (db) {
      await new Promise((resolve) => {
        const tx = db.transaction("tracks", "readwrite");
        const store = tx.objectStore("tracks");
        tids.forEach((tid) => store.delete(tid));
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    }
    tids.forEach((tid) => {
      const tr = getTrack(tid);
      if (tr && tr._offlineUrl) {
        URL.revokeObjectURL(tr._offlineUrl);
        delete tr._offlineUrl;
      }
      state.downloadedIds.delete(tid);
      state.selectedDlIds.delete(tid);
    });
    saveState();
    renderSidebar();
    renderView();
    showToast("Removed " + tids.length + (tids.length === 1 ? " song" : " songs") + " from Downloads");
  }

  async function saveTrackToDeviceFolder(tr) {
    if (!tr || !tr.src) return;
    showToast("Preparing file: " + tr.title + "...");
    try {
      const blob = await fetchAudioBlob(tr);
      const ext = blob.type.includes("mp4") || (tr.src && tr.src.toLowerCase().includes(".m4a")) ? "m4a" : "mp3";
      const safeName = tr.title.replace(/[\\/:*?"<>|]/g, "_") + "." + ext;

      // PC / Desktop: Open native OS folder & filename picker if supported
      if (window.showSaveFilePicker) {
        try {
          const handle = await window.showSaveFilePicker({
            suggestedName: safeName,
            types: [{
              description: "Audio File",
              accept: { "audio/*": [".mp3", ".m4a", ".wav", ".ogg"] }
            }]
          });
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          showToast('Saved "' + safeName + '" to selected folder!');
          return;
        } catch (pickerErr) {
          if (pickerErr.name === "AbortError") return;
        }
      }

      // Mobile & Fallback: Trigger browser file download to device Downloads folder
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = safeName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast('Downloading "' + safeName + '" to device...');
    } catch (err) {
      const directUrl = tr._rawUrl || tr.src;
      if (directUrl) {
        const a = document.createElement("a");
        a.href = directUrl;
        a.target = "_blank";
        a.download = tr.title + ".m4a";
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast('Downloading "' + tr.title + '" via browser...');
      } else {
        showToast("Could not download file. Check connection.");
      }
    }
  }

  function openDownloadChoiceModal(tr) {
    if (!tr) return;
    const isOffline = state.downloadedIds.has(tr.id);
    const box = $("#modal-box");
    box.innerHTML = `
      <div class="modal-head">
        <h2>Download Song</h2>
        <button class="icon-btn" id="close-dl-choice">✕</button>
      </div>
      <p style="color:#d4d4d4;font-size:13px;margin:0 0 16px">Choose where to save <strong>${tr.title}</strong>:</p>
      <div style="display:flex;flex-direction:column;gap:10px">
        <button type="button" id="btn-dl-in-app" style="display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:8px;border:1px solid #3e3e3e;background:#1f1f1f;color:#fff;text-align:left">
          <span style="width:36px;height:36px;border-radius:50%;background:#1db954;color:#000;display:grid;place-items:center;font-weight:900;font-size:18px;flex:none">${isOffline ? "✓" : "↓"}</span>
          <div>
            <div style="font-weight:700;font-size:14px">${isOffline ? "Saved in Pulse Offline Library" : "Save Offline in Pulse App"}</div>
            <div style="font-size:12px;color:var(--muted)">${isOffline ? "Click to remove from offline storage" : "Play inside Pulse without internet"}</div>
          </div>
        </button>
        <button type="button" id="btn-dl-to-device" style="display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:8px;border:1px solid #3e3e3e;background:#1f1f1f;color:#fff;text-align:left">
          <span style="width:36px;height:36px;border-radius:50%;background:#2e2e2e;color:#fff;display:grid;place-items:center;font-size:18px;flex:none">📁</span>
          <div>
            <div style="font-weight:700;font-size:14px">Save to PC / Phone Folder</div>
            <div style="font-size:12px;color:var(--muted)">Choose folder on PC or save to mobile Downloads</div>
          </div>
        </button>
      </div>
      <div class="modal-actions" style="margin-top:16px">
        <button class="ghost-btn" id="cancel-dl-choice">Close</button>
      </div>
    `;
    $("#modal-back").hidden = false;

    const close = () => { $("#modal-back").hidden = true; };
    $("#close-dl-choice").onclick = close;
    $("#cancel-dl-choice").onclick = close;

    $("#btn-dl-in-app").onclick = () => {
      close();
      if (isOffline) {
        openConfirmModal({
          heading: "Remove from Downloads?",
          message: `Remove <strong>${tr.title}</strong> from your offline downloads?`,
          confirmLabel: "Remove",
          onConfirm: () => removeOfflineTrack(tr.id)
        });
      } else {
        saveTrackOffline(tr);
      }
    };

    $("#btn-dl-to-device").onclick = () => {
      close();
      saveTrackToDeviceFolder(tr);
    };
  }

  async function hydrateOfflineTracks() {
    const db = await offlineDbPromise;
    if (!db) return;
    const records = await new Promise((resolve) => {
      const tx = db.transaction("tracks", "readonly");
      const req = tx.objectStore("tracks").getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });
    records.forEach((rec) => {
      const objUrl = URL.createObjectURL(rec.blob);
      state.downloadedIds.add(rec.id);
      const existing = getTrack(rec.id);
      if (existing) {
        existing._offlineUrl = objUrl;
      } else {
        state.tracks.push({
          id: rec.id,
          title: rec.title,
          artist: rec.artist,
          album: rec.album,
          duration: rec.duration,
          color: rec.color,
          coverUrl: rec.coverUrl || makeCover(rec.color, rec.title),
          src: objUrl,
          _offlineUrl: objUrl
        });
      }
    });
    state.tracks.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
    renderSidebar();
    renderView();
  }

  function showToast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove("show"), 2400);
  }

  function setRangeFill(el) {
    const min = parseFloat(el.min) || 0;
    const max = parseFloat(el.max) || 100;
    const val = parseFloat(el.value) || 0;
    el.style.setProperty("--p", (max > min ? ((val - min) / (max - min)) * 100 : 0) + "%");
  }

  function syncUserUI() {
    if (!activeUser) return;
    const badge = $("#btn-profile");
    const showName = activeUser.name || activeUser.email.split("@")[0];
    badge.textContent = showName.charAt(0).toUpperCase();
    badge.classList.add("is-logged-in");
    badge.title = showName + (activeUser.gender ? " • " + activeUser.gender : "");
  }

  // Login Gate & Provider Windows
  const authGate = $("#auth-gate");
  const pickerGate = $("#picker-gate");
  const provGate = $("#provider-gate");
  const provCard = $("#provider-card");
  const provBody = $("#prov-body");

  if (!activeUser) {
    authGate.hidden = false;
  } else {
    authGate.hidden = true;
    if (uData.displayName) activeUser.name = uData.displayName;
    if (uData.gender) activeUser.gender = uData.gender;
    syncUserUI();
  }

  function finishLogin(email, name, provider) {
    const cleanEmail = email.trim().toLowerCase();
    const displayName = (name || cleanEmail.split("@")[0]).trim();
    const db = JSON.parse(localStorage.getItem("pulse_users_db") || "{}");
    if (!db[cleanEmail]) {
      db[cleanEmail] = { displayName: displayName, gender: "", provider: provider, playlists: [], likedIds: [] };
    } else {
      if (!db[cleanEmail].displayName) db[cleanEmail].displayName = displayName;
      db[cleanEmail].provider = provider;
    }
    localStorage.setItem("pulse_users_db", JSON.stringify(db));
    localStorage.setItem("pulse_active_user", JSON.stringify({
      email: cleanEmail,
      name: db[cleanEmail].displayName || displayName,
      gender: db[cleanEmail].gender || "",
      provider: provider
    }));
    location.reload();
  }

  let isSignUpMode = false;
  $("#btn-toggle-signup")?.addEventListener("click", () => {
    isSignUpMode = !isSignUpMode;
    const nameField = $("#signup-name-field");
    if (nameField) nameField.hidden = !isSignUpMode;
    const errEl = $("#auth-error");
    if (errEl) errEl.hidden = true;
    $("#auth-heading").textContent = isSignUpMode ? "Sign up to start listening" : "Welcome back";
    $("#auth-main-btn").textContent = isSignUpMode ? "Next" : "Continue";
    $("#auth-switch-label").textContent = isSignUpMode ? "Already have an account?" : "Don't have an account?";
    $("#btn-toggle-signup").textContent = isSignUpMode ? "Log in here" : "Sign up";
  });

  $("#email-login-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const errEl = $("#auth-error");
    if (errEl) errEl.hidden = true;

    const email = $("#login-email").value.trim().toLowerCase();
    const passInput = $("#login-pass");
    const pass = passInput ? passInput.value : "1234";
    const nameInput = $("#login-name");
    const name = nameInput ? nameInput.value.trim() : "";

    if (!email || !pass) {
      if (errEl) { errEl.textContent = "Please enter both email and password."; errEl.hidden = false; }
      return;
    }

    const db = JSON.parse(localStorage.getItem("pulse_users_db") || "{}");

    if (isSignUpMode) {
      if (pass.length < 4) {
        if (errEl) { errEl.textContent = "Password must be at least 4 characters."; errEl.hidden = false; }
        return;
      }
      if (db[email] && db[email].password) {
        if (errEl) { errEl.textContent = "An account with this email already exists. Please log in."; errEl.hidden = false; }
        return;
      }
      db[email] = { displayName: name || email.split("@")[0], gender: "", password: pass, provider: "email", playlists: [], likedIds: [] };
      localStorage.setItem("pulse_users_db", JSON.stringify(db));
      finishLogin(email, db[email].displayName, "email");
    } else {
      if (!db[email]) {
        if (errEl) { errEl.textContent = "No account found with this email. Click Sign up below."; errEl.hidden = false; }
        return;
      }
      if (db[email].password && db[email].password !== pass) {
        if (errEl) { errEl.textContent = "Incorrect password. Please try again."; errEl.hidden = false; }
        return;
      }
      if (!db[email].password) {
        db[email].password = pass;
        localStorage.setItem("pulse_users_db", JSON.stringify(db));
      }
      finishLogin(email, db[email].displayName || email.split("@")[0], "email");
    }
  });

  function openGoogleAccountPicker() {
    const listEl = $("#picker-account-list");
    const newForm = $("#picker-new-form");
    if (newForm) newForm.hidden = true;
    listEl.innerHTML = "";

    const db = JSON.parse(localStorage.getItem("pulse_users_db") || "{}");
    const googleEmails = Object.keys(db).filter((em) => (db[em].provider || "google") === "google");
    const avatarColors = ["#7e57c2", "#00897b", "#e53935", "#1e88e5", "#f4511e"];

    googleEmails.forEach((em, idx) => {
      const displayName = db[em].displayName || em.split("@")[0];
      const row = document.createElement("button");
      row.type = "button";
      row.className = "acc-row";
      row.innerHTML = `
        <div class="acc-avatar" style="background:${avatarColors[idx % avatarColors.length]}">${displayName.charAt(0).toUpperCase()}</div>
        <div>
          <div class="acc-name">${displayName}</div>
          <div class="acc-email">${em}</div>
        </div>
      `;
      row.addEventListener("click", () => finishLogin(em, displayName, "google"));
      listEl.appendChild(row);
    });

    const addRow = document.createElement("button");
    addRow.type = "button";
    addRow.className = "acc-row";
    addRow.innerHTML = `
      <div class="acc-avatar is-add">👤</div>
      <div><div class="acc-name">Use another account</div></div>
    `;
    addRow.addEventListener("click", () => {
      if (newForm) {
        newForm.hidden = false;
        $("#picker-new-name")?.focus();
      }
    });
    listEl.appendChild(addRow);

    if (pickerGate) pickerGate.hidden = false;
  }

  $("#btn-picker-back")?.addEventListener("click", () => { if (pickerGate) pickerGate.hidden = true; });
  $("#btn-cancel-new-acc")?.addEventListener("click", () => { if ($("#picker-new-form")) $("#picker-new-form").hidden = true; });
  $("#btn-submit-new-acc")?.addEventListener("click", () => {
    const rawId = $("#picker-new-id").value.trim();
    const rawName = $("#picker-new-name").value.trim();
    if (!rawId) return;
    const email = rawId.includes("@") ? rawId : rawId + "@gmail.com";
    const name = rawName || email.split("@")[0];
    finishLogin(email, name, "google");
  });

  $("#btn-prov-back")?.addEventListener("click", () => { if (provGate) provGate.hidden = true; });
  $("#btn-google-login")?.addEventListener("click", openGoogleAccountPicker);

  $("#btn-phone-login")?.addEventListener("click", () => {
    if (!provGate) return;
    provCard.className = "provider-card";
    $("#prov-logo").textContent = "📱";
    $("#prov-logo").style.background = "#1ed760";
    $("#prov-logo").style.color = "#000000";
    $("#prov-title").textContent = "Enter phone number";
    $("#prov-sub").textContent = "We will verify your number to load your Pulse library.";

    provBody.innerHTML = `
      <div class="phone-row">
        <select id="phone-code">
          <option value="+91">+91 IN</option>
          <option value="+1">+1 US</option>
          <option value="+44">+44 UK</option>
        </select>
        <input type="tel" id="phone-num" class="prov-input" style="margin:0" placeholder="Phone number" />
      </div>
      <div id="otp-box" hidden style="margin-top:12px">
        <input type="text" id="phone-otp" class="prov-input" maxlength="6" placeholder="Enter 6-digit code (e.g. 123456)" />
      </div>
      <p class="auth-error" id="prov-err" hidden></p>
      <button type="button" class="prov-submit" id="btn-phone-next" style="background:#1ed760;color:#000">Send Code</button>
    `;
    provGate.hidden = false;

    let codeSent = false;
    $("#btn-phone-next").onclick = () => {
      const num = $("#phone-num").value.replace(/\D/g, "");
      const err = $("#prov-err");
      if (num.length < 7) {
        err.textContent = "Please enter a valid phone number.";
        err.hidden = false;
        return;
      }
      err.hidden = true;
      if (!codeSent) {
        codeSent = true;
        $("#otp-box").hidden = false;
        $("#prov-sub").textContent = "Enter any 6-digit code sent to " + $("#phone-code").value + " " + num;
        $("#btn-phone-next").textContent = "Verify & Log In";
        $("#phone-otp").focus();
      } else {
        if ($("#phone-otp").value.trim().length < 4) {
          err.textContent = "Enter the verification code.";
          err.hidden = false;
          return;
        }
        const fullPhone = $("#phone-code").value + num;
        finishLogin(fullPhone + "@phone.pulse", fullPhone, "phone");
      }
    };
  });

  $("#btn-fb-login")?.addEventListener("click", () => {
    if (!provGate) return;
    provCard.className = "provider-card theme-facebook";
    $("#prov-logo").textContent = "f";
    $("#prov-logo").style.background = "#1877F2";
    $("#prov-logo").style.color = "#ffffff";
    $("#prov-title").textContent = "Log in with Facebook";
    $("#prov-sub").textContent = "Enter your Facebook email or mobile number and password.";

    provBody.innerHTML = `
      <input type="text" id="fb-email" class="prov-input" placeholder="Email address or phone number" />
      <input type="password" id="fb-pass" class="prov-input" placeholder="Facebook password" />
      <p class="auth-error" id="prov-err" hidden></p>
      <button type="button" class="prov-submit" id="btn-fb-submit" style="background:#1877F2;color:#ffffff">Log In</button>
    `;
    provGate.hidden = false;

    $("#btn-fb-submit").onclick = () => {
      const idVal = $("#fb-email").value.trim();
      const passVal = $("#fb-pass").value;
      const err = $("#prov-err");
      if (!idVal || !passVal) {
        err.textContent = "Please enter your Facebook email and password.";
        err.hidden = false;
        return;
      }
      const cleanEmail = idVal.includes("@") ? idVal : idVal + "@facebook.pulse";
      finishLogin(cleanEmail, idVal.split("@")[0], "facebook");
    };
  });

  $("#btn-apple-login")?.addEventListener("click", () => {
    if (!provGate) return;
    provCard.className = "provider-card theme-apple";
    $("#prov-logo").textContent = "";
    $("#prov-logo").style.background = "#ffffff";
    $("#prov-logo").style.color = "#000000";
    $("#prov-title").textContent = "Sign in with Apple ID";
    $("#prov-sub").textContent = "Use your Apple Account to sign in to Pulse.";

    provBody.innerHTML = `
      <input type="email" id="apple-email" class="prov-input" placeholder="Apple ID (name@icloud.com)" />
      <input type="password" id="apple-pass" class="prov-input" placeholder="Password" />
      <p class="auth-error" id="prov-err" hidden></p>
      <button type="button" class="prov-submit" id="btn-apple-submit" style="background:#ffffff;color:#000000">Continue</button>
    `;
    provGate.hidden = false;

    $("#btn-apple-submit").onclick = () => {
      const idVal = $("#apple-email").value.trim();
      const passVal = $("#apple-pass").value;
      const err = $("#prov-err");
      if (!idVal || !passVal) {
        err.textContent = "Please enter your Apple ID and password.";
        err.hidden = false;
        return;
      }
      finishLogin(idVal, idVal.split("@")[0], "apple");
    };
  });

  // Edit Profile Modal
  $("#btn-profile")?.addEventListener("click", () => {
    if (!activeUser) return;
    const box = $("#modal-box");
    const cleanContact = activeUser.email.replace("@phone.pulse", "");
    const gVal = activeUser.gender || "";
    box.innerHTML = `
      <div class="modal-head">
        <h2>Edit Profile</h2>
        <button class="icon-btn" id="close-acc-modal">✕</button>
      </div>
      <p style="color:var(--muted);font-size:12px;margin:0 0 14px">Account ID: ${cleanContact}</p>
      <div class="field">
        <label>Display Name</label>
        <input type="text" id="prof-name-input" placeholder="Enter your name" value="${activeUser.name || ""}" />
      </div>
      <div class="field">
        <label>Gender</label>
        <select id="prof-gender-input">
          <option value="" ${gVal === "" ? "selected" : ""}>Prefer not to say</option>
          <option value="Male" ${gVal === "Male" ? "selected" : ""}>Male</option>
          <option value="Female" ${gVal === "Female" ? "selected" : ""}>Female</option>
          <option value="Non-binary" ${gVal === "Non-binary" ? "selected" : ""}>Non-binary</option>
        </select>
      </div>
      <div class="modal-actions" style="justify-content:space-between;margin-top:18px">
        <button class="ghost-btn" id="btn-do-logout" style="color:#ff6b6b;border-color:#ff6b6b">Log Out</button>
        <div style="display:flex;gap:8px">
          <button class="ghost-btn" id="btn-refresh-mega">↻ Refresh</button>
          <button class="solid-btn" id="btn-save-profile">Save Profile</button>
        </div>
      </div>
    `;
    $("#modal-back").hidden = false;

    $("#close-acc-modal").onclick = () => { $("#modal-back").hidden = true; };
    $("#btn-refresh-mega").onclick = () => {
      $("#modal-back").hidden = true;
      syncDirectCloudLibrary();
    };
    $("#prof-name-input").onkeydown = (ev) => { if (ev.key === "Enter") { ev.preventDefault(); $("#btn-save-profile").click(); } };
    $("#btn-save-profile").onclick = () => {
      const updatedName = $("#prof-name-input").value.trim();
      const updatedGender = $("#prof-gender-input").value;
      if (updatedName) activeUser.name = updatedName;
      activeUser.gender = updatedGender;
      localStorage.setItem("pulse_active_user", JSON.stringify(activeUser));
      saveState();
      syncUserUI();
      renderView();
      $("#modal-back").hidden = true;
      showToast("Profile updated!");
    };
    $("#btn-do-logout").onclick = () => {
      localStorage.removeItem("pulse_active_user");
      audio.pause();
      location.reload();
    };
  });

  // Direct HTTP CDN Auto-Sync (GitHub Repo + jsDelivr Global CDN — 0ms Instant Streaming)
  const GITHUB_USER = "bhavya755557-beep";
  const GITHUB_REPO = "Pulse-music-1";

  async function syncDirectCloudLibrary() {
    try {
      const apiUrl = ["https:/", "api" + ".github.com", "repos", GITHUB_USER, GITHUB_REPO, "contents/"].join("/");
      const res = await fetch(apiUrl);
      if (!res.ok) throw new Error("GitHub API status " + res.status);
      const files = await res.json();

      const audioFiles = (Array.isArray(files) ? files : []).filter((f) =>
        f.type === "file" && /\.(mp3|m4a|wav|ogg|flac|aac)$/i.test(f.name)
      );

      let added = 0;
      audioFiles.forEach((f) => {
        const tid = "gh-" + f.sha;
        if (!getTrack(tid)) {
          const cleanTitle = f.name.replace(/\.[^/.]+$/, "");
          const encodedName = encodeURIComponent(f.name);
          const streamUrl = f.size > 19000000
            ? f.download_url
            : ["https:/", "cdn.jsdelivr.net", "gh", GITHUB_USER, GITHUB_REPO + "@main", encodedName].join("/");

          // Split "Artist - Title" if present in filename
          let artist = "Pulse Cloud";
          let title = cleanTitle;
          if (cleanTitle.includes(" - ")) {
            const parts = cleanTitle.split(" - ");
            artist = parts[0].trim();
            title = parts.slice(1).join(" - ").trim();
          }

          state.tracks.push({
            id: tid,
            title: title,
            artist: artist,
            album: "Pulse Music",
            duration: 0,
            color: "#1db954",
            coverUrl: makeCover("#1db954", title),
            src: streamUrl,
            _rawUrl: f.download_url,
            _fileName: f.name
          });
          added++;
        }
      });

      // Remove stale IDs from playlists if a track was deleted or migrated from MEGA
      let cleaned = false;
      state.playlists.forEach((p) => {
        const validIds = p.trackIds.filter((id) => Boolean(getTrack(id)));
        if (validIds.length !== p.trackIds.length) {
          p.trackIds = validIds;
          cleaned = true;
        }
      });
      const validLikes = [...state.likedIds].filter((id) => Boolean(getTrack(id)));
      if (validLikes.length !== state.likedIds.size) {
        state.likedIds = new Set(validLikes);
        cleaned = true;
      }
      if (cleaned) saveState();

      state.tracks.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
      renderSidebar();
      renderView();
      renderDock();
      if (added > 0) showToast("Loaded " + added + " instant-stream songs!");
    } catch (err) {
      console.error("Cloud sync error:", err);
      if (state.tracks.length === 0) showToast("Offline mode — open Downloads to play saved songs.");
    }
  }

  if (activeUser) {
    hydrateOfflineTracks().then(() => syncDirectCloudLibrary());
  }

  // Navigation & Views
  function navigate(page, param = null, push = true) {
    if (push) {
      state.history = state.history.slice(0, state.historyPos + 1);
      state.history.push({ page, param });
      state.historyPos = state.history.length - 1;
    }
    $("#btn-back").disabled = state.historyPos <= 0;
    $("#btn-forward").disabled = state.historyPos >= state.history.length - 1;
    state.selectedIndex = -1;
    if (page !== "downloaded") state.selectedDlIds.clear();
    view.classList.remove("is-switching");
    void view.offsetWidth;
    view.classList.add("is-switching");
    clearTimeout(view._switchTimer);
    view._switchTimer = setTimeout(() => view.classList.remove("is-switching"), 320);
    renderSidebar();
    renderView();
  }

  function renderSidebar() {
    const cur = state.history[state.historyPos];
    const box = $("#sidebar-playlists");
    box.innerHTML = "";

    if (state.likedIds.size > 0) {
      const btn = document.createElement("button");
      btn.className = "lib-row" + (cur.page === "liked" ? " is-active" : "");
      btn.dataset.nav = "liked";
      btn.innerHTML = `
        <div class="lib-liked-thumb">♥</div>
        <div class="lib-row-copy">
          <div class="lib-row-title">Liked Songs</div>
          <div class="lib-row-sub">${state.likedIds.size} songs</div>
        </div>
        <span></span>
      `;
      box.appendChild(btn);
    }

    if (state.downloadedIds.size > 0) {
      const btn = document.createElement("button");
      btn.className = "lib-row" + (cur.page === "downloaded" ? " is-active" : "");
      btn.dataset.nav = "downloaded";
      btn.innerHTML = `
        <div class="lib-liked-thumb" style="background:linear-gradient(135deg,#0f5132,#1db954)">↓</div>
        <div class="lib-row-copy">
          <div class="lib-row-title">Downloads</div>
          <div class="lib-row-sub">${state.downloadedIds.size} offline ${state.downloadedIds.size === 1 ? "song" : "songs"}</div>
        </div>
        <span></span>
      `;
      box.appendChild(btn);
    }

    state.playlists.forEach((p) => {
      const btn = document.createElement("button");
      btn.className = "lib-row" + (cur.page === "playlist" && cur.param === p.id ? " is-active" : "");
      btn.dataset.playlist = p.id;
      btn.innerHTML = `
        <img src="${makeCover(p.color, p.name)}" alt="" />
        <div class="lib-row-copy">
          <div class="lib-row-title">${p.name}</div>
          <div class="lib-row-sub">${p.trackIds.length} songs</div>
        </div>
        <span data-del-pl="${p.id}" title="Delete playlist" style="color:var(--muted);font-size:14px;text-align:center">✕</span>
      `;
      box.appendChild(btn);
    });

    if (state.likedIds.size === 0 && state.downloadedIds.size === 0 && state.playlists.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-lib-card";
      empty.innerHTML = `<h3>Create your first playlist</h3><p>Click (+) on any song to save it or create a playlist.</p>`;
      box.appendChild(empty);
    }
  }

  function renderDock() {
    const dock = $("#dock-body");
    const tr = currentTrack() || state.tracks[0];
    if (!tr) {
      dock.innerHTML = `<p style="color:var(--muted);font-size:13px">Select any song to view details.</p>`;
      return;
    }

    const nextFromList = state.queue[state.queueIndex + 1];
    let queueHtml = "";

    if (state.userQueue.length > 0) {
      queueHtml += state.userQueue.map((qTr, qIdx) => `
        <div data-play-uq="${qIdx}" style="display:grid;grid-template-columns:36px minmax(0,1fr) 22px;gap:8px;align-items:center;padding:6px;border-radius:6px;background:#282828;margin-bottom:6px;cursor:pointer">
          <img src="${qTr.coverUrl}" alt="" style="width:36px;height:36px;border-radius:4px;object-fit:cover" />
          <div style="min-width:0">
            <div style="font-size:13px;font-weight:600;color:#1db954;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${qTr.title}</div>
            <div style="font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${qTr.artist}</div>
          </div>
          <span data-rm-uq="${qIdx}" title="Remove from queue" style="color:var(--muted);font-size:13px;text-align:center">✕</span>
        </div>
      `).join("");
    }

    if (nextFromList) {
      queueHtml += `
        <div style="display:grid;grid-template-columns:36px minmax(0,1fr);gap:8px;align-items:center;padding:4px 6px;opacity:0.85">
          <img src="${nextFromList.coverUrl}" alt="" style="width:36px;height:36px;border-radius:4px;object-fit:cover" />
          <div style="min-width:0">
            <div style="font-size:13px;font-weight:600;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${nextFromList.title}</div>
            <div style="font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${nextFromList.artist}</div>
          </div>
        </div>
      `;
    } else if (!state.userQueue.length) {
      queueHtml = `<p style="margin:0;color:var(--muted);font-size:13px">Queue ends after this song.</p>`;
    }

    dock.innerHTML = `
      <img class="dock-art" src="${tr.coverUrl}" alt="" />
      <div>
        <h2 class="dock-song-title">${tr.title}</h2>
        <p class="dock-song-artist">${tr.artist}</p>
      </div>
      <div class="dock-card">
        <div class="dock-card-head" style="display:flex;justify-content:space-between;align-items:center">
          <h3 style="margin:0">Next in queue ${state.userQueue.length ? "(" + state.userQueue.length + " queued)" : ""}</h3>
          ${state.userQueue.length ? `<button id="btn-clear-uq" style="background:none;border:0;color:var(--muted);font-size:11px;font-weight:700">Clear</button>` : ""}
        </div>
        <div style="margin-top:8px">${queueHtml}</div>
      </div>
      <div class="dock-card">
        <div class="dock-card-head"><h3>Credits</h3></div>
        <div class="credit-row">
          <div><div class="credit-name">${tr.artist}</div><div class="credit-role">Artist</div></div>
          <button class="follow-pill" onclick="this.textContent=this.textContent==='Follow'?'Following':'Follow'">Follow</button>
        </div>
      </div>
    `;
  }

  // Add-to-Playlist Popover Window
  function openAddToPlaylistWindow(tid) {
    const tr = getTrack(tid);
    if (!tr) return;
    const box = $("#modal-box");
    let filterText = "";

    const initialLiked = state.likedIds.has(tid);
    const initialPlIds = new Set(state.playlists.filter((p) => p.trackIds.includes(tid)).map((p) => p.id));

    function renderChecklist() {
      const q = filterText.trim().toLowerCase();
      const allTargets = [
        { id: "__liked__", name: "Liked Songs", count: state.likedIds.size, saved: state.likedIds.has(tid), isLiked: true },
        ...state.playlists.map((p) => ({
          id: p.id, name: p.name, count: p.trackIds.length, saved: p.trackIds.includes(tid), color: p.color, isLiked: false
        }))
      ].filter((item) => !q || item.name.toLowerCase().includes(q));

      const savedList = allTargets.filter((x) => x.saved);
      const otherList = allTargets.filter((x) => !x.saved);

      const renderItem = (item) => `
        <button type="button" class="pl-pop-row" data-pick-target="${item.id}">
          ${item.isLiked
            ? `<div class="pl-pop-liked">♥</div>`
            : `<img class="pl-pop-thumb" src="${makeCover(item.color, item.name)}" alt="" />`}
          <div style="min-width:0">
            <div style="font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${item.name}</div>
            <div style="font-size:12px;color:var(--muted)">${item.count} songs</div>
          </div>
          <span class="pl-radio ${item.saved ? "is-checked" : ""}">${item.saved ? "✓" : ""}</span>
        </button>
      `;

      box.innerHTML = `
        <div class="modal-head" style="margin-bottom:10px">
          <h2 style="font-size:16px">Add to playlist</h2>
          <button class="icon-btn" id="close-add-pl-modal">✕</button>
        </div>
        <div class="pl-pop-search">
          <span style="color:var(--muted)">🔍</span>
          <input type="text" id="pl-pop-filter" placeholder="Find a playlist" value="${filterText}" />
        </div>
        <button type="button" class="pl-pop-new" id="btn-quick-new-pl">
          <span style="width:28px;height:28px;border-radius:4px;background:#282828;display:grid;place-items:center;font-size:18px">+</span>
          <span>New playlist</span>
        </button>
        <div style="max-height:260px;overflow-y:auto">
          ${savedList.length ? `<div class="pl-pop-sec">Saved in</div>${savedList.map(renderItem).join("")}` : ""}
          ${otherList.length ? `<div class="pl-pop-sec">Recently updated</div>${otherList.map(renderItem).join("")}` : ""}
        </div>
        <div class="modal-actions" style="margin-top:14px;justify-content:space-between">
          <button class="ghost-btn" id="cancel-add-pl-modal">Cancel</button>
          <button class="solid-btn" id="done-add-pl-modal">Done</button>
        </div>
      `;

      const filterInput = $("#pl-pop-filter");
      filterInput.focus();
      filterInput.setSelectionRange(filterText.length, filterText.length);
      filterInput.oninput = (ev) => {
        filterText = ev.target.value;
        renderChecklist();
      };

      const revertAndClose = () => {
        if (initialLiked) state.likedIds.add(tid);
        else state.likedIds.delete(tid);
        state.playlists.forEach((p) => {
          const had = initialPlIds.has(p.id);
          const has = p.trackIds.includes(tid);
          if (had && !has) p.trackIds.push(tid);
          if (!had && has) p.trackIds = p.trackIds.filter((x) => x !== tid);
        });
        saveState();
        updateLikes();
        renderSidebar();
        if (state.history[state.historyPos].page !== "home") renderView();
        $("#modal-back").hidden = true;
      };

      $("#close-add-pl-modal").onclick = revertAndClose;
      $("#cancel-add-pl-modal").onclick = revertAndClose;
      $("#done-add-pl-modal").onclick = () => {
        saveState();
        updateLikes();
        renderSidebar();
        $("#modal-back").hidden = true;
      };

      $("#btn-quick-new-pl").onclick = () => {
        openPlaylistFormModal({
          heading: "Create playlist",
          defaultName: "My Playlist #" + (state.playlists.length + 1),
          submitLabel: "Create",
          onConfirm: (name) => {
            const id = "pl-" + Date.now();
            state.playlists.push({ id, name, color: "#1db954", trackIds: [tid] });
            saveState();
            updateLikes();
            renderSidebar();
            openAddToPlaylistWindow(tid);
            showToast("Added to " + name);
          }
        });
      };

      box.querySelectorAll("[data-pick-target]").forEach((btn) => {
        btn.onclick = () => {
          const targetId = btn.dataset.pickTarget;
          if (targetId === "__liked__") {
            if (state.likedIds.has(tid)) state.likedIds.delete(tid);
            else state.likedIds.add(tid);
          } else {
            const pl = state.playlists.find((x) => x.id === targetId);
            if (pl) {
              if (pl.trackIds.includes(tid)) pl.trackIds = pl.trackIds.filter((x) => x !== tid);
              else pl.trackIds.push(tid);
            }
          }
          saveState();
          updateLikes();
          renderSidebar();
          if (state.history[state.historyPos].page !== "home") renderView();
          renderChecklist();
        };
      });
    }

    renderChecklist();
    $("#modal-back").hidden = false;
  }

  // Audio Playback
  function playQueue(tracks, startIndex = 0) {
    if (!tracks.length) return;
    state.queue = tracks;
    state.queueIndex = Math.max(0, Math.min(startIndex, tracks.length - 1));
    loadTrack(true);
  }

  // Persistent Browser Cache (IndexedDB) + Progressive Chunk Streaming
  const dbPromise = new Promise((resolve) => {
    const req = indexedDB.open("PulseAudioCache", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("songs");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });

  async function getCachedBlob(id) {
    const db = await dbPromise;
    if (!db) return null;
    return new Promise((res) => {
      const tx = db.transaction("songs", "readonly");
      const req = tx.objectStore("songs").get(id);
      req.onsuccess = () => res(req.result || null);
      req.onerror = () => res(null);
    });
  }

  async function putCachedBlob(id, blob) {
    const db = await dbPromise;
    if (!db) return;
    const tx = db.transaction("songs", "readwrite");
    tx.objectStore("songs").put(blob, id);
  }

  function fetchMegaBlob(tr) {
    if (tr._blobUrl) return Promise.resolve(tr._blobUrl);
    if (tr._fetchPromise) return tr._fetchPromise;

    const ext = (tr._megaNode.name || "").split(".").pop().toLowerCase();
    const mimeMap = { mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav", flac: "audio/flac" };
    const mime = mimeMap[ext] || "audio/mpeg";

    tr._fetchPromise = getCachedBlob(tr.id).then((cached) => {
      if (cached) {
        tr._blobUrl = URL.createObjectURL(cached);
        tr.src = tr._blobUrl;
        tr._fetchPromise = null;
        return tr._blobUrl;
      }
      return tr._megaNode.downloadBuffer({ maxConnections: 6 }).then((buf) => {
        const blob = new Blob([buf], { type: mime });
        putCachedBlob(tr.id, blob);
        tr._blobUrl = URL.createObjectURL(blob);
        tr.src = tr._blobUrl;
        tr._fetchPromise = null;
        return tr._blobUrl;
      });
    }).catch((err) => {
      tr._fetchPromise = null;
      throw err;
    });

    return tr._fetchPromise;
  }

  function preloadNextTrack() {
    if (playNextFromQueue()) return;
    if (!state.queue.length) return;
    // Preload next 2 tracks in queue in the background
    [1, 2].forEach((offset) => {
      const idx = (state.queueIndex + offset) % state.queue.length;
      const nextTr = state.queue[idx];
      if (nextTr && nextTr._megaNode && !nextTr._blobUrl && !nextTr._fetchPromise) {
        fetchMegaBlob(nextTr).catch(() => {});
      }
    });
  }

  function streamProgressive(tr, autoplay) {
    const ext = (tr._megaNode.name || "").split(".").pop().toLowerCase();
    const isMp3 = ext === "mp3" || !ext;

    // Use MediaSource for instant ~1-second MP3 playback while chunks arrive
    if (isMp3 && window.MediaSource && MediaSource.isTypeSupported("audio/mpeg")) {
      const ms = new MediaSource();
      const msUrl = URL.createObjectURL(ms);
      audio.src = msUrl;
      audio.volume = state.volume;

      ms.addEventListener("sourceopen", () => {
        let sb;
        try {
          sb = ms.addSourceBuffer("audio/mpeg");
        } catch (e) {
          // Fallback to full blob if MediaSource rejects buffer
          fetchMegaBlob(tr).then((u) => {
            if (currentTrack()?.id === tr.id) { audio.src = u; if (autoplay) audio.play().catch(() => {}); }
          });
          return;
        }

        const chunkQueue = [];
        const allChunks = [];
        let streamDone = false;
        let started = false;

        function pump() {
          if (sb.updating) return;
          if (chunkQueue.length > 0) {
            try {
              sb.appendBuffer(chunkQueue.shift());
            } catch (e) {}
          } else if (streamDone && ms.readyState === "open") {
            try { ms.endOfStream(); } catch (e) {}
            const fullBlob = new Blob(allChunks, { type: "audio/mpeg" });
            putCachedBlob(tr.id, fullBlob);
            tr._blobUrl = URL.createObjectURL(fullBlob);
            tr.src = tr._blobUrl;
            renderView();
            preloadNextTrack();
          }
        }

        sb.addEventListener("updateend", () => {
          if (!started && autoplay && currentTrack()?.id === tr.id) {
            started = true;
            audio.play().catch(() => {});
          }
          pump();
        });

        const dlStream = tr._megaNode.download({ maxConnections: 6 });
        dlStream.on("data", (chunk) => {
          if (currentTrack()?.id !== tr.id) {
            try { dlStream.destroy(); } catch (e) {}
            return;
          }
          const u8 = new Uint8Array(chunk);
          allChunks.push(u8);
          chunkQueue.push(u8.buffer);
          pump();
        });
        dlStream.on("end", () => {
          streamDone = true;
          pump();
        });
        dlStream.on("error", () => {
          fetchMegaBlob(tr).then((u) => {
            if (currentTrack()?.id === tr.id) { audio.src = u; if (autoplay) audio.play().catch(() => {}); }
          });
        });
      }, { once: true });
      return;
    }

    // Fallback for M4A/FLAC/OGG
    showToast("Buffering: " + tr.title + "...");
    fetchMegaBlob(tr).then((blobUrl) => {
      if (currentTrack()?.id === tr.id) {
        audio.src = blobUrl;
        audio.volume = state.volume;
        if (autoplay) audio.play().catch(() => {});
        preloadNextTrack();
      }
      renderView();
    }).catch(() => showToast("Stream error. Click song again."));
  }

  function syncActiveTrackUI() {
    const curId = currentTrack() ? currentTrack().id : null;
    document.querySelectorAll(".track-row").forEach((r, idx) => {
      const tr = (view._renderedTracks || [])[idx];
      r.classList.toggle("is-current", Boolean(tr && tr.id === curId));
      r.classList.toggle("is-selected", idx === state.selectedIndex);
    });
    updateLikes();
    renderDock();
  }

  function loadTrack(autoplay = true) {
    const tr = currentTrack();
    if (!tr) return;

    audio.pause();

    $("#np-cover").src = tr.coverUrl;
    $("#np-title").textContent = tr.title;
    $("#np-title").disabled = false;
    $("#np-artist").textContent = tr.artist;
    $("#np-artist").disabled = false;
    $("#np-like").disabled = false;
    $("#np-like").removeAttribute("disabled");
    $("#stage-art").src = tr.coverUrl;
    $("#stage-title").textContent = tr.title;
    $("#stage-artist").textContent = tr.artist;
    syncActiveTrackUI();

    if (tr._blobUrl) {
      audio.src = tr._blobUrl;
      audio.volume = state.volume;
      if (autoplay) audio.play().then(() => preloadNextTrack()).catch(() => {});
      return;
    }

    if (tr._megaNode) {
      // Check IndexedDB disk cache first before streaming from MEGA
      getCachedBlob(tr.id).then((cached) => {
        if (currentTrack()?.id !== tr.id) return;
        if (cached) {
          tr._blobUrl = URL.createObjectURL(cached);
          tr.src = tr._blobUrl;
          audio.src = tr._blobUrl;
          audio.volume = state.volume;
          if (autoplay) audio.play().then(() => preloadNextTrack()).catch(() => {});
          renderView();
        } else {
          streamProgressive(tr, autoplay);
        }
      });
      return;
    }

    if (!tr.src) {
      showToast("No audio file linked for " + tr.title);
      return;
    }

    audio.src = tr.src;
    audio.volume = state.volume;
    if (autoplay) audio.play().catch(() => {});
  }

  function togglePlay() {
    if (!currentTrack()) {
      if (state.tracks.length) playQueue(state.tracks, 0);
      return;
    }
    audio.paused ? audio.play() : audio.pause();
  }

  function syncPlayState() {
    state.isPlaying = !audio.paused && !audio.ended;
    $("#btn-play").innerHTML = state.isPlaying ? SVG_PAUSE : SVG_PLAY;
  }

  function updateLikes() {
    const cur = currentTrack();
    if (cur) {
      const saved = isTrackSaved(cur.id);
      $("#np-like").innerHTML = saved ? SVG_CHECK : SVG_PLUS;
      $("#np-like").classList.toggle("is-liked", saved);
    }
    document.querySelectorAll("[data-like-id]").forEach((b) => {
      const saved = isTrackSaved(b.dataset.likeId);
      b.innerHTML = saved ? SVG_CHECK : SVG_PLUS;
      b.classList.toggle("is-liked", saved);
    });
  }

  function renderTracks(tracks, plistId = null, opts = {}) {
    const wrap = document.createElement("div");
    const isSelectable = Boolean(opts.selectable);
    tracks.forEach((t, i) => {
      const row = document.createElement("div");
      const isCur = currentTrack() && currentTrack().id === t.id;
      const isChecked = isSelectable && state.selectedDlIds.has(t.id);
      row.className = "track-row" + (isCur ? " is-current" : "") + (i === state.selectedIndex ? " is-selected" : "");
      row.dataset.index = String(i);
      if (isSelectable) {
        row.style.gridTemplateColumns = "32px 32px minmax(180px, 2.5fr) minmax(100px, 1.3fr) 32px 32px 48px 28px";
      }
      const saved = isTrackSaved(t.id);
      const isDl = state.downloadedIds.has(t.id);
      const chkCell = isSelectable
        ? `<div style="display:grid;place-items:center" onclick="event.stopPropagation()"><input type="checkbox" data-dl-select="${t.id}" ${isChecked ? "checked" : ""} style="width:16px;height:16px;accent-color:#1db954;cursor:pointer" /></div>`
        : "";
      row.innerHTML = `
        ${chkCell}
        <div class="t-idx">${i + 1}</div>
        <div class="t-main">
          <img src="${t.coverUrl}" alt="" />
          <div class="t-text">
            <div class="t-title">${t.title}</div>
            <div class="t-artist">${t.artist}</div>
          </div>
        </div>
        <div class="t-album">${t.album}</div>
        <button class="icon-btn like-btn ${saved ? "is-liked" : ""}" data-like-id="${t.id}" style="width:28px;height:28px">${saved ? SVG_CHECK : SVG_PLUS}</button>
        <button class="icon-btn dl-btn ${isDl ? "is-on" : ""}" data-dl-track="${t.id}" title="${isDl ? "Downloaded for offline (click to remove)" : "Download for offline"}">${isDl ? SVG_CHECK : SVG_DL}</button>
        <div class="t-time">${fmtTime(t.duration)}</div>
        <button class="icon-btn" data-menu-track="${t.id}" data-menu-index="${i}">•••</button>
      `;
      wrap.appendChild(row);
    });
    view._renderedTracks = tracks;
    view._contextPlaylist = plistId;
    view._isDownloadsView = Boolean(opts.isDownloads);
    return wrap;
  }

  function renderView() {
    const { page, param } = state.history[state.historyPos];
    view.innerHTML = "";
    const q = state.searchQuery.trim().toLowerCase();

    if (q) {
      const matches = state.tracks.filter((t) => t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q));
      view.innerHTML = `<h2 class="greet">Search Results</h2>`;
      view.appendChild(renderTracks(matches));
      return;
    }

    const ownerName = activeUser ? activeUser.name : "Pulse User";
    const colHeaderHtml = `
      <div class="track-col-head">
        <span>#</span>
        <span>Title</span>
        <span>Album</span>
        <span></span>
        <span></span>
        <span>Time</span>
        <span></span>
      </div>
    `;

    if (page === "downloaded") {
      const dlTracks = state.tracks.filter((t) => state.downloadedIds.has(t.id));
      [...state.selectedDlIds].forEach((id) => { if (!state.downloadedIds.has(id)) state.selectedDlIds.delete(id); });
      const selCount = state.selectedDlIds.size;
      const inSelectMode = selCount > 0;
      const allSelected = dlTracks.length > 0 && selCount === dlTracks.length;

      const dlColHeaderHtml = inSelectMode
        ? `
          <div class="track-col-head" style="grid-template-columns: 32px 32px minmax(180px, 2.5fr) minmax(100px, 1.3fr) 32px 32px 48px 28px">
            <span style="display:grid;place-items:center"><input type="checkbox" id="chk-dl-select-all" ${allSelected ? "checked" : ""} title="Select all" style="width:16px;height:16px;accent-color:#1db954;cursor:pointer" /></span>
            <span>#</span>
            <span>Title</span>
            <span>Album</span>
            <span></span>
            <span></span>
            <span>Time</span>
            <span></span>
          </div>
        `
        : colHeaderHtml;

      view.innerHTML = `
        <div class="pl-hero">
          <div class="pl-hero-liked" style="background:linear-gradient(135deg,#0f5132,#1db954)">↓</div>
          <div class="pl-hero-meta">
            <div class="pl-type-tag">Offline Library</div>
            <h1 class="pl-hero-title">Downloads</h1>
            <div class="pl-hero-sub"><strong>${ownerName}</strong> • ${dlTracks.length} ${dlTracks.length === 1 ? "song" : "songs"} available offline</div>
          </div>
        </div>
        <div class="pl-action-bar">
          <button class="pl-big-play" id="btn-play-hero-dl" title="Play Downloaded Songs">${SVG_PLAY}</button>
          ${inSelectMode ? `
            <div style="display:flex;gap:8px;align-items:center">
              <button class="sub-pill" id="btn-dl-toggle-all">${allSelected ? "Unselect All" : "Select All"}</button>
              <button class="sub-pill" id="btn-dl-cancel-sel">Cancel</button>
              <button class="sub-pill" id="btn-dl-remove-selected" style="color:#ff6b6b">🗑 Remove Selected (${selCount})</button>
            </div>
          ` : ""}
        </div>
        ${dlTracks.length ? dlColHeaderHtml : ""}
      `;

      if (dlTracks.length) {
        view.appendChild(renderTracks(dlTracks, null, { selectable: inSelectMode, isDownloads: true }));
        $("#btn-play-hero-dl").onclick = () => playQueue(dlTracks, 0);

        if (inSelectMode) {
          const toggleAll = (checked) => {
            if (checked) dlTracks.forEach((t) => state.selectedDlIds.add(t.id));
            else state.selectedDlIds.clear();
            renderView();
          };

          if ($("#chk-dl-select-all")) $("#chk-dl-select-all").onchange = (ev) => toggleAll(ev.target.checked);
          if ($("#btn-dl-toggle-all")) $("#btn-dl-toggle-all").onclick = () => toggleAll(!allSelected);
          if ($("#btn-dl-cancel-sel")) $("#btn-dl-cancel-sel").onclick = () => {
            state.selectedDlIds.clear();
            renderView();
          };

          view.querySelectorAll("[data-dl-select]").forEach((chk) => {
            chk.onchange = (ev) => {
              const id = chk.dataset.dlSelect;
              if (ev.target.checked) state.selectedDlIds.add(id);
              else state.selectedDlIds.delete(id);
              renderView();
            };
          });

          if ($("#btn-dl-remove-selected")) $("#btn-dl-remove-selected").onclick = () => {
            const toDelete = [...state.selectedDlIds];
            if (!toDelete.length) return;
            openConfirmModal({
              heading: "Remove from Downloads?",
              message: `Remove <strong>${toDelete.length} selected ${toDelete.length === 1 ? "song" : "songs"}</strong> from your offline downloads?`,
              confirmLabel: "Remove",
              onConfirm: () => bulkRemoveOfflineTracks(toDelete)
            });
          };
        }
      } else {
        view.innerHTML += `<p style="color:var(--muted);padding:12px 4px">Click the ↓ download icon on any song to save it for offline playback.</p>`;
      }
      return;
    }

    if (page === "liked") {
      const liked = state.tracks.filter((t) => state.likedIds.has(t.id));
      view.innerHTML = `
        <div class="pl-hero">
          <div class="pl-hero-liked">♥</div>
          <div class="pl-hero-meta">
            <div class="pl-type-tag">Playlist</div>
            <h1 class="pl-hero-title">Liked Songs</h1>
            <div class="pl-hero-sub"><strong>${ownerName}</strong> • ${liked.length} ${liked.length === 1 ? "song" : "songs"}</div>
          </div>
        </div>
        <div class="pl-action-bar">
          <button class="pl-big-play" id="btn-play-hero-liked" title="Play Liked Songs">${SVG_PLAY}</button>
        </div>
        ${liked.length ? colHeaderHtml : ""}
      `;
      if (liked.length) {
        view.appendChild(renderTracks(liked));
        $("#btn-play-hero-liked").onclick = () => playQueue(liked, 0);
      } else {
        view.innerHTML += `<p style="color:var(--muted);padding:12px 4px">Songs you save to Liked Songs will appear here.</p>`;
      }
      return;
    }

    if (page === "playlist") {
      const plist = state.playlists.find((p) => p.id === param);
      if (!plist) { navigate("home"); return; }
      const pTracks = plist.trackIds.map(getTrack).filter(Boolean);
      const heroCover = pTracks[0] ? pTracks[0].coverUrl : makeCover(plist.color, plist.name);

      view.innerHTML = `
        <div class="pl-hero">
          <img class="pl-hero-art" src="${heroCover}" alt="" />
          <div class="pl-hero-meta">
            <div class="pl-type-tag">Public Playlist</div>
            <h1 class="pl-hero-title" id="hero-title-click" style="cursor:pointer" title="Click to rename">${plist.name}</h1>
            <div class="pl-hero-sub"><strong>${ownerName}</strong> • ${pTracks.length} ${pTracks.length === 1 ? "song" : "songs"}</div>
          </div>
        </div>
        <div class="pl-action-bar">
          <button class="pl-big-play" id="btn-play-hero-plist" title="Play ${plist.name}">${SVG_PLAY}</button>
          <div style="display:flex;gap:8px">
            <button class="sub-pill" id="btn-rename-current-plist">✎ Edit details</button>
            <button class="sub-pill" id="btn-delete-current-plist" style="color:#ff6b6b">🗑 Delete Playlist</button>
          </div>
        </div>
        ${pTracks.length ? colHeaderHtml : ""}
      `;

      if (pTracks.length) {
        view.appendChild(renderTracks(pTracks, plist.id));
        $("#btn-play-hero-plist").onclick = () => playQueue(pTracks, 0);
      } else {
        view.innerHTML += `<p style="color:var(--muted);padding:12px 4px">This playlist is empty. Click (+) next to any song to add tracks here.</p>`;
      }

      const openRename = () => {
        openPlaylistFormModal({
          heading: "Edit details",
          defaultName: plist.name,
          submitLabel: "Save",
          onConfirm: (nextName) => {
            plist.name = nextName;
            saveState();
            renderSidebar();
            renderView();
            showToast("Playlist renamed!");
          }
        });
      };

      $("#btn-rename-current-plist").onclick = openRename;
      $("#hero-title-click").onclick = openRename;

      $("#btn-delete-current-plist").onclick = () => {
        openConfirmModal({
          heading: "Delete from Your Library?",
          message: `This will delete <strong>${plist.name}</strong> from Your Library.`,
          confirmLabel: "Delete",
          onConfirm: () => {
            state.playlists = state.playlists.filter((p) => p.id !== plist.id);
            saveState();
            updateLikes();
            navigate("home");
            showToast("Playlist deleted");
          }
        });
      };
      return;
    }

    const greeting = activeUser ? `Welcome, ${activeUser.name}` : "All Songs";
    view.innerHTML = `<h1 class="greet">${greeting}</h1>`;
    view.appendChild(renderTracks(state.tracks));
  }

  // Global Click Delegation
  document.addEventListener("click", (e) => {
    const menu = $("#context-menu");
    if (!e.target.closest("#context-menu") && !e.target.closest("[data-menu-track]")) menu.hidden = true;

    const nav = e.target.closest("[data-nav]");
    if (nav) { state.searchQuery = ""; $("#search-input").value = ""; navigate(nav.dataset.nav); return; }

    const delPl = e.target.closest("[data-del-pl]");
    if (delPl) {
      e.stopPropagation();
      const targetPl = state.playlists.find((p) => p.id === delPl.dataset.delPl);
      if (targetPl) {
        openConfirmModal({
          heading: "Delete from Your Library?",
          message: `This will delete <strong>${targetPl.name}</strong> from Your Library.`,
          confirmLabel: "Delete",
          onConfirm: () => {
            state.playlists = state.playlists.filter((p) => p.id !== targetPl.id);
            saveState();
            updateLikes();
            if (state.history[state.historyPos].param === targetPl.id) navigate("home");
            else { renderSidebar(); renderView(); }
            showToast("Playlist deleted");
          }
        });
      }
      return;
    }

    const pl = e.target.closest("[data-playlist]");
    if (pl) { state.searchQuery = ""; $("#search-input").value = ""; navigate("playlist", pl.dataset.playlist); return; }

    const dlBtn = e.target.closest("[data-dl-track]");
    if (dlBtn) {
      e.stopPropagation();
      const tr = getTrack(dlBtn.dataset.dlTrack);
      if (tr) openDownloadChoiceModal(tr);
      return;
    }

    const like = e.target.closest("[data-like-id]");
    if (like) { e.stopPropagation(); openAddToPlaylistWindow(like.dataset.likeId); return; }

    const menuBtn = e.target.closest("[data-menu-track]");
    if (menuBtn) {
      e.stopPropagation();
      const tid = menuBtn.dataset.menuTrack;
      const idx = parseInt(menuBtn.dataset.menuIndex, 10);
      const ctxPlId = view._contextPlaylist;
      const rect = menuBtn.getBoundingClientRect();

      const isDlView = Boolean(view._isDownloadsView);
      const isAlreadySel = state.selectedDlIds.has(tid);
      menu.innerHTML = `
        ${isDlView ? `
          <button data-select-dl-item="${tid}">${isAlreadySel ? "☐ Unselect song" : "☑ Select"}</button>
          <button class="danger" data-del-single-dl="${tid}">🗑 Delete from Downloads</button>
          <div class="menu-sep"></div>
        ` : ""}
        <button data-open-pl-win="${tid}">+ Add to playlist</button>
        ${ctxPlId ? `<div class="menu-sep"></div><button class="danger" data-rem-pl="${ctxPlId}" data-rem-idx="${idx}">⊖ Remove from this playlist</button>` : ""}
        <div class="menu-sep"></div>
        <button data-menu-queue="${tid}">☰ Add to queue</button>
      `;
      menu.style.top = Math.min(window.innerHeight - 220, rect.bottom + 4) + "px";
      menu.style.left = Math.max(12, rect.right - 220) + "px";
      menu.hidden = false;
      return;
    }

    const delSingleDl = e.target.closest("[data-del-single-dl]");
    if (delSingleDl) {
      const tid = delSingleDl.dataset.delSingleDl;
      const tr = getTrack(tid);
      menu.hidden = true;
      openConfirmModal({
        heading: "Delete from Downloads?",
        message: `Delete <strong>${tr ? tr.title : "this song"}</strong> from your offline Downloads?`,
        confirmLabel: "Delete",
        onConfirm: () => removeOfflineTrack(tid)
      });
      return;
    }

    const selDlItem = e.target.closest("[data-select-dl-item]");
    if (selDlItem) {
      const tid = selDlItem.dataset.selectDlItem;
      if (state.selectedDlIds.has(tid)) state.selectedDlIds.delete(tid);
      else state.selectedDlIds.add(tid);
      menu.hidden = true;
      renderView();
      return;
    }

    const openWin = e.target.closest("[data-open-pl-win]");
    if (openWin) {
      menu.hidden = true;
      openAddToPlaylistWindow(openWin.dataset.openPlWin);
      return;
    }

    const remPl = e.target.closest("[data-rem-pl]");
    if (remPl) {
      const p = state.playlists.find((x) => x.id === remPl.dataset.remPl);
      if (p) {
        p.trackIds.splice(parseInt(remPl.dataset.remIdx, 10), 1);
        saveState();
        updateLikes();
        renderSidebar();
        renderView();
        showToast("Removed from " + p.name);
      }
      menu.hidden = true;
      return;
    }

    const menuQueue = e.target.closest("[data-menu-queue]");
    if (menuQueue) {
      const tr = getTrack(menuQueue.dataset.menuQueue);
      if (tr) {
        state.userQueue.push(tr);
        if (!state.dockOpen) {
          state.dockOpen = true;
          $("#workspace").classList.remove("dock-closed");
        }
        renderDock();
        showToast('Added "' + tr.title + '" to queue');
      }
      menu.hidden = true;
      return;
    }

    const rmUq = e.target.closest("[data-rm-uq]");
    if (rmUq) {
      e.stopPropagation();
      state.userQueue.splice(parseInt(rmUq.dataset.rmUq, 10), 1);
      renderDock();
      return;
    }

    const playUq = e.target.closest("[data-play-uq]");
    if (playUq) {
      const idx = parseInt(playUq.dataset.playUq, 10);
      const chosen = state.userQueue.splice(idx, 1)[0];
      if (chosen) {
        state.queue.splice(state.queueIndex + 1, 0, chosen);
        state.queueIndex++;
        loadTrack(true);
      }
      return;
    }

    if (e.target.id === "btn-clear-uq") {
      state.userQueue = [];
      renderDock();
      showToast("Cleared queued songs");
      return;
    }

    const row = e.target.closest(".track-row");
    if (row) {
      const idx = parseInt(row.dataset.index, 10);
      state.selectedIndex = idx;
      playQueue(view._renderedTracks || state.tracks, idx);
    }
  });

  // Spotify-Styled Playlist Create & Rename Modal (Replaces browser prompt)
  function openPlaylistFormModal({ heading, defaultName, submitLabel, onConfirm }) {
    const box = $("#modal-box");
    const safeVal = (defaultName || "").replace(/"/g, "&quot;");
    box.innerHTML = `
      <div class="modal-head">
        <h2>${heading}</h2>
        <button class="icon-btn" id="close-pl-form">✕</button>
      </div>
      <div style="display:flex;gap:14px;align-items:center;margin-bottom:16px">
        <div style="width:72px;height:72px;border-radius:8px;background:linear-gradient(135deg,#1db954,#121212);display:grid;place-items:center;font-size:32px;font-weight:900;color:#fff;flex:none;box-shadow:0 8px 20px rgba(0,0,0,0.45)">♪</div>
        <div class="field" style="flex:1;margin:0">
          <label for="pl-form-name">Playlist Name</label>
          <input type="text" id="pl-form-name" placeholder="My Playlist #1" value="${safeVal}" />
        </div>
      </div>
      <div class="modal-actions" style="margin-top:14px">
        <button class="ghost-btn" id="cancel-pl-form">Cancel</button>
        <button class="solid-btn" id="save-pl-form">${submitLabel || "Save"}</button>
      </div>
    `;
    $("#modal-back").hidden = false;

    const inp = $("#pl-form-name");
    inp.focus();
    inp.select();

    const close = () => { $("#modal-back").hidden = true; };
    const submit = () => {
      const val = inp.value.trim();
      if (!val) return;
      close();
      onConfirm(val);
    };

    $("#close-pl-form").onclick = close;
    $("#cancel-pl-form").onclick = close;
    $("#save-pl-form").onclick = submit;
    inp.onkeydown = (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); submit(); }
      if (ev.key === "Escape") { ev.preventDefault(); close(); }
    };
  }

  // Spotify-Styled Confirmation Dialog (Replaces browser confirm)
  function openConfirmModal({ heading, message, confirmLabel, onConfirm }) {
    const box = $("#modal-box");
    box.innerHTML = `
      <div class="modal-head">
        <h2>${heading}</h2>
        <button class="icon-btn" id="close-confirm-modal">✕</button>
      </div>
      <p style="color:#d4d4d4;font-size:14px;line-height:1.5;margin:0 0 20px">${message}</p>
      <div class="modal-actions">
        <button class="ghost-btn" id="cancel-confirm-modal">Cancel</button>
        <button class="solid-btn" id="ok-confirm-modal">${confirmLabel || "Remove"}</button>
      </div>
    `;
    $("#modal-back").hidden = false;

    const close = () => { $("#modal-back").hidden = true; };
    const proceed = () => {
      close();
      onConfirm();
    };

    $("#close-confirm-modal").onclick = close;
    $("#cancel-confirm-modal").onclick = close;
    $("#ok-confirm-modal").onclick = proceed;
    $("#ok-confirm-modal").focus();
  }

  $("#btn-create-playlist").addEventListener("click", () => {
    openPlaylistFormModal({
      heading: "Create playlist",
      defaultName: "My Playlist #" + (state.playlists.length + 1),
      submitLabel: "Create",
      onConfirm: (name) => {
        const id = "pl-" + Date.now();
        state.playlists.push({ id, name, color: "#1db954", trackIds: [] });
        saveState();
        navigate("playlist", id);
        showToast("Created " + name);
      }
    });
  });

  $("#btn-back").addEventListener("click", () => { if (state.historyPos > 0) { state.historyPos--; navigate(state.history[state.historyPos].page, state.history[state.historyPos].param, false); } });
  $("#btn-forward").addEventListener("click", () => { if (state.historyPos < state.history.length - 1) { state.historyPos++; navigate(state.history[state.historyPos].page, state.history[state.historyPos].param, false); } });
  $("#search-input").addEventListener("input", (e) => { state.searchQuery = e.target.value; renderView(); });
  $("#modal-backdrop").addEventListener("click", () => { $("#modal-back").hidden = true; });

  $("#btn-load-local").addEventListener("click", () => $("#local-file-input").click());
  $("#local-file-input").addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const added = files.map((f, i) => ({
      id: "loc-" + Date.now() + "-" + i,
      title: f.name.replace(/\.[^/.]+$/, ""),
      artist: "Local Audio",
      album: "Local Files",
      duration: 0,
      color: "#1db954",
      coverUrl: makeCover("#1db954", f.name),
      src: URL.createObjectURL(f)
    }));
    state.tracks.unshift(...added);
    renderView();
    playQueue(added, 0);
  });

  $("#btn-play").addEventListener("click", togglePlay);
  function playNextFromQueue() {
    if (state.userQueue.length > 0) {
      const nextQueued = state.userQueue.shift();
      if (!state.queue.length) {
        state.queue = [nextQueued];
        state.queueIndex = 0;
      } else {
        state.queue.splice(state.queueIndex + 1, 0, nextQueued);
        state.queueIndex++;
      }
      loadTrack(true);
      return true;
    }
    return false;
  }

  $("#btn-next").addEventListener("click", () => {
    if (playNextFromQueue()) return;
    if (!state.queue.length) return;
    if (state.shuffle && state.queue.length > 1) {
      state.queueIndex = Math.floor(Math.random() * state.queue.length);
    } else {
      state.queueIndex = (state.queueIndex + 1) % state.queue.length;
    }
    loadTrack(true);
  });
  $("#btn-prev").addEventListener("click", () => {
    if (!state.queue.length) return;
    state.queueIndex = (state.queueIndex - 1 + state.queue.length) % state.queue.length;
    loadTrack(true);
  });
  $("#btn-shuffle").addEventListener("click", () => { state.shuffle = !state.shuffle; $("#btn-shuffle").classList.toggle("is-on", state.shuffle); });
  $("#btn-repeat").addEventListener("click", () => {
    const modes = ["off", "all", "one"];
    state.repeat = modes[(modes.indexOf(state.repeat) + 1) % modes.length];
    $("#btn-repeat").classList.toggle("is-on", state.repeat !== "off");
    $("#repeat-one").hidden = state.repeat !== "one";
    const labels = { off: "Repeat: Off", all: "Repeat: All songs", one: "Repeat: Current song (1)" };
    showToast(labels[state.repeat]);
  });

  $("#np-like").addEventListener("click", (e) => {
    e.stopPropagation();
    const cur = currentTrack();
    if (cur) openAddToPlaylistWindow(cur.id);
  });

  $("#np-cover").addEventListener("click", () => { if (currentTrack()) $("#stage").classList.add("is-open"); });
  $("#btn-fullscreen").addEventListener("click", () => $("#stage").classList.toggle("is-open"));
  $("#btn-close-stage").addEventListener("click", () => $("#stage").classList.remove("is-open"));
  $("#btn-dock").addEventListener("click", () => { state.dockOpen = !state.dockOpen; $("#workspace").classList.toggle("dock-closed", !state.dockOpen); });
  $("#btn-toggle-dock").addEventListener("click", () => { state.dockOpen = false; $("#workspace").classList.add("dock-closed"); });

  audio.addEventListener("playing", syncPlayState);
  audio.addEventListener("pause", syncPlayState);
  audio.addEventListener("ended", () => {
    if (state.repeat === "one") {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    if (!state.queue.length) return;
    if (state.shuffle && state.queue.length > 1) {
      state.queueIndex = Math.floor(Math.random() * state.queue.length);
      loadTrack(true);
      return;
    }
    if (state.queueIndex + 1 < state.queue.length) {
      state.queueIndex++;
      loadTrack(true);
    } else if (state.repeat === "all") {
      state.queueIndex = 0;
      loadTrack(true);
    } else {
      state.isPlaying = false;
      syncPlayState();
    }
  });
  audio.addEventListener("loadedmetadata", () => {
    if (Number.isFinite(audio.duration)) {
      $("#time-total").textContent = fmtTime(audio.duration);
      $("#seek-bar").max = audio.duration;
    }
  });
  audio.addEventListener("timeupdate", () => {
    const seek = $("#seek-bar");
    seek.value = audio.currentTime;
    $("#time-current").textContent = fmtTime(audio.currentTime);
    setRangeFill(seek);
  });

  const seekBar = $("#seek-bar");
  seekBar.addEventListener("input", () => { audio.currentTime = parseFloat(seekBar.value); setRangeFill(seekBar); });

  const volBar = $("#vol-bar");
  volBar.value = state.volume;
  audio.volume = state.volume;
  setRangeFill(volBar);
  volBar.addEventListener("input", () => { state.volume = parseFloat(volBar.value); audio.volume = state.volume; setRangeFill(volBar); });
  $("#btn-mute").addEventListener("click", () => {
    audio.muted = !audio.muted;
    $("#btn-mute").innerHTML = audio.muted
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
  });

  document.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
    const rows = document.querySelectorAll(".track-row");
    if (e.code === "ArrowDown" && rows.length) {
      e.preventDefault();
      state.selectedIndex = Math.min(rows.length - 1, state.selectedIndex + 1);
      rows.forEach((r, i) => r.classList.toggle("is-selected", i === state.selectedIndex));
    } else if (e.code === "ArrowUp" && rows.length) {
      e.preventDefault();
      state.selectedIndex = Math.max(0, state.selectedIndex - 1);
      rows.forEach((r, i) => r.classList.toggle("is-selected", i === state.selectedIndex));
    } else if (e.code === "Enter" && state.selectedIndex >= 0) {
      e.preventDefault();
      playQueue(view._renderedTracks || state.tracks, state.selectedIndex);
    } else if (e.code === "Space") {
      e.preventDefault();
      togglePlay();
    }
  });


  // Universal Enter-Key Submission for All Auth, Provider & Modal Inputs
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const el = document.activeElement;
    if (!el || !["INPUT", "SELECT"].includes(el.tagName)) return;

    // 1. Main Email/Password Login & Sign-Up Form
    if (el.closest("#email-login-form")) {
      e.preventDefault();
      $("#auth-main-btn")?.click();
      return;
    }

    // 2. Google "Use another account" Form
    if (el.closest("#picker-new-form")) {
      e.preventDefault();
      $("#btn-submit-new-acc")?.click();
      return;
    }

    // 3. Phone Number / OTP, Facebook, or Apple Provider Windows
    if (el.closest("#provider-gate")) {
      e.preventDefault();
      $("#provider-gate .prov-submit")?.click();
      return;
    }

    // 4. Edit Profile Modal (Name or Gender Select)
    if (el.closest("#modal-box") && $("#btn-save-profile")) {
      e.preventDefault();
      $("#btn-save-profile").click();
    }
  });


  // Global Squeeze-Out Animation Controller for All Overlays, Modals & Menus
  // Intercept direct `.hidden = true` assignments on animated containers so they squeeze out smoothly
  ["#modal-back", "#picker-gate", "#provider-gate", "#context-menu", "#auth-gate"].forEach((sel) => {
    const node = $(sel);
    if (!node) return;
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "hidden");
    Object.defineProperty(node, "hidden", {
      get() { return desc.get.call(this); },
      set(val) {
        if (val === true) {
          if (desc.get.call(this) || this.classList.contains("is-closing")) return;
          this.classList.add("is-closing");
          setTimeout(() => {
            desc.set.call(this, true);
            this.classList.remove("is-closing");
          }, 255);
        } else {
          clearTimeout(this._closeTimer);
          this.classList.remove("is-closing");
          desc.set.call(this, val);
        }
      }
    });
  });

  navigate("home", null, false);
  renderDock();
})();
