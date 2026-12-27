"use strict";
/* Our Deen — bilingual Islamic learning game. Progress saved in localStorage. */
const LS_KEY = "ourdeen-v2";
let BANK = null;
let BOOKS = [];           // Boighar book quizzes (books.json)
let bookBoard = null;     // per-book leaderboard cache {slug, rows}
let currentSeries = null; // series slug shown on the series page (view="series")
let remoteQuizCache = {}; // slug -> {sections, questions} fetched from Boighar API
let booksLoading = true;  // dynamic catalogue fetch pending (skeleton, no stale list)
let bookSearch = "", bookSort = "new", bookPublisher = "", bookWriter = "";
const BOIGHAR_API = "https://our-boighar-api.towfiqulislam1010.workers.dev";
let S = loadState();
let view = "path";           // path | daily | progress | about
let session = null;          // active lesson/daily/final session
let confirmReset = false;

function loadState(){
  try{
    const s = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
    return Object.assign({xp:0, stars:{}, done:{}, streak:0, best:0, lastDay:null, dailyDay:null,
      days:[], lang:"en", sound:true, finalBest:0, champion:false, name:"", bookBest:{}, bookDone:{}, bookSectionDone:{}, goalDay:null, freezeUsedWeek:null, mistakesQ:[]}, s);
  }catch(e){ return {xp:0,stars:{},done:{},streak:0,best:0,lastDay:null,dailyDay:null,days:[],lang:"en",sound:true,finalBest:0,champion:false,name:"",bookBest:{},bookDone:{},bookSectionDone:{},goalDay:null,freezeUsedWeek:null,mistakesQ:[]}; }
}
function save(){ localStorage.setItem(LS_KEY, JSON.stringify(S)); }
function L(){ return S.lang; }
function t(en,bn){ return L()==="bn" ? bn : en; }
function bnDigits(s){ return String(s).replace(/[0-9]/g, d => "০১২৩৪৫৬৭৮৯"[+d]); }
function num(n){ return L()==="bn" ? bnDigits(n) : String(n); }
function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function today(){ const {y,m,d}=dhakaDate(); return y+"-"+String(m).padStart(2,"0")+"-"+String(d).padStart(2,"0"); }
function dayDiff(a,b){ return Math.round((new Date(b)-new Date(a))/86400000); }
function weekKeyOf(ds){
  const d=new Date(ds+"T00:00:00Z"), th=new Date(d);
  th.setUTCDate(th.getUTCDate()+4-((th.getUTCDay()+6)%7));
  const y=th.getUTCFullYear();
  const wk=Math.ceil(((th-new Date(Date.UTC(y,0,1)))/86400000+1)/7);
  return y+"-W"+String(wk).padStart(2,"0");
}
/* Pure streak step: one lesson/book quiz/Daily per Dhaka day keeps the streak;
   one missed day per week is forgiven by an automatic streak freeze. */
function streakStep(s, td){
  let streak=s.streak||0, best=s.best||0, lastDay=s.lastDay||null, freezeUsedWeek=s.freezeUsedWeek||null, usedFreeze=false;
  if(lastDay!==td){
    const diff = lastDay ? dayDiff(lastDay, td) : null;
    if(diff===1) streak+=1;
    else if(diff===2 && freezeUsedWeek!==weekKeyOf(td)){ streak+=1; freezeUsedWeek=weekKeyOf(td); usedFreeze=true; }
    else streak=1;
    lastDay=td;
  }
  best=Math.max(best, streak);
  return {streak, best, lastDay, goalDay:td, freezeUsedWeek, usedFreeze};
}
function touchStreak(){
  const td=today();
  const r=streakStep(S, td);
  const {usedFreeze, ...rest}=r;
  Object.assign(S, rest);
  if(session && usedFreeze) session.usedFreeze=true;
  if(!S.days.includes(td)) S.days.push(td);
  save();
}
function freezeAvailable(){ return S.freezeUsedWeek!==weekKeyOf(today()); }
function displayStreak(){
  if(!S.lastDay) return 0;
  const d=dayDiff(S.lastDay, today());
  if(d<=1) return S.streak;
  if(d===2 && freezeAvailable()) return S.streak;
  return 0;
}
function goalDoneToday(){ return S.goalDay===today(); }

/* ---------- review-mistakes queue ---------- */
const MISTAKE_CAP=100;
function refKey(r){ return r ? (r.k==="l" ? "l:"+r.id+":"+r.i : r.k==="b" ? "b:"+r.slug+":"+r.i : "f:"+r.i) : ""; }
function queueAdd(ref){
  if(!ref) return;
  const k=refKey(ref);
  S.mistakesQ=S.mistakesQ.filter(r=>refKey(r)!==k);
  S.mistakesQ.push(ref);
  if(S.mistakesQ.length>MISTAKE_CAP) S.mistakesQ=S.mistakesQ.slice(-MISTAKE_CAP);
}
function queueRemove(ref){
  if(!ref) return;
  const k=refKey(ref);
  S.mistakesQ=S.mistakesQ.filter(r=>refKey(r)!==k);
}
function resolveRef(ref){
  if(!ref||!BANK) return null;
  if(ref.k==="l"){ const l=lessonById(ref.id); const q=l&&l.questions[ref.i]; return q?{q,lesson:l,ref}:null; }
  if(ref.k==="b"){ const b=bookBySlug(ref.slug); if(!b) return null;
    const rq=b.remoteQuiz && remoteQuizCache[b.slug];
    const q=b.remoteQuiz ? (rq&&rq.questions.find(x=>x.index===ref.i)) : b.questions[ref.i];
    return q?{q:adaptBookQ(b,q),lesson:null,book:b,ref}:null; }
  if(ref.k==="f"){ const q=BANK.finalQuiz[ref.i]; return q?{q,lesson:null,ref}:null; }
  return null;
}
function curRef(){
  if(!session) return null;
  if(session.mode==="lesson") return {k:"l",id:session.lesson.id,i:session.idx};
  if(session.mode==="book"){ const it=session.items&&session.items[session.idx]; return (it&&it.ref)||{k:"b",slug:session.book.slug,i:session.idx}; }
  if(session.mode==="final") return {k:"f",i:session.idx};
  const it=session.items&&session.items[session.idx];
  return (it&&it.ref)||null;
}
function startReview(){
  const items=[];
  // Keep refs we cannot resolve yet (remote book quiz not fetched this
  // session) — dropping them would erase the learner's queue.
  for(const ref of S.mistakesQ){ if(items.length>=10) break; const r=resolveRef(ref); if(r) items.push(r); }
  save();
  if(!items.length){ render(); return; }
  session={mode:"review", items, stage:"q", idx:0, hearts:Infinity, correct:0, mistakes:[], sel:null, checked:false, match:null, order:null};
  render();
}
function shuffle(a){ a=a.slice(); for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }

/* ---------- sound (WebAudio chimes only, no music) ---------- */
let AC=null;
function tone(freq, t0, dur, vol){
  if(!S.sound) return;
  try{
    AC = AC || new (window.AudioContext||window.webkitAudioContext)();
    const o=AC.createOscillator(), g=AC.createGain();
    o.type="sine"; o.frequency.value=freq;
    g.gain.setValueAtTime(0.0001, AC.currentTime+t0);
    g.gain.exponentialRampToValueAtTime(vol||0.16, AC.currentTime+t0+0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, AC.currentTime+t0+dur);
    o.connect(g); g.connect(AC.destination); o.start(AC.currentTime+t0); o.stop(AC.currentTime+t0+dur+0.05);
  }catch(e){}
}
const sfx = {
  good(){ tone(659,0,.18); tone(880,.09,.22); },
  bad(){ tone(196,0,.25,.12); },
  win(){ tone(523,0,.2); tone(659,.12,.2); tone(784,.24,.3); }
};

/* ---------- icons ---------- */
const LANTERN = `<svg class="noor" width="72" height="92" viewBox="0 0 64 84" aria-hidden="true"><rect x="24" y="2" width="16" height="6" rx="2" fill="#c9a227"/><path d="M20 10h24l5 40c0 8-9 13-17 13S15 58 15 50z" fill="#0e7a5f" stroke="#c9a227" stroke-width="2"/><circle cx="32" cy="36" r="10" fill="#ffd968"/><path d="M32 28c3 4 3 8 0 12-3-4-3-8 0-12z" fill="#fff3c4"/><rect x="22" y="66" width="20" height="5" rx="2" fill="#c9a227"/><path d="M18 78h28" stroke="#c9a227" stroke-width="3" stroke-linecap="round"/></svg>`;
const ICON = {
  path:`<svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 20c6 0 4-6 8-6s2-6 8-6"/><circle cx="4" cy="20" r="1.6" fill="currentColor"/><circle cx="20" cy="8" r="1.6" fill="currentColor"/></svg>`,
  daily:`<svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>`,
  prog:`<svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/></svg>`,
  about:`<svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19a2 2 0 0 1 2-2h13"/></svg>`,
  flame:`<svg width="14" height="14" viewBox="0 0 24 24" fill="#ffd968"><path d="M12 2c1 4-3 5-3 9a3 3 0 0 0 6 0c0-1-.5-2-1-3 2 1 4 3.5 4 7a6 6 0 0 1-12 0c0-5 5-7 6-13z"/></svg>`,
  star:`<svg width="14" height="14" viewBox="0 0 24 24" fill="#ffd968"><path d="M12 2l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.3 5.9 20.6l1.4-6.8L2.2 9.1l6.9-.8z"/></svg>`,
  check:`<svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M4 12.5l5 5L20 6.5"/></svg>`,
  cross:`<svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M5 5l14 14M19 5L5 19"/></svg>`,
  lock:`<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`,
  book:`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19a2 2 0 0 1 2-2h13"/></svg>`
};

/* ---------- data helpers ---------- */
function lessons(){ return BANK.lessons; }
function lessonById(id){ return lessons().find(l=>l.id===id); }
function isUnlocked(idx){ return idx===0 || !!S.done[lessons()[idx-1].id]; }
function doneCount(){ return lessons().filter(l=>S.done[l.id]).length; }
function starTotal(){ return Object.values(S.stars).reduce((a,b)=>a+b,0); }

