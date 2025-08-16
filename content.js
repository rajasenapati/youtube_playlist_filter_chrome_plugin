// YouTube Playlist Filter — v1.3.7 (perf8: fix duplicate tokenizer id)
(() => {
  if (window.__YTPF_INIT) { console.log("[YTPF] already init"); return; }
  window.__YTPF_INIT = true;
  console.log("[YTPF] init v1.3.7");

  const ROOT_ID = "ytpfilter-root";
  const BAR_ID = "ytpfilter-bar-main";

  const SELECTORS = {
    playlistHeader: "ytd-playlist-header-renderer",
    playlistList: "ytd-playlist-video-list-renderer",
    playlistItems: "ytd-playlist-video-renderer",
    itemTitle: "a#video-title",
    itemChannel: "ytd-channel-name a",
    itemDurationBadge: "ytd-thumbnail-overlay-time-status-renderer",
    itemDurationText: "ytd-thumbnail-overlay-time-status-renderer span",
    watchedBadge: "ytd-badge-supported-renderer",
    resumeOverlay: "ytd-thumbnail-overlay-resume-playback-renderer",
  };

  const CLASS = { bar: "ytpfilter-bar", hidden: "ytpfilter-hidden" };
  const WATCHED_FILTER = { ALL: "all", UNWATCHED: "unwatched", WATCHED: "watched" };
  const SORT = { NONE:"none", DUR_ASC:"dur_asc", DUR_DESC:"dur_desc", TITLE_ASC:"title_asc", TITLE_DESC:"title_desc", CHANNEL_ASC:"channel_asc" };

  let state = {
    q:"", minSec:null, maxSec:null,
    watched:WATCHED_FILTER.ALL, sort:SORT.NONE,
    playlistId:null, floating:false, pos:{ x: 16, y: 16 },
    wordOnly:false, titleOnly:false, useRegex:false,
  };

  let observer = null;
  let suppressMutations = false;
  let visibleCount = 0;
  let loadedCount = 0;
  let regexObj = null;
  let regexError = "";

  const debounce = (fn, ms=250) => { let t; return (...a)=>{ clearTimeout(t); t=setTimeout(()=>fn(...a), ms); }; };
  const idle = (fn)=>{ if ('requestIdleCallback' in window) window.requestIdleCallback(fn); else setTimeout(fn, 0); };

  const parseFlexibleDuration = (s) => {
    if (!s) return null; s = s.trim().toLowerCase(); if (!s) return null;
    const normalized = s.replace(/[^\d:]/g, "");
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(normalized)) {
      const p = normalized.split(":").map(Number);
      return p.length===2 ? p[0]*60+p[1] : p[0]*3600+p[1]*60+p[2];
    }
    let total=0, matched=false, m;
    const re=/(\d+(?:\.\d+)?)(h|m|s)\b/g;
    while ((m=re.exec(s))) { matched=true; const v=parseFloat(m[1]); total += m[2]==="h" ? v*3600 : m[2]==="m" ? v*60 : v; }
    if (matched) return Math.round(total);
    if (/^\d+$/.test(normalized)) return parseInt(normalized,10);
    return null;
  };
  const parseBadgeToSeconds = (el) => {
    if (!el) return null;
    let t = el.querySelector(SELECTORS.itemDurationText)?.textContent || el.textContent || "";
    let sec = parseFlexibleDuration(t);
    if (sec!=null) return sec;
    const aria = el.getAttribute("aria-label") || "";
    return parseFlexibleDuration(aria);
  };

  const humanize=(sec)=>{ if(sec==null)return""; const h=Math.floor(sec/3600), m=Math.floor((sec%3600)/60), s=sec%60; return h>0?`${h}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`:`${m}:${String(s).padStart(2,"0")}`; };
  const isPlaylistUrl=(u=location.href)=>{ try{ const url=new URL(u, location.origin); return url.pathname==="/playlist" && url.searchParams.has("list"); }catch{return false;} };
  const getPlaylistId=()=>{ try{ return new URL(location.href).searchParams.get("list"); } catch{ return null; } };
  const rectWidth = (el) => { const cs=getComputedStyle(el); return el.offsetWidth + parseFloat(cs.marginLeft) + parseFloat(cs.marginRight); };
  const storageKey = (id) => `ytpfilter:${id}`;

  const saveState=()=>{
    if(!state.playlistId) return;
    localStorage.setItem(storageKey(state.playlistId), JSON.stringify({
      q:state.q, minSec:state.minSec, maxSec:state.maxSec,
      watched:state.watched, sort:state.sort,
      floating:state.floating, pos:state.pos,
      wordOnly:state.wordOnly, titleOnly:state.titleOnly, useRegex:state.useRegex
    }));
  };
  const loadState=()=>{
    state.playlistId=getPlaylistId(); if(!state.playlistId) return;
    try{
      const p=JSON.parse(localStorage.getItem(storageKey(state.playlistId))||"{}");
      state.q=p.q||""; state.minSec=p.minSec??null; state.maxSec=p.maxSec??null;
      state.watched=p.watched||WATCHED_FILTER.ALL; state.sort=p.sort||SORT.NONE;
      state.floating=!!p.floating; state.pos=p.pos||state.pos;
      state.wordOnly=!!p.wordOnly; state.titleOnly=!!p.titleOnly; state.useRegex=!!p.useRegex;
    }catch{}
  };

  const waitFor=(sel,{root=document,timeout=15000}={})=> new Promise((res,rej)=>{
    const f=root.querySelector(sel); if(f) return res(f);
    const obs=new MutationObserver(()=>{ const el=root.querySelector(sel); if(el){ obs.disconnect(); res(el);} });
    obs.observe(root,{childList:true,subtree:true});
    if(timeout){ setTimeout(()=>{ obs.disconnect(); rej(new Error("timeout")) }, timeout); }
  });

  // Single tokenizer (renamed to avoid duplicate identifiers)
  const tokWords=(s)=> (String(s||"").toLowerCase().match(/[a-z0-9]+/g)||[]);

  const getAllItems=()=> Array.from(document.querySelectorAll(SELECTORS.playlistItems));
  const isWatchedByDom=(el)=>{ for (const b of el.querySelectorAll(SELECTORS.watchedBadge)){ if((b.textContent||"").trim().toLowerCase()==="watched") return true; } return !!el.querySelector(SELECTORS.resumeOverlay); };
  const extractItemData=(el)=>{
    if(!el.dataset.ytpInit){
      const a=el.querySelector(SELECTORS.itemTitle);
      const titleRaw=(a?.textContent||"").trim();
      const url=a?.href||"";
      const channelRaw=(el.querySelector(SELECTORS.itemChannel)?.textContent||"").trim();
      const durEl = el.querySelector(SELECTORS.itemDurationBadge);
      const dur=parseBadgeToSeconds(durEl);
      const watched=isWatchedByDom(el);

      const titleLC = titleRaw.toLowerCase();
      const channelLC = channelRaw.toLowerCase();
      const tokensTitle = tokWords(titleRaw);
      const tokensAll = Array.from(new Set(tokWords(`${titleRaw} ${channelRaw}`)));

      el.dataset.ytpTitle=titleLC; el.dataset.ytpChannel=channelLC; el.dataset.ytpUrl=url;
      el.dataset.ytpTitleRaw=titleRaw; el.dataset.ytpChannelRaw=channelRaw;
      el.dataset.ytpDuration=dur!=null?String(dur):""; el.dataset.ytpWatched=watched?"1":"0";
      el.dataset.ytpTokensTitle = tokensTitle.join(" "); el.dataset.ytpTokensAll = tokensAll.join(" ");
      el.dataset.ytpInit="1";
    } else {
      if (!el.dataset.ytpDuration) {
        const durEl = el.querySelector(SELECTORS.itemDurationBadge);
        const dur = parseBadgeToSeconds(durEl);
        if (dur!=null) el.dataset.ytpDuration = String(dur);
      }
    }
    return { 
      title: el.dataset.ytpTitle||"", channel: el.dataset.ytpChannel||"",
      titleRaw: el.dataset.ytpTitleRaw||"", channelRaw: el.dataset.ytpChannelRaw||"",
      url: el.dataset.ytpUrl||"", durationSec: el.dataset.ytpDuration?parseInt(el.dataset.ytpDuration,10):null,
      watched: el.dataset.ytpWatched==="1",
      tokensTitle: (el.dataset.ytpTokensTitle||"").split(" ").filter(Boolean),
      tokensAll: (el.dataset.ytpTokensAll||"").split(" ").filter(Boolean),
    };
  };

  const createBar=()=>{ const bar=document.createElement("div"); bar.id=BAR_ID; bar.className=CLASS.bar;
    bar.innerHTML=`
      <div class="ytpfilter-row ytpfilter-wrap">
        <span class="ytpfilter-drag" title="Drag to move">⠿</span>
        <span class="ytpfilter-badge" id="ytpfilter-modebadge" title="Toggle floating">Docked</span>
        <div class="spacer"></div>
      </div>
      <div class="ytpfilter-row ytpfilter-wrap">
        <input id="ytpfilter-q" class="ytpfilter-input" type="text" placeholder="Filter by title or channel…">
        <label class="ytpfilter-label">Min</label>
        <input id="ytpfilter-min" class="ytpfilter-input ytpfilter-duration" type="text" placeholder="mm:ss or 1h 2m">
        <label class="ytpfilter-label">Max</label>
        <input id="ytpfilter-max" class="ytpfilter-input ytpfilter-duration" type="text" placeholder="mm:ss or 45m">
        <label class="ytpfilter-label">Watched</label>
        <select id="ytpfilter-watched" class="ytpfilter-select">
          <option value="all">All</option>
          <option value="unwatched">Unwatched only</option>
          <option value="watched">Watched only</option>
        </select>
        <label class="ytpfilter-label">Sort</label>
        <select id="ytpfilter-sort" class="ytpfilter-select">
          <option value="none">None</option>
          <option value="dur_asc">Duration ↑</option>
          <option value="dur_desc">Duration ↓</option>
          <option value="title_asc">Title A–Z</option>
          <option value="title_desc">Title Z–A</option>
          <option value="channel_asc">Channel A–Z</option>
        </select>
        <span class="ytpfilter-check"><input type="checkbox" id="ytpfilter-wordonly"><label for="ytpfilter-wordonly">Whole words</label></span>
        <span class="ytpfilter-check"><input type="checkbox" id="ytpfilter-titleonly"><label for="ytpfilter-titleonly">Title only</label></span>
        <span class="ytpfilter-check"><input type="checkbox" id="ytpfilter-regex"><label for="ytpfilter-regex">Regex</label></span>
        <button id="ytpfilter-export" class="ytpfilter-btn" title="Export visible to CSV">Export CSV</button>
        <button id="ytpfilter-clear" class="ytpfilter-btn" title="Clear">Clear</button>
        <span id="ytpfilter-count" class="ytpfilter-count" aria-live="polite"></span>
      </div>
      <div class="ytpfilter-hint">Tip: duration accepts <code>mm:ss</code>, <code>hh:mm:ss</code>, or <code>10m</code>, <code>90s</code>, <code>1h 5m</code>. • Whole words = exact tokens. • Regex supports plain patterns or <code>/pattern/flags</code>. Default flag is <code>i</code>.</div>`;
    return bar; };

  const ensureRoot = () => { let root=document.getElementById(ROOT_ID); if(!root){ root=document.createElement("div"); root.id=ROOT_ID; root.style.display="contents"; document.body.appendChild(root);} return root; };
  const placeRoot = () => { const root=ensureRoot(); const header=document.querySelector(SELECTORS.playlistHeader);
    if (header && header.parentElement) header.after(root);
    else (document.querySelector("#primary")||document.body).prepend(root);
  };
  const ensureSingleBar = () => { placeRoot(); const root=ensureRoot(); let bar=document.getElementById(BAR_ID);
    const otherBars=Array.from(document.querySelectorAll(`.${CLASS.bar}`)).filter(b=>b.id!==BAR_ID); otherBars.forEach(b=>b.remove());
    if(!bar){ bar=createBar(); root.appendChild(bar);} else if(bar.parentElement!==root){ root.appendChild(bar); }
    wireBar(bar); return bar; };

  const updateCountLabel = () => { const el=document.querySelector("#ytpfilter-count"); if(!el) return;
    const err = regexError ? ` • <span class="ytpfilter-error">${regexError}</span>` : "";
    el.innerHTML = `Showing ${visibleCount} / loaded ${loadedCount}${err}`;
  };

  const buildRegex = (q) => {
    regexError = "";
    if (!q || !q.trim()) return null;
    let pattern = q.trim(); let flags = "i";
    const m = /^\/(.*)\/([gimsuy]*)$/.exec(pattern);
    if (m) { pattern = m[1]; flags = m[2] || ""; }
    try { return new RegExp(pattern, flags || "i"); }
    catch (e) { regexError = "Invalid regex"; return null; }
  };

  const currentTerms = () => (state.q||"").toLowerCase().split(/\s+/).filter(Boolean);

  const computeShow = (el) => {
    const d = extractItemData(el);
    const hayRaw = state.titleOnly ? d.titleRaw : (d.titleRaw + " " + d.channelRaw);
    const hayLC  = state.titleOnly ? d.title    : (d.title    + " " + d.channel);

    if (state.useRegex) {
      if (!regexObj) return !state.q;
      if (!regexObj.test(hayRaw)) return false;
    } else {
      const terms = currentTerms();
      if (terms.length) {
        if (state.wordOnly) {
          const set = new Set(state.titleOnly ? d.tokensTitle : d.tokensAll);
          for (const t of terms) if (!set.has(t)) return false;
        } else {
          for (const t of terms) if (!hayLC.includes(t)) return false;
        }
      }
    }

    if (state.minSec!=null && (d.durationSec==null || d.durationSec<state.minSec)) return false;
    if (state.maxSec!=null && (d.durationSec==null || d.durationSec>state.maxSec)) return false;
    if (state.watched==="unwatched" && d.watched) return false;
    if (state.watched==="watched" && !d.watched) return false;
    return true;
  };

  const applyShow = (el, show) => { if (show) el.classList.remove(CLASS.hidden); else el.classList.add(CLASS.hidden); };

  const scheduleSort = () => {
    if (state.sort===SORT.NONE) return;
    idle(applySortOnly);
    setTimeout(()=>{ if (state.sort!==SORT.NONE) applySortOnly(); }, 120);
  };

  const fullRecompute = () => {
    const items = getAllItems();
    loadedCount = items.length;
    let vis = 0;
    for (const el of items) { const show=computeShow(el); applyShow(el, show); if (show) vis++; }
    visibleCount = vis;
    updateCountLabel();
    scheduleSort();
  };

  const incrementalApply = (added=[], removed=[]) => {
    if (added.length) {
      for (const n of added) {
        if (n.nodeType!==1) continue;
        if (n.matches?.(SELECTORS.playlistItems)) {
          loadedCount += 1; const show = computeShow(n); applyShow(n, show); if (show) visibleCount += 1;
        }
        n.querySelectorAll?.(SELECTORS.playlistItems).forEach(el=>{
          loadedCount += 1; const show = computeShow(el); applyShow(el, show); if (show) visibleCount += 1;
        });
      }
      updateCountLabel();
      scheduleSort();
    }
    if (removed.length) { setTimeout(fullRecompute, 0); }
  };

  const exportVisibleCsv = () => {
    const rows=[["Title","Channel","Duration","URL"]];
    for(const el of getAllItems()){ if(el.classList.contains(CLASS.hidden)) continue;
      const d=extractItemData(el);
      const title=d.titleRaw, channel=d.channelRaw, url=d.url;
      const dur=d.durationSec!=null? humanize(d.durationSec) : "";
      rows.push([title,channel,dur,url]);
    }
    const csv=rows.map(r=>r.map(c=>{ const s=String(c??""); return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s; }).join(",")).join("\n");
    const blob=new Blob([csv],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob);
    const a=document.createElement("a"); a.href=url; a.download=`playlist-visible-${new Date().toISOString().replace(/[:.]/g,"-")}.csv`; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  };

  const applySortOnly = () => {
    const container=document.querySelector(`${SELECTORS.playlistList} #contents`)||document.querySelector(SELECTORS.playlistList); if(!container) return;
    const items=getAllItems();
    if(state.sort===SORT.NONE){ return; }
    const arr=items.map((el,idx)=>{ const d=extractItemData(el); return {el, idx, title:d.title, channel:d.channel, durationSec:d.durationSec, hidden:el.classList.contains(CLASS.hidden)}; });
    suppressMutations = true;
    arr.sort((a,b)=>{
      if(a.hidden!==b.hidden) return a.hidden?1:-1;
      const da = a.durationSec; const db = b.durationSec;
      switch(state.sort){
        case SORT.DUR_ASC: { const aa = (da==null ? Number.POSITIVE_INFINITY : da); const bb = (db==null ? Number.POSITIVE_INFINITY : db); return aa!==bb ? aa - bb : a.idx - b.idx; }
        case SORT.DUR_DESC:{ const aa = (da==null ? Number.NEGATIVE_INFINITY : da); const bb = (db==null ? Number.NEGATIVE_INFINITY : db); return aa!==bb ? bb - aa : a.idx - b.idx; }
        case SORT.TITLE_ASC: return a.title!==b.title? a.title.localeCompare(b.title) : a.idx-b.idx;
        case SORT.TITLE_DESC:return a.title!==b.title? b.title.localeCompare(a.title) : a.idx-b.idx;
        case SORT.CHANNEL_ASC:return a.channel!==b.channel? a.channel.localeCompare(b.channel) : a.idx-b.idx;
        default: return a.idx-b.idx;
      }
    });
    const frag=document.createDocumentFragment(); for(const {el} of arr) frag.appendChild(el);
    container.appendChild(frag);
    setTimeout(()=>{ suppressMutations=false; }, 40);
  };

  const setupListObserver=async()=>{
    const list=await waitFor(SELECTORS.playlistList).catch(()=>null); if(!list) return;
    if(observer) observer.disconnect();
    observer=new MutationObserver((muts)=>{
      if (suppressMutations) return;
      const added=[], removed=[];
      for(const m of muts){
        if(m.addedNodes?.length) added.push(...m.addedNodes);
        if(m.removedNodes?.length) removed.push(...m.removedNodes);
      }
      if (added.length || removed.length) incrementalApply(added, removed);
    });
    observer.observe(list,{childList:true,subtree:true});
  };

  const applyFloatingMode = (bar) => {
    const badge = bar.querySelector("#ytpfilter-modebadge");
    if (state.floating) {
      const vw = window.innerWidth, vh = window.innerHeight;
      const width = Math.min(parseFloat(getComputedStyle(bar).width)||rectWidth(bar), vw);
      const height = bar.offsetHeight || 120;
      state.pos.x = Math.max(0, Math.min(state.pos.x ?? 16, vw - width));
      state.pos.y = Math.max(0, Math.min(state.pos.y ?? 16, vh - height));
      bar.classList.add("floating");
      bar.style.top = `${state.pos.y}px`;
      bar.style.left = `${state.pos.x}px`;
      badge.textContent = "Floating";
    } else {
      bar.classList.remove("floating");
      bar.style.top = ""; bar.style.left = "";
      badge.textContent = "Docked";
    }
  };

  const makeDraggable = (bar) => {
    if (bar.dataset.ytpfilterDragWired) return;
    bar.dataset.ytpfilterDragWired = "1";
    const handle = bar.querySelector(".ytpfilter-drag");
    const badge = bar.querySelector("#ytpfilter-modebadge");
    const toggle = () => { state.floating = !state.floating; applyFloatingMode(bar); saveState(); };
    badge.addEventListener("click", toggle);
    badge.addEventListener("dblclick", () => { state.pos = { x: 16, y: 16 }; applyFloatingMode(bar); saveState(); });
    let dragging=false, offsetX=0, offsetY=0;
    const onPointerDown=(e)=>{ if(!state.floating){ toggle(); } dragging=true; bar.setPointerCapture?.(e.pointerId); const r=bar.getBoundingClientRect(); offsetX=e.clientX-r.left; offsetY=e.clientY-r.top; e.preventDefault(); };
    const onPointerMove=(e)=>{ if(!dragging) return; const vw=window.innerWidth, vh=window.innerHeight; const width=Math.min(rectWidth(bar),vw); const height=bar.offsetHeight; const x=Math.max(0, Math.min(e.clientX-offsetX, vw-width)); const y=Math.max(0, Math.min(e.clientY-offsetY, vh-height)); state.pos={x,y}; bar.style.left=`${x}px`; bar.style.top=`${y}px`; };
    const onPointerUp=(e)=>{ if(!dragging) return; dragging=false; saveState(); bar.releasePointerCapture?.(e.pointerId); };
    handle.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("resize", ()=>{ if(!state.floating) return; applyFloatingMode(bar); saveState(); });
  };

  const wireBar=(bar)=>{
    if (bar.dataset.ytpfilterWired) return;
    bar.dataset.ytpfilterWired = "1";
    loadState();
    const qEl=bar.querySelector("#ytpfilter-q");
    const minEl=bar.querySelector("#ytpfilter-min");
    const maxEl=bar.querySelector("#ytpfilter-max");
    const watchedEl=bar.querySelector("#ytpfilter-watched");
    const sortEl=bar.querySelector("#ytpfilter-sort");
    const wordEl=bar.querySelector("#ytpfilter-wordonly");
    const titleEl=bar.querySelector("#ytpfilter-titleonly");
    const regexEl=bar.querySelector("#ytpfilter-regex");
    qEl.value=state.q||"";
    if(state.minSec!=null) minEl.value=humanize(state.minSec);
    if(state.maxSec!=null) maxEl.value=humanize(state.maxSec);
    watchedEl.value=state.watched;
    sortEl.value=state.sort;
    wordEl.checked=!!state.wordOnly;
    titleEl.checked=!!state.titleOnly;
    regexEl.checked=!!state.useRegex;

    const onFiltersChanged = ()=>{ regexObj = state.useRegex ? buildRegex(state.q) : null; saveState(); fullRecompute(); };
    const debouncedFiltersChanged = debounce(onFiltersChanged, 250);
    qEl.addEventListener("input", ()=>{ state.q=qEl.value.trim(); debouncedFiltersChanged(); });
    const onDurChange=()=>{ const mi=minEl.value.trim(), ma=maxEl.value.trim(); state.minSec=mi?parseFlexibleDuration(mi):null; state.maxSec=ma?parseFlexibleDuration(ma):null; debouncedFiltersChanged(); };
    minEl.addEventListener("input", onDurChange);
    maxEl.addEventListener("input", onDurChange);
    watchedEl.addEventListener("change", ()=>{ state.watched=watchedEl.value; onFiltersChanged(); });
    sortEl.addEventListener("change", ()=>{ state.sort=sortEl.value; saveState(); scheduleSort(); });
    wordEl.addEventListener("change", ()=>{ state.wordOnly=wordEl.checked; if (state.wordOnly) { state.useRegex=false; regexEl.checked=false; } onFiltersChanged(); });
    titleEl.addEventListener("change", ()=>{ state.titleOnly=titleEl.checked; onFiltersChanged(); });
    regexEl.addEventListener("change", ()=>{ state.useRegex=regexEl.checked; if (state.useRegex) { state.wordOnly=false; wordEl.checked=false; } onFiltersChanged(); });

    bar.querySelector("#ytpfilter-clear").addEventListener("click",()=>{
      state.q=""; state.minSec=null; state.maxSec=null; state.watched=WATCHED_FILTER.ALL; state.sort=SORT.NONE;
      state.wordOnly=false; state.titleOnly=false; state.useRegex=false;
      qEl.value=""; minEl.value=""; maxEl.value=""; watchedEl.value=state.watched; sortEl.value=state.sort;
      wordEl.checked=false; titleEl.checked=false; regexEl.checked=false; onFiltersChanged();
    });
    bar.querySelector("#ytpfilter-export").addEventListener("click", exportVisibleCsv);

    applyFloatingMode(bar);
    makeDraggable(bar);
  };

  const mount = () => {
    ensureSingleBar();
    setupListObserver();
    loadedCount = getAllItems().length;
    regexObj = state.useRegex ? buildRegex(state.q) : null;
    fullRecompute();
  };

  const tryMountOnPlaylist=()=>{ if(!isPlaylistUrl()) return; mount(); };
  tryMountOnPlaylist();
  window.addEventListener("yt-navigate-finish", tryMountOnPlaylist, { passive: true });
  window.addEventListener("yt-page-data-updated", tryMountOnPlaylist, { passive: true });
})();