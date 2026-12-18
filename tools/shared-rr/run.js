/* 共有のオリジナル編成を勝率表に自動反映する（GitHub Actions で15分ごと、本人決定 2026-12-10）
   使い方:
     node run.js check   … 計算が要るかだけ調べる（Firestore を少し読むだけ。ブラウザは使わない）→ GITHUB_OUTPUT に need=1/0
     node run.js run     … 計算して Firestore の rrpub/*（勝率表）・rrmine/*（成績確認）に書く
   環境変数:
     FIREBASE_SA            サービスアカウントの鍵（JSON の中身）。GitHub の Secrets に入れる
     FIRESTORE_EMULATOR_HOST / GCLOUD_PROJECT   試験用（エミュレータ）
     RR_INDEX               計算に使う公開版 index.html（既定はリポジトリ直下）
     RR_PAGES               同時に開くページ数（既定 4＝標準ランナーのコア数）
     RR_FORCE=1             変化がなくても全部作り直す（手動実行の「全部作り直す」）
   データの置き場所（Firestore）:
     rrpub/t0,t1,t3,t5  勝率表に足す行（読み＝ログインした人、書き＝このスクリプトだけ）
     rrmine/{編成ID}    共有編成ごとの成績確認（同上）
     rrstate/*          途中結果（誰も読めない）
*/
'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const admin=require('firebase-admin');

const LIMIT=10;            // 1人あたりの共有編成の上限（本人決定 2026-12-10）
const TEST=process.env.RR_TEST==='1';   // 試験用に回数を減らす
const N=TEST?3:50;         // 1組の対戦回数（片方向）。勝率表と同じ 50回×先攻後攻
const CN=TEST?20:300,CMAX=30;      // 連戦：300回、最大30戦、引分で終わり（シミュの連戦の既定と同じ終わり方）
const LIST=['0','0.5'];    // 表に載せる Tier
const SAME3=3;             // 武将3人が同じ編成は成績上位いくつまで載せるか
const CUTS=[[0.05,'0'],[0.15,'0.5'],[0.35,'1'],[0.60,'2'],[0.80,'3'],[0.93,'4'],[Infinity,'5']]; // テンプレの分布で上位何%まで
const ALGO='rr-auto-2';    // この計算のやり方の版。変えたら全部作り直しになる（2: 連戦は平均勝ち数で点数に、本人決定 2026-12-10）
const INDEX0=process.env.RR_INDEX||path.resolve(__dirname,'../../index.html');
let INDEX=INDEX0;
/* 2026-12-17〜：公開ページはログイン画面だけになり、シミュ本体は Firestore の code/*（gzip）に置く。
   index.html に計算が入っていなければ、管理者の鍵で code/* を読んで一時ファイルに戻して使う */
async function resolveIndex(){const raw=fs.readFileSync(INDEX0);if(raw.includes('ENG.battle=function')){INDEX=INDEX0;return raw}
 const m=await db.doc('code/meta').get();if(!m.exists)throw new Error('code/meta がありません（管理画面でシミュ本体をアップロードしてください）');const M=m.data();
 const parts=[];for(let i=0;i<M.n;i++){const d=await db.doc('code/'+M.v+'_'+i).get();parts.push(Buffer.from(d.data().d))}
 const b=Buffer.concat(parts);if(M.sha&&sha(b)!==M.sha)throw new Error('code/* が壊れています');
 const html=require('zlib').gunzipSync(b);INDEX=path.join(require('os').tmpdir(),'rr-index-'+M.v+'.html');fs.writeFileSync(INDEX,html);log('シミュ本体',M.label||M.v);return html}
const NPAGE=Math.max(1,+process.env.RR_PAGES||4);
const BASE_NO=910000;

/* ---------- Firestore ---------- */
if(process.env.FIRESTORE_EMULATOR_HOST)admin.initializeApp({projectId:process.env.GCLOUD_PROJECT||'demo-sim'});
else{const sa=process.env.FIREBASE_SA;if(!sa){console.error('FIREBASE_SA がありません（GitHub の Secrets に入れてください）');process.exit(1)}
 admin.initializeApp({credential:admin.credential.cert(JSON.parse(sa))})}
const db=admin.firestore();
const now=()=>Date.now();
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const log=(...a)=>console.log(new Date().toISOString().slice(11,19),...a);

async function getState(){const d=await db.doc('rrstate/main').get();return d.exists?d.data():{known:{}}}
async function out(k,v){if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,`${k}=${v}\n`);log(k,v)}

