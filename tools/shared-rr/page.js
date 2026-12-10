/* 共有編成の自動計算（GitHub Actions）用：公開版 index.html を開いたページの中で動く部分。
   シミュ本体の関数（TEMPL・teamFromTemplate・ENG.battle・params・GMAP・TYPES）をそのまま使う。 */
window.RRA=(function(){
const OPT=tt=>({lv:50,fl:5,lk:7,useTl:true,useKa:true,useHg:true,useFr:true,tt,troops:10000});/* 勝率表（rr216.js）と同じ条件 */
const TPL=()=>TEMPL.filter(t=>!t.shared&&!t.custom&&t.no<800000);
let P=null;const cache={};
function team(tt,j){const k=tt+":"+j;if(!cache[k])cache[k]=teamFromTemplate(TPL()[j],OPT(tt));return cache[k]}
function hash(s){let h=2166136261>>>0;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)>>>0}return h.toString(16)}
const fin=(v,lo,hi,d)=>{v=+v;return Number.isFinite(v)?Math.min(hi,Math.max(lo,v)):d};
/* login-sync.js の cleanBt と同じ（他人のデータは一覧にある武将・特性・戦法だけ・数値は範囲内） */
function cleanBt(bt){try{if(!bt||!Array.isArray(bt.g)||bt.g.length!==3)return null;if(typeof TYPES!=="undefined"&&!TYPES.includes(bt.type))return null;
 const g=bt.g.map(x=>{const G=GMAP.get(String(x&&x.name));if(!G)throw 0;
  const tac=(Array.isArray(x.tac)?x.tac:[]).map(String).filter(n=>ENG.lib[n]||(ENG.hg&&ENG.hg(n))).slice(0,12);
  const mods=(Array.isArray(x.mods)?x.mods:[]).filter(m=>Array.isArray(m)&&["phyOut","magOut","s"].includes(m[0])).map(m=>m.length>2?[m[0],fin(m[1],-1,100,0),fin(m[2],0,10,0)]:[m[0],fin(m[1],-1,1,0)]).slice(0,6);
  return{name:G.n,sex:G.sex,house:G.house,fac:G.fac,traits:(Array.isArray(x.traits)?x.traits:[]).map(String).filter(t=>G.tr.includes(t)),
   w:fin(x.w,0,1500,0),c:fin(x.c,0,1500,0),i:fin(x.i,0,1500,0),s:fin(x.s,0,1500,0),t:10000,g:fin(x.g,0,10000,0),r:fin(x.r,0,10000,0),m:fin(x.m,0,10000,0),tb:fin(x.tb,0,1,0),tac,mods}});
 return{type:bt.type,morale:fin(bt.morale,0,200,100),g}}catch(e){return null}}
const cp=o=>JSON.parse(JSON.stringify(o));
/* A を先攻（side0）で N 回。A から見た [勝,分,負,A残り兵合計,B残り兵合計,A戦死合計,B戦死合計] */
function fight(A,B,N){let w=0,d=0,l=0,ma=0,mb=0,da=0,db=0;
 for(let k=0;k<N;k++){const r=ENG.battle([A,B],P,false);if(r.winner===0)w++;else if(r.winner===1)l++;else d++;
  for(const u of r.units){if(u.side===0){ma+=u.hp;da+=u.dead}else{mb+=u.hp;db+=u.dead}}}
 return[w,d,l,ma,mb,da,db]}
/* 両方向 N 回ずつ → X から見た [勝,分,負,X残り兵の平均の和(2方向),X戦死の平均,Y残り兵の平均の和(2方向),Y戦死の平均] */
function both(X,Y,N){const a=fight(X,Y,N),b=fight(Y,X,N);return[a[0]+b[2],a[1]+b[1],a[2]+b[0],Math.round(a[3]/N)+Math.round(b[4]/N),Math.round((a[5]+b[6])/(2*N)),Math.round(a[4]/N)+Math.round(b[3]/N),Math.round((a[6]+b[5])/(2*N))]}
/* 連戦（シミュの chainSim0 と同じ：相手はテンプレから無作為、引分で終わり、最大 MAX 戦） */
function chain(me0,tt,N,MAX){const n=TPL().length;const wins=[];
 for(let r=0;r<N;r++){const hp=me0.g.map(g=>g.t);let w=0,k=0;
  for(;;){if(k>=MAX)break;const j=Math.floor(Math.random()*n);const me={...me0,g:me0.g.map((g,x)=>({...g,t:hp[x]}))};
   const res=ENG.battle([me,team(tt,j)],P,false);k++;res.units.filter(u=>u.side===0).forEach((u,x)=>hp[x]=Math.max(0,Math.round(u.hp)));
   if(res.winner===0)w++;else break;if(hp[0]<=0)break}
  wins.push(w)}
 wins.sort((a,b)=>a-b);return{med:wins[Math.floor(N/2)],avg:+(wins.reduce((a,x)=>a+x,0)/N).toFixed(2)}}
return{
 init(){P=params();const R=typeof RRDATA2!=="undefined"?RRDATA2:null;const sv=document.getElementById("simver");
  return{ver:sv?sv.textContent.trim():"",T:TPL().map(t=>({no:t.no,tier:String(t.tier),fam:t.fam,type:t.type,g:t.g.map(g=>g.slice(0,3))})),
   RR:R,TT:R?Object.keys(R):[]}},
 /* 計算が変わったかを見る指紋：乱数を固定してテンプレ同士を戦わせた結果 */
 fingerprint(){const rnd=Math.random;let s=20261210>>>0;Math.random=()=>{s=(s+0x6D2B79F5)>>>0;let t=s;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return((t^t>>>14)>>>0)/4294967296};
  try{const n=TPL().length,out=[];for(const tt of [0,5])for(let k=0;k<24;k++){const i=(k*37)%n,j=(k*53+11)%n;if(i===j)continue;const r=ENG.battle([teamFromTemplate(TPL()[i],OPT(tt)),teamFromTemplate(TPL()[j],OPT(tt))],P,false);
   out.push(r.winner+":"+r.units.map(u=>Math.round(u.hp)).join(","))}return hash(out.join("|"))}finally{Math.random=rnd}},
 clean(s){let bt=null;try{bt=typeof s==="string"?JSON.parse(s):null}catch(e){}return cleanBt(bt)},
 /* 共有編成1件を、ある凸のテンプレ全部と両方向 N 回ずつ＋連戦 */
 vsTemplates(bt,tt,N,CN,CMAX){const n=TPL().length,vs=[];const X=cp(bt);
  for(let j=0;j<n;j++)vs.push(both(X,team(tt,j),N));const c=chain(X,tt,CN,CMAX);return{vs,med:c.med,avg:c.avg}},
 pair(a,b,N){return both(cp(a),cp(b),N)},
 tmplChain(tt,i,CN,CMAX){return chain(cp(team(tt,i)),tt,CN,CMAX)}
}})();
