/* Habit Months: optional Google sign-in + sync. Nothing contacts Google until the person asks to sync. */
(function () {
  "use strict";
  var CONFIG = {
    apiKey: "AIzaSyAIiejoreRg7Cq27wLt6zJanUXa2XHU6Rw",
    authDomain: "habit-months-test.firebaseapp.com",
    projectId: "habit-months-test",
    storageBucket: "habit-months-test.firebasestorage.app",
    messagingSenderId: "531951234970",
    appId: "1:531951234970:web:2249ce1da1d572c2ac5423"
  };
  var CDN = "https://www.gstatic.com/firebasejs/13.5.0/";

  var A, F, auth, db, user_ = null, busy = false, again = false, timer = null, lastPull = 0;
  var status = "Idle", lastError = "", lastSyncAt = 0;
  try { lastSyncAt = parseInt(localStorage.getItem("hm1lastsync") || "0", 10) || 0; } catch (e) {}

  /* ---------- pure merge helpers ---------- */
  function stable(v) {
    if (v && typeof v === "object") {
      if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
      return "{" + Object.keys(v).filter(function (k) { return v[k] !== undefined; }).sort()
        .map(function (k) { return JSON.stringify(k) + ":" + stable(v[k]); }).join(",") + "}";
    }
    return JSON.stringify(v);
  }
  function hash(v) {
    var s = stable(v), h = 5381, i;
    for (i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36) + "." + s.length;
  }
  function copy(v) { return JSON.parse(JSON.stringify(v)); }
  function newer(a, b) { /* later edit wins; ties are decided the same way on every device */
    if ((a.t || 0) !== (b.t || 0)) return (a.t || 0) > (b.t || 0) ? a : b;
    return stable(a) >= stable(b) ? a : b;
  }
  function meta(h) { var m = {}; for (var k in h) if (k !== "days") m[k] = h[k]; return m; }
  function mergeHabit(a, b) {
    if (!a) return copy(b);
    if (!b) return copy(a);
    var out = copy(newer(meta(a), meta(b))), days = {}, k;
    for (k in a.days) days[k] = a.days[k];
    for (k in b.days) days[k] = days[k] ? newer(days[k], b.days[k]) : b.days[k];
    out.days = copy(days);
    return out;
  }
  function valid(h) {
    return !!(h && typeof h === "object" &&
      /^[a-z0-9]{1,40}$/i.test(h.id) &&
      /^#[0-9a-f]{6}$/i.test(h.color) &&
      /^\d{4}-\d{2}$/.test(h.month) &&
      typeof h.name === "string" &&
      h.days && typeof h.days === "object" && !Array.isArray(h.days));
  }
  /* First link only: the same habit created separately on two devices becomes one. */
  function adoptIds(locals, remote) {
    locals.forEach(function (l) {
      if (l.x || remote[l.id]) return;
      for (var id in remote) {
        var r = remote[id];
        if (!r.x && r.month === l.month && r.name.toLowerCase() === l.name.toLowerCase() &&
            !locals.some(function (o) { return o.id === id; })) { l.id = id; l.t = 0; return; }
      }
    });
  }

  /* ---------- local bookkeeping ---------- */
  function read(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } }
  function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  var link = read("hm1link", null); /* {uid, base:{habitId:hash}} */

  var originalSave = window.save;
  window.save = function () { originalSave(); schedule(); };

  function applyHabit(m) {
    var h = window.find(m.id);
    if (!h) { state.habits.push(copy(m)); return true; }
    if (hash(h) === hash(m)) return false;
    var merged = mergeHabit(h, m), k;
    for (k in h) if (!(k in merged)) delete h[k];
    for (k in merged) h[k] = merged[k];
    return true;
  }
  function setName(p) {
    state.p = { u: p.u, t: p.t };
    window.user = p.u;
    try { localStorage.setItem("hm1user", p.u); } catch (e) {}
  }

  function relTime(ts) {
    if (!ts) return "Just now";
    var diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 45) return "Just now";
    var mins = Math.floor(diff / 60);
    if (mins < 60) return mins + "m ago";
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + "h ago";
    var days = Math.floor(hrs / 24);
    return days === 1 ? "Yesterday" : days + "d ago";
  }

  function statusLine() {
    if (status === "Synced" && lastSyncAt) return "Synced · " + relTime(lastSyncAt);
    if (status === "Syncing…") return "Syncing…";
    if (status === "Offline") return lastSyncAt ? "Offline · Last synced " + relTime(lastSyncAt) : "Offline";
    if (status === "Sync failed") return "Sync failed";
    return lastSyncAt ? "Synced · " + relTime(lastSyncAt) : "Connected";
  }

  function notify() {
    var el = document.getElementById("syst");
    if (el) el.textContent = statusLine();
    if (typeof window.onHmSyncUpdate === "function") window.onHmSyncUpdate();
  }

  function show(s) {
    status = s;
    notify();
  }

  /* ---------- cloud ---------- */
  function habitRef(id) { return F.doc(db, "users", user_.uid, "habits", id); }
  function profileRef() { return F.doc(db, "users", user_.uid); }

  async function pushHabit(id) {
    var local = window.find(id);
    if (!local) return;
    var written = await F.runTransaction(db, async function (tx) {
      var snap = await tx.get(habitRef(id));
      var remote = snap.exists() && valid(snap.data()) ? snap.data() : null;
      var m = mergeHabit(window.find(id), remote);
      if (!remote || hash(remote) !== hash(m)) tx.set(habitRef(id), m);
      return m;
    });
    var changed = applyHabit(written);
    link.base[id] = hash(written);
    write("hm1link", link);
    return changed;
  }
  async function pushProfile(remote) {
    if (!state.p) return;
    if (!remote || (state.p.t || 0) > (remote.t || 0)) await F.setDoc(profileRef(), { u: state.p.u, t: state.p.t });
  }

  async function run(pull) {
    if (!user_ || !link || link.uid !== user_.uid) return false;
    if (busy) { again = true; return false; }
    if (!navigator.onLine) { show("Offline"); return false; }
    busy = true;
    show("Syncing…");
    var changed = false;
    try {
      if (!pull && Object.keys(link.base).length && !(await F.getDocFromServer(profileRef())).exists()) pull = true;
      if (pull) {
        var res = await Promise.all([F.getDocsFromServer(F.collection(db, "users", user_.uid, "habits")),
                                     F.getDocFromServer(profileRef())]);
        var remote = {}, profile = res[1].exists() ? res[1].data() : null;
        res[0].forEach(function (d) { var v = d.data(); if (valid(v) && v.id === d.id) remote[d.id] = v; });
        if (Object.keys(link.base).length && !res[0].size && !profile) {
          unlink();
          await A.signOut(auth);
          window.toast("Cloud data was deleted. This device keeps its habits.");
          return false;
        }
        for (var id in remote) {
          if (applyHabit(remote[id])) changed = true;
          link.base[id] = hash(remote[id]);
        }
        if (profile && profile.u && (!state.p || (profile.t || 0) > (state.p.t || 0))) { setName(profile); changed = true; }
        await pushProfile(profile);
        lastPull = Date.now();
      } else {
        var cur = await F.getDocFromServer(profileRef());
        await pushProfile(cur.exists() ? cur.data() : null);
      }
      var dirty = state.habits.filter(function (h) { return link.base[h.id] !== hash(h); });
      for (var i = 0; i < dirty.length; i++) if (await pushHabit(dirty[i].id)) changed = true;
      write("hm1link", link);
      lastSyncAt = Date.now();
      try { localStorage.setItem("hm1lastsync", String(lastSyncAt)); } catch (e) {}
      if (changed) { originalSave(); window.render(); }
      show("Synced");
      return true;
    } catch (e) {
      console.warn("sync", e);
      if (changed) { originalSave(); window.render(); }
      show(navigator.onLine ? "Sync failed" : "Offline");
      return false;
    } finally {
      busy = false;
      if (again) { again = false; schedule(); }
    }
  }
  function schedule() {
    if (!user_) return;
    clearTimeout(timer);
    timer = setTimeout(function () { run(false); }, 4000);
  }

  /* ---------- custom modal sheets (replaces window.confirm / window.prompt) ---------- */
  function askConfirm(title, message, okLabel, cancelLabel) {
    return new Promise(function (resolve) {
      var host = document.getElementById("sheet");
      var prev = host.innerHTML;
      var done = false;
      function finish(val) {
        if (done) return;
        done = true;
        host.innerHTML = prev;
        resolve(val);
      }
      host.innerHTML =
        '<div class="ov" id="sync-ov">' +
          '<div class="sheet">' +
            '<div class="grab" aria-hidden="true"></div>' +
            '<div class="sh-head"><div><h3>' + window.esc(title) + '</h3>' +
            '<p class="sh-sub">' + window.esc(message) + '</p></div></div>' +
            '<div class="sh-actions">' +
              '<button class="btn-sec" id="sync-no">' + window.esc(cancelLabel || "Cancel") + '</button>' +
              '<button class="btn-pri" id="sync-yes">' + window.esc(okLabel || "Continue") + '</button>' +
            '</div>' +
          '</div>' +
        '</div>';
      document.getElementById("sync-yes").onclick = function () { finish(true); };
      document.getElementById("sync-no").onclick = function () { finish(false); };
      document.getElementById("sync-ov").onclick = function (ev) { if (ev.target.id === "sync-ov") finish(false); };
    });
  }

  function askUsername(title, message, initial) {
    return new Promise(function (resolve) {
      var host = document.getElementById("sheet");
      var prev = host.innerHTML;
      var done = false;
      function finish(val) {
        if (done) return;
        done = true;
        host.innerHTML = prev;
        resolve(val);
      }
      host.innerHTML =
        '<div class="ov" id="sync-ov">' +
          '<div class="sheet">' +
            '<div class="grab" aria-hidden="true"></div>' +
            '<div class="sh-head"><div><h3>' + window.esc(title) + '</h3>' +
            '<p class="sh-sub">' + window.esc(message) + '</p></div></div>' +
            '<label class="fld-lbl" for="sync-uname">Your username</label>' +
            '<input id="sync-uname" class="inp" maxlength="24" value="' + window.esc(initial || "") + '" placeholder="Your username">' +
            '<div class="sh-actions" style="margin-top:16px">' +
              '<button class="btn-pri" id="sync-uok" style="width:100%">Confirm username</button>' +
            '</div>' +
          '</div>' +
        '</div>';
      var inp = document.getElementById("sync-uname");
      setTimeout(function () { if (inp) { inp.focus(); inp.select(); } }, 40);
      function submit() {
        var v = (inp ? inp.value : "").trim().slice(0, 24);
        finish(v || initial);
      }
      document.getElementById("sync-uok").onclick = submit;
      inp.onkeydown = function (ev) { if (ev.key === "Enter") submit(); };
    });
  }

  async function connect() {
    var old = read("hm1link", null);
    if (old && old.uid === user_.uid) { link = old; return run(true); }
    if (old && old.uid !== user_.uid) {
      var ok = await askConfirm(
        "Link different account?",
        "The habits on this device were synced with another account. Add them to " + (user_.email || "this account") + " as well?",
        "Add & sync",
        "Cancel"
      );
      if (!ok) return A.signOut(auth);
    }
    show("Syncing…");
    var res = await Promise.all([F.getDocsFromServer(F.collection(db, "users", user_.uid, "habits")),
                                 F.getDocFromServer(profileRef())]);
    var remote = {};
    res[0].forEach(function (d) { var v = d.data(); if (valid(v) && v.id === d.id) remote[d.id] = v; });
    var profile = res[1].exists() ? res[1].data() : null;
    if (profile && profile.u) {
      var name = await askUsername(
        "Confirm username",
        "Your account already has a username. Keep it or change it below:",
        profile.u
      );
      name = (name || "").trim().slice(0, 24) || profile.u;
      setName({ u: name, t: name === profile.u ? profile.t : Date.now() });
    }
    adoptIds(state.habits, remote);
    link = { uid: user_.uid, base: {} };
    write("hm1link", link);
    originalSave();
    await run(true);
    window.render();
  }
  function unlink() {
    link = null;
    lastSyncAt = 0;
    try { localStorage.removeItem("hm1link"); localStorage.removeItem("hm1lastsync"); } catch (e) {}
  }

  async function deleteCloud() {
    if (!navigator.onLine) { window.toast("Connect to the internet first"); return false; }
    clearTimeout(timer);
    busy = true;
    try {
      var res = await F.getDocsFromServer(F.collection(db, "users", user_.uid, "habits"));
      var refs = [];
      res.forEach(function (d) { refs.push(habitRef(d.id)); });
      refs.push(profileRef());
      for (var i = 0; i < refs.length; i++) await F.deleteDoc(refs[i]);
      unlink();
      try { await A.deleteUser(auth.currentUser); } catch (e) { await A.signOut(auth); }
      try { localStorage.removeItem("hm1auth"); } catch (e) {}
      window.toast("Cloud data deleted. Habits stay on this device.");
      notify();
      return true;
    } catch (e) {
      console.warn("delete", e);
      window.toast("Could not delete everything. Try again.");
      return false;
    } finally { busy = false; }
  }

  /* ---------- public API ---------- */
  function signIn(done, onError) {
    lastError = "";
    if (!navigator.onLine) {
      lastError = "Connect to the internet to sign in with Google.";
      if (onError) onError(lastError);
      return Promise.resolve(false);
    }
    return load().then(function () {
      if (!auth) {
        lastError = "Google sign-in couldn't load. Check your connection and try again.";
        if (onError) onError(lastError);
        return false;
      }
      var provider = new A.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      return A.signInWithPopup(auth, provider).then(function () {
        try { localStorage.setItem("hm1auth", "1"); } catch (e) {}
        lastError = "";
        if (done) done();
        notify();
        return true;
      }).catch(function (e) {
        console.warn("signin", e);
        lastError = (e && e.code === "auth/popup-closed-by-user")
          ? "Sign-in window was closed before finishing."
          : "Check your internet connection and try again, or use manual backup below.";
        if (onError) onError(lastError);
        return false;
      });
    });
  }

  function signOut() {
    clearTimeout(timer);
    if (!auth) return Promise.resolve();
    return A.signOut(auth).then(function () {
      try { localStorage.removeItem("hm1auth"); } catch (e) {}
      lastError = "";
      window.toast("Signed out. Habits stay on this device.");
      notify();
    });
  }

  function panel() {
    if (typeof window.openBackup === "function") window.openBackup();
  }

  function offer(next) {
    if (typeof window.showWelcomeSync === "function") {
      window.showWelcomeSync(next);
      return;
    }
    next();
  }

  window.hmSync = {
    isValidHabit: valid,
    isSignedIn: function () { return !!user_; },
    isReady: function () { return !!auth; },
    isBusy: function () { return busy; },
    getEmail: function () { return user_ ? (user_.email || "") : ""; },
    getStatus: function () { return statusLine(); },
    getError: function () { return lastError; },
    clearError: function () { lastError = ""; },
    signIn: signIn,
    signOut: signOut,
    syncNow: function () { return run(true); },
    deleteCloud: deleteCloud,
    load: load,
    panel: panel,
    offer: offer
  };

  window.addEventListener("online", function () {
    if (!auth) { if (wanted()) load(); }
    else if (user_ && (!link || link.uid !== user_.uid)) connect().catch(function () { show("Sync failed"); });
    else run(true);
  });
  window.addEventListener("offline", function () { show("Offline"); });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && Date.now() - lastPull > 60000) run(true);
  });

  var loading = null;
  function load() {
    if (auth) return Promise.resolve();
    if (loading) return loading;
    loading = (async function () {
      try {
        var sdk = window.__hmSdk || await Promise.all([import(CDN + "firebase-app.js"),
          import(CDN + "firebase-auth.js"), import(CDN + "firebase-firestore.js")]);
        A = sdk[1]; F = sdk[2];
        var app = sdk[0].initializeApp(CONFIG);
        db = F.getFirestore(app);
        auth = A.getAuth(app);
        A.onAuthStateChanged(auth, function (u) {
          user_ = u;
          show(u ? "Syncing…" : "Idle");
          if (u) connect().catch(function (e) { console.warn("link", e); show(navigator.onLine ? "Sync failed" : "Offline"); });
        });
      } catch (e) {
        console.warn("sdk", e);
        loading = null;
      }
    })();
    return loading;
  }
  function wanted() { try { return !!(localStorage.getItem("hm1link") || localStorage.getItem("hm1auth")); } catch (e) { return false; } }
  if (wanted()) load();
})();