/* ---------- check：計算が要るか ---------- */
async function check(){
 const S=await getState();const reasons=[];
 if(process.env.RR_FORCE==='1')reasons.push('手動で全部作り直し');
 if(!fs.existsSync(INDEX0))throw new Error('index.html がありません: '+INDEX0);
 if(S.sha!==sha(await resolveIndex()))reasons.push('シミュ本体が変わった');
 const known=S.known||{};const maxAt=Math.max(0,...Object.values(known).map(x=>x.at||0));
 const cnt=(await db.collection('formations').count().get()).data().count;
 if(cnt!==Object.keys(known).length)reasons.push(`件数が変わった（${Object.keys(known).length}→${cnt}）`);
 else{const q=await db.collection('formations').where('at','>',maxAt).limit(1).get();if(!q.empty)reasons.push('新しい登録')}
 if(!S.lastFull||now()-S.lastFull>24*3600e3)reasons.push('1日1回の見直し');
 await out('need',reasons.length?1:0);if(reasons.length)log('理由:',reasons.join('、'));
 return reasons.length>0}

/* ---------- ブラウザ（シミュ本体で計算） ---------- */
async function openPages(){
 const {chromium}=require('playwright');const b=await chromium.launch();
 const pages=[];const js=fs.readFileSync(path.join(__dirname,'page.js'),'utf8');
 for(let k=0;k<NPAGE;k++){const ctx=await b.newContext();
  await ctx.route('**/*',r=>{const u=r.request().url();return u.startsWith('file:')||u.startsWith('data:')?r.continue():r.abort()}); // 外部への通信は止める（Firebase・フォント）
  const p=await ctx.newPage();p.on('pageerror',()=>{});
  await p.goto('file://'+INDEX);await p.waitForFunction(()=>typeof ENG!=='undefined'&&typeof TEMPL!=='undefined'&&typeof params==='function',null,{timeout:60000});
  await p.waitForTimeout(800);await p.addScriptTag({content:js});await p.evaluate(()=>RRA.init());pages.push(p)}
 return{b,pages}}
async function pool(pages,jobs,label){let i=0,done=0;const t0=now();const res=new Array(jobs.length);
 await Promise.all(pages.map(async p=>{while(i<jobs.length){const k=i++;res[k]=await jobs[k](p);done++;
  if(done%Math.max(1,Math.ceil(jobs.length/10))===0||done===jobs.length)log(`${label} ${done}/${jobs.length}（${Math.round((now()-t0)/1000)}秒）`)}}));
 return res}

/* ---------- Tier ---------- */
const pr=(x,arr)=>{let lo=0,eq=0;for(const a of arr){if(a<x)lo++;else if(a===x)eq++}return(lo+eq/2)/arr.length};
function tierModel(pts,med){const n=pts.length;const comp=pts.map((p,i)=>.7*pr(p,pts)+.3*pr(med[i],med));
 const tierOf=c=>{const better=comp.filter(x=>x>c).length;const pos=(better+1)/n;return CUTS.find(([q])=>pos<=q+1e-9)[1]};
 return{comp,tierOf,score:(p,m)=>.7*pr(p,pts)+.3*pr(m,med)}}