/* ---------- optional Google sign-in + leaderboards (Firebase) ---------- */
const FIREBASE_CONFIG = {apiKey:"AIzaSyBVv5hA-GZyrebWuu4tnaqW0ss7H9HTx_0",authDomain:"our-deen-1fdca.firebaseapp.com",projectId:"our-deen-1fdca",storageBucket:"our-deen-1fdca.firebasestorage.app",messagingSenderId:"560704414613",appId:"1:560704414613:web:81343573c76db09c820c9c"};
let USER=null, DB=null, authBusy=false;
let boardTab="d", boardData=null, boardLoading=false;
const G_SVG=`<svg width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>`;
function dhakaDate(){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  const [y,m,d]=parts.split("-").map(Number);
  return {y,m,d, date:new Date(Date.UTC(y,m-1,d))};
}
function periodKeys(){
  const {y,m,d,date}=dhakaDate();
  const pad=n=>String(n).padStart(2,"0");
  const day=`d-${y}-${pad(m)}-${pad(d)}`;
  const th=new Date(date); th.setUTCDate(th.getUTCDate()+4-((th.getUTCDay()+6)%7));
  const wkYear=th.getUTCFullYear();
  const wk=Math.ceil(((th-new Date(Date.UTC(wkYear,0,1)))/86400000+1)/7);
  return {d:day, w:`w-${wkYear}-W${pad(wk)}`, m:`m-${y}-${pad(m)}`, y:`y-${y}`, all:"all"};
}
function initFirebase(){
  try{
    if(typeof firebase==="undefined" || FIREBASE_CONFIG.apiKey.startsWith("__")) return;
    firebase.initializeApp(FIREBASE_CONFIG);
    DB=firebase.firestore();
    firebase.auth().getRedirectResult().catch(err=>{
      if(err && err.code && err.code!=="auth/no-auth-event") alert(t("Sign-in did not complete. Please try again.","সাইন ইন সম্পন্ন হয়নি। আবার চেষ্টা করুন।"));
    });
    firebase.auth().onAuthStateChanged(u=>{
      USER = u ? {uid:u.uid, name:u.displayName||"Learner", photo:u.photoURL||""} : null;
      if(USER) linkGuestXP();
      if(!session) render();
    });
  }catch(e){}
}
function signIn(){
  if(authBusy) return; authBusy=true;
  const prov=new firebase.auth.GoogleAuthProvider();
  const auth=firebase.auth();
  let settled=false;
  const finish=()=>{ settled=true; authBusy=false; };
  // Watchdog: if the popup never opens, the promise can hang silently.
  // If the page still has focus after 15s (no popup took it), fall back to redirect.
  setTimeout(()=>{
    if(settled || !document.hasFocus()) return;
    finish();
    auth.signInWithRedirect(prov).catch(()=>{});
  }, 15000);
  auth.signInWithPopup(prov).then(finish).catch(err=>{
    finish();
    if(err && (err.code==="auth/popup-blocked"||err.code==="auth/cancelled-popup-request")) auth.signInWithRedirect(prov);
    else if(err && err.code!=="auth/popup-closed-by-user") alert(t("Sign-in did not complete. Please try again.","সাইন ইন সম্পন্ন হয়নি। আবার চেষ্টা করুন।"));
  });
}
function signOut(){ firebase.auth().signOut().then(()=>{ boardData=null; render(); }); }
function linkGuestXP(){
  const flag="ourdeen-linked-"+USER.uid;
  if(localStorage.getItem(flag)) { pullUserDoc(); return; }
  localStorage.setItem(flag,"1");
  if(S.xp>0) awardXP(S.xp);
  pullUserDoc();
}
let userPulled=false;
function pullUserDoc(){
  if(!USER||!DB||userPulled) return;
  userPulled=true;
  DB.collection("users").doc(USER.uid).get().then(doc=>{
    if(!doc.exists){ syncUserDoc(0); return; }
    const d=doc.data()||{};
    if((d.best||0)>S.best) S.best=d.best;
    if(d.lastDay && (!S.lastDay || d.lastDay>S.lastDay)){
      S.lastDay=d.lastDay; S.streak=d.streak||S.streak;
      S.goalDay=d.goalDay||S.goalDay;
      if(d.freezeUsedWeek) S.freezeUsedWeek=d.freezeUsedWeek;
    }
    if(Array.isArray(d.mistakesQ)){
      const have=new Set(S.mistakesQ.map(refKey));
      d.mistakesQ.forEach(r=>{ if(r&&!have.has(refKey(r))) S.mistakesQ.push(r); });
      S.mistakesQ=S.mistakesQ.slice(-MISTAKE_CAP);
    }
    save(); syncUserDoc(0);
    if(!session&&BANK) render();
  }).catch(()=>{});
}
function syncUserDoc(add){
  if(!USER||!DB) return;
  const doc={
    name:USER.name, photo:USER.photo,
    totalXP: firebase.firestore.FieldValue.increment(add||0),
    lessons: doneCount(), champion: !!S.champion,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  };
  if(S.lastDay){ doc.streak=S.streak; doc.best=S.best; doc.lastDay=S.lastDay;
    doc.goalDay=S.goalDay; doc.freezeUsedWeek=S.freezeUsedWeek; }
  if(S.mistakesQ.length||userPulled) doc.mistakesQ=S.mistakesQ.slice(-MISTAKE_CAP);
  DB.collection("users").doc(USER.uid).set(doc,{merge:true}).catch(()=>{});
}
function awardXP(n){
  if(!USER||!DB||!n||n<=0) return;
  const keys=periodKeys();
  const batch=DB.batch();
  ["d","w","m","y","all"].forEach(k=>{
    batch.set(DB.collection("boards").doc(keys[k]).collection("entries").doc(USER.uid),{
      name:USER.name, photo:USER.photo,
      xp: firebase.firestore.FieldValue.increment(n),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    },{merge:true});
  });
  batch.commit().catch(()=>{});
  syncUserDoc(n);
}
function loadBoard(){
  if(!DB||boardLoading) return;
  boardLoading=true;
  const key=periodKeys()[boardTab];
  DB.collection("boards").doc(key).collection("entries").orderBy("xp","desc").limit(50).get()
    .then(snap=>{ boardData=snap.docs.map(doc=>({uid:doc.id,...doc.data()})); boardLoading=false; if(view==="boards"&&!session) render(); })
    .catch(()=>{ boardData=[]; boardLoading=false; if(view==="boards"&&!session) render(); });
}
function authHTML(){
  if(!DB) return "";
  if(USER){
    const initial=esc(((USER.name||"").trim().charAt(0)||"U").toUpperCase());
    return `<button class="avatarbtn" onclick="go('progress')" aria-label="${t("Your account","আপনার অ্যাকাউন্ট")}" title="${esc(USER.name||"")}">${USER.photo?`<img class="avatar" src="${esc(USER.photo)}" alt="">`:`<span class="avatarinit">${initial}</span>`}</button>`;
  }
  return `<button class="authbtn" onclick="signIn()">${G_SVG}${t("Sign in","সাইন ইন")}</button>`;
}
function boardsHTML(){
  const tabs=[["d",t("Daily","দৈনিক")],["w",t("Weekly","সাপ্তাহিক")],["m",t("Monthly","মাসিক")],["y",t("Yearly","বার্ষিক")],["all",t("All-time","সর্বকালের")]];
  let h=`<div class="card"><h2>${t("Leaderboards","লিডারবোর্ড")}</h2>
  <p class="small">${t("Best learners by XP. Days and weeks follow Bangladesh time. Sign in with Google to appear here — lessons stay free for guests.","XP অনুযায়ী সেরা শিক্ষার্থীরা। দিন ও সপ্তাহ বাংলাদেশের সময় অনুযায়ী। এখানে নাম তুলতে Google দিয়ে সাইন ইন করুন — পাঠগুলো অতিথিদের জন্যও ফ্রি।")}</p>
  <div class="boardtabs">${tabs.map(([k,lb])=>`<button class="${boardTab===k?"on":""}" onclick="boardTab='${k}';boardData=null;loadBoard();render()">${lb}</button>`).join("")}</div>`;
  if(!DB){ h+=`<p>${t("Leaderboards are not available right now.","লিডারবোর্ড এখন পাওয়া যাচ্ছে না।")}</p></div>`; return h; }
  if(boardData===null){ h+=`<p class="center">${t("Loading…","লোড হচ্ছে…")}</p></div>`; return h; }
  if(!boardData.length) h+=`<p class="center">${t("No scores yet for this period. Be the first!","এই সময়ে এখনো কোনো স্কোর নেই। প্রথম হোন!")}</p>`;
  h+=boardData.map((e,i)=>`<div class="brow ${USER&&e.uid===USER.uid?"me":""}"><span class="rk ${i<3?"top":""}">${num(i+1)}</span>${e.photo?`<img class="avatar" src="${esc(e.photo)}" alt="">`:""}<span class="nm">${esc(e.name||"Learner")}${USER&&e.uid===USER.uid?" ("+t("you","আপনি")+")":""}</span><span class="xpv">${num(e.xp||0)} XP</span></div>`).join("");
  if(!USER) h+=`<div style="margin-top:12px"><button class="gbtn" onclick="signIn()">${G_SVG}${t("Sign in with Google to join","যোগ দিতে Google দিয়ে সাইন ইন করুন")}</button></div>`;
  h+=`</div>`;
  return h;
}

/* ---------- rendering ---------- */
const app = document.getElementById("app");
function headerHTML(){
  return `<header class="top ${!DB?"noauth":USER?"signed":"guest"}"><div class="toprow">
    <div class="logo"><svg width="25" height="33" viewBox="0 0 64 84"><rect x="24" y="2" width="16" height="6" rx="2" fill="#c9a227"/><path d="M20 10h24l5 40c0 8-9 13-17 13S15 58 15 50z" fill="#0e7a5f" stroke="#c9a227" stroke-width="2"/><circle cx="32" cy="36" r="10" fill="#ffd968"/><rect x="22" y="66" width="20" height="5" rx="2" fill="#c9a227"/></svg>
    <span class="wordmark"><span>Our</span><span>Deen</span></span></div>
    <span class="pill streak" aria-label="${t("Day streak","দিনের ধারাবাহিকতা")}">${ICON.flame}${num(displayStreak())}</span>
      <span class="pill xp" aria-label="XP">${ICON.star}${num(S.xp)}</span>
      <button class="iconbtn" onclick="toggleLang()">${L()==="bn"?"EN":"বাংলা"}</button>
    ${authHTML()}
    </div></header>`;
}
function navHTML(){
  const items=[["path",ICON.path,t("Path","পথ")],["books",ICON.book,t("Books","বই")],["daily",ICON.daily,t("Daily","দৈনিক")],["boards",ICON.prog,t("Ranks","র‌্যাংক")],["progress",ICON.star,t("Progress","অগ্রগতি")]];
  return `<nav class="bottom"><div class="wrap">${items.map(([v,ic,lb])=>`<button class="${view===v||(v==="books"&&view==="series")||(v==="progress"&&view==="about")?"on":""}" onclick="go('${v}')"><span class="navic">${ic}</span><span class="navlb">${lb}</span></button>`).join("")}</div></nav>`;
}
function render(){
  if(session){ renderSession(); return; }
  let h = headerHTML();
  if(view==="path") h += pathHTML();
  else if(view==="books") h += booksHTML();
  else if(view==="series") h += seriesHTML();
  else if(view==="daily") h += dailyHTML();
  else if(view==="boards"){ h += boardsHTML(); if(boardData===null) loadBoard(); }
  else if(view==="progress") h += progressHTML();
  else h += aboutHTML();
  h += navHTML();
  app.innerHTML = h;
  window.scrollTo(0,0);
}
function pathHTML(){
  const dc = doneCount(), total = lessons().length;
  let h = `<div class="hero">${LANTERN}<div>
    <h1>${t("Assalamu alaikum! Noor is ready to guide you.","আসসালামু আলাইকুম! নূর আপনাকে পথ দেখাতে প্রস্তুত।")}</h1>
    <p>${t(`Walk the path through ${num(total)} lessons in ${num(BANK.units.length)} units. Every answer comes with its reference from the Quran or hadith.`,"১০টি ইউনিটে ৫৯টি পাঠের পথ ধরে এগিয়ে যান। প্রতিটি উত্তরের সঙ্গে থাকবে কুরআন বা হাদিসের তথ্যসূত্র।")}</p>
    <p style="margin-top:6px"><b>${num(dc)}/${num(total)}</b> ${t("lessons complete","পাঠ সম্পন্ন")}</p></div></div>
    <p class="note">${t("A beginner learning game. For deeper study, learn from qualified teachers and books.","এটি নতুনদের শেখার খেলা। গভীর পড়াশোনার জন্য যোগ্য শিক্ষক ও বই থেকে শিখুন।")}</p>`;
  h += goalCardHTML() + reviewCardHTML() + installCardHTML();
  BANK.units.forEach(u=>{
    const ul = lessons().filter(l=>l.unit===u.id);
    const ud = ul.filter(l=>S.done[l.id]).length;
    h += `<div class="unit"><div class="unithead u${((u.id-1)%5)+1}"><div class="utext"><span class="unum">${t("Unit","ইউনিট")} ${num(u.id)}</span><h2>${esc(u.title[L()])}</h2></div><span class="cnt">${num(ud)}/${num(ul.length)}</span><div class="ubar2"><i style="width:${ul.length?ud/ul.length*100:0}%"></i></div></div><div class="path">`;
    ul.forEach(l=>{
      const idx = lessons().indexOf(l);
      const done = !!S.done[l.id], un = isUnlocked(idx);
      const st = S.stars[l.id]||0;
      const cur = un && !done && !lessons().slice(0,idx).some(x=>!S.done[x.id]);
      h += `<div class="node ${done?"done":un?"":"locked"} ${cur?"current":""}">
        ${cur?`<span class="startbubble">${t("START","শুরু")}</span>`:""}
        <button ${un?`onclick="startLesson('${l.id}')"`:"disabled"} aria-label="${esc(l.title[L()])}">${done?ICON.check:un?num(l.id.split(".")[1]):ICON.lock}</button>
        <div class="stars">${done?"★".repeat(st)+"☆".repeat(3-st):""}</div>
        <div class="lbl">${esc(l.title[L()])}</div></div>`;
    });
    h += `</div></div>`;
  });
  const finOpen = dc===total;
  h += `<div class="unit"><div class="path"><div class="node finalnode ${finOpen?"":"locked"}" style="transform:none">
    <button ${finOpen?`onclick="startFinal()"`:"disabled"}>${finOpen?ICON.star:ICON.lock}</button>
    <div class="stars">${S.champion?"★★★":""}</div>
    <div class="lbl">${t("Noor Final Quiz","নূর ফাইনাল কুইজ")}<br><span class="small">${finOpen?t("20 questions · score 16+ to become Our Deen Champion","২০টি প্রশ্ন · ১৬+ পেলেই Our Deen Champion"):t(`Finish all ${num(total)} lessons to unlock (${num(dc)}/${num(total)})`,`খুলতে সব ${num(total)}টি পাঠ শেষ করুন (${num(dc)}/${num(total)})`)}</span></div></div></div></div>`;
  return h;
}

