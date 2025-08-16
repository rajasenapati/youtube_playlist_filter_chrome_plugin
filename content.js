// YouTube Playlist Filter — hardened singleton (MV3)
(() => {
  if (window.__YTPF_INIT) {
    console.log("[YTPF] another instance detected; skipping init");
    return;
  }
  window.__YTPF_INIT = true;
  console.log("[YTPF] init");

  const ROOT_ID = "ytpfilter-root";
  const BAR_ID = "ytpfilter-bar-main";

  const SELECTORS = {
    playlistHeader: "ytd-playlist-header-renderer",
    playlistList: "ytd-playlist-video-list-renderer",
    playlistItems: "ytd-playlist-video-renderer",
    itemTitle: "a#video-title",
    itemChannel: "ytd-channel-name a",
    itemDurationBadge: "ytd-thumbnail-overlay-time-status-renderer span",
    watchedBadge: "ytd-badge-supported-renderer",
    resumeOverlay: "ytd-thumbnail-overlay-resume-playback-renderer",
  };

  const CLASS = { bar: "ytpfilter-bar", hidden: "ytpfilter-hidden" };
  const WATCHED_FILTER = { ALL: "all", UNWATCHED: "unwatched", WATCHED: "watched" };
  const SORT = { NONE:"none", DUR_ASC:"dur_asc", DUR_DESC:"dur_desc", TITLE_ASC:"title_asc", TITLE_DESC:"title_desc", CHANNEL_ASC:"channel_asc" };

  let state = {
    q:"", minSec:null, maxSec:null,
    watched:WATCHED_FILTER.ALL, sort:SORT.NONE,
    playlistId:null, floating:false, pos:{ x: 16, y: 16 }
  };

  let observer = null;
  let reapplyQueued = false;
  let suppressMutations = false;

  const debounce = (fn, ms=200) => { let t; return (...a)=>{ clearTimeout(t); t=setTimeout(()=>fn(...a), ms); }; };
  const parseFlexibleDuration = (s) => {
    if (!s) return null; s=s.trim().toLowerCase(); if (!s) return null;
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) { const p=s.split(":").map(Number); return p.length===2? p[0]*60+p[1] : p[0]*3600+p[1]*60+p[2]; }
    let total=0, matched=false, m; const re=/(\d+(?:\.\d+)?)(h|m|s)\b/g;
    while ((m=re.exec(s))) { matched=true; const v=parseFloat(m[1]); total += m[2]==="h"? v*3600 : m[2]==="m"? v*60 : v; }
    if (matched) return Math.round(total);
    if (/^\d+$/.test(s)) return parseInt(s,10);
    return null;
  };
  const parseBadgeToSeconds = (t)=> t && /^\d{1,2}:\d{2}(:\d{2})?$/.test(t.trim()) ? parseFlexibleDuration(t) : null;
  const humanize=(sec)=>{ if(sec==null)return""; const h=Math.floor(sec/3600), m=Math.floor((sec%3600)/60), s=sec%60; return h>0?`${h}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`:`${m}:${String(s).padStart(2,"0")}`; };
  const isPlaylistUrl=(u=location.href)=>{ try{ const url=new URL(u, location.origin); return url.pathname==="/playlist" && url.searchParams.has("list"); }catch{return false;} };
  const getPlaylistId=()=>{ try{ return new URL(location.href).searchParams.get("list"); } catch{ return null; } };
  const rectWidth = (el) => { const cs=getComputedStyle(el); return el.offsetWidth + parseFloat(cs.marginLeft) + parseFloat(cs.marginRight); };
  const clamp = (v,min,max)=> Math.max(min, Math.min(max, v));

  const storageKey = (id) => `ytpfilter:${id}`;
  const saveState=()=>{
    if(!state.playlistId) return;
    localStorage.setItem(storageKey(state.playlistId), JSON.stringify({
      q:state.q, minSec:state.minSec, maxSec:state.maxSec,
      watched:state.watched, sort:state.sort,
      floating:state.floating, pos:state.pos
    }));
  };
  const loadState=()=>{
    state.playlistId=getPlaylistId();
    if(!state.playlistId) return;
    const raw=localStorage.getItem(storageKey(state.playlistId)); if(!raw) return;
    try{
      const p=JSON.parse(raw);
      state.q=p.q??""; state.minSec=p.minSec??null; state.maxSec=p.maxSec??null;
      state.watched=p.watched??WATCHED_FILTER.ALL; state.sort=p.sort??SORT.NONE;
      state.floating=!!p.floating; state.pos = p.pos || state.pos;
    }catch{}
  };

  const waitFor=(sel,{root=document,timeout=15000}={})=> new Promise((res,rej)=>{
    const f=root.querySelector(sel); if(f) return res(f);
    const obs=new MutationObserver(()=>{ const el=root.querySelector(sel); if(el){ obs.disconnect(); res(el);} });
    obs.observe(root,{childList:true,subtree:true});
    if(timeout){ setTimeout(()=>{ obs.disconnect(); rej(new Error("timeout")) }, timeout); }
  });

  const getAllItems=()=> Array.from(document.querySelectorAll(SELECTORS.playlistItems));
  const isWatchedByDom=(el)=>{ for (const b of el.querySelectorAll(SELECTORS.watchedBadge)){ if((b.textContent||"").trim().toLowerCase()==="watched") return true; } return !!el.querySelector(SELECTORS.resumeOverlay); };
  const extractItemData=(el)=>{ if(!el.dataset.ytpInit){ const a=el.querySelector(SELECTORS.itemTitle); const title=(a?.textContent||"").trim(); const url=a?.href||""; const channel=(el.querySelector(SELECTORS.itemChannel)?.textContent||"").trim(); const badge=(el.querySelector(SELECTORS.itemDurationBadge)?.textContent||"").trim(); const dur=parseBadgeToSeconds(badge); const watched=isWatchedByDom(el);
      el.dataset.ytpTitle=title.toLowerCase(); el.dataset.ytpChannel=channel.toLowerCase(); el.dataset.ytpUrl=url; el.dataset.ytpDuration=dur!=null?String(dur):""; el.dataset.ytpWatched=watched?"1":"0"; el.dataset.ytpInit="1"; }
    return { title: el.dataset.ytpTitle||"", channel: el.dataset.ytpChannel||"", url: el.dataset.ytpUrl||"", durationSec: el.dataset.ytpDuration?parseInt(el.dataset.ytpDuration,10):null, watched: el.dataset.ytpWatched==="1" };
  };

  const ensureRoot = () => {
    let root = document.getElementById(ROOT_ID);
    if (!root) {
      root = document.createElement("div");
      root.id = ROOT_ID;
      // display contents so it doesn't interfere with layout when docked
      root.style.display = "contents";
      document.body.appendChild(root);
    }
    return root;
  };

  const createBar=()=>{
    const bar=document.createElement("div");
    bar.id = BAR_ID;
    bar.className=CLASS.bar;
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
        <button id="ytpfilter-export" class="ytpfilter-btn" title="Export visible to CSV">Export CSV</button>
        <button id="ytpfilter-clear" class="ytpfilter-btn" title="Clear filters">Clear</button>
        <span id="ytpfilter-count" class="ytpfilter-count" aria-live="polite"></span>
      </div>
      <div class="ytpfilter-hint">
        Tip: duration accepts <code>mm:ss</code>, <code>hh:mm:ss</code>, or <code>10m</code>, <code>90s</code>, <code>1h 5m</code>. • Double‑click the badge to reset position.
      </div>
    `;
    return bar;
  };

  const applyFloatingMode = (bar) => {
    const badge = bar.querySelector("#ytpfilter-modebadge");
    if (state.floating) {
      const vw = window.innerWidth, vh = window.innerHeight;
      const width = Math.min(rectWidth(bar), vw);
      const height = bar.offsetHeight || 120;
      state.pos.x = clamp(state.pos.x ?? 16, 0, vw - width);
      state.pos.y = clamp(state.pos.y ?? 16, 0, vh - height);
      bar.classList.add("floating");
      bar.style.top = `${state.pos.y}px`;
      bar.style.left = `${state.pos.x}px`;
      badge.textContent = "Floating";
    } else {
      bar.classList.remove("floating");
      bar.style.top = "";
      bar.style.left = "";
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
    qEl.value=state.q||"";
    if(state.minSec!=null) minEl.value=humanize(state.minSec);
    if(state.maxSec!=null) maxEl.value=humanize(state.maxSec);
    watchedEl.value=state.watched;
    sortEl.value=state.sort;
    const debouncedApply=debounce(applyFiltersAndSort,120);
    qEl.addEventListener("input",()=>{ state.q=qEl.value.trim(); saveState(); debouncedApply(); });
    const onDurChange=()=>{ const mi=minEl.value.trim(), ma=maxEl.value.trim(); state.minSec=mi?parseFlexibleDuration(mi):null; state.maxSec=ma?parseFlexibleDuration(ma):null; saveState(); debouncedApply(); };
    minEl.addEventListener("input", onDurChange);
    maxEl.addEventListener("input", onDurChange);
    watchedEl.addEventListener("change",()=>{ state.watched=watchedEl.value; saveState(); debouncedApply(); });
    sortEl.addEventListener("change",()=>{ state.sort=sortEl.value; saveState(); applySortOnly(); });
    bar.querySelector("#ytpfilter-clear").addEventListener("click",()=>{
      state.q=""; state.minSec=null; state.maxSec=null; state.watched=WATCHED_FILTER.ALL; state.sort=SORT.NONE;
      qEl.value=""; minEl.value=""; maxEl.value=""; watchedEl.value=state.watched; sortEl.value=state.sort; saveState(); applyFiltersAndSort();
    });
    bar.querySelector("#ytpfilter-export").addEventListener("click", exportVisibleCsv);
    applyFloatingMode(bar);
    makeDraggable(bar);
  };

  const placeRoot = () => {
    const root = ensureRoot();
    const header = document.querySelector(SELECTORS.playlistHeader);
    // move the root (and thus our single bar) under the header
    if (header && header.parentElement) {
      header.after(root);
    } else {
      const primary = document.querySelector("#primary") || document.body;
      primary.prepend(root);
    }
  };

  const ensureSingleBar = () => {
    const root = ensureRoot();
    let bar = document.getElementById(BAR_ID);
    const allBars = Array.from(document.querySelectorAll(`.${CLASS.bar}`));
    // If there are other bars (old versions), remove them
    for (const el of allBars) {
      if (el.id !== BAR_ID) el.remove();
    }
    if (!bar) {
      bar = createBar();
      root.appendChild(bar);
    } else if (bar.parentElement !== root) {
      root.appendChild(bar);
    }
    wireBar(bar);
    return bar;
  };

  const applyFilters=()=>{
    if(reapplyQueued) return; reapplyQueued=true;
    requestAnimationFrame(()=>{
      reapplyQueued=false;
      const terms=(state.q||"").toLowerCase().split(/\s+/).filter(Boolean);
      const minS=state.minSec, maxS=state.maxSec, watchedSetting=state.watched;
      const items=getAllItems(); let visible=0;
      const inactive=terms.length===0 && minS==null && maxS==null && watchedSetting=== WATCHED_FILTER.ALL;
      for(const el of items){
        if(inactive){ el.classList.remove(CLASS.hidden); visible++; continue; }
        const d=extractItemData(el);
        let textOk=true;
        if(terms.length){ const hay=`${d.title} ${d.channel}`; for(const t of terms){ if(!hay.includes(t)){ textOk=false; break; } } }
        let durOk=true;
        if(minS!=null){ if(d.durationSec==null || d.durationSec<minS) durOk=false; }
        if(durOk && maxS!=null){ if(d.durationSec==null || d.durationSec>maxS) durOk=false; }
        let watchedOk=true;
        if(watchedSetting===WATCHED_FILTER.UNWATCHED && d.watched) watchedOk=false;
        if(watchedSetting===WATCHED_FILTER.WATCHED && !d.watched) watchedOk=false;
        if(textOk && durOk && watchedOk){ el.classList.remove(CLASS.hidden); visible++; } else { el.classList.add(CLASS.hidden); }
      }
      const countEl=document.querySelector("#ytpfilter-count"); if(countEl) countEl.textContent=`Showing ${visible} / ${items.length}`;
    });
  };

  const applySortOnly=()=>{
    const container=document.querySelector(`${SELECTORS.playlistList} #contents`)||document.querySelector(SELECTORS.playlistList); if(!container) return;
    const items=getAllItems();
    const arr=items.map((el,idx)=>{ const d=extractItemData(el); return {el, idx, title:d.title, channel:d.channel, durationSec:d.durationSec, hidden:el.classList.contains(CLASS.hidden)}; });
    if(state.sort===SORT.NONE) return;
    suppressMutations = true;
    arr.sort((a,b)=>{
      if(a.hidden!==b.hidden) return a.hidden?1:-1;
      switch(state.sort){
        case SORT.DUR_ASC: { const da=a.durationSec??Infinity, db=b.durationSec??Infinity; return da!==db?da-db:a.idx-b.idx; }
        case SORT.DUR_DESC:{ const da=a.durationSec??-1, db=b.durationSec??-1; return da!==db?db-da:a.idx-b.idx; }
        case SORT.TITLE_ASC: return a.title!==b.title? a.title.localeCompare(b.title) : a.idx-b.idx;
        case SORT.TITLE_DESC:return a.title!==b.title? b.title.localeCompare(a.title) : a.idx-b.idx;
        case SORT.CHANNEL_ASC:return a.channel!==b.channel? a.channel.localeCompare(b.channel) : a.idx-b.idx;
        default: return a.idx-b.idx;
      }
    });
    const frag=document.createDocumentFragment(); for(const {el} of arr) frag.appendChild(el); container.appendChild(frag);
    setTimeout(()=>{ suppressMutations = false; }, 0);
  };

  const applyFiltersAndSort=()=>{ applyFilters(); requestAnimationFrame(applySortOnly); };

  const exportVisibleCsv=()=>{
    const rows=[["Title","Channel","Duration","URL"]];
    for(const el of getAllItems()){ if(el.classList.contains(CLASS.hidden)) continue;
      const d=extractItemData(el);
      const title=(el.querySelector(SELECTORS.itemTitle)?.textContent||"").trim();
      const channel=(el.querySelector(SELECTORS.itemChannel)?.textContent||"").trim();
      const url=el.querySelector(SELECTORS.itemTitle)?.href || d.url || "";
      const dur=d.durationSec!=null? humanize(d.durationSec) : "";
      rows.push([title,channel,dur,url]);
    }
    const csv=rows.map(r=>r.map(c=>{ const s=String(c??""); return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s; }).join(",")).join("\n");
    const blob=new Blob([csv],{type:"text/csv;charset=utf-8"}); const url=URL.createObjectURL(blob);
    const a=document.createElement("a"); a.href=url; a.download=`playlist-visible-${new Date().toISOString().replace(/[:.]/g,"-")}.csv`; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  };

  const setupListObserver=async()=>{
    const list=await waitFor(SELECTORS.playlistList).catch(()=>null); if(!list) return;
    if(observer) observer.disconnect();
    observer=new MutationObserver((muts)=>{
      if (suppressMutations) return;
      let relevant=false;
      for(const m of muts){
        if(m.addedNodes?.length || m.removedNodes?.length){ relevant=true;
          m.addedNodes.forEach(n=>{ if(n.nodeType===1 && n.matches?.(SELECTORS.playlistItems)) extractItemData(n); });
        }
      }
      if(relevant) applyFiltersAndSort();
    });
    observer.observe(list,{childList:true,subtree:true});
  };

  const mount = () => {
    placeRoot();
    ensureSingleBar();
    setupListObserver();
    applyFiltersAndSort();
  };

  const tryMountOnPlaylist=()=>{
    if(!isPlaylistUrl()) return;
    mount();
  };

  // Run once now
  tryMountOnPlaylist();

  // Watch SPA navigation
  window.addEventListener("yt-navigate-finish", tryMountOnPlaylist, { passive: true });
  window.addEventListener("yt-page-data-updated", tryMountOnPlaylist, { passive: true });

  // Periodic watchdog to remove any stray duplicates that might appear
  setInterval(() => {
    const bars = Array.from(document.querySelectorAll(`.${CLASS.bar}`));
    for (const el of bars) {
      if (el.id !== BAR_ID) el.remove();
    }
    const root = document.getElementById(ROOT_ID);
    if (root) {
      const bar = document.getElementById(BAR_ID);
      if (bar && bar.parentElement !== root) root.appendChild(bar);
    }
  }, 2000);
})();