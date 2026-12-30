// ---------- Auto-update check ----------
// iOS often "resumes" a home-screen app from memory instead of reloading it, so it can
// keep showing an old version indefinitely with no network request at all. This checks
// a tiny version file every time the app becomes visible, and silently reloads (no
// prompt) if a newer version has been published.
(function(){
  var VERSION_KEY = "appVersionSeen";
  function checkVersion(){
    fetch("version.json?_=" + Date.now(), {cache:"no-store"})
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(data){
        if (!data || !data.v) return;
        var seen = null;
        try { seen = window.localStorage.getItem(VERSION_KEY); } catch(e){}
        if (seen && seen !== data.v){
          try { window.localStorage.setItem(VERSION_KEY, data.v); } catch(e){}
          window.location.replace(window.location.pathname + "?_=" + Date.now());
          return;
        }
        if (!seen){
          try { window.localStorage.setItem(VERSION_KEY, data.v); } catch(e){}
        }
      })
      .catch(function(){ /* offline, or fetch blocked — just keep whatever is already loaded */ });
  }
  checkVersion();
  document.addEventListener("visibilitychange", function(){
    if (document.visibilityState === "visible") checkVersion();
  });
  window.addEventListener("pageshow", function(){ checkVersion(); });
})();

(function(){
  "use strict";

  var STORAGE_KEY = "fieldNotesState";

  // ---------- Cloud sync (Firebase) ----------
  var firebaseConfig = {
    apiKey: "AIzaSyCI1JUVG26uRTqhDAx1pXIzmGPp9sRoRS4",
    authDomain: "bible-study-8c876.firebaseapp.com",
    projectId: "bible-study-8c876",
    storageBucket: "bible-study-8c876.firebasestorage.app",
    messagingSenderId: "355160807110",
    appId: "1:355160807110:web:fa8f384ee25917423629c7",
    measurementId: "G-2H3YNQ8ZJZ"
  };
  var fbAuth = null, fbDb = null, cloudAvailable = false;
  var cloudUser = null;          // signed-in Firebase user, or null
  var cloudLoaded = false;       // true once we've pulled the cloud copy at least once this session
  var suppressCloudSave = false; // true while we're applying a cloud snapshot, so we don't immediately re-save it
  var cloudSaveTimer = null;
  var unsubscribeCloudSnapshot = null;
  try {
    if (window.firebase){
      firebase.initializeApp(firebaseConfig);
      fbAuth = firebase.auth();
      fbDb = firebase.firestore();
      cloudAvailable = true;
    }
  } catch(e){ cloudAvailable = false; }

  var DEFAULT_BOOKS = [
    {name:"Genesis", chapters:50},
    {name:"Exodus", chapters:40},
    {name:"Mark", chapters:16},
    {name:"Acts", chapters:28}
  ];

  // Full canonical list with chapter counts, used to populate "add a book" and to build plans.
  var BOOK_CHAPTERS = [
    ["Genesis",50],["Exodus",40],["Leviticus",27],["Numbers",36],["Deuteronomy",34],
    ["Joshua",24],["Judges",21],["Ruth",4],["1 Samuel",31],["2 Samuel",24],
    ["1 Kings",22],["2 Kings",25],["1 Chronicles",29],["2 Chronicles",36],["Ezra",10],
    ["Nehemiah",13],["Esther",10],["Job",42],["Psalms",150],["Proverbs",31],
    ["Ecclesiastes",12],["Song of Solomon",8],["Isaiah",66],["Jeremiah",52],["Lamentations",5],
    ["Ezekiel",48],["Daniel",12],["Hosea",14],["Joel",3],["Amos",9],
    ["Obadiah",1],["Jonah",4],["Micah",7],["Nahum",3],["Habakkuk",3],
    ["Zephaniah",3],["Haggai",2],["Zechariah",14],["Malachi",4],
    ["Matthew",28],["Mark",16],["Luke",24],["John",21],["Acts",28],
    ["Romans",16],["1 Corinthians",16],["2 Corinthians",13],["Galatians",6],["Ephesians",6],
    ["Philippians",4],["Colossians",4],["1 Thessalonians",5],["2 Thessalonians",3],["1 Timothy",6],
    ["2 Timothy",4],["Titus",3],["Philemon",1],["Hebrews",13],["James",5],
    ["1 Peter",5],["2 Peter",3],["1 John",5],["2 John",1],["3 John",1],
    ["Jude",1],["Revelation",22]
  ];
  function chaptersFor(name){
    for (var i=0;i<BOOK_CHAPTERS.length;i++){ if (BOOK_CHAPTERS[i][0]===name) return BOOK_CHAPTERS[i][1]; }
    return 1;
  }

  // Curated, self-paced reading plans — no dates, just an ordered stack of books.
  var PLANS = [
    {
      name:"Foundations",
      desc:"A first pass through the shape of the whole story: origins, deliverance, a fast Gospel, the church's start.",
      books:["Genesis","Exodus","Mark","Acts"]
    },
    {
      name:"Torah",
      desc:"The five books of the Law — Israel's origins, the exodus, and the covenant given at Sinai.",
      books:["Genesis","Exodus","Leviticus","Numbers","Deuteronomy"]
    },
    {
      name:"Israel's Story",
      desc:"From patriarchs to kingdom: how the nation forms and takes the land.",
      books:["Genesis","Exodus","Joshua","Judges","Ruth","1 Samuel","2 Samuel"]
    },
    {
      name:"The Gospels",
      desc:"Four accounts of the same story, each with its own angle — read side by side for the differences.",
      books:["Matthew","Mark","Luke","John"]
    },
    {
      name:"The Early Church",
      desc:"How the church spreads from Jerusalem outward, and Paul's first letters back to it.",
      books:["Acts","Romans","1 Corinthians","Galatians"]
    },
    {
      name:"Paul's Letters",
      desc:"The full run of Paul's letters to churches — doctrine, correction, and encouragement.",
      books:["Romans","1 Corinthians","2 Corinthians","Galatians","Ephesians","Philippians","Colossians"]
    },
    {
      name:"Wisdom Books",
      desc:"Suffering, worship, proverbs and the search for meaning — the Old Testament's reflective core.",
      books:["Job","Psalms","Proverbs","Ecclesiastes"]
    }
  ];

  var EXAMPLE_KEY = "Genesis-1";
  var EXAMPLE_ENTRY = {
    summary:"",
    sections:[
      {id:"s1", title:"vv. 1–2", items:[]},
      {id:"s2", title:"vv. 3–13", items:[]},
      {id:"s3", title:"vv. 14–31", items:[]}
    ]
  };

  function newFindingId(){ return "f" + Date.now() + Math.random().toString(36).slice(2,6); }

  // Older saves used shapes this app no longer has: flat chapter-level fields (before
  // sections existed), a separate per-section Geography field, chapter-level
  // Summary/Question (before they moved into each section), and single Observations/
  // Interpretation/Application boxes per section (before those became a list of
  // grouped findings). Fold all of that forward so nothing already written gets lost.
  function migrateEntry(e){
    if (!e) return e;
    if (!e.sections) e.sections = [];
    var hasFlat = e.history || e.geography || e.promises || e.commands;
    if (hasFlat){
      var obs = e.history || "";
      if (e.geography) obs = obs ? obs + "\nGeography: " + e.geography : "Geography: " + e.geography;
      e.sections.unshift({
        id: "m" + Date.now() + Math.random().toString(36).slice(2,6),
        title: "", summary:"", observations: obs, promises: e.promises || "", commands: e.commands || "", question: ""
      });
      delete e.history; delete e.geography; delete e.promises; delete e.commands;
    }
    // Summaries used to be per section; now there is one for the whole chapter.
    var summaries = e.summary ? [e.summary] : [];
    e.sections.forEach(function(s){
      if (s.geography){
        s.observations = (s.observations ? s.observations + "\n" : "") + "Geography: " + s.geography;
        delete s.geography;
      }
      if (!s.items){
        var found = s.findings;
        if (!found){
          found = [];
          if (s.observations || s.interpretation || s.application){
            found.push({id:s.id + "-o", observation:s.observations||"", interpretation:s.interpretation||"", application:s.application||""});
          }
        }
        s.items = found.map(function(f){
          return {id:f.id||newFindingId(), type:"observation", observation:f.observation||"", interpretation:f.interpretation||"", application:f.application||""};
        });
        // Promises, commands and questions used to be one box each at the bottom of a section.
        [["promise", s.promises], ["command", s.commands], ["question", s.question]].forEach(function(p){
          if (p[1]) s.items.push({id:s.id + "-" + p[0], type:p[0], text:p[1]});
        });
      }
      if (s.summary && summaries.indexOf(s.summary) === -1) summaries.push(s.summary);
      delete s.findings; delete s.promises; delete s.commands; delete s.question; delete s.summary;
      delete s.observations; delete s.interpretation; delete s.application;
    });
    if (e.question){
      if (!e.sections.length) e.sections.push({id:"m" + newFindingId(), title:"", items:[]});
      e.sections[0].items.push({id:e.sections[0].id + "-chq", type:"question", text:e.question});
      delete e.question;
    }
    e.summary = summaries.join("\n");
    return e;
  }

  function loadState(){
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.books && parsed.books.length) return parsed;
      }
    } catch(e){ /* storage unavailable or corrupt — fall through to defaults */ }
    var fresh = {
      books: DEFAULT_BOOKS,
      entries: {},
      current: {book:"Genesis", chapter:1}
    };
    fresh.entries[EXAMPLE_KEY] = EXAMPLE_ENTRY;
    return fresh;
  }

  var state = loadState();
  if (!state.current) state.current = {book: state.books[0].name, chapter:1};
  Object.keys(state.entries).forEach(function(k){ state.entries[k] = migrateEntry(state.entries[k]); });

  // ---------- Viewing someone else's notes (read-only) ----------
  // viewingUid is null while looking at your own notes (the normal, editable case).
  // When set, ctx() points at otherData (a one-time fetch of that person's notebook)
  // instead of your own state, and the Study tab switches to a read-only display.
  var viewingUid = null;
  var otherData = null;
  var membersMap = {};
  var unsubscribeMembers = null;
  function ctx(){ return (viewingUid && otherData) ? otherData : state; }
  function isEditable(){ return !viewingUid; }

  function key(book, ch){ return book + "-" + ch; }
  function findBook(name){
    var c = ctx();
    for (var i=0;i<c.books.length;i++){ if (c.books[i].name===name) return c.books[i]; }
    return c.books[0];
  }
  function esc(s){
    return String(s==null?"":s).replace(/[&<>"']/g, function(c){
      return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
    });
  }

  var statusEl = document.getElementById("saveStatus");
  function persist(msg){
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      statusEl.textContent = msg || "Saved";
    } catch(e){
      statusEl.textContent = "Couldn't save to this browser — try again";
    }
    setTimeout(function(){ statusEl.textContent = ""; }, 2200);
    if (!suppressCloudSave) scheduleCloudSave();
  }

  // ---------- Cloud sync wiring ----------
  var syncBar = document.getElementById("syncBar");
  var signInBtn = document.getElementById("signInBtn");

  function cloudDocRef(uid){ return fbDb.collection("notebooks").doc(uid); }

  function setSyncUI(mode){
    // modes: "signed-out", "loading", "synced", "saving", "error"
    if (!cloudAvailable){
      syncBar.innerHTML = '<span style="font-size:12px;color:var(--ink-soft)">Notes are saved in this browser only.</span>';
      return;
    }
    if (mode === "signed-out"){
      syncBar.innerHTML = '<button type="button" class="sync-btn" id="signInBtn">Sign in with Google to sync your notes</button>';
      document.getElementById("signInBtn").addEventListener("click", doSignIn);
      return;
    }
    var dotClass = mode === "synced" ? "on" : (mode === "error" ? "" : "busy");
    var label = mode === "loading" ? "Loading your notes…" :
                mode === "saving" ? "Saving…" :
                mode === "error" ? "Couldn't reach the cloud — saved to this browser only" :
                ("Synced as " + (cloudUser && (cloudUser.email || cloudUser.displayName) || "you"));
    syncBar.innerHTML =
      '<span class="sync-dot '+dotClass+'"></span>' +
      '<span>'+esc(label)+'</span>' +
      '<button type="button" class="sync-out" id="signOutBtn">Sign out</button>';
    document.getElementById("signOutBtn").addEventListener("click", doSignOut);
  }

  function showSyncError(err){
    var msg = (err && (err.code || err.message)) || "Something went wrong signing in";
    syncBar.innerHTML =
      '<span class="sync-dot"></span>' +
      '<span style="color:var(--command)">'+esc(msg)+'</span>' +
      '<button type="button" class="sync-btn" id="signInBtn">Try again</button>';
    document.getElementById("signInBtn").addEventListener("click", doSignIn);
  }

  function doSignIn(){
    if (!cloudAvailable) return;
    var provider = new firebase.auth.GoogleAuthProvider();
    // Popup-based sign-in: everything happens on this one page, so there's no
    // cross-page marker for Safari to lose track of (which is what was breaking
    // the previous full-page-redirect approach). Fall back to redirect only if
    // the browser genuinely can't do a popup here.
    setSyncUI("loading");
    try {
      fbAuth.signInWithPopup(provider).catch(function(err){
        var code = err && err.code;
        if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment" || code === "auth/cancelled-popup-request"){
          fbAuth.signInWithRedirect(provider).catch(showSyncError);
        } else if (code === "auth/popup-closed-by-user"){
          setSyncUI("signed-out");
        } else {
          showSyncError(err);
        }
      });
    } catch(err){
      showSyncError(err);
    }
  }
  function doSignOut(){
    if (!cloudAvailable) return;
    fbAuth.signOut();
  }

  function scheduleCloudSave(){
    if (!cloudAvailable || !cloudUser) return;
    clearTimeout(cloudSaveTimer);
    cloudSaveTimer = setTimeout(function(){
      cloudSaveTimer = null;
      setSyncUI("saving");
      cloudDocRef(cloudUser.uid).set({
        books: state.books,
        entries: state.entries,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      }).then(function(){
        setSyncUI("synced");
      }).catch(function(){
        setSyncUI("error");
      });
    }, 800);
  }

  // JSON with keys sorted, so a copy that came back from the cloud (which reorders keys)
  // still compares equal to the local one.
  function stableJson(v){
    if (Array.isArray(v)) return "[" + v.map(stableJson).join(",") + "]";
    if (v && typeof v === "object"){
      return "{" + Object.keys(v).sort().map(function(k){ return JSON.stringify(k) + ":" + stableJson(v[k]); }).join(",") + "}";
    }
    return JSON.stringify(v === undefined ? null : v);
  }

  function applyCloudSnapshot(data){
    suppressCloudSave = true;
    if (data && data.books && data.books.length){
      state.books = data.books;
      state.entries = data.entries || {};
      Object.keys(state.entries).forEach(function(k){ state.entries[k] = migrateEntry(state.entries[k]); });
      if (!findBookExists(state.current.book)) state.current = {book: state.books[0].name, chapter:1};
    }
    renderBookSelect();
    renderChapterGrid();
    renderEntry();
    suppressCloudSave = false;
  }
  function findBookExists(name){
    return state.books.some(function(b){ return b.name === name; });
  }

  // ---------- Members directory (so you can find each other to compare notes) ----------
  function publishMembership(user){
    fbDb.collection("members").doc(user.uid).set({
      name: user.displayName || (user.email ? user.email.split("@")[0] : "Someone"),
      email: user.email || "",
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    }, {merge:true}).catch(function(){ /* non-essential — ignore */ });
  }
  function subscribeMembers(){
    if (unsubscribeMembers){ unsubscribeMembers(); unsubscribeMembers = null; }
    unsubscribeMembers = fbDb.collection("members").onSnapshot(function(snap){
      membersMap = {};
      snap.forEach(function(doc){ membersMap[doc.id] = doc.data(); });
      renderViewingSelect();
    }, function(){ /* ignore — comparing notes is optional, your own notes still work */ });
  }
  function stopViewingOther(){
    viewingUid = null;
    otherData = null;
  }

  function initCloudSync(){
    if (!cloudAvailable){
      setSyncUI("signed-out");
      return;
    }
    signInBtn.addEventListener("click", doSignIn);
    // Surface any error from a just-completed redirect sign-in (e.g. the user cancelled).
    // A successful sign-in is picked up by onAuthStateChanged below, not here.
    fbAuth.getRedirectResult().catch(showSyncError);
    fbAuth.onAuthStateChanged(function(user){
      cloudUser = user;
      if (unsubscribeCloudSnapshot){ unsubscribeCloudSnapshot(); unsubscribeCloudSnapshot = null; }
      if (!user){
        cloudLoaded = false;
        setSyncUI("signed-out");
        if (unsubscribeMembers){ unsubscribeMembers(); unsubscribeMembers = null; }
        membersMap = {};
        stopViewingOther();
        renderViewingSelect();
        renderBookSelect(); renderChapterGrid(); renderEntry();
        return;
      }
      setSyncUI("loading");
      publishMembership(user);
      subscribeMembers();
      var ref = cloudDocRef(user.uid);
      ref.get().then(function(doc){
        if (doc.exists){
          applyCloudSnapshot(doc.data());
          setSyncUI("synced");
        } else {
          // First time signing in on this account — push whatever is saved locally up as the starting point.
          ref.set({
            books: state.books,
            entries: state.entries,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
          }).then(function(){ setSyncUI("synced"); }).catch(function(){ setSyncUI("error"); });
        }
        cloudLoaded = true;
        // Stay in sync with changes made from another device.
        unsubscribeCloudSnapshot = ref.onSnapshot(function(snap){
          if (!cloudLoaded || !snap.exists) return;
          // Never redraw the form from the cloud while you're typing, or for the echo
          // of your own save — that wiped the box you were in (and any empty new finding).
          if (snap.metadata && snap.metadata.hasPendingWrites) return;
          if (autoSaveTimer || cloudSaveTimer) return;
          if (form.contains(document.activeElement)) return;
          var data = snap.data();
          if (stableJson({books:data.books, entries:data.entries}) === stableJson({books:state.books, entries:state.entries})) return;
          applyCloudSnapshot(data);
        });
      }).catch(function(){
        setSyncUI("error");
      });
    });
  }

  // ---------- Tabs ----------
  var tabs = {
    study: document.getElementById("tab-study"),
    findings: document.getElementById("tab-findings"),
    method: document.getElementById("tab-method")
  };
  var views = {
    study: document.getElementById("view-study"),
    findings: document.getElementById("view-findings"),
    method: document.getElementById("view-method")
  };
  function selectTab(name){
    Object.keys(tabs).forEach(function(k){
      tabs[k].setAttribute("aria-selected", k===name ? "true":"false");
      views[k].hidden = k!==name;
    });
    if (name==="findings") renderFindings();
    updateAddFab();
  }
  tabs.study.addEventListener("click", function(){ selectTab("study"); });
  tabs.findings.addEventListener("click", function(){ selectTab("findings"); });
  tabs.method.addEventListener("click", function(){ selectTab("method"); });

  // ---------- Rail: book select + chapter grid ----------
  var bookSelect = document.getElementById("bookSelect");
  var chapterGrid = document.getElementById("chapterGrid");
  var progressLabel = document.getElementById("progressLabel");
  var progressFill = document.getElementById("progressFill");
  var addBookBtn = document.getElementById("addBookBtn");
  var addBookForm = document.getElementById("addBookForm");
  var newBookSelect = document.getElementById("newBookSelect");
  var confirmAddBook = document.getElementById("confirmAddBook");
  var cancelAddBook = document.getElementById("cancelAddBook");
  var addBookNote = document.getElementById("addBookNote");
  var browsePlansBtn = document.getElementById("browsePlansBtn");
  var plansModal = document.getElementById("plansModal");
  var plansList = document.getElementById("plansList");
  var closePlansModal = document.getElementById("closePlansModal");
  var railActions = document.getElementById("railActions");
  var viewingRow = document.getElementById("viewingRow");
  var viewingSelect = document.getElementById("viewingSelect");
  var readonlyBanner = document.getElementById("readonlyBanner");
  var readonlyName = document.getElementById("readonlyName");

  function renderBookSelect(){
    var c = ctx();
    bookSelect.innerHTML = c.books.map(function(b){
      return '<option value="'+esc(b.name)+'"'+(b.name===c.current.book?" selected":"")+'>'+esc(b.name)+'</option>';
    }).join("");
  }

  function hasSections(e){
    return !!(e && (e.summary || (e.sections && e.sections.some(function(s){
      return s.title || (s.items && s.items.length);
    }))));
  }
  function countDone(book){
    var n = 0, c = ctx();
    for (var ch=1;ch<=book.chapters;ch++){
      var e = c.entries[key(book.name,ch)];
      if (hasSections(e)) n++;
    }
    return n;
  }

  function renderChapterGrid(){
    var c = ctx();
    var book = findBook(c.current.book);
    var done = countDone(book);
    progressLabel.textContent = done + " / " + book.chapters;
    progressFill.style.width = (book.chapters? (done/book.chapters*100):0) + "%";
    var html = "";
    for (var ch=1;ch<=book.chapters;ch++){
      var e = c.entries[key(book.name,ch)];
      var filled = hasSections(e);
      html += '<button type="button" data-ch="'+ch+'" class="'+(filled?"done":"")+'"'+
        (ch===c.current.chapter?' aria-current="true"':'')+
        ' aria-label="'+esc(book.name)+' '+ch+(filled?", has notes":", no notes yet")+'">'+ch+'</button>';
    }
    chapterGrid.innerHTML = html;
    Array.prototype.forEach.call(chapterGrid.querySelectorAll("button"), function(btn){
      btn.addEventListener("click", function(){
        flushAutoSave();
        ctx().current.chapter = parseInt(btn.getAttribute("data-ch"),10);
        renderChapterGrid();
        renderEntry();
      });
    });
  }

  bookSelect.addEventListener("change", function(){
    flushAutoSave();
    var c = ctx();
    c.current.book = bookSelect.value;
    c.current.chapter = 1;
    renderChapterGrid();
    renderEntry();
  });

  function remainingBooks(){
    return BOOK_CHAPTERS.filter(function(b){
      return !state.books.some(function(existing){ return existing.name.toLowerCase()===b[0].toLowerCase(); });
    });
  }

  function openAddBookForm(){
    var remaining = remainingBooks();
    addBookNote.hidden = true;
    if (!remaining.length){
      newBookSelect.innerHTML = "";
      addBookNote.textContent = "Every book is already in your plan.";
      addBookNote.hidden = false;
      confirmAddBook.disabled = true;
    } else {
      confirmAddBook.disabled = false;
      newBookSelect.innerHTML = remaining.map(function(b){
        return '<option value="'+esc(b[0])+'">'+esc(b[0])+' ('+b[1]+' ch.)</option>';
      }).join("");
    }
    addBookForm.hidden = false;
    addBookBtn.hidden = true;
  }
  function closeAddBookForm(){
    addBookForm.hidden = true;
    addBookBtn.hidden = false;
  }

  addBookBtn.addEventListener("click", openAddBookForm);
  cancelAddBook.addEventListener("click", closeAddBookForm);

  confirmAddBook.addEventListener("click", function(){
    var name = newBookSelect.value;
    if (!name) return;
    state.books.push({name:name, chapters:chaptersFor(name)});
    renderBookSelect();
    renderChapterGrid();
    closeAddBookForm();
    persist("Added " + name + " to your plan — pick it from the Book list above when you're ready");
  });

  // ---------- Reading plans ----------
  function renderPlans(){
    plansList.innerHTML = PLANS.map(function(plan, idx){
      var have = plan.books.filter(function(n){ return state.books.some(function(b){ return b.name.toLowerCase()===n.toLowerCase(); }); });
      var allIn = have.length === plan.books.length;
      return '<div class="plan-card">'+
        '<h3>'+esc(plan.name)+'</h3>'+
        '<p>'+esc(plan.desc)+'</p>'+
        '<p class="plan-books">'+esc(plan.books.join(" · "))+'</p>'+
        '<button type="button" class="plan-add" data-plan="'+idx+'"'+(allIn?' disabled':'')+'>'+
          (allIn ? "Already in your plan" : "Add to my plan")+
        '</button>'+
      '</div>';
    }).join("");
    Array.prototype.forEach.call(plansList.querySelectorAll(".plan-add"), function(btn){
      btn.addEventListener("click", function(){
        var plan = PLANS[parseInt(btn.getAttribute("data-plan"),10)];
        var added = 0;
        plan.books.forEach(function(name){
          var exists = state.books.some(function(b){ return b.name.toLowerCase()===name.toLowerCase(); });
          if (!exists) { state.books.push({name:name, chapters:chaptersFor(name)}); added++; }
        });
        renderBookSelect();
        renderChapterGrid();
        renderPlans();
        plansModal.hidden = true;
        persist("Added " + plan.name + " (" + added + " book" + (added===1?"":"s") + ") — still viewing " + findBook(state.current.book).name);
      });
    });
  }
  browsePlansBtn.addEventListener("click", function(){
    renderPlans();
    plansModal.hidden = false;
  });
  closePlansModal.addEventListener("click", function(){ plansModal.hidden = true; });
  plansModal.addEventListener("click", function(ev){
    if (ev.target === plansModal) plansModal.hidden = true;
  });

  // ---------- Entry form ----------
  var entryTitle = document.getElementById("entryTitle");
  var exampleFlag = document.getElementById("exampleFlag");
  var prevBtn = document.getElementById("prevChapter");
  var nextBtn = document.getElementById("nextChapter");
  var form = document.getElementById("entryForm");
  var clearBtn = document.getElementById("clearBtn");
  var sectionsList = document.getElementById("sectionsList");
  var addSectionBtn = document.getElementById("addSectionBtn");

  var clearArmed = false;
  var clearArmedTimer = null;

  function newSectionId(){ return "s" + Date.now() + Math.random().toString(36).slice(2,6); }

  var TYPES = {
    observation: {label:"Observation"},
    promise:     {label:"Promise",  css:"promises", ph:"What God says He will do"},
    command:     {label:"Command",  css:"commands", ph:"What we're told to do, and who is told"},
    question:    {label:"Question", css:"question", ph:"Something you couldn't answer yet"}
  };
  var summaryInput = document.getElementById("chapterSummary");
  var summaryField = document.getElementById("summaryField");
  var addFab = document.getElementById("addFab");
  var addMenu = document.getElementById("addMenu");
  var addMenuWhere = document.getElementById("addMenuWhere");
  var anchorEl = null; // the entry or section title last tapped; new entries go right below it

  function boxHtml(css, tag, hint, role, ph, val){
    return '<div class="mini-field '+css+'">'+
      '<label><span class="tag">'+tag+'</span>'+hint+'</label>'+
      '<textarea rows="2" data-role="'+role+'" placeholder="'+esc(ph)+'">'+esc(val||"")+'</textarea>'+
    '</div>';
  }

  function itemHtml(it){
    var type = TYPES[it.type] ? it.type : "observation";
    var body = type === "observation"
      ? boxHtml("observations", "Observation", "What do you notice?", "observation", "Who, what, when, where?", it.observation) +
        boxHtml("interpretation", "Interpretation", "What does it mean?", "interpretation", "What is this actually saying, and why?", it.interpretation) +
        boxHtml("application", "Application", "What will you do about it?", "application", "How does this change what you think or do?", it.application)
      : '<div class="mini-field"><textarea rows="2" data-role="text" aria-label="'+TYPES[type].label+'" placeholder="'+esc(TYPES[type].ph)+'">'+esc(it.text||"")+'</textarea></div>';
    return '<div class="finding-row type-'+type+'" data-type="'+type+'" data-id="'+esc(it.id)+'">'+
      '<div class="finding-row-head"><span class="finding-num">'+TYPES[type].label+'</span>'+
        '<button type="button" class="finding-remove" data-role="removeItem" aria-label="Remove '+type+'">✕</button></div>'+
      body +
    '</div>';
  }

  var EMPTY_ITEMS = '<p class="findings-list-empty">Nothing here yet — tap + to add an observation, promise, command or question.</p>';

  function sectionRowHtml(s, num){
    return '<div class="section-row" data-id="'+esc(s.id)+'">'+
      '<div class="section-row-head">'+
        '<span class="section-num">'+num+'</span>'+
        '<input type="text" class="section-title" data-role="title" placeholder="Section title — e.g. vv. 1–10" value="'+esc(s.title||"")+'">'+
        '<button type="button" class="section-remove" data-role="remove" aria-label="Remove section">✕</button>'+
      '</div>'+
      '<div class="items-list" data-role="itemsList">'+((s.items && s.items.length) ? s.items.map(itemHtml).join("") : EMPTY_ITEMS)+'</div>'+
      '<button type="button" class="add-finding-btn" data-role="addItem">+ Add to this section</button>'+
    '</div>';
  }

  function numberItems(){
    Array.prototype.forEach.call(sectionsList.querySelectorAll(".section-row"), function(row, i){
      row.querySelector(".section-num").textContent = i+1;
      Array.prototype.forEach.call(row.querySelectorAll(".finding-row.type-observation"), function(item, n){
        item.querySelector(".finding-num").textContent = "Observation " + (n+1);
      });
    });
  }

  function sectionReadOnlyHtml(s, num){
    var body = (s.items||[]).map(function(it){
      var type = TYPES[it.type] ? it.type : "observation";
      var parts = (type === "observation"
          ? [["Observation", it.observation], ["Interpretation", it.interpretation], ["Application", it.application]]
          : [[TYPES[type].label, it.text]])
        .filter(function(p){ return p[1]; })
        .map(function(p){ return '<div class="ro-row"><span class="tag">'+p[0]+'</span>'+esc(p[1])+'</div>'; });
      return parts.length ? '<div class="finding-ro type-'+type+'">'+parts.join("")+'</div>' : '';
    }).join("");
    return '<div class="section-row readonly">'+
      '<div class="section-row-head"><span class="section-num">'+num+'</span>'+
        '<span class="section-title-ro">'+esc(s.title||"(untitled section)")+'</span></div>'+
      (body || '<p class="sections-empty">Nothing logged in this section yet.</p>') +
    '</div>';
  }

  function renderSections(sections, editable){
    anchorEl = null;
    closeAddMenu();
    if (!sections || !sections.length){
      sectionsList.innerHTML = '<p class="sections-empty">'+(editable ? "No sections yet — add one below, starting from the top of the chapter." : "No sections logged yet.")+'</p>';
      return;
    }
    var html = editable ? sectionRowHtml : sectionReadOnlyHtml;
    sectionsList.innerHTML = sections.map(function(s,i){ return html(s, i+1); }).join("");
    if (editable) numberItems();
  }

  function readSectionsFromDom(){
    var out = [];
    Array.prototype.forEach.call(sectionsList.querySelectorAll(".section-row"), function(row){
      var title = row.querySelector('[data-role="title"]').value.trim();
      var items = [];
      Array.prototype.forEach.call(row.querySelectorAll(".finding-row"), function(el){
        var it = {id: el.getAttribute("data-id") || newFindingId(), type: el.getAttribute("data-type")};
        var filled = false;
        Array.prototype.forEach.call(el.querySelectorAll("textarea"), function(t){
          var v = t.value.trim();
          it[t.getAttribute("data-role")] = v;
          if (v) filled = true;
        });
        if (filled) items.push(it);
      });
      if (title || items.length){
        out.push({id: row.getAttribute("data-id") || newSectionId(), title:title, items:items});
      }
    });
    return out;
  }

  function appendSection(){
    var placeholder = sectionsList.querySelector(".sections-empty");
    if (placeholder) sectionsList.innerHTML = "";
    sectionsList.insertAdjacentHTML("beforeend", sectionRowHtml({id:newSectionId(), title:"", items:[]}, 0));
    numberItems();
    return sectionsList.lastElementChild;
  }

  addSectionBtn.addEventListener("click", function(){
    if (!isEditable()) return;
    var row = appendSection();
    anchorEl = row.querySelector('[data-role="title"]');
    anchorEl.focus();
  });

  // ---------- Adding observations, promises, commands, questions ----------
  function addItem(type){
    if (!isEditable()) return;
    var anchor = (anchorEl && sectionsList.contains(anchorEl)) ? anchorEl : null;
    var rows = sectionsList.querySelectorAll(".section-row");
    var row = anchor ? anchor.closest(".section-row") : (rows.length ? rows[rows.length-1] : appendSection());
    var list = row.querySelector('[data-role="itemsList"]');
    var placeholder = list.querySelector(".findings-list-empty");
    if (placeholder) placeholder.remove();
    var tmp = document.createElement("div");
    tmp.innerHTML = itemHtml({id:newFindingId(), type:type});
    var el = tmp.firstChild;
    if (anchor && anchor.classList.contains("finding-row")) list.insertBefore(el, anchor.nextSibling);
    else if (anchor) list.insertBefore(el, list.firstChild); // section title tapped: goes at the top
    else list.appendChild(el);
    anchorEl = el;
    numberItems();
    closeAddMenu();
    el.querySelector("textarea").focus();
  }

  function describeAnchor(){
    if (anchorEl && sectionsList.contains(anchorEl)){
      if (anchorEl.classList.contains("finding-row")) return "Goes below " + anchorEl.querySelector(".finding-num").textContent;
      return "Goes at the top of section " + anchorEl.closest(".section-row").querySelector(".section-num").textContent;
    }
    return "Goes at the end of the chapter";
  }
  function openAddMenu(){
    addMenuWhere.textContent = describeAnchor();
    addMenu.hidden = false;
    addFab.setAttribute("aria-expanded", "true");
  }
  function closeAddMenu(){
    addMenu.hidden = true;
    addFab.setAttribute("aria-expanded", "false");
  }
  function updateAddFab(){
    addFab.hidden = !isEditable() || views.study.hidden;
    if (addFab.hidden) closeAddMenu();
  }

  addFab.addEventListener("click", function(){ if (addMenu.hidden) openAddMenu(); else closeAddMenu(); });
  Array.prototype.forEach.call(addMenu.querySelectorAll("[data-add]"), function(btn){
    btn.addEventListener("click", function(){ addItem(btn.getAttribute("data-add")); });
  });
  document.addEventListener("click", function(ev){
    if (addMenu.hidden) return;
    if (ev.target.closest("#addMenu, #addFab, [data-role='addItem']")) return;
    closeAddMenu();
  });

  sectionsList.addEventListener("focusin", function(ev){
    var item = ev.target.closest(".finding-row");
    if (item) anchorEl = item;
    else if (ev.target.getAttribute("data-role") === "title") anchorEl = ev.target;
  });

  sectionsList.addEventListener("click", function(ev){
    if (!isEditable()) return;
    var btn = ev.target.closest("button");
    if (!btn) return;
    var role = btn.getAttribute("data-role");
    if (role === "addItem"){
      var row = btn.closest(".section-row");
      var items = row.querySelectorAll(".finding-row");
      anchorEl = items.length ? items[items.length-1] : row.querySelector('[data-role="title"]');
      openAddMenu();
      return;
    }
    if (role === "removeItem"){
      var list = btn.closest(".items-list");
      btn.closest(".finding-row").remove();
      if (!list.querySelector(".finding-row")) list.innerHTML = EMPTY_ITEMS;
    } else if (role === "remove"){
      btn.closest(".section-row").remove();
      if (!sectionsList.querySelector(".section-row")){
        sectionsList.innerHTML = '<p class="sections-empty">No sections yet — add one below, starting from the top of the chapter.</p>';
      }
    } else return;
    // Don't let the outside-click handler see a button that's no longer on the page.
    ev.stopPropagation();
    closeAddMenu();
    anchorEl = null;
    numberItems();
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
    saveEntry("Saved automatically");
  });

  // ---------- Touch-and-hold to move sections and entries ----------
  // Hold a section's number (or an entry's label, e.g. "Observation 2") for a moment,
  // then drag. A coloured bar shows where it will land; let go to drop it. Entries can
  // be dropped into a different section too. The same boxes move — nothing is retyped.
  var HOLD_MS = 350;
  var drag = null;

  function clearDropMarks(){
    Array.prototype.forEach.call(sectionsList.querySelectorAll(".drop-before, .drop-after, .drop-into"), function(el){
      el.classList.remove("drop-before", "drop-after", "drop-into");
    });
  }

  function midY(el){ var r = el.getBoundingClientRect(); return r.top + r.height/2; }

  function dragHandleFor(target){
    if (!isEditable() || !target || !target.closest) return null;
    var h = target.closest(".section-row:not(.readonly) .section-num, .finding-row .finding-num");
    return (h && sectionsList.contains(h)) ? h : null;
  }

  function computeDrop(d){
    clearDropMarks();
    var others, before = null, list = null;
    if (d.kind === "section"){
      others = Array.prototype.filter.call(sectionsList.querySelectorAll(".section-row"), function(r){ return r !== d.item; });
    } else {
      var secs = sectionsList.querySelectorAll(".section-row");
      var target = null;
      for (var i=0;i<secs.length;i++){
        if (d.y < secs[i].getBoundingClientRect().bottom){ target = secs[i]; break; }
      }
      if (!target) target = secs[secs.length-1];
      list = target.querySelector('[data-role="itemsList"]');
      others = Array.prototype.filter.call(list.querySelectorAll(".finding-row"), function(r){ return r !== d.item; });
    }
    for (var j=0;j<others.length;j++){
      if (d.y < midY(others[j])){ before = others[j]; break; }
    }
    if (before) before.classList.add("drop-before");
    else if (others.length) others[others.length-1].classList.add("drop-after");
    else if (list) list.classList.add("drop-into");
    d.drop = {before: before, list: list};
  }

  function updateDrag(){
    var d = drag;
    if (!d || !d.active) return;
    d.item.style.transform = "translateY(" + ((d.y + window.scrollY) - d.startPageY) + "px)";
    computeDrop(d);
  }

  function autoScrollTick(){
    var d = drag;
    if (!d || !d.active) return;
    var edge = 70, speed = 0;
    if (d.y < edge) speed = -Math.ceil((edge - d.y) / 6);
    else if (d.y > window.innerHeight - edge) speed = Math.ceil((d.y - (window.innerHeight - edge)) / 6);
    if (speed){ window.scrollBy(0, speed); updateDrag(); }
    d.raf = requestAnimationFrame(autoScrollTick);
  }

  function beginDrag(d){
    if (drag !== d) return;
    closeAddMenu();
    d.active = true;
    d.item.classList.add("dragging");
    document.body.classList.add("is-dragging");
    if (navigator.vibrate){ try { navigator.vibrate(15); } catch(e){} }
    updateDrag();
    d.raf = requestAnimationFrame(autoScrollTick);
  }

  function endDrag(commit){
    var d = drag;
    if (!d) return;
    drag = null;
    clearTimeout(d.timer);
    if (d.raf) cancelAnimationFrame(d.raf);
    try { d.handle.releasePointerCapture(d.pointerId); } catch(e){}
    document.body.classList.remove("is-dragging");
    d.item.classList.remove("dragging");
    d.item.style.transform = "";
    clearDropMarks();
    if (!d.active || !commit || !d.drop || !isEditable() || !d.item.isConnected) return;

    var before = d.drop.before, moved = false;
    if (d.kind === "section"){
      var nextS = d.item.nextElementSibling;
      moved = before ? (nextS !== before) : !!nextS;
      if (moved){
        if (before) sectionsList.insertBefore(d.item, before); else sectionsList.appendChild(d.item);
      }
    } else {
      var srcList = d.item.parentNode, list = d.drop.list;
      var nextF = d.item.nextElementSibling;
      moved = (list !== srcList) || (before ? (nextF !== before) : !!nextF);
      if (moved){
        var ph = list.querySelector(".findings-list-empty");
        if (ph) ph.remove();
        if (before) list.insertBefore(d.item, before); else list.appendChild(d.item);
        if (!srcList.querySelector(".finding-row")) srcList.innerHTML = EMPTY_ITEMS;
      }
    }
    if (moved){
      numberItems();
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
      saveEntry("Moved — saved");
    }
  }

  sectionsList.addEventListener("contextmenu", function(ev){
    if (dragHandleFor(ev.target)) ev.preventDefault();
  });
  sectionsList.addEventListener("pointerdown", function(ev){
    if (drag) return;
    var handle = dragHandleFor(ev.target);
    if (!handle) return;
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    var kind = handle.classList.contains("section-num") ? "section" : "item";
    var d = {
      kind: kind, item: handle.closest(kind === "section" ? ".section-row" : ".finding-row"),
      handle: handle, pointerId: ev.pointerId,
      startX: ev.clientX, startY: ev.clientY, x: ev.clientX, y: ev.clientY,
      startPageY: ev.clientY + window.scrollY,
      active: false, timer: null, raf: null, drop: null
    };
    drag = d;
    try { handle.setPointerCapture(ev.pointerId); } catch(e){}
    d.timer = setTimeout(function(){ beginDrag(d); }, HOLD_MS);
  });
  sectionsList.addEventListener("pointermove", function(ev){
    if (!drag || ev.pointerId !== drag.pointerId) return;
    drag.x = ev.clientX; drag.y = ev.clientY;
    if (!drag.active){
      // Moved before the hold finished: a plain tap or swipe, not a drag.
      if (Math.abs(ev.clientX - drag.startX) > 10 || Math.abs(ev.clientY - drag.startY) > 10) endDrag(false);
      return;
    }
    ev.preventDefault();
    updateDrag();
  });
  sectionsList.addEventListener("pointerup", function(ev){
    if (drag && ev.pointerId === drag.pointerId) endDrag(true);
  });
  sectionsList.addEventListener("pointercancel", function(ev){
    if (drag && ev.pointerId === drag.pointerId) endDrag(false);
  });

  // ---------- Autosave ----------
  // Writing is saved as you go (debounced ~1s after you stop typing), so nothing is
  // lost if you navigate away or close the app without tapping Save. The Save button
  // still works for an immediate, explicit save.
  var autoSaveTimer = null;

  function saveEntry(statusMsg){
    if (!isEditable()) return;
    var book = findBook(state.current.book);
    var k = key(book.name, state.current.chapter);
    state.entries[k] = {
      summary: summaryInput.value.trim(),
      sections: readSectionsFromDom()
    };
    exampleFlag.hidden = true;
    renderChapterGrid();
    persist(statusMsg);
  }

  function scheduleAutoSave(){
    if (!isEditable()) return;
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(function(){
      autoSaveTimer = null;
      saveEntry("Saved automatically");
    }, 900);
  }

  function flushAutoSave(){
    if (autoSaveTimer){
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
      saveEntry("Saved automatically");
    }
  }

  form.addEventListener("input", function(){
    if (!isEditable()) return;
    scheduleAutoSave();
  });

  // Catch-alls so a pending autosave never gets lost: flush right before the page
  // might go away, and periodically while the tab is hidden (phone locked, app
  // switched away from) since a setTimeout can be paused in the background.
  window.addEventListener("pagehide", flushAutoSave);
  window.addEventListener("beforeunload", flushAutoSave);
  document.addEventListener("visibilitychange", function(){
    if (document.visibilityState === "hidden") flushAutoSave();
  });

  function applyViewMode(){
    var editable = isEditable();
    addSectionBtn.hidden = !editable;
    summaryInput.readOnly = !editable;
    summaryField.hidden = !editable && !summaryInput.value;
    updateAddFab();
    form.querySelector(".actions").hidden = !editable;
    railActions.hidden = !editable;
    if (!editable) addBookForm.hidden = true;
    readonlyBanner.hidden = editable;
    if (!editable){
      var m = membersMap[viewingUid];
      readonlyName.textContent = (m && m.name) || "their";
    }
  }

  function renderEntry(){
    var c = ctx();
    var editable = isEditable();
    var book = findBook(c.current.book);
    var k = key(book.name, c.current.chapter);
    var e = c.entries[k] || {};
    entryTitle.textContent = book.name + " " + c.current.chapter;
    exampleFlag.hidden = !(editable && k === EXAMPLE_KEY);
    renderSections(e.sections, editable);
    summaryInput.value = e.summary || "";
    prevBtn.disabled = c.current.chapter<=1;
    nextBtn.disabled = c.current.chapter>=book.chapters;
    if (clearArmed){
      clearTimeout(clearArmedTimer);
      clearArmed = false;
      clearBtn.textContent = "Clear this chapter";
      clearBtn.classList.remove("confirming");
    }
    applyViewMode();
  }

  prevBtn.addEventListener("click", function(){
    flushAutoSave();
    var c = ctx();
    if (c.current.chapter>1){ c.current.chapter--; renderChapterGrid(); renderEntry(); }
  });
  nextBtn.addEventListener("click", function(){
    flushAutoSave();
    var c = ctx();
    var book = findBook(c.current.book);
    if (c.current.chapter<book.chapters){ c.current.chapter++; renderChapterGrid(); renderEntry(); }
  });

  form.addEventListener("submit", function(ev){
    ev.preventDefault();
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
    saveEntry("Saved");
  });

  clearBtn.addEventListener("click", function(){
    if (!isEditable()) return;
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
    var book = findBook(state.current.book);
    var k = key(book.name, state.current.chapter);
    if (!state.entries[k]) return;
    if (!clearArmed){
      clearArmed = true;
      clearBtn.textContent = "Click again to confirm";
      clearBtn.classList.add("confirming");
      clearArmedTimer = setTimeout(function(){
        clearArmed = false;
        clearBtn.textContent = "Clear this chapter";
        clearBtn.classList.remove("confirming");
      }, 3000);
      return;
    }
    clearTimeout(clearArmedTimer);
    clearArmed = false;
    clearBtn.textContent = "Clear this chapter";
    clearBtn.classList.remove("confirming");
    delete state.entries[k];
    renderEntry();
    renderChapterGrid();
    persist("Cleared " + book.name + " " + state.current.chapter);
  });

  // ---------- Findings ----------
  function renderFindings(){
    var obs = [], promises = [], commands = [], questions = [], summaries = [];
    var ctxData = ctx();
    ctxData.books.forEach(function(book){
      for (var c=1;c<=book.chapters;c++){
        var e = ctxData.entries[key(book.name,c)];
        if (!e) continue;
        var ref = book.name + " " + c;
        if (e.summary) summaries.push({ref:ref, text:e.summary});
        (e.sections||[]).forEach(function(s){
          var sref = ref + (s.title? " — "+s.title : "");
          (s.items||[]).forEach(function(it){
            if (it.type === "observation"){
              obs.push({ref:sref, parts:[["observations","Observation",it.observation], ["interpretation","Interpretation",it.interpretation], ["application","Application",it.application]]});
            } else if (it.text && !/^none\b/i.test(it.text.trim())){
              (it.type === "promise" ? promises : it.type === "command" ? commands : questions).push({ref:sref, text:it.text});
            }
          });
        });
      }
    });

    function fill(id, items, emptyMsg){
      var el = document.getElementById(id);
      if (!items.length){ el.innerHTML = '<p class="findings-empty">'+esc(emptyMsg)+'</p>'; return; }
      el.innerHTML = '<ul class="findings-list">' + items.map(function(it){
        var body = it.parts
          ? it.parts.filter(function(p){ return p[2]; }).map(function(p){
              return '<div class="mini-field '+p[0]+'"><label><span class="tag">'+p[1]+'</span></label>'+esc(p[2])+'</div>';
            }).join("")
          : esc(it.text);
        return '<li>'+(it.parts ? '<span class="findings-ref">'+esc(it.ref)+'</span>'+body : body+'<span class="findings-ref">'+esc(it.ref)+'</span>')+'</li>';
      }).join("") + '</ul>';
    }
    fill("list-observations", obs, "No observations logged yet.");
    fill("list-summaries", summaries, "No chapter summaries yet.");
    fill("list-promises", promises, "No promises logged yet.");
    fill("list-commands", commands, "No commands logged yet.");
    fill("list-questions", questions, "No questions logged yet.");
  }

  // ---------- Viewing someone else ----------
  function renderViewingSelect(){
    if (!cloudUser){ viewingRow.hidden = true; return; }
    var others = Object.keys(membersMap).filter(function(uid){ return uid !== cloudUser.uid; });
    if (!others.length){ viewingRow.hidden = true; return; }
    viewingRow.hidden = false;
    viewingSelect.innerHTML = '<option value="">Me</option>' + others.map(function(uid){
      var m = membersMap[uid];
      return '<option value="'+esc(uid)+'"'+(uid===viewingUid?" selected":"")+'>'+esc((m && m.name) || "Someone")+'</option>';
    }).join("");
  }

  viewingSelect.addEventListener("change", function(){
    flushAutoSave();
    var uid = viewingSelect.value;
    if (!uid){
      stopViewingOther();
      renderBookSelect(); renderChapterGrid(); renderEntry();
      if (!views.findings.hidden) renderFindings();
      return;
    }
    viewingUid = uid;
    sectionsList.innerHTML = '<p class="sections-empty">Loading…</p>';
    fbDb.collection("notebooks").doc(uid).get().then(function(doc){
      var data = doc.exists ? doc.data() : null;
      if (data && data.books && data.books.length){
        var entries = data.entries || {};
        Object.keys(entries).forEach(function(k){ entries[k] = migrateEntry(entries[k]); });
        otherData = {books: data.books, entries: entries, current: {book: data.books[0].name, chapter:1}};
      } else {
        otherData = {books: DEFAULT_BOOKS, entries: {}, current: {book: DEFAULT_BOOKS[0].name, chapter:1}};
      }
      renderBookSelect(); renderChapterGrid(); renderEntry();
      if (!views.findings.hidden) renderFindings();
    }).catch(function(){
      sectionsList.innerHTML = '<p class="sections-empty">Couldn\'t load their notes right now — try again in a moment.</p>';
    });
  });

  // ---------- Boot ----------
  renderBookSelect();
  renderChapterGrid();
  renderEntry();
  initCloudSync();
})();