/* ---------- run：計算して書く ---------- */
async function run(){
 const S=await getState();const force=process.env.RR_FORCE==='1';
 const html=await resolveIndex();const shaNow=sha(html);
 // 共有編成をすべて読む
 const snap=await db.collection('formations').get();
 const F=snap.docs.map(d=>({id:d.id,...d.data()})).filter(f=>typeof f.owner==='string');
 log('共有編成',F.length,'件');
 const {b,pages}=await openPages();const P0=pages[0];
 try{
 const info=await P0.evaluate(()=>RRA.init());const T=info.T,n=T.length;
 if(!info.RR)throw new Error('index.html に勝率表のデータ（RRDATA2）がありません');
 const TABS=info.TT.map(Number).sort((a,b)=>a-b);
 const fp=await P0.evaluate(()=>RRA.fingerprint());
 const calcKey=sha(JSON.stringify([ALGO,N,CN,CMAX,fp,info.RR,T.map(t=>[t.no,t.g])])).slice(0,16);
 const fresh=force||S.calcKey!==calcKey;
 log('シミュ',info.ver,'テンプレ',n,'件 計算キー',calcKey,fresh?'（作り直し）':'');
 if(fresh&&S.calcKey){const bt=db.batch();for(const tt of TABS)bt.set(db.doc('rrpub/t'+tt),{stale:true},{merge:true});await bt.commit()} // 作り直しの間は「旧版の値」
 // テンプレの連戦（版ごとに1回）
 let TM=(!fresh&&S.tmpl)||{};
 const need=[];for(const tt of TABS)if(!TM[tt]||TM[tt].med.length!==n)for(let i=0;i<n;i++)need.push([tt,i]);
 if(need.length){const r=await pool(pages,need.map(([tt,i])=>p=>p.evaluate(([tt,i,CN,CMAX])=>RRA.tmplChain(tt,i,CN,CMAX),[tt,i,CN,CMAX])),'テンプレの連戦');
  TM={};need.forEach(([tt,i],k)=>{TM[tt]=TM[tt]||{med:Array(n).fill(0),avg:Array(n).fill(0)};TM[tt].med[i]=r[k].med;TM[tt].avg[i]=r[k].avg})}
 // テンプレの Tier の物差し（凸ごと）
 const TB={};for(const tt of TABS){const rows=info.RR[tt].rows;const pts=Array(n).fill(0);rows.forEach(r=>pts[r.i]=r.w+r.d/2);
  TB[tt]={pts,avg:TM[tt].avg,med:TM[tt].med,M:tierModel(pts,TM[tt].avg)}}
 // 共有編成を確かめる（壊れたデータ・上限）
 const cl=await P0.evaluate(list=>list.map(s=>RRA.clean(s)),F.map(f=>f.bt||null));
 F.forEach((f,k)=>{f.btC=cl[k];f.h=f.btC?sha(JSON.stringify(f.btC)).slice(0,16):null});
 const byOwner={};F.slice().sort((a,b)=>(a.at||0)-(b.at||0)||(a.id<b.id?-1:1)).forEach(f=>{if(!f.btC){f.status='invalid';return}
  const c=byOwner[f.owner]=(byOwner[f.owner]||0)+1;f.status=c<=LIMIT?'ok':'limit'});
 const OK=F.filter(f=>f.status==='ok');
 // 各共有編成 × 凸ごとのテンプレ全部（前回の結果が使えるものは使う）
 const ST={};const jobs=[],jk=[];
 for(const f of OK){let st=null;if(!fresh){const d=await db.doc('rrstate/f_'+f.id).get();if(d.exists){st=d.data();if(st.calcKey!==calcKey||st.h!==f.h)st=null;else for(const t of Object.values(st.tabs||{}))t.vs=JSON.parse(t.vs)}}
  ST[f.id]=st||{calcKey,h:f.h,tabs:{}};
  for(const tt of TABS)if(!ST[f.id].tabs[tt]){jk.push([f.id,tt]);jobs.push(p=>p.evaluate(([bt,tt,N,CN,CMAX])=>RRA.vsTemplates(bt,tt,N,CN,CMAX),[f.btC,tt,N,CN,CMAX]))}}
 if(jobs.length){const r=await pool(pages,jobs,'共有編成×テンプレ');jk.forEach(([id,tt],k)=>{ST[id].tabs[tt]={vs:r[k].vs.map(v=>v.slice(0,7)),med:r[k].med,avg:r[k].avg};ST[id].dirty=true})}
 // Tier と表に載せる判定
 const key=f=>f.btC.g.map(g=>g.name+':'+g.tac.slice().sort().join(',')).join('|');
 const gkey=f=>f.btC.g.map(g=>g.name).sort().join('・');
 const R={};const listed={};
 for(const f of OK){R[f.id]={};for(const tt of TABS){const t=ST[f.id].tabs[tt];let W=0,D=0,L=0;t.vs.forEach(v=>{W+=v[0];D+=v[1];L+=v[2]});const tot=W+D+L;
  const pts=(W+D/2)/tot;const sc=TB[tt].M.score(pts,t.avg);R[f.id][tt]={w:W/tot,d:D/tot,l:L/tot,pts,med:t.med,avg:t.avg,score:sc,tier:TB[tt].M.tierOf(sc),
   my:Math.round(t.vs.reduce((a,v)=>a+v[3],0)/(2*n))}}}
 for(const tt of TABS){const cand=OK.filter(f=>LIST.includes(R[f.id][tt].tier)).sort((a,b)=>R[b.id][tt].score-R[a.id][tt].score||R[b.id][tt].w-R[a.id][tt].w||(a.at||0)-(b.at||0));
  const seen={},g3={},L=[];
  for(const f of cand){const k=key(f);if(seen[k]){seen[k].same.push(f);R[f.id][tt].dupOf=seen[k].f.id;continue}
   const g=gkey(f);g3[g]=(g3[g]||0)+1;if(g3[g]>SAME3){R[f.id][tt].cut='same3';continue}
   const e={f,same:[f]};seen[k]=e;L.push(e)}
  listed[tt]=L}
 // 表に載った共有編成どうしの対戦（凸は登録のままなので、凸のタブに関係なく1回だけ）
 let PR=(!fresh&&(await db.doc('rrstate/pairs').get()).data())||{};if(PR.calcKey!==calcKey)PR={calcKey,p:{}};
 const pk=(a,b)=>a.id+':'+a.h+'|'+b.id+':'+b.h;const pj=[],pp=[];const U=new Map();
 for(const tt of TABS)for(const e of listed[tt])U.set(e.f.id,e.f);
 const UL=[...U.values()].sort((a,b)=>a.id<b.id?-1:1);
 for(let x=0;x<UL.length;x++)for(let y=x+1;y<UL.length;y++){const k=pk(UL[x],UL[y]);if(!PR.p[k]){pp.push(k);pj.push(p=>p.evaluate(([a,b,N])=>RRA.pair(a,b,N),[UL[x].btC,UL[y].btC,N]))}}
 if(pj.length){const r=await pool(pages,pj,'共有編成どうし');pp.forEach((k,i)=>PR.p[k]=r[i].slice(0,7))}
 const pres=(a,b)=>{const k1=pk(a,b);if(PR.p[k1])return PR.p[k1];const v=PR.p[pk(b,a)];return v&&[v[2],v[1],v[0],v[5],v[6],v[3],v[4]]}; // a から見た結果
 // 表示名
 const owners=[...new Set(F.map(f=>f.owner))];const NAME={};
 await Promise.all(owners.map(async u=>{try{const d=await db.doc('profiles/'+u).get();NAME[u]=d.exists?String(d.data().name||''):''}catch(e){NAME[u]=''}}));
 const nm=u=>NAME[u]||'名前なし';
 // 勝率表の行（凸ごと）
 const at=now();const writes=[];
 for(const tt of TABS){const base=info.RR[tt];const L=listed[tt];const m=L.length;const Nb=base.N;
  const rows=[];
  // テンプレの行：元の表（テンプレどうし）＋表に載った共有編成との対戦
  const tot0=(n-1)*2*Nb;
  base.rows.forEach(r=>{let w=Math.round(r.w*tot0),d=Math.round(r.d*tot0),l=Math.round(r.l*tot0),my=r.my*(n-1)*2,cnt=(n-1)*2;
   let worst=r.worst.slice(),wm=r.worst[1]-r.worst[2],best=r.best.slice(),bm=null;
   L.forEach((e,k)=>{const v=ST[e.f.id].tabs[tt].vs[r.i];w+=v[2];d+=v[1];l+=v[0];my+=v[5];cnt+=2;const tb=2*N,lo=v[0]/tb,wi=v[2]/tb;
    if(lo-wi>wm){wm=lo-wi;worst=[BASE_NO+k+1,+lo.toFixed(3),+wi.toFixed(3)]}});
   const t=w+d+l;rows.push({i:r.i,w:+(w/t).toFixed(4),d:+(d/t).toFixed(4),l:+(l/t).toFixed(4),my:Math.round(my/cnt),worst,best})});
  // 共有編成の行：テンプレ全部＋ほかの載った共有編成
  L.forEach((e,k)=>{const t=ST[e.f.id].tabs[tt];let w=0,d=0,l=0,my=0,cnt=0,worst=null,wm=-9,best=null,bm=-9;
   const add=(v,no)=>{w+=v[0];d+=v[1];l+=v[2];my+=v[3];cnt+=2;const tb=2*N,lo=v[2]/tb,wi=v[0]/tb;if(lo-wi>wm){wm=lo-wi;worst=[no,+lo.toFixed(3),+wi.toFixed(3)]}if(wi-lo>bm){bm=wi-lo;best=[no,+wi.toFixed(3)]}};
   t.vs.forEach((v,j)=>add(v,T[j].no));L.forEach((o,k2)=>{if(k2!==k)add(pres(e.f,o.f),BASE_NO+k2+1)});
   const s=w+d+l;rows.push({i:n+k,w:+(w/s).toFixed(4),d:+(d/s).toFixed(4),l:+(l/s).toFixed(4),my:Math.round(my/cnt),worst,best})});
  const rk=rows.slice().sort((a,b)=>b.w-a.w||a.l-b.l);rk.forEach((r,k)=>r.rank=k+1);
  const orig=L.map((e,k)=>{const f=e.f,bt=f.btC;return{no:BASE_NO+k+1,fid:f.id,name:String(f.name||'').slice(0,40),owners:[...new Set(e.same.map(x=>nm(x.owner)))],ids:e.same.map(x=>x.id),
   type:bt.type,g:bt.g.map(g=>({n:g.name,a:g.tac[1]||'',b:g.tac[2]||''})),tt:(f.team&&Array.isArray(f.team.g))?f.team.g.map(g=>String(g.tt??'')):[],tier:R[f.id][tt].tier,med:R[f.id][tt].med,avg:R[f.id][tt].avg}});
  orig.forEach((o,k)=>{const r=rows[n+k];o.rank=r.rank;e2r(L[k],tt,r)});
  writes.push(['rrpub/t'+tt,{tt,ver:info.ver,calcKey,at,stale:false,n,N:Nb,
   tmpl:T.map((t,i)=>({tier:TB[tt].M.tierOf(TB[tt].M.comp[i]),med:TB[tt].med[i],avg:TB[tt].avg[i]})),orig,rows}])}
 function e2r(e,tt,r){for(const x of e.same){R[x.id][tt].rank=r.rank;R[x.id][tt].tw=r.w;R[x.id][tt].td=r.d;R[x.id][tt].tl=r.l}}
 // 成績確認（共有編成ごと）
 for(const f of F){const doc={owner:f.owner,fat:f.at||0,ver:info.ver,calcKey,at,status:f.status,n,limit:LIMIT};
  if(f.status==='ok'){doc.tabs={};for(const tt of TABS){const x=R[f.id][tt];const inT=listed[tt].some(e=>e.same.some(s=>s.id===f.id));
   doc.tabs[tt]={tier:x.tier,w:+x.w.toFixed(4),d:+x.d.toFixed(4),l:+x.l.toFixed(4),pts:+x.pts.toFixed(4),med:x.med,avg:x.avg,my:x.my,
    listed:inT,rank:inT?x.rank:null,of:n+listed[tt].length,tw:inT?x.tw:null,td:inT?x.td:null,tl:inT?x.tl:null,dupOf:x.dupOf||null,cut:x.cut||null}}}
  writes.push(['rrmine/'+f.id,doc])}
 // 消えた編成の後始末
 const ids=new Set(F.map(f=>f.id));const dels=[];
 for(const id of Object.keys(S.known||{}))if(!ids.has(id)){dels.push('rrmine/'+id,'rrstate/f_'+id)}
 // 途中結果
 for(const f of OK)if(ST[f.id].dirty){const {dirty,...o}=ST[f.id];const tabs={};for(const [tt,t] of Object.entries(o.tabs))tabs[tt]={...t,vs:JSON.stringify(t.vs)};writes.push(['rrstate/f_'+f.id,{...o,tabs}])}
 const keep=new Set(UL.map(f=>f.id+':'+f.h));for(const k of Object.keys(PR.p)){const [a,c]=k.split('|');if(!keep.has(a)||!keep.has(c))delete PR.p[k]}
 writes.push(['rrstate/pairs',PR]);
 writes.push(['rrstate/main',{sha:shaNow,calcKey,ver:info.ver,lastFull:at,tmpl:TM,known:Object.fromEntries(F.map(f=>[f.id,{at:f.at||0,h:f.h||''}]))}]);
 for(let i=0;i<writes.length;i+=400){const bt=db.batch();writes.slice(i,i+400).forEach(([p,d])=>bt.set(db.doc(p),d));await bt.commit()}
 for(let i=0;i<dels.length;i+=400){const bt=db.batch();dels.slice(i,i+400).forEach(p=>bt.delete(db.doc(p)));await bt.commit()}
 for(const tt of TABS)log(`${tt}凸：表に載った共有編成 ${listed[tt].length}件`);
 log('完了')
 }finally{await b.close()}}

(async()=>{const m=process.argv[2]||'run';
 try{if(m==='check')await check();else if(m==='run')await run();else throw new Error('check か run を指定')}
 catch(e){console.error(e&&e.stack||e);process.exit(1)}process.exit(0)})();