/* ---------- Books (Our Boighar quizzes in the learning hub) ---------- */
function bookBySlug(slug){ return BOOKS.find(b=>b.slug===slug); }
function bookQCount(b){ return b.questionCount || (b.questions||[]).length; }
function adaptBookQ(b,q){
  const bi={en:q.q,bn:q.q};
  return {type:"mcq", q:bi, options:{en:q.options,bn:q.options}, answer:q.answer,
    explain:{en:q.explain||"",bn:q.explain||""}, ref:{en:q.ref||"",bn:q.ref||""}, src:b.boigharUrl,
    remote:b.remoteQuiz?{slug:b.slug,index:(q.index!=null?q.index:null),section:q.section||""}:null};
}
/* Remote book quizzes (e.g. the 14-volume Al-Bidayah series) are NOT
   seeded into books.json: questions are fetched from the Our Boighar API
   at runtime (GET /api/quiz/<slug>), answers never ship to the browser
   and each answer is checked server-side (POST /api/quiz/<slug>/check),
   exactly like the Boighar quiz page. A stripped copy (sections +
   questions, no chapter summaries) is kept in the Cache API so a volume
   opened once stays available offline for browsing/Daily; checking an
   answer still needs the network, same as on Boighar. */
function fetchRemoteQuiz(b, cacheFirst){
  if(remoteQuizCache[b.slug]) return Promise.resolve(remoteQuizCache[b.slug]);
  const url = BOIGHAR_API + "/api/quiz/" + encodeURIComponent(b.slug);
  const fromCache = () => ("caches" in window)
    ? caches.open("our-deen-bookquiz-v1").then(c=>c.match(url)).then(r=>r?r.json():null).catch(()=>null)
    : Promise.resolve(null);
  const fromNetwork = () => fetch(url).then(r=>{
      if(!r.ok) throw new Error("HTTP "+r.status);
      return r.json();
    }).then(d=>{
      const slim = {sections:d.sections||[], questions:d.questions||[]};
      if("caches" in window){
        caches.open("our-deen-bookquiz-v1")
          .then(c=>c.put(url, new Response(JSON.stringify(slim),{headers:{"Content-Type":"application/json"}})))
          .catch(()=>{});
      }
      return slim;
    });
  const first = cacheFirst ? fromCache().then(c=>c||fromNetwork())
                           : fromNetwork().catch(()=>fromCache().then(c=>{ if(c) return c; throw new Error("offline"); }));
  return first.then(d=>{ remoteQuizCache[b.slug]=d; return d; });
}
function bookCardHTML(b){
  const best=S.bookBest[b.slug];
  return `<div class="card bookcard">
      <img class="bookcover" src="${esc(b.cover)}" alt="" loading="lazy" onerror="this.style.display='none'">
      <div class="bookmeta"><h3>${esc(b.title[L()]||b.title.bn)}</h3>
      <p class="small">${esc(b.author||"")}${b.publisher?` · ${esc(b.publisher)}`:""}</p>
      <p class="small"><b>${num(bookQCount(b))}</b> ${t("questions","টি প্রশ্ন")}${best!=null?` · ${t("Best","সেরা")}: <b>${num(best)}/${num(bookQCount(b))}</b>`:""}</p>
      <div class="btnrow">
        <button class="btn" onclick="startBookQuiz('${b.slug}')">${best!=null||S.bookDone[b.slug]?t("Play again","আবার খেলুন"):t("Take the quiz","কুইজ দিন")}</button>
        <a class="btn ghost booklink" href="${esc(b.boigharUrl)}" target="_blank" rel="noopener">${t("Read on Boighar","Boighar-এ পড়ুন")}</a>
      </div></div></div>`;
}
function seriesVols(key){ return BOOKS.filter(x=>x.series&&x.series.slug===key)
  .sort((a,c)=>(a.series.order||0)-(c.series.order||0)); }
function openSeriesPage(key){
  currentSeries=key; view="series"; session=null;
  try{ history.pushState(null,"","?series="+encodeURIComponent(key)); }catch(e){}
  render();
}
function closeSeriesPage(){
  currentSeries=null; view="books";
  try{ history.pushState(null,"",location.pathname); }catch(e){}
  render();
}
function seriesHTML(){
  const vols=seriesVols(currentSeries);
  if(!vols.length) return booksHTML();
  const b=vols[0], totalQ=vols.reduce((n,x)=>n+bookQCount(x),0);
  const doneVols=vols.filter(x=>S.bookDone[x.slug]).length;
  let h=`<div style="margin:4px 0 12px"><button class="btn ghost" onclick="closeSeriesPage()">← ${t("Back to Books","বইয়ে ফিরে যান")}</button></div>
  <div class="card bookcard seriescard">
    <img class="bookcover" src="${esc(b.cover)}" alt="" loading="lazy" onerror="this.style.display='none'">
    <div class="bookmeta"><h2 style="margin:0 0 4px">${esc(b.series.title[L()]||b.series.title.bn)}</h2>
    <p class="small">${esc(b.author||"")}</p>
    <p class="small"><b>${num(vols.length)}</b> ${t("volumes","টি খণ্ড")} · <b>${num(totalQ)}</b> ${t("questions","টি প্রশ্ন")}${doneVols?` · ${t("started","শুরু করেছেন")} ${num(doneVols)}/${num(vols.length)}`:""}</p>
    <div class="btnrow"><a class="btn ghost booklink" href="${esc(b.series.boigharUrl||b.boigharUrl)}" target="_blank" rel="noopener">${t("Series profile on Boighar","Boighar-এ সিরিজ প্রোফাইল")}</a></div>
    </div></div>`;
  h+=vols.map(bookCardHTML).join("");
  return h;
}

/* Dynamic Books: merge seed books.json with Boighar dynamic catalogue.
   Every published book with a quiz appears automatically; removed books
   disappear. Publisher/writer from catalogue fields, else Boighar maps. */
