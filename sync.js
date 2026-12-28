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
  var status = "Loading…", confirmDelete = false;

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
    return h && /^[a-z0-9]{1,40}$/i.test(h.id) && /^#[0-9a-f]{6}$/i.test(h.color) &&
      /^\d{4}-\d{2}$/.test(h.month) && typeof h.name === "string" && h.days && typeof h.days === "object";
  }
  /* First link only: the same habit created separately on two devices becomes one. */
  function adoptIds(locals, remote) {
    locals.forEach(function (l) {
      if (l.x || remote[l.id]) return;
      for (var id in remote) {
        var r = remote[id];
        if (!r.x && r.month === l.month && r.name.toLowerCase() === l.name.toLowerCase() &&
            !locals.some(function (o) { return o.id === id; })) { l.id = id; l.t = 0; return; } /* account keeps its name, goal and order */
      }
    });
  }

  /* ---------- local bookkeeping ---------- */
  function read(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } }
  function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  var link = read("hm1link", null); /* {uid, base:{habitId:hash}} */

  var originalSave = window.save;
  window.save = function () { originalSave(); schedule(); };

  function applyHabit(m) { /* update objects in place so open pop-ups keep working */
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
    user = p.u;
    try { localStorage.setItem("hm1user", p.u); } catch (e) {}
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
    if (!user_ || !link || link.uid !== user_.uid) return;
    if (busy) { again = true; return; }
    if (!navigator.onLine) return show("Offline");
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
          return;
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
      if (changed) { originalSave(); window.render(); }
      show("Synced");
    } catch (e) {
      console.warn("sync", e);
      if (changed) { originalSave(); window.render(); }
      show(navigator.onLine ? "Sync failed" : "Offline");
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

  async function connect() { /* link this device's habits to the signed-in account */
    var old = read("hm1link", null);
    if (old && old.uid === user_.uid) { link = old; return run(true); }
    if (old && old.uid !== user_.uid && !window.confirm(
        "The habits on this device were synced with a different account.\n\nAdd them to " + user_.email + " as well?")) {
      return A.signOut(auth);
    }
    show("Syncing…");
    var res = await Promise.all([F.getDocsFromServer(F.collection(db, "users", user_.uid, "habits")),
                                 F.getDocFromServer(profileRef())]);
    var remote = {};
    res[0].forEach(function (d) { var v = d.data(); if (valid(v) && v.id === d.id) remote[d.id] = v; });
    var profile = res[1].exists() ? res[1].data() : null;
    if (profile && profile.u) { /* the username is never taken from the Google name */
      var name = window.prompt("Your account already has a username. Confirm or change it:", profile.u);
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
  function unlink() { link = null; try { localStorage.removeItem("hm1link"); } catch (e) {} }

  async function deleteCloud() {
    if (!navigator.onLine) return window.toast("Connect to the internet first");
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
      window.toast("Cloud data deleted. Habits stay on this device.");
    } catch (e) {
      console.warn("delete", e);
      window.toast("Could not delete everything. Try again.");
    } finally { busy = false; }
  }

  /* ---------- UI ---------- */
  function show(s) {
    status = s;
    var el = document.getElementById("syst");
    if (el) el.textContent = s;
  }
  function $id(id) { return document.getElementById(id); }
  function signIn(done) {
    var provider = new A.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    A.signInWithPopup(auth, provider).then(function () {
      try { localStorage.setItem("hm1auth", "1"); } catch (e) {}
      done();
    }).catch(function (e) {
      console.warn("signin", e);
      window.toast("Sign-in did not finish (" + (e.code || "error") + ")");
    });
  }
  function ready() { /* enable the Google button once the sign-in code has loaded */
    load().then(function () {
      var b = $id("sync-in"), note = $id("sync-note");
      if (b) b.disabled = !auth;
      if (note) note.textContent = auth ? "" : "Connect to the internet to sign in.";
    });
  }
  var googleButton = "<div class='row'><button class='pri' id='sync-in' style='width:100%' disabled>Continue with Google</button></div>" +
    "<p id='sync-note' style='margin:8px 0 0'>Loading sign-in…</p>";
  var explain = "Optional. Your habits, notes and username are saved online under your Google account, so you can get them on another device.";

  function panel() {
    confirmDelete = false;
    var body = user_
      ? "<p>Signed in as " + window.esc(user_.email || "") + "<br>Username: " + window.esc(user) +
        "<br>Status: <b id='syst'>" + window.esc(status) + "</b></p>" +
        "<div class='row'><button class='pri' id='sync-now'>Sync now</button><button class='txt' id='sync-out'>Sign out</button></div>" +
        "<div class='row'><button class='del' id='sync-del'>Delete my cloud data</button></div>"
      : "<p>" + explain + "</p>" + googleButton;
    $id("sheet").innerHTML = "<div class='ov' id='ov'><div class='sheet'><h3>Sync online</h3>" + body +
      "<div class='row'><button class='txt' id='cx'>Close</button></div></div></div>";
    window.bindClose();
    if ($id("sync-in")) { $id("sync-in").onclick = function () { signIn(window.closeSheet); }; ready(); }
    if ($id("sync-now")) $id("sync-now").onclick = function () { run(true); };
    if ($id("sync-out")) $id("sync-out").onclick = function () {
      clearTimeout(timer);
      A.signOut(auth).then(function () {
        try { localStorage.removeItem("hm1auth"); } catch (e) {}
        window.closeSheet(); window.toast("Signed out. Habits stay on this device.");
      });
    };
    if ($id("sync-del")) $id("sync-del").onclick = function () {
      if (!confirmDelete) { confirmDelete = true; this.textContent = "Tap again to delete cloud data"; return; }
      window.closeSheet();
      deleteCloud();
    };
  }
  function offer(next) { /* welcome step, after the username */
    $id("sheet").innerHTML = "<div class='ov full'><div class='sheet' style='text-align:center'><h3>Back up online?</h3><p>" + explain +
      "</p>" + googleButton + "<div class='row' style='justify-content:center'><button class='txt' id='sync-skip'>Not now</button></div></div></div>";
    $id("sync-in").onclick = function () { signIn(next); };
    $id("sync-skip").onclick = next;
    ready();
  }
  window.hmSync = { panel: panel, offer: offer };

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
          show(u ? "Syncing…" : "");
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