const BOIGHAR_SITE = "https://mdtowfiqul.github.io/our-boighar";
function mergeDynamicBooks(seed, dynamic, pubMap, writerMap){
  const removed = new Set((dynamic&&dynamic.removed_slugs)||[]);
  const bySlug = new Map();
  (seed||[]).forEach(b=>{ if(!removed.has(b.slug)) bySlug.set(b.slug, Object.assign({addedAt:0}, b)); });
  ((dynamic&&dynamic.books)||[]).forEach(b=>{
    if(!b.slug) return;
    if(b.removed || removed.has(b.slug)){ bySlug.delete(b.slug); return; }
    if(!(b.quiz_count>0)) { bySlug.delete(b.slug); return; }
    const prev = bySlug.get(b.slug)||{};
    let publisher = b.publisher || prev.publisher || "";
    if(!publisher && pubMap){
      if(typeof pubMap[b.slug]==="string") publisher=pubMap[b.slug];
      else if(pubMap[b.slug]&&pubMap[b.slug].publisher) publisher=pubMap[b.slug].publisher;
      else for(const name in pubMap){ const v=pubMap[name];
        if(Array.isArray(v)&&v.includes(b.slug)) publisher=name;
        else if(v&&typeof v==="object"&&(v.slugs||[]).includes(b.slug)) publisher=name; }
    }
    let writer = b.author || prev.author || "";
    if(writerMap){
      if(typeof writerMap[b.slug]==="string") writer=writerMap[b.slug];
      else if(writerMap[b.slug]&&writerMap[b.slug].author) writer=writerMap[b.slug].author;
      else for(const canon in writerMap){ const v=writerMap[canon];
        if(Array.isArray(v)&&v.includes(b.slug)) writer=canon;
        else if(v&&typeof v==="object"&&(v.slugs||[]).includes(b.slug)) writer=canon; }
    }
    bySlug.set(b.slug, {
      slug:b.slug,
      title:{bn:b.title||prev.title?.bn||b.slug, en:b.title_en||prev.title?.en||b.title||b.slug},
      author:writer, publisher,
      cover:b.cover_url||prev.cover||"",
      boigharUrl:BOIGHAR_SITE+"/books/"+b.slug+"/",
      questionCount:b.quiz_count, remoteQuiz:true,
      addedAt:b.updated_at||b.created_at||prev.addedAt||0,
      series:(b.series||b.series_en)?{slug:(b.series_en||b.series).toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")||b.series,
        title:{bn:b.series||b.series_en, en:b.series_en||b.series}, order:b.series_order||0,
        boigharUrl:BOIGHAR_SITE+"/series/"+((b.series_en||b.series).toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,""))+"/"}
        :(prev.series||null)
    });
  });
  return [...bySlug.values()];
}
function loadDynamicBooks(seed){
  const get=(u)=>fetch(u).then(r=>r.ok?r.json():null).catch(()=>null);
  return Promise.all([
    get(BOIGHAR_API+"/api/catalogue/dynamic"),
    get(BOIGHAR_SITE+"/assets/data/publisher-map.json"),
    get(BOIGHAR_SITE+"/assets/data/writer-map.json")
  ]).then(([dyn,pub,wr])=>{
    booksLoading=false;
    if(dyn) BOOKS=mergeDynamicBooks(seed,dyn,pub,wr);
    BOOKS.filter(x=>x.remoteQuiz&&S.bookDone[x.slug]).forEach(x=>fetchRemoteQuiz(x,true).catch(()=>{}));
    if(view==="books"||view==="series") render();
  }).catch(()=>{ booksLoading=false; });
}
function bookMatches(b){
  if(bookPublisher && (b.publisher||"")!==bookPublisher) return false;
  if(bookWriter && (b.author||"")!==bookWriter) return false;
  if(bookSearch){
    const q=bookSearch.toLowerCase();
    const hay=[b.title.bn,b.title.en,b.author,b.publisher,b.series&&b.series.title.bn,b.series&&b.series.title.en].join(" ").toLowerCase();
    if(!hay.includes(q)) return false;
  }
  return true;
}
function bookListHTML(){
  if(booksLoading) return `<div class="card bookcard skeleton"><div class="bookcover sk"></div><div class="bookmeta"><div class="skline"></div><div class="skline short"></div><p class="small">${t("Loading books…","বই লোড হচ্ছে…")}</p></div></div>`.repeat(3);
  const matched=BOOKS.filter(bookMatches);
  if(!matched.length) return `<div class="card center"><p>${t("No books match. Try another search or filter.","কোনো বই মিলল না। অন্য খোঁজ বা ফিল্টার চেষ্টা করুন।")}</p></div>`;
  // group series into one card; sort entries by time
  const entries=[], seen=new Set();
  matched.forEach(b=>{
    if(!b.series){ entries.push({book:b,at:b.addedAt||0}); return; }
    if(seen.has(b.series.slug)) return; seen.add(b.series.slug);
    const vols=seriesVols(b.series.slug);
    entries.push({series:b.series,vols,at:Math.max(...vols.map(v=>v.addedAt||0))});
  });
  entries.sort((a,c)=>bookSort==="old"?(a.at-c.at):(c.at-a.at));
  return entries.map(e=>{
    if(e.book) return bookCardHTML(e.book);
    const vols=e.vols,totalQ=vols.reduce((n,x)=>n+bookQCount(x),0);
    const doneVols=vols.filter(x=>S.bookDone[x.slug]).length;
    return `<div class="card bookcard seriescard">
      <img class="bookcover" src="${esc(vols[0].cover)}" alt="" loading="lazy" onerror="this.style.display='none'">
      <div class="bookmeta"><h3>${esc(e.series.title[L()]||e.series.title.bn)}</h3>
      <p class="small">${esc(vols[0].author||"")}${vols[0].publisher?` · ${esc(vols[0].publisher)}`:""}</p>
      <p class="small"><b>${num(vols.length)}</b> ${t("volumes","টি খণ্ড")} · <b>${num(totalQ)}</b> ${t("questions","টি প্রশ্ন")}${doneVols?` · ${t("started","শুরু করেছেন")} ${num(doneVols)}/${num(vols.length)}`:""}</p>
      <div class="btnrow">
        <button class="btn" onclick="openSeriesPage('${e.series.slug}')">${t("Show volumes","খণ্ডগুলো দেখুন")}</button>
        <a class="btn ghost booklink" href="${esc(e.series.boigharUrl||vols[0].boigharUrl)}" target="_blank" rel="noopener">${t("Read on Boighar","Boighar-এ পড়ুন")}</a>
      </div></div></div>`;
  }).join("");
}
function updateBookList(){ const el=document.getElementById("booklist"); if(el) el.innerHTML=bookListHTML(); }
function booksHTML(){
  let h=`<div class="card"><h2>${t("Book quizzes","বইয়ের কুইজ")}</h2>
  <p>${t("Read a book on Our Boighar, then take its quiz here. Book XP counts on the same leaderboards as lesson XP — one rank for all your learning.","Our Boighar-এ বই পড়ুন, তারপর এখানে তার কুইজ দিন। বইয়ের XP পাঠের XP-এর সঙ্গেই একই লিডারবোর্ডে গণনা হয় — সব শেখার জন্য একটাই র‌্যাংক।")}</p></div>`;
  const pubs=[...new Set(BOOKS.map(b=>b.publisher).filter(Boolean))].sort();
  const writers=[...new Set(BOOKS.map(b=>b.author).filter(Boolean))].sort();
  const opt=(v,cur,label)=>`<option value="${esc(v)}"${v===cur?" selected":""}>${esc(label||v)}</option>`;
  h+=`<div class="card bookfilters">
    <input type="search" class="booksearch" placeholder="${t("Search title, writer or publisher…","বই, লেখক বা প্রকাশক খুঁজুন…")}" value="${esc(bookSearch)}" oninput="bookSearch=this.value;updateBookList()">
    <div class="filterrow">
      <select aria-label="${t("Sort by time","সময় অনুযায়ী")}" onchange="bookSort=this.value;updateBookList()">
        ${opt("new",bookSort,t("Newest first","নতুন আগে"))}${opt("old",bookSort,t("Oldest first","পুরনো আগে"))}
      </select>
      <select aria-label="${t("Publisher","প্রকাশক")}" onchange="bookPublisher=this.value;updateBookList()">
        ${opt("",bookPublisher,t("All publishers","সব প্রকাশক"))}${pubs.map(x=>opt(x,bookPublisher)).join("")}
      </select>
      <select aria-label="${t("Writer","লেখক")}" onchange="bookWriter=this.value;updateBookList()">
        ${opt("",bookWriter,t("All writers","সব লেখক"))}${writers.map(x=>opt(x,bookWriter)).join("")}
      </select>
    </div></div>
  <div id="booklist">${bookListHTML()}</div>`;
  return h;
}
function startBookQuiz(slug){
  const b=bookBySlug(slug); if(!b) return;
  bookBoard=null;
  if(b.remoteQuiz){
    session={mode:"book", book:b, stage:"sections", loading:true, error:null, remote:null,
      items:[], idx:0, hearts:Infinity, correct:0, mistakes:[], sel:null, checked:false,
      match:null, order:null, startedAt:Date.now()};
    render();
    fetchRemoteQuiz(b).then(d=>{
      if(session&&session.mode==="book"&&session.book.slug===slug&&session.stage==="sections"){
        session.remote=d; session.loading=false; render();
      }
    }).catch(()=>{
      if(session&&session.mode==="book"&&session.book.slug===slug&&session.stage==="sections"){
        session.loading=false; session.error=true; render();
      }
    });
    return;
  }
  session={mode:"book", book:b, section:"", sectionIdx:-1, boardKey:slug,
    items:b.questions.map((q,qi)=>({q:adaptBookQ(b,q),lesson:null,book:b,ref:{k:"b",slug:b.slug,i:qi}})),
    stage:"q", idx:0, hearts:Infinity, correct:0, correctBySection:{}, mistakes:[], sel:null, checked:false,
    match:null, order:null, startedAt:Date.now()};
  render();
}
function startRemoteSection(sectionIdx){
  const b=session.book, d=session.remote;
  if(!b||!d) return;
  const secs=d.sections||[];
  const name=sectionIdx>=0&&secs[sectionIdx]?secs[sectionIdx].name:"";
  const qs=d.questions.filter(q=>!name||q.section===name);
  session.section=name; session.sectionIdx=sectionIdx;
  session.boardKey=sectionIdx>=0?b.slug+"--s"+sectionIdx:b.slug;
  session.items=qs.map(q=>({q:adaptBookQ(b,q),lesson:null,book:b,ref:{k:"b",slug:b.slug,i:q.index}}));
  session.stage="q"; session.idx=0; session.correct=0; session.correctBySection={};
  session.mistakes=[]; session.sel=null; session.checked=false; session.optOrder=null;
  session.startedAt=Date.now();
  bookBoard=null;
  render();
}
function renderBookSections(){
  const b=session.book;
  let h=headerHTML()+`<div class="card bookcard">
    <img class="bookcover" src="${esc(b.cover)}" alt="" onerror="this.style.display='none'">
    <div class="bookmeta"><h3>${esc(b.title[L()]||b.title.bn)}</h3>
    <p class="small">${esc(b.author||"")}</p>
    <p class="small"><b>${num(bookQCount(b))}</b> ${t("questions","টি প্রশ্ন")}</p></div></div>`;
  if(session.loading){
    h+=`<div class="card center"><p>${t("Loading quiz…","কুইজ লোড হচ্ছে…")}</p></div>`;
  } else if(session.error||!session.remote){
    h+=`<div class="card center"><p>${t("The quiz could not be loaded. Check your connection and try again.","কুইজ লোড করা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।")}</p>
    <button class="btn" onclick="startBookQuiz('${b.slug}')">${t("Try again","আবার চেষ্টা করুন")}</button></div>`;
  } else {
    const secs=session.remote.sections||[];
    h+=`<div class="card"><h2>${t("Choose a section","অধ্যায় / বিষয় বেছে কুইজ খেলুন")}</h2>
    <p class="small">${t("Play the whole book, or just one chapter/topic. Leaderboards are separate for each section.","পুরো বই একসঙ্গে, অথবা শুধু একটি অধ্যায়/বিষয়ের প্রশ্ন। লিডারবোর্ড প্রতিটি অংশের জন্য আলাদা।")}</p>
    <button class="btn secpick" onclick="startRemoteSection(-1)"><span>${t("All questions","সব প্রশ্ন")}</span><span class="seccount">${num(bookQCount(b))} ${t("questions","টি প্রশ্ন")}</span></button>`+
    secs.map((s,i)=>`<button class="btn ghost secpick" onclick="startRemoteSection(${i})"><span>${esc(s.name)}</span><span class="seccount">${num(s.count)} ${t("questions","টি প্রশ্ন")}</span></button>`).join("")+
    `</div>`;
  }
  h+=`<div class="card center"><a class="btn ghost booklink" href="${esc(b.boigharUrl)}" target="_blank" rel="noopener">${t("Read on Boighar","Boighar-এ পড়ুন")}</a>
  <div style="margin-top:10px"><button class="btn ghost" onclick="session=null;view=(currentSeries&&seriesVols(currentSeries).length)?'series':'books';render()">${t("Back to book quizzes","বইয়ের কুইজে ফিরে যান")}</button></div></div>`;
  app.innerHTML=h+navHTML(); window.scrollTo(0,0);
}
function loadBookBoard(key){
  if(!DB) return;
  DB.collection("boards").doc("book-"+key).collection("entries").orderBy("xp","desc").limit(10).get()
    .then(snap=>{ bookBoard={slug:key, rows:snap.docs.map(d=>({uid:d.id,...d.data()}))};
      if(session&&session.mode==="book"&&session.stage==="done") render(); })
    .catch(()=>{ bookBoard={slug:key, rows:[]}; });
}
function awardBookScore(b, correct, total, boardKey){
  // Per-book (or per-section) board best score + combined via awardXP.
  if(!USER||!DB) return;
  const ref=DB.collection("boards").doc("book-"+(boardKey||b.slug)).collection("entries").doc(USER.uid);
  ref.get().then(doc=>{
    const prev=doc.exists?(doc.data().xp||0):0;
    if(correct>prev) ref.set({name:USER.name, photo:USER.photo, xp:correct,
      total:total||bookQCount(b), updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});
  }).catch(()=>{});
}
function bookBoardHTML(b){
  if(!DB) return "";
  const key=session.boardKey||b.slug;
  if(!bookBoard||bookBoard.slug!==key){ loadBookBoard(key); return `<p class="center small">${t("Loading book leaderboard…","বইয়ের লিডারবোর্ড লোড হচ্ছে…")}</p>`; }
  if(!bookBoard.rows.length) return `<p class="center small">${t("No scores on this book yet — yours will be first!","এই বইয়ে এখনো কোনো স্কোর নেই — আপনারটাই প্রথম হবে!")}</p>`;
  const label=session.section?session.section:t("This book's leaderboard","এই বইয়ের লিডারবোর্ড");
  return `<p style="text-align:left"><b>${esc(label)} — ${t("leaderboard","লিডারবোর্ড")}</b></p>`+
    bookBoard.rows.map((e,i)=>`<div class="brow ${USER&&e.uid===USER.uid?"me":""}"><span class="rk ${i<3?"top":""}">${num(i+1)}</span>${e.photo?`<img class="avatar" src="${esc(e.photo)}" alt="">`:""}<span class="nm">${esc(e.name||"Learner")}${USER&&e.uid===USER.uid?" ("+t("you","আপনি")+")":""}</span><span class="xpv">${num(e.xp||0)}/${num(e.total||totalQ())}</span></div>`).join("");
}

function goalCardHTML(){
  const done=goalDoneToday(), st=displayStreak();
  return `<div class="card goalcard"><div class="goalrow"><span class="goalflame">${ICON.flame}</span><div>
  <b>${num(st)} ${t("day streak","দিনের ধারাবাহিকতা")}</b>
  <p class="small">${done
    ? t("Today's goal done — Alhamdulillah! One lesson, book quiz or Daily Challenge a day keeps it alive.","আজকের লক্ষ্য পূরণ হয়েছে — আলহামদুলিল্লাহ! প্রতিদিন একটি পাঠ, বইয়ের কুইজ বা দৈনিক চ্যালেঞ্জই ধারাবাহিকতা ধরে রাখে।")
    : t("Today's goal: finish one lesson, book quiz or the Daily Challenge.","আজকের লক্ষ্য: একটি পাঠ, বইয়ের কুইজ বা দৈনিক চ্যালেঞ্জ শেষ করুন।")}</p>
  <p class="small">${freezeAvailable()
    ? t("Streak freeze ready: one missed day this week will not break your streak.","ধারাবাহিকতা-রক্ষা প্রস্তুত: এই সপ্তাহে একদিন বাদ গেলেও ধারাবাহিকতা ভাঙবে না।")
    : t("Streak freeze used this week — it returns next week.","এই সপ্তাহের ধারাবাহিকতা-রক্ষা ব্যবহার হয়েছে — আগামী সপ্তাহে আবার পাবেন।")}</p>
  </div></div></div>`;
}
function reviewCardHTML(){
  const n=S.mistakesQ.length;
  if(!n) return "";
  return `<div class="card"><h2>${t("Review Mistakes","ভুল সংশোধন")}</h2>
  <p>${t(`You have ${num(n)} question(s) waiting for review. Answer one correctly and it leaves the queue.`,"আপনার "+num(n)+"টি প্রশ্ন সংশোধনের অপেক্ষায় আছে। সঠিক উত্তর দিলেই তা তালিকা থেকে চলে যাবে।")}</p>
  <button class="btn gold" onclick="startReview()">${t("Review now","এখনই সংশোধন করুন")} (${num(Math.min(n,10))})</button></div>`;
}
function installCardHTML(){
  if(isStandalone()) return "";
  if(deferredPrompt) return `<div class="card"><h2>${t("Install Our Deen","Our Deen ইনস্টল করুন")}</h2>
  <p>${t("Add Our Deen to your home screen and study offline — lessons and book quizzes work without internet after the first load.","হোম স্ক্রিনে Our Deen যোগ করুন এবং অফলাইনে পড়ুন — প্রথমবার লোডের পর পাঠ ও বইয়ের কুইজ ইন্টারনেট ছাড়াই চলবে।")}</p>
  <button class="btn" onclick="installApp()">${t("Install app","অ্যাপ ইনস্টল করুন")}</button></div>`;
  if(/iPhone|iPad|iPod/.test(navigator.userAgent)) return `<div class="card"><h2>${t("Install Our Deen","Our Deen ইনস্টল করুন")}</h2>
  <p>${t("Tap Share, then 'Add to Home Screen' to install Our Deen and study offline.","Share চাপুন, তারপর ‘Add to Home Screen’ বেছে নিলেই Our Deen ইনস্টল হবে এবং অফলাইনে পড়া যাবে।")}</p></div>`;
  return "";
}
function dailyHTML(){
  if(DB && !USER){
    return `<div class="card center"><h2>${t("Daily Challenge","দৈনিক চ্যালেঞ্জ")}</h2>
    <p>${t("The Daily Challenge and the leaderboards are for signed-in learners. Sign in with Google to play today's challenge, earn +30 XP, and compete on the daily, weekly, monthly, yearly and all-time boards.","দৈনিক চ্যালেঞ্জ ও লিডারবোর্ড সাইন ইন করা শিক্ষার্থীদের জন্য। আজকের চ্যালেঞ্জ খেলতে, +৩০ XP পেতে এবং দৈনিক, সাপ্তাহিক, মাসিক, বার্ষিক ও সর্বকালের বোর্ডে প্রতিযোগিতা করতে Google দিয়ে সাইন ইন করুন।")}</p>
    <button class="gbtn" onclick="signIn()">${G_SVG}${t("Sign in with Google","Google দিয়ে সাইন ইন করুন")}</button>
    <p class="small" style="margin-top:10px">${t("Prefer to stay a guest? All 59 lessons and the Final Quiz are free without an account — your progress saves on this device.","অতিথি হিসেবেই থাকতে চান? অ্যাকাউন্ট ছাড়াই সব ৫৯টি পাঠ ও ফাইনাল কুইজ ফ্রি — অগ্রগতি এই ডিভাইসেই সংরক্ষিত থাকে।")}</p>
    <button class="btn ghost" onclick="go('path')">${t("Continue as guest","অতিথি হিসেবে চালিয়ে যান")}</button></div>`;
  }
  const doneToday = S.dailyDay===today();
  return `<div class="card center"><h2>${t("Daily Challenge","দৈনিক চ্যালেঞ্জ")}</h2>
  <p>${t("Five questions from lessons you have completed. Finish today to earn +30 XP and keep your streak alive.","সম্পন্ন পাঠগুলো থেকে পাঁচটি প্রশ্ন। আজ শেষ করলে +৩০ XP পাবেন এবং ধারাবাহিকতা বজায় থাকবে।")}</p>
  <p><b>${t("Current streak","বর্তমান ধারাবাহিকতা")}: ${num(displayStreak())} ${t("day(s)","দিন")}</b></p>
  <p class="small">${goalDoneToday()?t("Today's goal is done.","আজকের লক্ষ্য পূরণ হয়েছে।"):t("Finishing today's challenge completes today's goal.","আজকের চ্যালেঞ্জ শেষ করলেই আজকের লক্ষ্য পূরণ হবে।")} ${freezeAvailable()?t("Streak freeze ready this week.","এই সপ্তাহে ধারাবাহিকতা-রক্ষা প্রস্তুত।"):t("Streak freeze used this week.","এই সপ্তাহের ধারাবাহিকতা-রক্ষা ব্যবহার হয়েছে।")}</p>
  ${doneToday?`<p class="refline">${t("Today's bonus is collected. You can practise again for fun.","আজকের বোনাস নেওয়া হয়েছে। চাইলে অনুশীলন আবার করতে পারেন।")}</p>`:""}
  <button class="btn gold" onclick="startDaily()">${doneToday?t("Practise again","আবার অনুশীলন করুন"):t("Start today's challenge","আজকের চ্যালেঞ্জ শুরু করুন")}</button></div>`;
}
function accountHTML(){
  if(!DB) return "";
  if(USER) return `<div class="card"><h2>${t("Your account","আপনার অ্যাকাউন্ট")}</h2>
  <p>${USER.photo?`<img class="avatar" src="${esc(USER.photo)}" alt=""> `:""}<b>${esc(USER.name)}</b></p>
  <p class="small">${t("Your XP counts on the daily, weekly, monthly, yearly and all-time leaderboards. Progress on this device stays saved here too.","আপনার XP দৈনিক, সাপ্তাহিক, মাসিক, বার্ষিক ও সর্বকালের লিডারবোর্ডে গণনা হয়। এই ডিভাইসের অগ্রগতিও এখানে সংরক্ষিত থাকে।")}</p>
  <button class="btn ghost" onclick="signOut()">${t("Sign out","সাইন আউট")}</button></div>`;
  return `<div class="card"><h2>${t("Play with friends","বন্ধুদের সঙ্গে খেলুন")}</h2>
  <p>${t("You are playing as a guest. Sign in with Google to unlock the Daily Challenge and join the leaderboards — your guest XP so far will be added to your account.","আপনি অতিথি হিসেবে খেলছেন। দৈনিক চ্যালেঞ্জ খুলতে ও লিডারবোর্ডে যোগ দিতে Google দিয়ে সাইন ইন করুন — অতিথি হিসেবে পাওয়া XP আপনার অ্যাকাউন্টে যোগ হয়ে যাবে।")}</p>
  <button class="gbtn" onclick="signIn()">${G_SVG}${t("Sign in with Google","Google দিয়ে সাইন ইন করুন")}</button></div>`;
}
function progressHTML(){
  const total=lessons().length, dc=doneCount();
  const last7=[]; const baseDay=dhakaDate().date; for(let i=6;i>=0;i--){ const d=new Date(baseDay); d.setUTCDate(d.getUTCDate()-i); const k=d.toISOString().slice(0,10); last7.push({k,on:S.days.includes(k),n:d.getUTCDate()}); }
  let h=`<div class="card"><h2>${t("Your progress","আপনার অগ্রগতি")}</h2>
  <div class="statgrid">
    <div class="stat"><b>${num(S.xp)}</b><span>XP</span></div>
    <div class="stat"><b>${num(dc)}/${num(total)}</b><span>${t("Lessons","পাঠ")}</span></div>
    <div class="stat"><b>${num(starTotal())}/${num(total*3)}</b><span>${t("Stars","তারা")}</span></div>
    <div class="stat"><b>${num(displayStreak())} · ${num(S.best)}</b><span>${t("Streak · Best","ধারাবাহিকতা · সেরা")}</span></div>
  </div>
  <p class="center"><b>${t("Last 7 days","গত ৭ দিন")}</b></p>
  <div class="dots">${last7.map(d=>`<span class="dot ${d.on?"on":""}">${num(d.n)}</span>`).join("")}</div>
  ${S.finalBest?`<p class="center">${t("Final Quiz best","ফাইনাল কুইজের সেরা")}: <b>${num(S.finalBest)}/20</b>${S.champion?" · Our Deen Champion":""}</p>`:""}`;
  BANK.units.forEach(u=>{
    const ul=lessons().filter(l=>l.unit===u.id); const ud=ul.filter(l=>S.done[l.id]).length;
    h+=`<div class="ubar"><div class="t"><span>${esc(u.title[L()])}</span><span>${num(ud)}/${num(ul.length)}</span></div><div class="bar"><i style="width:${ul.length?ud/ul.length*100:0}%"></i></div></div>`;
  });
  h+=`<div style="margin-top:18px">${confirmReset
    ? `<button class="btn" style="background:var(--bad);box-shadow:0 4px 0 #a52f2f" onclick="doReset()">${t("Tap again to erase all progress","সব অগ্রগতি মুছতে আবার চাপুন")}</button>`
    : `<button class="btn ghost" onclick="confirmReset=true;render()">${t("Reset all progress","সব অগ্রগতি রিসেট করুন")}</button>`}</div></div>`;
  h+=`<div class="card"><h2>${t("Settings","সেটিংস")}</h2><div class="setrow"><span>${t("Sound effects","শব্দ")}</span><button class="iconbtn wide" onclick="toggleSound()" aria-label="${t("Toggle sound","শব্দ চালু/বন্ধ")}">${S.sound?t("On ♪","চালু ♪"):t("Off —","বন্ধ —")}</button></div></div>`;
  h+=`<div class="card srccard"><h2>${t("Sources and method","তথ্যসূত্র ও পদ্ধতি")}</h2><p class="small">${t("Where every answer comes from, and how questions where scholars differ are handled.","প্রতিটি উত্তরের সূত্র কোথা থেকে, আর আলেমদের মতভেদের প্রশ্নগুলো কীভাবে সাজানো।")}</p><button class="btn ghost" onclick="go('about')">${t("Read sources","তথ্যসূত্র পড়ুন")}</button></div>`;
  return h + reviewCardHTML() + accountHTML();
}
function aboutHTML(){
  return `<div class="card"><h2>${t("Sources and method","তথ্যসূত্র ও পদ্ধতি")}</h2>
  <p>${t("Our Deen's lessons are organised from the categories of two well-known Q&A libraries — IslamQA.info (English, Bengali and Arabic) and IslamQA.org (four schools of thought). Unit 10 is sourced from the Arabic edition, with an Arabic source link on its answers. Every question and explanation here is written in original words and grounded in the Quran or hadith reference shown with the answer; the source link under each answer takes you to the fuller discussion.","Our Deen-এর পাঠগুলো দুটি পরিচিত প্রশ্নোত্তর গ্রন্থাগারের ক্যাটাগরি অনুযায়ী সাজানো — IslamQA.info (ইংরেজি, বাংলা ও আরবি) এবং IslamQA.org (চার মাযহাব)। ১০ নম্বর ইউনিট আরবি সংস্করণ থেকে নেওয়া, এর উত্তরগুলোতে আরবি সূত্রের লিংক আছে। এখানকার প্রতিটি প্রশ্ন ও ব্যাখ্যা নিজের ভাষায় লেখা এবং উত্তরের সঙ্গে দেওয়া কুরআন বা হাদিসের তথ্যসূত্রের উপর ভিত্তি করে; উত্তরের নিচের লিংক আপনাকে বিস্তারিত আলোচনায় নিয়ে যাবে।")}</p>
  <p>${t("Where the schools of thought differ — for example on raising the hands in prayer or Zakat al-Fitr in cash — the question names the school or source it follows and links the other view too. Those questions carry a 'Scholars differ' badge. Topics that need a personal fatwa are left out of the game.","যেখানে মাযহাবগুলোর মধ্যে মতভেদ আছে — যেমন নামাযে হাত তোলা বা নগদ অর্থে ফিতরা — সেখানে প্রশ্নে কোন মাযহাব বা সূত্র অনুসরণ করা হয়েছে তা বলা আছে এবং অন্য মতের লিংকও দেওয়া আছে। এসব প্রশ্নে ‘আলেমদের মতভেদ আছে’ ব্যাজ থাকে। ব্যক্তিগত ফতোয়া প্রয়োজন এমন বিষয় খেলায় রাখা হয়নি।")}</p>
  <p class="src">${ICON.book} <a href="https://islamqa.info/en" target="_blank" rel="noopener">IslamQA.info (English)</a> · <a href="https://islamqa.info/bn" target="_blank" rel="noopener">IslamQA.info (বাংলা)</a> · <a href="https://islamqa.org/" target="_blank" rel="noopener">IslamQA.org</a></p>
  <p><b>${t("Please note:","অনুগ্রহ করে লক্ষ করুন:")}</b> ${t("this game is for learning, not a fatwa. For rulings about your own situation, ask qualified scholars. May Allah accept your learning.","এই খেলা শেখার জন্য, ফতোয়া নয়। নিজের পরিস্থিতির বিধান জানতে যোগ্য আলেমদের জিজ্ঞাসা করুন। আল্লাহ আপনার শিক্ষা কবুল করুন।")}</p></div>`;
}

/* ---------- session engine ---------- */
function startLesson(id){
  const l=lessonById(id);
  session={mode:"lesson", lesson:l, stage:"learn", idx:0, hearts:3, correct:0, mistakes:[], sel:null, checked:false, match:null, order:null, replay:!!S.done[id], showStudy:!S.done[id]};
  render();
}
function openStudy(){ session.showStudy=true; render(); }
function startDaily(){
  if(DB && !USER){ view="daily"; render(); return; }
  let pool=[];
  lessons().filter(l=>S.done[l.id]).forEach(l=>l.questions.forEach((q,qi)=>pool.push({q,lesson:l,ref:{k:"l",id:l.id,i:qi}})));
  if(pool.length<5) pool = lessonById("1.1").questions.map((q,qi)=>({q,lesson:lessonById("1.1"),ref:{k:"l",id:"1.1",i:qi}}));
  // Mix in questions from books whose quiz the learner has finished (max 2 of 5).
  let bookPool=[];
  BOOKS.filter(b=>S.bookDone[b.slug]).forEach(b=>{
    if(b.remoteQuiz){
      const d=remoteQuizCache[b.slug];
      if(d) d.questions.forEach(q=>bookPool.push({q:adaptBookQ(b,q),lesson:null,book:b,ref:{k:"b",slug:b.slug,i:q.index}}));
    } else {
      b.questions.forEach((q,qi)=>bookPool.push({q:adaptBookQ(b,q),lesson:null,book:b,ref:{k:"b",slug:b.slug,i:qi}}));
    }
  });
  const bookPick=shuffle(bookPool).slice(0, Math.min(2, bookPool.length));
  const qs=shuffle(shuffle(pool).slice(0,5-bookPick.length).concat(bookPick));
  session={mode:"daily", items:qs, stage:"q", idx:0, hearts:Infinity, correct:0, mistakes:[], sel:null, checked:false, match:null, order:null};
  render();
}
function startFinal(){
  session={mode:"final", items:BANK.finalQuiz.map(q=>({q,lesson:null})), stage:"q", idx:0, hearts:Infinity, correct:0, mistakes:[], sel:null, checked:false, match:null, order:null};
  render();
}
function curQ(){
  if(!session) return null;
  if(session.mode==="lesson") return {q:session.lesson.questions[session.idx], lesson:session.lesson};
  return session.items[session.idx];
}
function totalQ(){ return session.mode==="lesson" ? session.lesson.questions.length : session.items.length; }
function quitSession(){ session.confirmQuit=true; render(); }
function reallyQuit(){ session=null; render(); }
function staySession(){ session.confirmQuit=false; render(); }
function renderSession(){
  if(session.stage==="learn"){
    const l=session.lesson;
    const head = `<p class="qmeta">${t("Unit","ইউনিট")} ${num(l.unit)} · ${t("Lesson","পাঠ")} ${num(l.id)}</p>
      <h2>${esc(l.title[L()])}</h2>`;
    const back = `<div style="margin-top:10px"><button class="btn ghost" onclick="session=null;render()">${t("Back to path","পথে ফিরে যান")}</button></div>`;
    if(session.replay && !session.showStudy){
      app.innerHTML = headerHTML()+`<div class="card">${head}
        <p>${t("You have completed this lesson before. Study the key points again, or go straight to the questions.","আপনি এই পাঠটি আগেই শেষ করেছেন। মূল বিষয়গুলো আবার পড়ুন, অথবা সরাসরি প্রশ্নে যান।")}</p>
        <button class="btn" onclick="beginQuestions()">${t("Skip study — start questions","পড়া বাদ দিয়ে প্রশ্ন শুরু করুন")}</button>
        <div style="margin-top:10px"><button class="btn ghost" onclick="openStudy()">${t("Review the study points","পড়ার বিষয়গুলো দেখুন")}</button></div>${back}</div>`;
      window.scrollTo(0,0); return;
    }
    const pts = (l.study&&l.study.length)? l.study.map((p,i)=>`<div class="studypoint"><span class="spnum">${num(i+1)}</span><div><p>${esc(p[L()])}</p><p class="refline">${t("Reference:","তথ্যসূত্র:")} ${esc(p.ref[L()])}</p></div></div>`).join("") : "";
    app.innerHTML = headerHTML()+`<div class="card">${head}<p>${esc(l.learn[L()])}</p>
      ${pts?`<h3 class="studyhead">${t("Study first — everything the questions ask is here","আগে পড়ুন — প্রশ্নের সব উত্তর এখানেই আছে")}</h3>${pts}`:""}
      <p class="src">${ICON.book} ${t("Learn more:","আরও জানুন:")} <a href="${esc(l.source.url)}" target="_blank" rel="noopener">${esc(l.source.label)}</a></p>
      <button class="btn" onclick="beginQuestions()">${t("Start the questions","প্রশ্ন শুরু করুন")}</button>${back}</div>`;
    window.scrollTo(0,0); return;
  }
  if(session.stage==="sections"){ renderBookSections(); return; }
  if(session.stage==="done"){ renderDone(); return; }
  if(session.stage==="failed"){ renderFailed(); return; }
  const {q} = curQ();
  const pct = Math.round(session.idx/totalQ()*100);
  let h = `<div class="lessonwrap"><div class="ltop"><button class="xbtn" onclick="quitSession()">✕</button>
    <div class="bar"><i style="width:${pct}%"></i></div>
    ${session.hearts===Infinity?"":`<span class="hearts">♥ ${num(session.hearts)}</span>`}</div>
    ${session.confirmQuit?`<div class="quitbar"><span>${t("Leave this lesson? Progress in it will be lost.","এই পাঠ ছেড়ে যাবেন? এখানকার অগ্রগতি হারিয়ে যাবে।")}</span><button class="qbtn leave" onclick="reallyQuit()">${t("Leave","ছেড়ে যান")}</button><button class="qbtn" onclick="staySession()">${t("Stay","থাকুন")}</button></div>`:""}
    <p class="qmeta">${session.mode==="final"?t("Final Quiz","ফাইনাল কুইজ"):session.mode==="review"?t("Review Mistakes","ভুল সংশোধন"):session.mode==="daily"?t("Daily Challenge","দৈনিক চ্যালেঞ্জ"):session.mode==="book"?esc(session.book.title[L()]||session.book.title.bn):esc(session.lesson.title[L()])} · ${t("Question","প্রশ্ন")} ${num(session.idx+1)}/${num(totalQ())}</p>`;
  if(q.zone==="amber") h+=`<span class="amberbadge">${t("Scholars differ — attributed view","আলেমদের মতভেদ আছে — মতটির সূত্র উল্লেখ করা হয়েছে")}</span>`;
  h += `<div class="qtext">${esc(q.q[L()])}</div>`;
  if(q.type==="mcq"||q.type==="fill"){
    const order = session.optOrder || (session.optOrder = shuffle(q.options.en.map((_,i)=>i)));
    h += `<div class="opts">${order.map(i=>{
      let cls="opt"; if(session.checked){ if(i===q.answer) cls+=" right"; else if(i===session.sel) cls+=" wrong"; } else if(i===session.sel) cls+=" sel";
      return `<button class="${cls}" ${session.checked?"disabled":""} onclick="pick(${i})">${esc(q.options[L()][i])}</button>`;
    }).join("")}</div>`;
  } else if(q.type==="tf"){
    h += `<div class="opts">${[true,false].map(v=>{
      let cls="opt"; if(session.checked){ if(v===q.answer) cls+=" right"; else if(v===session.sel) cls+=" wrong"; } else if(v===session.sel) cls+=" sel";
      return `<button class="${cls}" ${session.checked?"disabled":""} onclick="pick(${v})">${v?t("True","সত্য"):t("False","মিথ্যা")}</button>`;
    }).join("")}</div>`;
  } else if(q.type==="match"){
    h += matchHTML(q);
  } else if(q.type==="order"){
    h += orderHTML(q);
  }
  if(!session.checked && q.type!=="match"){
    const canCheck = q.type==="order" ? (session.order && session.order.placed.length===q.items.en.length) : session.sel!==null;
    h += `<div class="checkbar"><div class="inner">${session.checkError?`<p class="small center">${t("Could not verify — check your connection and tap Check again.","যাচাই করা যায়নি — সংযোগ দেখে আবার যাচাই করুন চাপুন।")}</p>`:""}<button class="btn ${canCheck&&!session.checking?"":"btn-disabled"}" ${canCheck&&!session.checking?"":"disabled"} onclick="check()">${session.checking?t("Checking…","যাচাই হচ্ছে…"):t("Check","যাচাই করুন")}</button></div></div>`;
  }
  if(session.checked) h += feedbackHTML(q);
  h += `</div>`;
  app.innerHTML = h;
}
function matchHTML(q){
  if(!session.match){
    session.match={left:shuffle(q.pairs.en.map((p,i)=>i)), right:shuffle(q.pairs.en.map((p,i)=>i)), sel:null, done:{}, shake:null};
  }
  const m=session.match;
  const tile=(side,i)=>{
    const txt = side==="L" ? q.pairs[L()][i][0] : q.pairs[L()][i][1];
    let cls="mtile";
    if(m.done[i]) cls+=" done";
    if(m.sel && m.sel.side===side && m.sel.i===i) cls+=" sel";
    if(m.shake && m.shake.side===side && m.shake.i===i) cls+=" shake";
    return `<button class="${cls}" ${m.done[i]||session.checked?"disabled":""} onclick="matchTap('${side}',${i})">${esc(txt)}${m.done[i]?" ✓":""}</button>`;
  };
  return `<div class="matchgrid"><div style="display:grid;gap:10px">${m.left.map(i=>tile("L",i)).join("")}</div><div style="display:grid;gap:10px">${m.right.map(i=>tile("R",i)).join("")}</div></div>
  <p class="small center">${t("Tap a word or its meaning first, then its pair.","প্রথমে একটি শব্দ বা তার অর্থে চাপ দিন, তারপর জোড়াটিতে।")}</p>`;
}
function orderHTML(q){
  if(!session.order) session.order={pool:shuffle(q.items.en.map((_,i)=>i)), placed:[]};
  const o=session.order;
  const placedHTML = o.placed.map((i,pos)=>`<button class="chip placed" ${session.checked?"disabled":""} onclick="orderRemove(${pos})">${num(pos+1)}. ${esc(q.items[L()][i])}</button>`).join("");
  const poolHTML = o.pool.map(i=>`<button class="chip" ${session.checked?"disabled":""} onclick="orderAdd(${i})">${esc(q.items[L()][i])}</button>`).join("");
  return `<div class="ordzone">${placedHTML||`<span class="small">${t("Tap the items below in the right order.","নিচের বিষয়গুলো সঠিক ক্রমে চাপুন।")}</span>`}</div><div class="ordpool">${poolHTML}</div>`;
}
function correctText(q){
  if(q.type==="mcq"||q.type==="fill") return q.options[L()][q.answer];
  if(q.type==="tf") return q.answer?t("True","সত্য"):t("False","মিথ্যা");
  if(q.type==="match") return q.pairs[L()].map(p=>p[0]+" → "+p[1]).join(" · ");
  if(q.type==="order") return q.items[L()].map((x,i)=>num(i+1)+". "+x).join(" · ");
  return "";
}
function feedbackHTML(q){
  const ok = session.lastOk;
  let h=`<div class="feedback ${ok?"good":"bad"}"><div class="inner">
    <h3>${ok?ICON.check+" "+t("Correct!","সঠিক!"):ICON.cross+" "+t("Not quite","ঠিক হয়নি")}</h3>`;
  if(!ok) h+=`<p><b>${t("Correct answer:","সঠিক উত্তর:")}</b> ${esc(correctText(q))}</p>`;
  h+=`<p>${esc(q.explain[L()])}</p>
    <p class="refline">${ICON.book} ${t("Reference:","তথ্যসূত্র:")} ${esc(q.ref[L()])}</p>
    <p class="srcline">${t("Source:","সূত্র:")} <a href="${esc(q.src)}" target="_blank" rel="noopener">${t("Read more","আরও পড়ুন")}</a>${q.srcAr&&q.srcAr!==q.src?` · <a href="${esc(q.srcAr)}" target="_blank" rel="noopener">${t("Arabic source","আরবি সূত্র")}</a>`:""}${q.src2?` · <a href="${esc(q.src2)}" target="_blank" rel="noopener">${t("See the other view","অন্য মতটি দেখুন")}</a>`:""}</p>
    <button class="btn ${ok?"":"gold"}" onclick="nextQ()">${t("Continue","চালিয়ে যান")}</button></div></div>`;
  return h;
}
function beginQuestions(){ session.stage="q"; render(); }
function pick(v){ if(session.checked||session.checking) return; session.sel=v; session.checkError=false; render(); }
function matchTap(side,i){
  const m=session.match; if(!m||session.checked) return;
  if(!m.sel){ m.sel={side,i}; m.shake=null; render(); return; }
  if(m.sel.side===side){ m.sel={side,i}; render(); return; }
  const a=m.sel.i, b=i;
  if(a===b){ m.done[a]=true; m.sel=null; sfx.good();
    if(Object.keys(m.done).length===3){ finishCheck(true); return; }
  } else { m.shake={side,i}; const prev=m.sel; m.sel=null; sfx.bad(); render(); setTimeout(()=>{ if(session&&session.match){ session.match.shake=null; } },400); return; }
  render();
}
function orderAdd(i){ const o=session.order; o.pool=o.pool.filter(x=>x!==i); o.placed.push(i); render(); }
function orderRemove(pos){ const o=session.order; const [i]=o.placed.splice(pos,1); o.pool.push(i); render(); }
function check(){
  const {q}=curQ();
  if(q.remote && q.answer==null){
    if(session.checking) return;
    session.checking=true; render();
    fetch(BOIGHAR_API+"/api/quiz/"+encodeURIComponent(q.remote.slug)+"/check",{
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({index:q.remote.index, answer:session.sel})
    }).then(r=>r.json().then(d=>{ if(!r.ok) throw new Error(d.error||("HTTP "+r.status)); return d; }))
    .then(d=>{
      session.checking=false;
      q.answer=d.correct_index;
      q.explain={en:d.explain||"",bn:d.explain||""};
      if(d.ref) q.ref={en:d.ref,bn:d.ref};
      finishCheck(!!d.correct);
    }).catch(()=>{
      session.checking=false;
      session.checkError=true;
      render();
    });
    return;
  }
  let ok=false;
  if(q.type==="mcq"||q.type==="fill") ok = session.sel===q.answer;
  else if(q.type==="tf") ok = session.sel===q.answer;
  else if(q.type==="order") ok = session.order.placed.every((v,i)=>v===i);
  finishCheck(ok);
}
function finishCheck(ok){
  const {q}=curQ();
  session.checked=true; session.lastOk=ok;
  if(ok){ session.correct++;
    if(session.mode==="book"){ const sec=(q.remote&&q.remote.section)||session.section||"";
      session.correctBySection=session.correctBySection||{};
      session.correctBySection[sec]=(session.correctBySection[sec]||0)+1; }
    sfx.good(); queueRemove(curRef()); save(); }
  else{
    sfx.bad();
    session.mistakes.push(q);
    queueAdd(curRef()); save();
    if(session.hearts!==Infinity){ session.hearts--; }
  }
  render();
}
function nextQ(){
  if(session.hearts===0){ session.stage="failed"; render(); return; }
  session.idx++; session.sel=null; session.checked=false; session.match=null; session.order=null; session.optOrder=null; session.lastOk=false;
  if(session.idx>=totalQ()){ completeSession(); return; }
  render();
}
function completeSession(){
  if(session.mode==="lesson"){
    const l=session.lesson;
    const gained = session.correct*10 + (session.replay?0:20);
    S.xp += gained; session.gained=gained;
    session.stars = Math.max(1, session.hearts);
    if(!S.stars[l.id] || session.stars>S.stars[l.id]) S.stars[l.id]=session.stars;
    S.done[l.id]=true; touchStreak(); save(); sfx.win(); awardXP(gained);
  } else if(session.mode==="book"){
    const b=session.book;
    // +5 XP per correct answer the first time a section is finished,
    // +1 on replays (whole-book runs included, section by section).
    S.bookSectionDone=S.bookSectionDone||{};
    const bySec=session.correctBySection||{"":session.correct};
    let gained=0;
    Object.keys(bySec).forEach(sec=>{
      const key=b.slug+"|"+sec;
      const doneBefore=S.bookSectionDone[key]||(sec===""&&S.bookDone[b.slug]);
      gained += bySec[sec]*(doneBefore?1:5);
    });
    // Mark every section covered by this run as done.
    const covered=new Set(session.items.map(it=>(it.q.remote&&it.q.remote.section)||session.section||""));
    covered.forEach(sec=>{ S.bookSectionDone[b.slug+"|"+sec]=true; });
    S.xp += gained; session.gained=gained;
    if(totalQ()>=bookQCount(b) && (S.bookBest[b.slug]==null || session.correct>S.bookBest[b.slug]))
      S.bookBest[b.slug]=session.correct;
    S.bookDone[b.slug]=true; touchStreak(); save(); sfx.win();
    awardXP(gained); awardBookScore(b, session.correct, totalQ(), session.boardKey);
  } else if(session.mode==="review"){
    const gained=session.correct*2;
    S.xp += gained; session.gained=gained; save(); sfx.win(); awardXP(gained);
  } else if(session.mode==="daily"){
    const bonus = S.dailyDay===today() ? 0 : 30;
    S.xp += bonus; session.gained=bonus; S.dailyDay=today(); touchStreak(); save(); sfx.win(); awardXP(bonus);
  } else if(session.mode==="final"){
    session.passed = session.correct>=16;
    if(session.correct>S.finalBest) S.finalBest=session.correct;
    const firstChampion = session.passed && !S.champion;
    if(session.passed) S.champion=true;
    save(); if(session.passed) sfx.win();
    if(firstChampion){ S.xp += session.correct*5; save(); awardXP(session.correct*5); }
    else syncUserDoc(0);
  }
  session.stage="done"; render();
}
function renderDone(){
  let h=headerHTML();
  if(session.mode==="final"){
    if(session.passed){
      h+=`<div class="cert"><div>${LANTERN}</div><p class="small">${t("OUR DEEN FINAL QUIZ","OUR DEEN ফাইনাল কুইজ")}</p>
      <h2>${t("Our Deen Champion","Our Deen Champion")}</h2>
      <p>${t("This certificate honours","এই সনদ প্রদান করা হচ্ছে")}</p>
      <div class="name">${esc(S.name||t("A seeker of knowledge","জ্ঞান অন্বেষী"))}</div>
      <p>${t(`for completing all ${num(lessons().length)} lessons and scoring ${num(session.correct)}/20 in the Final Quiz.`,`সব ${num(lessons().length)}টি পাঠ সম্পন্ন করে ফাইনাল কুইজে ${num(session.correct)}/২০ পাওয়ার জন্য।`)}</p>
      <p class="small">${t("May Allah bless your learning and keep you firm.","আল্লাহ আপনার শিক্ষায় বরকত দিন এবং আপনাকে অবিচল রাখুন।")}</p></div>
      <input class="namein" id="certname" placeholder="${t("Your name for the certificate","সনদের জন্য আপনার নাম")}" value="${esc(S.name)}">
      <div class="btnrow"><button class="btn gold" onclick="saveName()">${t("Save name","নাম সংরক্ষণ করুন")}</button>
      <button class="btn" onclick="shareCert()">${t("Share","শেয়ার করুন")}</button></div>
      <div style="margin-top:10px"><button class="btn ghost" onclick="session=null;render()">${t("Back to path","পথে ফিরে যান")}</button></div>`;
    } else {
      h+=`<div class="card center"><h2>${t("So close!","আর একটু বাকি!")}</h2>
      <p>${t(`You scored ${num(session.correct)}/20. You need 16 to become Our Deen Champion. Review the lessons and try again.`,`আপনি পেয়েছেন ${num(session.correct)}/২০। Our Deen Champion হতে ১৬ লাগবে। পাঠগুলো আবার দেখে চেষ্টা করুন।`)}</p>
      ${mistakesHTML()}
      <button class="btn" onclick="startFinal()">${t("Try the Final Quiz again","ফাইনাল কুইজ আবার দিন")}</button>
      <div style="margin-top:10px"><button class="btn ghost" onclick="session=null;render()">${t("Back to path","পথে ফিরে যান")}</button></div></div>`;
    }
  } else if(session.mode==="review"){
    h+=`<div class="card center"><h2>${t("Review complete!","সংশোধন সম্পন্ন!")}</h2>
    <p><b>+${num(session.gained||0)} XP</b> · ${t("Cleared","সংশোধিত")}: ${num(session.correct)}/${num(totalQ())}</p>
    <p class="small">${S.mistakesQ.length
      ? t(`${num(S.mistakesQ.length)} question(s) still waiting — answer them correctly to clear the queue.`,"আরও "+num(S.mistakesQ.length)+"টি প্রশ্ন অপেক্ষায় আছে — সঠিক উত্তর দিয়ে তালিকা শেষ করুন।")
      : t("Queue clear — Alhamdulillah!","তালিকা খালি — আলহামদুলিল্লাহ!")}</p>
    ${S.mistakesQ.length?`<button class="btn gold" onclick="startReview()">${t("Review more","আরও সংশোধন করুন")}</button><div style="margin-top:10px"></div>`:""}
    <button class="btn ghost" onclick="session=null;render()">${t("Back to path","পথে ফিরে যান")}</button></div>`;
  } else if(session.mode==="book"){
    const b=session.book;
    h+=`<div class="card center"><h2>${t("Book quiz complete!","বইয়ের কুইজ সম্পন্ন!")}</h2>
    <p><b>${esc(b.title[L()]||b.title.bn)}</b></p>
    <p><b>+${num(session.gained||0)} XP</b> · ${t("Correct","সঠিক")}: ${num(session.correct)}/${num(totalQ())} · ${t("Streak","ধারাবাহিকতা")}: ${num(S.streak)}</p>
    <p class="small">${t("Your XP was added to the combined leaderboards (Ranks).","আপনার XP সম্মিলিত লিডারবোর্ডে (র‌্যাংক) যোগ হয়েছে।")}</p>
    ${session.usedFreeze?`<p class="refline">${t("Your streak freeze saved your streak today.","আজ আপনার ধারাবাহিকতা-রক্ষা ধারাবাহিকতা বাঁচিয়ে দিয়েছে।")}</p>`:""}
    ${bookBoardHTML(b)}
    ${session.mistakes.length?mistakesHTML():""}
    <a class="btn gold booklink" href="${esc(b.boigharUrl)}" target="_blank" rel="noopener">${t("Read the next book on Our Boighar","Our Boighar-এ পরের বইটি পড়ুন")}</a>
    <div style="margin-top:10px"><button class="btn ghost" onclick="session=null;view=(currentSeries&&seriesVols(currentSeries).length)?'series':'books';render()">${t("Back to book quizzes","বইয়ের কুইজে ফিরে যান")}</button></div></div>`;
  } else {
    const st=session.stars||0;
    h+=`<div class="card center"><h2>${session.mode==="daily"?t("Daily Challenge complete!","দৈনিক চ্যালেঞ্জ সম্পন্ন!"):t("Lesson complete!","পাঠ সম্পন্ন!")}</h2>
    ${session.mode==="lesson"?`<div class="bigstars">${"★".repeat(st)}${"☆".repeat(3-st)}</div>`:""}
    <p><b>+${num(session.gained||0)} XP</b> · ${t("Correct","সঠিক")}: ${num(session.correct)}/${num(totalQ())} · ${t("Streak","ধারাবাহিকতা")}: ${num(displayStreak())}</p>
    ${session.usedFreeze?`<p class="refline">${t("Your streak freeze saved your streak today.","আজ আপনার ধারাবাহিকতা-রক্ষা ধারাবাহিকতা বাঁচিয়ে দিয়েছে।")}</p>`:""}
    ${session.mistakes.length?mistakesHTML():""}
    <button class="btn" onclick="session=null;render()">${t("Continue","চালিয়ে যান")}</button></div>`;
  }
  app.innerHTML=h+navHTML(); window.scrollTo(0,0);
}
function mistakesHTML(){
  if(!session.mistakes.length) return "";
  return `<div style="text-align:left"><p><b>${t("Review your mistakes:","ভুলগুলো দেখে নিন:")}</b></p>`+
    session.mistakes.map(q=>`<div class="mistake"><p><b>${esc(q.q[L()])}</b></p>
      <p>${t("Correct answer:","সঠিক উত্তর:")} <b>${esc(correctText(q))}</b></p>
      <p>${esc(q.explain[L()])}</p>
      <p class="refline">${ICON.book} ${t("Reference:","তথ্যসূত্র:")} ${esc(q.ref[L()])} · <a href="${esc(q.src)}" target="_blank" rel="noopener">${t("Read more","আরও পড়ুন")}</a>${q.srcAr&&q.srcAr!==q.src?` · <a href="${esc(q.srcAr)}" target="_blank" rel="noopener">${t("Arabic source","আরবি সূত্র")}</a>`:""}</p></div>`).join("")+`</div>`;
}
function renderFailed(){
  app.innerHTML = headerHTML()+`<div class="card center"><h2>${t("Out of hearts","হৃদয় শেষ")}</h2>
  <p>${t("No problem — mistakes are part of learning. Review them below, then try the lesson again.","কোনো সমস্যা নেই — ভুল শেখারই অংশ। নিচে ভুলগুলো দেখে পাঠটি আবার চেষ্টা করুন।")}</p>
  ${mistakesHTML()}
  <button class="btn" onclick="startLesson('${session.lesson.id}')">${t("Retry lesson","পাঠ আবার চেষ্টা করুন")}</button>
  <div style="margin-top:10px"><button class="btn ghost" onclick="session=null;render()">${t("Back to path","পথে ফিরে যান")}</button></div></div>`+navHTML();
  window.scrollTo(0,0);
}
function saveName(){ const v=document.getElementById("certname").value.trim(); S.name=v; save(); render(); }
function shareCert(){
  const text = `Alhamdulillah! I completed all ${lessons().length} lessons of Our Deen and scored ${session.correct}/20 in the Final Quiz — Our Deen Champion! Learn Islam step by step: https://mdtowfiqul.github.io/our-deen/`;
  if(navigator.share){ navigator.share({title:"Our Deen Champion", text}).catch(()=>{}); }
  else if(navigator.clipboard){ navigator.clipboard.writeText(text).then(()=>alert(t("Copied! Paste it anywhere to share.","কপি হয়েছে! যেকোনো জায়গায় পেস্ট করে শেয়ার করুন।"))); }
}
function go(v){ view=v; confirmReset=false; render(); }
function toggleLang(){ S.lang = S.lang==="bn"?"en":"bn"; save(); render(); }
function toggleSound(){ S.sound=!S.sound; save(); render(); }
function doReset(){ localStorage.removeItem(LS_KEY); S=loadState(); confirmReset=false; session=null; render(); }

/* ---------- PWA install + offline ---------- */
let deferredPrompt=null;
window.addEventListener("beforeinstallprompt",e=>{
  e.preventDefault(); deferredPrompt=e;
  if(!session&&BANK) render();
});
window.addEventListener("appinstalled",()=>{ deferredPrompt=null; if(!session&&BANK) render(); });
function isStandalone(){
  return (window.matchMedia&&window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone===true;
}
function installApp(){
  if(!deferredPrompt) return;
  deferredPrompt.prompt();
  deferredPrompt.userChoice.then(()=>{ deferredPrompt=null; if(BANK) render(); }).catch(()=>{});
}
if("serviceWorker" in navigator){
  // Update flow that cannot trap users on an old version: never serve the
  // worker script from HTTP cache, force an update check on load, when the
  // app returns to foreground and hourly, push any waiting worker to take
  // over, and reload once when a NEW worker gains control (not on first
  // install). sessionStorage flag guards against reload loops.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange",()=>{
    if(!hadController) return;
    try{
      const last=+sessionStorage.getItem("od-sw-reloaded")||0;
      if(Date.now()-last<60000) return;
      sessionStorage.setItem("od-sw-reloaded",String(Date.now()));
    }catch(e){}
    location.reload();
  });
  window.addEventListener("load",()=>{
    navigator.serviceWorker.register("sw.js",{updateViaCache:"none"}).then(reg=>{
      const pushWaiting=()=>{ if(reg.waiting) reg.waiting.postMessage({type:"SKIP_WAITING"}); };
      pushWaiting();
      reg.addEventListener("updatefound",()=>{
        const nw=reg.installing;
        if(!nw) return;
        nw.addEventListener("statechange",()=>{
          if(nw.state==="installed" && navigator.serviceWorker.controller) pushWaiting();
        });
      });
      const check=()=>{ reg.update().then(pushWaiting).catch(()=>{}); };
      check();
      setInterval(check,60*60*1000);
      document.addEventListener("visibilitychange",()=>{
        if(document.visibilityState==="visible") check();
      });
    }).catch(()=>{});
  });
}

/* ---------- boot ---------- */
initFirebase();
Promise.all([
  fetch("bank.json").then(r=>r.json()),
  fetch("books.json").then(r=>r.json()).catch(()=>({books:[]}))
]).then(([b,bk])=>{
  BANK=b; BOOKS=(bk&&bk.books)||[];
  loadDynamicBooks(BOOKS);
  const seriesSlug=new URLSearchParams(location.search).get("series");
  if(seriesSlug && seriesVols(seriesSlug).length){ currentSeries=seriesSlug; view="series"; render(); return; }
  const slug=new URLSearchParams(location.search).get("book");
  if(slug && bookBySlug(slug)){ view="books"; startBookQuiz(slug); return; }
  if(slug) view="books";
  render();
}).catch(()=>{
  app.innerHTML = `<div class="card"><h2>Our Deen</h2><p>The question bank could not be loaded. Please check your connection and refresh.</p></div>`;
});
