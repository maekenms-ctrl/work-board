// voice.js — 声で作業ボードを動かす（お試し・第1段階：決まった言い方。AI は使わない＝料金なし）（12/7）
//  ・聞き取りは端末に付いている音声入力（Web Speech API）。使えない端末では、文字で入れる欄（キーボードのマイクでも入れられる）
//  ・読み上げは端末の speechSynthesis（無料）
//  ・作業指示を変える操作（工程の完了・部品入荷・配置図の移動）は、必ず確認を出し「はい」で実行する
//  ・画面を動かすだけの操作（作業指示を開く・項目へ飛ぶ・今どこ？）は、確認なしですぐ行う
//  ・12/7：カメラ・声で撮るはやめた（iPhone ではカメラ中に聞き取りがほぼ動かないため）
//  ・12/7：iPhone のホーム画面の ARK では、最初からキーボードのマイク（Apple の音声入力。聞き取りが確実）で入れる
//  ・ARK通知の 🎤 で聞いた文は、ARK（hub.html）を通して {ark:'voice'} で届く。ARK の外では #voice=… で届く
(function(){
'use strict';
var VC_VER='2026-12-08b';
var SR=window.SpeechRecognition||window.webkitSpeechRecognition||null;
var V={rec:null};

// ── 文字をそろえる ──
function kata(s){ return String(s||'').replace(/[ぁ-ゖ]/g,function(c){ return String.fromCharCode(c.charCodeAt(0)+0x60); }); }
var KN={'〇':0,'零':0,'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
// 「六千七百八十五」→ 6785、「ろくななはちご」のような読みはそのまま（端末がふつうは数字で返す）
function kanjiNum(s){
  return String(s).replace(/[〇零一二三四五六七八九十百千]+/g,function(m){
    if(!/[十百千]/.test(m)) return m.split('').map(function(c){ return KN[c]; }).join('');
    var t=0,n=0; for(var i=0;i<m.length;i++){ var c=m[i];
      if(c in KN) n=KN[c]; else { var u=c==='十'?10:c==='百'?100:1000; t+=(n||1)*u; n=0; } }
    return String(t+n); });
}
function norm(s){ return kanjiNum(kata(String(s||'').normalize('NFKC'))).replace(/(\d),(?=\d{3})/g,'$1').replace(/[\s　、。．,.!！?？「」]/g,'').toUpperCase(); }

// ── 言葉の辞書 ──
var STEP_W=[['bankin',['鈑金','板金','バンキン','取替','取り替え','トリカエ']],['toso',['塗装','トソウ','トソー']],['migaki',['磨き','ミガキ','仕上げ','シアゲ']],
  ['kumitsuke',['組付','組み付け','組付け','組み付','クミツケ','組立','組み立て']],['seibi',['整備','セイビ']],['shaken',['車検','シャケン']],['obd',['OBD','オービーディー','オービーデー','OBD点検']],
  ['kensa',['洗車','センシャ','戦車','千社','完成検査','カンセイケンサ']]];
var SEC_W=[['steps',['工程','担当','コウテイ','タントウ']],['pay',['保険','ホケン','支払い','支払','シハライ','区分']],['parts',['部品','ブヒン','パーツ']],
  ['photo',['写真','シャシン']],['area',['作業箇所','箇所','カショ']],['note',['注意事項','注意','チュウイ']],['src',['依頼元','イライモト']],
  ['car',['車両','シャリョウ','車検証']],['loan',['代車','ダイシャ']],['sup',['ガラス','コーティング']],['aja',['立会い','立ち会い','タチアイ','AJ','エージェー']]];
var NEXT_W=['次の工程','ツギノコウテイ','次へ','次に進','ツギニススメ','ツギヘ'];
var DONE_W=['完了','カンリョウ','官僚','カンリョ','できた','デキタ','出来た','上がり','アガリ','上がった','アガッタ','終わり','オワリ','終わった','オワッタ','済み','スミ','完成','終了'];
var KANA_D={'1':['イチ'],'2':['ニ'],'3':['サン'],'4':['ヨン','シ'],'5':['ゴ'],'6':['ロク'],'7':['ナナ','シチ'],'8':['ハチ'],'9':['キュウ','ク'],'10':['ジュウ']};
var KANA_P={'中':['ナカ','チュウ'],'北':['キタ','ホク'],'南':['ミナミ','ナン'],'東':['ヒガシ','トウ'],'西':['ニシ','セイ'],'寺横':['テラヨコ'],'その他':['ソノタ','ソノホカ'],'外':['ソト'],'前':['マエ'],'奥':['オク'],'裏':['ウラ'],'横':['ヨコ'],'駐車場':['チュウシャジョウ']};
function has(t,ws){ for(var i=0;i<ws.length;i++) if(t.indexOf(norm(ws[i]))>=0) return ws[i]; return ''; }
// 置き場所の名前の読み方：「中4」→ 中4・ナカ4・チュウ4・ナカヨン・チュウヨン…
function spaceForms(name){
  var n=norm(name), out=[n], m=String(name||'').normalize('NFKC').replace(/\s/g,'').match(/^(.*?)(\d{1,2})?$/), pre=m?m[1]:name, d=m&&m[2]?m[2]:'';
  var pres=[norm(pre)]; Object.keys(KANA_P).forEach(function(k){ if(pre===k) pres=pres.concat(KANA_P[k]); });
  var ds=d?[d].concat(KANA_D[d]||[]):[''];
  pres.forEach(function(p){ ds.forEach(function(x){ out.push(norm(p+x)); }); });
  return out.filter(function(x,i,a){ return x&&a.indexOf(x)===i; });
}
function findSpace(t){
  var best=null,bl=0; ((G('YARD')||{}).spaces||[]).forEach(function(s){ spaceForms(s.name).forEach(function(f){ if(f.length>bl&&t.indexOf(f)>=0){ best=s; bl=f.length; } }); });
  return best;
}
// 文の中の置き場所を、前から順に全部（重ならないよう長い読みを優先。数字だけの名前は使わない）。12/7
function findSpaces(t){
  var c=[]; ((G('YARD')||{}).spaces||[]).forEach(function(s){ spaceForms(s.name).forEach(function(f){ if(/^\d+$/.test(f)) return; var i=t.indexOf(f); while(i>=0){ c.push({s:s,i:i,e:i+f.length}); i=t.indexOf(f,i+1); } }); });
  c.sort(function(a,b){ return (b.e-b.i)-(a.e-a.i)||a.i-b.i; });
  var out=[]; c.forEach(function(x){ if(!out.some(function(y){ return x.i<y.e&&y.i<x.e; })) out.push(x); });
  return out.sort(function(a,b){ return a.i-b.i; });
}
// 「中4へ」「中4に移動」は移す先。「中4の車」「中4にある車」は車を選ぶ
function moveTo(t,x){ var a=t.slice(x.e); return /^(ヘ|マデ)/.test(a)||/^ニ(?!アル|イル|オイテ|置イテ|止メテ|トメテ)/.test(a)||/移動|イドウ|動カ|ウゴカ|移シテ|ウツシテ/.test(a); }

// ── 車を探す（工場にいる車＝納車済でない作業指示）──
function G(n){   // 作業ボードの let/const の値は window から見えないので、名前で直接読む
  try{ switch(n){ case 'JOBS': return JOBS; case 'YARD': return YARD; case 'WO_STEPS': return WO_STEPS; case 'M_TILES': return M_TILES; case 'WO_CUR': return WO_CUR; case 'SEC': return SEC; case 'CLOUD': return CLOUD; case 'WO_DEV': return WO_DEV; case 'LB': return LB; case 'LOANER_CARS': return window.LOANER_CARS; } }catch(e){}
  return null; }
function liveJobs(){ return (G('JOBS')||[]).filter(function(j){ return j&&!j.archived&&!j.deleted; }); }
function plateDigits(j){ try{ return String(_ydPlate(j.plate)||'').replace(/\D/g,''); }catch(e){ return ''; } }
// 数字の読み（「ろくななはちご」→6785）：数字の言葉が3つ以上続くときだけ数字にする（「に」「し」だけを数字にしないため）
var KD=[['キュウ',9],['ロク',6],['ナナ',7],['シチ',7],['ハチ',8],['イチ',1],['サン',3],['ヨン',4],['ゼロ',0],['レイ',0],['マル',0],['ニ',2],['ゴ',5],['シ',4],['ク',9]];
function kanaDigits(t){
  var re=new RegExp('(?:'+KD.map(function(x){ return x[0]; }).join('|')+'){3,}','g');
  return t.replace(re,function(m){ var o='',i=0; while(i<m.length){ for(var k=0;k<KD.length;k++){ if(m.substr(i,KD[k][0].length)===KD[k][0]){ o+=KD[k][1]; i+=KD[k][0].length; break; } } if(k===KD.length) i++; } return o; });
}
// 車種の比べ方をゆるくする（伸ばす音・小さい字・ヴ を気にしない）
function loose(s){ return norm(s).replace(/ヴァ/g,'バ').replace(/ヴィ/g,'ビ').replace(/ヴェ/g,'ベ').replace(/ヴォ/g,'ボ').replace(/ー/g,'').replace(/[ァィゥェォッャュョヮ]/g,function(c){ return String.fromCharCode(c.charCodeAt(0)+1); }).replace(/ヴ/g,'ブ'); }
function findCars(t0){
  // 置き場所の名前（「中4」の 4 など）は、番号・車種として読まない。12/7
  var sps=findSpaces(t0), t=t0; sps.slice().sort(function(a,b){ return b.i-a.i; }).forEach(function(x){ t=t.slice(0,x.i)+'＿'+t.slice(x.e); });
  // 「67-85」「67の85」「6,785」→ 6785。5けた以上は下4けた
  var t2=kanaDigits(t).replace(/(\d{1,2})[-‐－ー―ノ・](\d{2})(?!\d)/g,'$1$2');
  var nums=(t2.match(/\d+/g)||[]).map(function(x){ return x.length>4?x.slice(-4):x; });
  var L=liveJobs(), lt=loose(t);
  var byCar=L.filter(function(j){ var c=loose(j.car); return c&&c.length>=2&&lt.indexOf(c)>=0; });
  var hit=[];
  for(var i=0;i<nums.length&&!hit.length;i++){ var n=nums[i]; hit=L.filter(function(j){ var p=plateDigits(j); return p&&p===n; }); }
  // ぴったりの番号がないとき：3けた以上なら、下のけたが同じ車（「785」→ 6785）
  for(var i2=0;i2<nums.length&&!hit.length;i2++){ var n2=nums[i2]; if(n2.length>=3) hit=L.filter(function(j){ var p=plateDigits(j); return p&&p.length>n2.length&&p.slice(-n2.length)===n2; }); }
  if(hit.length>1&&byCar.length){ var h2=hit.filter(function(j){ return byCar.indexOf(j)>=0; }); if(h2.length) hit=h2; }
  if(!hit.length&&byCar.length) hit=byCar;
  // ナンバー無（H列が「ー」）の車：車台番号の下4桁でも探す（番号で見つからないときだけ）。12/7
  for(var i3=0;i3<nums.length&&!hit.length;i3++){ var n3=nums[i3]; if(n3.length>=3) hit=L.filter(function(j){ var c=chassisDigits(j); return c&&c.length>=n3.length&&c.slice(-n3.length)===n3; }); }
  // 番号も車種も言わず、置き場所だけ →「中4の車」＝そこに置いてある車（移す先のときは除く）。12/7
  var by=null;
  if(!nums.length&&!byCar.length&&sps.length&&(sps.length>=2||!moveTo(t0,sps[0]))){ by=sps[0].s; hit=L.filter(function(j){ return j.slot===by.id; }); }
  return {list:hit,said:nums.length||byCar.length||!!by,bySpace:by,spaces:sps};
}
function chassisDigits(j){ var c=String(j&&j.chassis||'').normalize('NFKC'), m=c.match(/(\d+)\D*$/); return m?m[1].slice(-4):''; }
function slotName(j){ var s=j&&j.slot&&((G('YARD')||{}).spaces||[]).find(function(x){ return x.id===j.slot; }); return s?s.name:''; }
function carLabel(j){ var p=plateDigits(j), cd=p?'':chassisDigits(j); return [j.car||'',p||(cd?'車台'+cd:'')].filter(Boolean).join(' ')||(typeof _woTitle==='function'?_woTitle(j):'車'); }
function stepName(k){ var s=(G('WO_STEPS')||[]).find(function(x){ return x.k===k; }); return s?s.n:k; }

// ── 12/8：質問（予定・納期遅れ・空いている代車）を読む。車を言っていないときだけ ──
function parseAsk(raw){
  var t=norm(raw); if(!t) return null;
  var car=findCars(t); if(car.said&&!/代車|ダイシャ/.test(t)) return null;
  var td=_woToday(), add=function(d,n){ var x=new Date(d+'T00:00:00'); x.setDate(x.getDate()+n); return _ymd(x); }, a='', b='';
  if(/明後日|アサッテ/.test(t)) a=add(td,2);
  else if(/明日|アシタ|アス(?!ト)/.test(t)) a=add(td,1);
  else if(/今日|本日|キョウ|ホンジツ/.test(t)) a=td;
  else if(/来週|ライシュウ/.test(t)){ var w=new Date(td+'T00:00:00').getDay(); a=add(td,(8-w)%7||7); b=add(a,6); }
  else if(/今週|コンシュウ/.test(t)){ var w2=new Date(td+'T00:00:00').getDay(); a=td; b=add(td,(7-w2)%7); }
  var md=t.match(/(\d{1,2})(?:月|\/)(\d{1,2})日?/); if(md){ var y=+td.slice(0,4), mm=+md[1], dd=+md[2]; if(mm>=1&&mm<=12&&dd>=1&&dd<=31){ var ds=y+'-'+String(mm).padStart(2,'0')+'-'+String(dd).padStart(2,'0'); if(ds<add(td,-180)) ds=(y+1)+ds.slice(4); a=ds; b=''; } }
  var ask=/予定|ヨテイ|何台|ナンダイ|イクツ|教エ|オシエ|ハ$|ドレ|ドノ|アル$|アリマス/.test(t);
  if(/納期遅レ|ノウキオクレ|納期ガ遅|遅レテイル|遅レテル/.test(t)) return {k:'ask',r:{plan:'late'},car:{list:[],said:0}};
  if(/代車|ダイシャ/.test(t)&&/空|アイテ|アイテル|アキ|使エ|ツカエ|貸セ|カセ/.test(t)) return {k:'ask',r:{plan:'loaner',date:a,date_to:b},car:{list:[],said:0}};
  if(car.said) return null;
  var ki=/入庫|ニュウコ|入ッテクル|ハイッテクル|来ル車|クル車/.test(t), kd=/納車|ノウシャ/.test(t), ko=/出庫|シュッコ/.test(t);
  if((ki||kd||ko)&&(a||ask)) return {k:'ask',r:{plan:ki&&!kd&&!ko?'in':kd&&!ki&&!ko?'due':ko&&!ki&&!kd?'out':'',date:a,date_to:b},car:{list:[],said:0}};
  if(a&&/予定|ヨテイ/.test(t)) return {k:'ask',r:{plan:'',date:a,date_to:b},car:{list:[],said:0}};
  return null;
}

// ── 文を読んで、やることを決める ──
function parse(raw){
  var t=norm(raw); if(!t) return null;
  var car=findCars(t), st=null;
  STEP_W.forEach(function(x){ if(!st&&has(t,x[1])) st=x[0]; });
  var done=!!has(t,DONE_W), next=!!has(t,NEXT_W), strong=!!has(t,DONE_W.filter(function(w){ return !/^(済み|スミ)$/.test(w); }));
  if(/納車|ノウシャ|出庫|シュッコ/.test(t)) return car.said?{k:'menu',car:car}:null;   // 納車・出庫は声では行わない（ボタンを出すだけ）
  // 12/7：当てはまる操作を全部数え、2つ以上なら行わずにボタンを出す（「入庫済み」が「完了」と読まれた件の再発防止）
  var c=[];
  if(/入庫|ニュウコ|入コ|到着|トウチャク|着イタ|ツイタ|来マシタ|キマシタ/.test(t)&&!/予定|ヨテイ/.test(t)) c.push({k:'checkIn',car:car});
  if(/部品|ブヒン|パーツ|物品/.test(t)&&/入荷|ニュウカ|届イ|トドイ|入ッタ|ハイッタ|来タ|キタ/.test(t)) c.push({k:'partsIn',car:car});
  if(st&&done) c.push({k:'stepDone',car:car,step:st});
  else if(!st&&(strong||next)&&car.said) c.push({k:'stepDone',car:car,step:'next'});   // 「6785 完了」→ 今の工程（「済み」だけでは行わない）
  if(/ドコ|場所ハ|バショハ|居ル|イル/.test(t)) c.push({k:'where',car:car});
  var sx=car.spaces||[], sp=null; if(car.bySpace){ if(sx.length>=2) sp=sx[sx.length-1].s; } else if(sx.length) sp=sx[sx.length-1].s;   // 「中4の車を北2へ」→ 北2 へ
  if(sp&&sp!==car.bySpace) c.push({k:'move',car:car,space:sp});   // 車を言わない「中4へ」→「どの車ですか？」
  if(c.length>1) return car.said?{k:'menu',car:car,unsure:true}:null;
  if(c.length===1) return c[0];
  var sec=null; SEC_W.forEach(function(x){ if(!sec&&has(t,x[1])) sec=x[0]; });
  if(sec) return {k:'sec',car:car,sec:sec};
  if(car.said&&/開|ヒラ|アケ|見セ|ミセ|出シテ|ダシテ|作業指示/.test(t)) return {k:'open',car:car};
  if(car.said) return {k:'menu',car:car};   // 車だけ言った → その車でできることのボタン
  return null;
}

// ── AI の通訳（Claude Haiku。別の Apps Script「声の通訳」）12/7 ──
//  ・URL は作業ボードの設定（配置図の共有設定 YARD.vt）に入れる。チームにログインしている端末だけが読める
//  ・送るのは話した文だけ。答えは決まった形（action・num・model・step・at・to・sec）で、作業ボードが本当にある車・工程かを確かめて使う
function vtUrl(){ var Y=G('YARD'); return (Y&&typeof Y.vt==='string'&&/^https:\/\/script\.google(usercontent)?\.com\//.test(Y.vt))?Y.vt:''; }
function vtAsk(text){
  var u=vtUrl(); if(!u||!window.fetch) return Promise.resolve(null);
  var ac=window.AbortController?new AbortController():null, tm=setTimeout(function(){ try{ ac&&ac.abort(); }catch(e){} },7000);
  return fetch(u+(u.indexOf('?')>=0?'&':'?')+'text='+encodeURIComponent(String(text||'').slice(0,200)),{cache:'no-store',redirect:'follow',signal:ac?ac.signal:undefined})
    .then(function(r){ return r.json(); }).then(function(j){ clearTimeout(tm); return j&&j.ok&&j.r&&j.r.action?j.r:null; })
    .catch(function(e){ clearTimeout(tm); console.warn('声の通訳',e); return null; });
}
var VT_ACT={checkIn:1,partsIn:1,where:1,open:1,menu:1,stepDone:1,nextDone:1,move:1,sec:1,schedule:1};
function fromAI(r){
  if(!r||!VT_ACT[r.action]) return null;
  var ct=[r.num||'',r.model||''].join(' ').trim(), car;
  if(ct) car=findCars(norm(ct));
  else if(r.at){ var a=findSpace(norm(r.at)); car=a?{list:liveJobs().filter(function(j){ return j.slot===a.id; }),said:1,bySpace:a,spaces:[]}:{list:[],said:1}; }
  else car={list:[],said:0};
  switch(r.action){
    case 'stepDone': return (WO_STEPS_K().indexOf(r.step)>=0)?{k:'stepDone',car:car,step:r.step}:(car.said?{k:'menu',car:car}:null);
    case 'nextDone': return {k:'stepDone',car:car,step:'next'};
    case 'move': var sp=findSpace(norm(r.to||'')); return sp?{k:'move',car:car,space:sp}:(car.said?{k:'menu',car:car}:null);
    case 'sec': return r.sec?{k:'sec',car:car,sec:r.sec}:(car.said?{k:'menu',car:car}:null);
    case 'schedule': return {k:'ask',r:r,car:{list:[],said:0}};
    default: return {k:r.action,car:car};
  }
}
function WO_STEPS_K(){ return (G('WO_STEPS')||[]).map(function(x){ return x.k; }); }

// ── 画面（聞いている・確認・選ぶ）──
function locked(){ var S=G('SEC'); return !!(S&&S.ok&&!S.key); }
function css(){ if(document.getElementById('vc-css')) return; var s=document.createElement('style'); s.id='vc-css';
  s.textContent='#vc-btn{position:fixed;right:calc(14px + env(safe-area-inset-right));bottom:calc(86px + env(safe-area-inset-bottom));z-index:9000;width:64px;height:64px;border-radius:50%;border:3px solid #111;background:#e4ff1a;color:#111;font-size:30px;box-shadow:0 4px 14px rgba(0,0,0,.5);cursor:pointer;touch-action:manipulation}'+
  '@media(min-width:900px){#vc-btn{bottom:calc(20px + env(safe-area-inset-bottom))}}'+
  'body.yd-on #vc-btn{bottom:calc(20px + env(safe-area-inset-bottom))}'+
  '#vc-p{position:fixed;left:0;right:0;bottom:0;z-index:20500;background:#14171c;color:#fff;border-top:3px solid #e4ff1a;padding:14px 16px calc(16px + env(safe-area-inset-bottom));box-shadow:0 -8px 24px rgba(0,0,0,.6);font-size:16px}'+
  '#vc-p .vc-h{font-weight:900;font-size:18px;margin-bottom:6px;display:flex;align-items:center;gap:8px}'+
  '#vc-p .vc-heard{min-height:24px;font-size:20px;font-weight:800;color:#e4ff1a;margin:6px 0;word-break:break-all}'+
  '#vc-p .vc-ex{font-size:12px;color:#aab;line-height:1.6}#vc-p .vc-warn{font-size:12px;color:#fca5a5;margin-top:4px}'+
  '#vc-p .vc-btns{display:flex;gap:10px;margin-top:12px;flex-wrap:wrap}#vc-p .vc-btns button{flex:1;min-height:52px;border-radius:12px;border:2px solid #3a3f46;background:#2a2e36;color:#fff;font-size:17px;font-weight:800;cursor:pointer;min-width:120px}'+
  '#vc-p .vc-btns button.ok{background:#e4ff1a;color:#111;border-color:#e4ff1a}#vc-p input{width:100%;box-sizing:border-box;font-size:18px;padding:10px;border-radius:10px;border:2px solid #3a3f46;background:#0d0f12;color:#fff;margin-top:6px}'+
  '#vc-p .vc-pick{display:flex;flex-direction:column;gap:8px;margin-top:8px}#vc-p .vc-pick button{min-height:52px;text-align:left;padding:8px 12px;border-radius:12px;border:2px solid #3a3f46;background:#2a2e36;color:#fff;font-size:16px;font-weight:700}'+
  '#vc-p .vc-dot{width:12px;height:12px;border-radius:50%;background:#ef4444;animation:vcp 1s infinite}@keyframes vcp{50%{opacity:.25}}'+
  '#vc-p .vc-acts{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px}#vc-p .vc-acts button{min-height:56px;border-radius:12px;border:2px solid #3a3f46;background:#2a2e36;color:#fff;font-size:16px;font-weight:800}#vc-p .vc-acts button.st{border-color:#e4ff1a}'+
  '#vc-log{max-height:30vh;overflow-y:auto;display:flex;flex-direction:column;gap:4px;margin:4px 0}#vc-log div{padding:6px 10px;border-radius:10px;font-size:15px;line-height:1.5;max-width:92%;word-break:break-all}'+
  '#vc-log .me{align-self:flex-end;background:#2a2e36;color:#e4ff1a}#vc-log .ai{align-self:flex-start;background:#1f3a2a;color:#fff}#vc-p.talk #vc-body .vc-heard{font-size:17px}#vc-p.talk #vc-body .vc-ex{max-height:3.4em;overflow:hidden}';
  document.head.appendChild(s); }
function panel(html){ css(); var bd=V.talk&&document.getElementById('vc-body'); if(bd){ bd.innerHTML=html; return document.getElementById('vc-p'); } var p=document.getElementById('vc-p'); if(!p){ p=document.createElement('div'); p.id='vc-p'; document.body.appendChild(p); kbWatch(); } p.innerHTML=html; return p; }
// iPhone：キーボードが出たら、その上に出す（ARK の中＝枠の中でも、いちばん外の画面の見える高さで計る）
function kbFit(){ var p=document.getElementById('vc-p'); if(!p) return; try{ var tw=window.top, vv=tw.visualViewport; if(!vv) return;
  var fb=window.frameElement?window.frameElement.getBoundingClientRect().bottom:innerHeight; var gap=Math.max(0,Math.round(fb-(vv.offsetTop+vv.height)));
  p.style.bottom=gap>40?gap+'px':''; }catch(e){} }
var KBW=false; function kbWatch(){ if(KBW) return; KBW=true; try{ var vv=window.top.visualViewport; if(vv){ vv.addEventListener('resize',kbFit); vv.addEventListener('scroll',kbFit); } }catch(e){} setInterval(kbFit,500); }
function close(){ stopRec(); if(V.talk&&document.getElementById('vc-body')){ idle(); return; } closeAll(); }
function closeAll(){ V.talk=false; V.on=V.ok=null; stopRec(); var p=document.getElementById('vc-p'); if(p) p.remove(); }
// ── 12/8：会話の窓（キーボードのマイク）。窓とキーボードを出したまま、続けて話せる ──
//  ・話した文はいつも同じ欄に入る。今の場面（ふだん・確認・どの車・どれ）で、何として読むかを V.on で決める
function tlog(t,me){ var g=document.getElementById('vc-log'); if(!g) return; var d=document.createElement('div'); d.className=me?'me':'ai'; d.textContent=t; g.appendChild(d); while(g.children.length>8) g.removeChild(g.firstChild); g.scrollTop=g.scrollHeight; }
function talkDefault(){ V.on=function(v){ run([v]); }; V.ok=function(v){ return !!vtUrl()||!!parseAsk(v)||!!parse(v)||findCars(norm(v)).list.length>0; }; }
function idle(){ var b=document.getElementById('vc-body'); if(!b) return; talkDefault(); b.innerHTML='<div class="vc-ex">続けて話せます。'+EX+'</div>'; }
function talkStart(head){
  css(); var old=document.getElementById('vc-p'); if(old) old.remove(); V.talk=true;
  var p=document.createElement('div'); p.id='vc-p'; p.className='talk'; document.body.appendChild(p); kbWatch();
  p.innerHTML='<div class="vc-h">'+head+'</div><div id="vc-log"></div><div id="vc-body"></div>'+
    '<input id="vc-in" placeholder="キーボードの 🎤 で話す（文字でも）" enterkeyhint="send" autocomplete="off"><div class="vc-warn">お客様のお名前は言わないでください（声は Apple のサーバーで文字にされます）</div>'+
    '<div class="vc-btns"><button type="button" class="ok" id="vc-go">送る</button><button type="button" id="vc-end">終わる</button></div>';
  var inp=p.querySelector('#vc-in');
  var send=function(v){ v=String(v||'').trim(); if(!v) return; inp.value=''; tlog('🗣 '+v,1); var f=V.on; if(f) f(v); };
  p.querySelector('#vc-go').onclick=function(){ send(inp.value); };
  p.querySelector('#vc-end').onclick=closeAll;
  inp.onkeydown=function(e){ if(e.key==='Enter'){ e.preventDefault(); send(inp.value); } };
  autoGo(inp,function(v){ return V.ok?V.ok(v):true; },send,true);
  // ボタンを押しても、キーボードを出したままにする（押したその場で欄に戻す）
  p.addEventListener('mousedown',function(e){ var b=e.target.closest('button'); if(b&&b.id!=='vc-end') e.preventDefault(); });
  p.addEventListener('click',function(e){ var b=e.target.closest('button'); if(b&&b.id!=='vc-end'&&V.talk&&document.body.contains(inp)){ try{ inp.focus({preventScroll:true}); }catch(_){ inp.focus(); } } });
  idle(); inp.focus();
}
function say(t){ if(V.talk&&t) tlog('🤖 '+t); try{ if(!window.speechSynthesis) return Promise.resolve(); speechSynthesis.cancel(); return new Promise(function(res){ var u=new SpeechSynthesisUtterance(t); u.lang='ja-JP'; u.rate=1.1; u.onend=res; u.onerror=res; speechSynthesis.speak(u); setTimeout(res,Math.min(8000,600+t.length*180)); }); }catch(e){ return Promise.resolve(); } }
var EX='例：「6785 鈑金 完了」「6785 完了」（今の工程）「6785 部品入荷」「6785 入庫済」「6785 中4へ」「6785 の保険」「6785 は今どこ？」「今日の入庫は？」「納期遅れは？」「明日空いてる代車は？」　ナンバー無の車：車台番号の下4桁か「中4の車 完了」';

// ── 聞く ──
function stopRec(){ try{ if(V.rec){ V.rec.onend=null; V.rec.abort(); } }catch(e){} V.rec=null; }
function listen(onText,opt){
  opt=opt||{}; stopRec();
  if(!SR||(opt.quiet&&kbdMode())){ return false; }   // 声が動かない端末では、確認の「はい」もボタンで
  var r=new SR(); r.lang='ja-JP'; r.interimResults=true; r.maxAlternatives=5; r.continuous=false; V.rec=r; var got=false, heard=false, fin=false;
  var hh=function(t){ var h=document.querySelector('#vc-p .vc-h'); if(h&&!opt.quiet) h.innerHTML=t; };
  // 12/7：iPhone のホーム画面から開いた ARK では、聞き取りが始まらないまま止まることがある → 数秒で見切って、キーボードのマイクに切り替える
  var stuck=function(why){ if(fin||got) return; fin=true; stopRec(); if(opt.onStuck) opt.onStuck(why); };
  var t1=setTimeout(function(){ if(!heard) stuck('nomic'); },4000), t2=setTimeout(function(){ stuck('noresult'); },12000);
  var clr=function(){ clearTimeout(t1); clearTimeout(t2); };
  r.onaudiostart=function(){ heard=true; hh('<span class="vc-dot"></span>🎤 話してください'); };
  r.onspeechstart=function(){ hh('<span class="vc-dot"></span>🎤 聞き取っています…'); };
  r.onresult=function(e){ var res=e.results[e.results.length-1]; var hd=document.querySelector('#vc-p .vc-heard'); if(hd&&!opt.quiet) hd.textContent=res[0].transcript;
    if(res.isFinal){ got=true; fin=true; clr(); var alts=[]; for(var i=0;i<res.length;i++) alts.push(res[i].transcript); stopRec(); onText(alts); } };
  r.onerror=function(e){ clr(); if(fin) return; if(e.error==='aborted') return;
    if(e.error==='no-speech'){ fin=true; if(!opt.quiet){ var hd=document.querySelector('#vc-p .vc-heard'); if(hd) hd.textContent='聞こえませんでした。もう一度 🎤 を押すか、下の欄に入れてください'; hh('🎤 止まりました'); } return; }
    stuck(e.error); };
  r.onend=function(){ V.rec=null; clr(); if(!got&&!fin&&!heard) stuck('end'); };
  try{ r.start(); }catch(e){ clr(); return false; }
  return true;
}
function iosHome(){ try{ var ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1); if(!ios) return false;
  var tw=window.top; return !!(tw.navigator.standalone||tw.matchMedia('(display-mode: standalone)').matches); }catch(e){ return !!navigator.standalone; } }
// 'vc-kbd'：'1'＝キーボードのマイク、'0'＝声の聞き取りを試す（「声でもう一度試す」を押した）。決めていなければ、iPhone のホーム画面ではキーボード
function kbdMode(){ var v=null; try{ v=localStorage.getItem('vc-kbd'); }catch(e){} return v==='1'||(v!=='0'&&iosHome()); }
function setKbd(on){ try{ localStorage.setItem('vc-kbd',on?'1':'0'); }catch(e){} }
var KBD_MSG='キーボードの 🎤（右下のマイク）で話してください。話し終わると、少しして自動で行います';
// 12/7：キーボードのマイクで入れた文は、入力が止まって約1.2秒たったら自動で行う（「この文で実行」を押さなくてよい）
//  ・変換中（手で打っている途中）は待つ。分からない文のときは、自動では行わない（押せば行う）
function autoGo(inp,ok,go,keep){
  var tm=null, comp=false, last='';
  var hint=function(t){ var h=document.querySelector('#vc-p .vc-heard'); if(h) h.textContent=t; };
  var sched=function(){ clearTimeout(tm); var v=inp.value.trim(); if(!v||comp) return; last=v;
    tm=setTimeout(function(){ if(comp||inp.value.trim()!==last||!document.body.contains(inp)) return; if(!ok(last)) return; if(!keep){ hint('「'+last+'」を行います'); inp.blur(); } go(last); },1200); };
  inp.addEventListener('compositionstart',function(){ comp=true; clearTimeout(tm); });
  inp.addEventListener('compositionend',function(){ comp=false; sched(); });
  inp.addEventListener('input',function(e){ if(e.isComposing) return; sched(); });
}
function start(){
  if(locked()){ try{ toast('ロックを解除してから使ってください'); }catch(e){} return; }
  try{ if(window.speechSynthesis){ var u0=new SpeechSynthesisUtterance(''); speechSynthesis.speak(u0); } }catch(e){}   // iPhone：押したときに読み上げを使えるようにしておく
  if(!SR||kbdMode()){ if(V.talk&&document.getElementById('vc-in')){ document.getElementById('vc-in').focus(); return; }
    talkStart(SR?'⌨️ キーボードの 🎤 で話してください':'⌨️ キーボードの 🎤 で話してください'); return; }
  var p=panel('<div class="vc-h"><span class="vc-dot"></span>🎤 マイクを準備しています…</div><div class="vc-heard"></div><div class="vc-ex">'+EX+'</div>'+
    '<div class="vc-warn">お客様のお名前は言わないでください（声は Apple・Google のサーバーで文字にされることがあります）</div>'+
    '<input id="vc-in" placeholder="文字で入れる（キーボードのマイクでも）" enterkeyhint="go"><div class="vc-btns"><button type="button" class="ok" id="vc-go">この文で実行</button><button type="button" id="vc-x">やめる</button></div>');
  var inp=p.querySelector('#vc-in');
  p.querySelector('#vc-x').onclick=close;
  p.querySelector('#vc-go').onclick=function(){ var v=inp.value.trim(); if(v){ stopRec(); run([v]); } };
  inp.onkeydown=function(e){ if(e.key==='Enter'){ e.preventDefault(); p.querySelector('#vc-go').click(); } };
  inp.onfocus=stopRec;
  autoGo(inp,function(v){ return !!parse(v)||findCars(norm(v)).list.length>0; },function(v){ stopRec(); run([v]); });
  var kbd=function(head,first){ p.querySelector('.vc-h').innerHTML=head; p.querySelector('.vc-heard').textContent=KBD_MSG;
    if(SR&&!p.querySelector('#vc-retry')){ var b=document.createElement('button'); b.type='button'; b.id='vc-retry'; b.textContent='🎤 声でもう一度試す'; b.onclick=function(){ setKbd(false); start(); }; p.querySelector('.vc-btns').appendChild(b); }
    if(first) inp.focus(); };
  // 前に声の聞き取りが動かなかった端末は、最初からキーボードのマイクで（押したその場で欄を選ぶと、キーボードが出る）
  if(!SR){ kbd('⌨️ この端末では声の聞き取りを使えません',true); return; }
  if(kbdMode()){ kbd('⌨️ キーボードのマイクで話してください',true); return; }
  var ok=listen(function(alts){ run(alts); },{onStuck:function(why){ if(!document.getElementById('vc-p')) return;
    setKbd(true); talkStart('⌨️ この画面では声の聞き取りが動きませんでした'+(why==='not-allowed'||why==='service-not-allowed'?'（マイク・音声入力が許可されていません）':'')+'。キーボードの 🎤 で話してください'); }});
  if(!ok){ setKbd(true); talkStart('⌨️ キーボードの 🎤 で話してください'); }
}

// ── 実行 ──
function run(alts,pre,ai){
  if(typeof alts==='string') alts=[alts];
  if(V.talk) talkDefault();
  if(ai===undefined){ for(var q=0;q<alts.length;q++){ var qa=parseAsk(alts[q]); if(qa){ answerAsk(qa.r); return; } } }   // 12/8：予定・納期遅れ・代車の質問は、作業ボードの中で答える（AI を使わない）
  // 通訳が設定されていれば、先に AI に読ませる（7秒で返らなければ、ふだんの読み方で）
  if(ai===undefined&&vtUrl()&&alts.length){ panel('<div class="vc-h">🤖 考えています…</div><div class="vc-heard">'+esc(alts[0])+'</div>');
    vtAsk(alts[0]).then(function(r){ run(alts,false,r||null); }); return; }   // 作業ボードで読んだ結果は Siri で確かめていないので、確認を出す
  var cmd=null,heard=alts[0]||'';
  if(ai){ cmd=fromAI(ai); if(!cmd&&ai.action==='unknown'){ var cu=findCars(norm(alts[0]||'')); if(cu.list.length) cmd={k:'menu',car:cu,unsure:true}; } }
  else for(var i=0;i<alts.length&&!cmd;i++){ cmd=parse(alts[i]); if(cmd) heard=alts[i]; }
  if(ai&&!cmd&&ai.action==='unknown') alts=[];   // AI が分からないときは、ふだんの読み方で勝手に行わない
  if(!cmd){ for(var a=0;a<alts.length&&!cmd;a++){ var c0=findCars(norm(alts[a])); if(c0.list.length){ cmd={k:'menu',car:c0}; heard=alts[a]; } } }   // 車だけ分かった → その車のボタン
  if(cmd&&cmd.k==='ask'){ answerAsk(cmd.r); return; }
  if(!cmd){ panel('<div class="vc-h">🤔 分かりませんでした</div><div class="vc-heard">'+esc(heard)+'</div><div class="vc-ex">'+EX+'</div><div class="vc-btns"><button type="button" class="ok" id="vc-again">もう一度話す</button><button type="button" id="vc-x">閉じる</button></div>');
    document.getElementById('vc-again').onclick=start; document.getElementById('vc-x').onclick=close; say('分かりませんでした'); return; }
  if(cmd.car&&!cmd.car.list.length&&cmd.car.bySpace){ panel('<div class="vc-h">🅿️ 「'+esc(cmd.car.bySpace.name)+'」に車がありません</div><div class="vc-heard">'+esc(heard)+'</div><div class="vc-btns"><button type="button" class="ok" id="vc-again">もう一度話す</button><button type="button" id="vc-x">閉じる</button></div>');
    document.getElementById('vc-again').onclick=start; document.getElementById('vc-x').onclick=close; say(cmd.car.bySpace.name+'に車がありません'); return; }
  if(cmd.car&&!cmd.car.list.length&&cmd.car.said){ panel('<div class="vc-h">🚗 その車が見つかりません</div><div class="vc-heard">'+esc(heard)+'</div><div class="vc-ex">工場にいる車（納車済でない作業指示）から、番号（下4桁）・車台番号（下4桁）・車種・置き場所で探します。</div><div class="vc-btns"><button type="button" class="ok" id="vc-again">もう一度話す</button><button type="button" id="vc-x">閉じる</button></div>');
    document.getElementById('vc-again').onclick=start; document.getElementById('vc-x').onclick=close; say('その車が見つかりません'); return; }
  var needCar=cmd.k!=='sec';
  if(cmd.car&&cmd.car.list.length>1){ pick(cmd,heard); return; }
  var j=cmd.car&&cmd.car.list[0];
  if(!j&&!needCar){ j=typeof _woCurJob==='function'?_woCurJob():null; }
  if(!j){ askCar(cmd); return; }   // 車を言わなかった → 「どの車ですか？」と聞く
  doCmd(cmd,j,heard,!!pre&&!cmd.unsure);   // 1台に決まったときだけ、Siri の「はい」で確認を省く
}
// 「どの車ですか？」と聞いて、答え（番号・車種）の車で行う。声が使えない端末では、欄に入れる
function askCar(cmd){
  if(V.talk){ var dn=false;
    panel('<div class="vc-h">🚗 どの車ですか？</div><div class="vc-ex">番号（下4桁）・車台番号（下4桁）・車種・置き場所を言ってください。例：「6785」「オデッセイ」「中4」</div><div class="vc-btns"><button type="button" id="vc-x">やめる</button></div>');
    document.getElementById('vc-x').onclick=function(){ dn=true; say('やめました'); close(); };
    V.ok=function(v){ return findCars(norm(v)).list.length>0; };
    V.on=function(v){ if(dn) return; var c=findCars(norm(v)); if(!c.list.length){ say('その車が見つかりません。もう一度、番号か車種を言ってください'); return; } dn=true; var cm={}; for(var q in cmd) cm[q]=cmd[q]; cm.car=c; talkDefault(); if(c.list.length>1) pick(cm,v); else doCmd(cm,c.list[0],v); };
    say('どの車ですか？'); return; }
  var p=panel('<div class="vc-h">🚗 どの車ですか？</div><div class="vc-heard"></div><div class="vc-ex">番号（下4桁）・車台番号（下4桁）・車種・置き場所を言ってください。例：「6785」「オデッセイ」「中4」</div>'+
    '<input id="vc-in" placeholder="番号か車種（キーボードのマイクでも）" enterkeyhint="go"><div class="vc-btns"><button type="button" class="ok" id="vc-go">この車で</button><button type="button" id="vc-x">やめる</button></div>');
  var inp=p.querySelector('#vc-in'), done=false;
  var answer=function(alts){ if(done) return; done=true; stopRec();
    for(var i=0;i<alts.length;i++){ var c=findCars(norm(alts[i])); if(c.list.length){ var cm={}; for(var q in cmd) cm[q]=cmd[q]; cm.car=c; if(c.list.length>1) pick(cm,alts[i]); else doCmd(cm,c.list[0],alts[i]); return; } }
    panel('<div class="vc-h">🚗 その車が見つかりません</div><div class="vc-heard">'+esc(alts[0]||'')+'</div><div class="vc-ex">工場にいる車（納車済でない作業指示）から、番号（下4桁）・車台番号（下4桁）・車種・置き場所で探します。</div><div class="vc-btns"><button type="button" class="ok" id="vc-again">もう一度</button><button type="button" id="vc-x">閉じる</button></div>');
    document.getElementById('vc-again').onclick=function(){ askCar(cmd); }; document.getElementById('vc-x').onclick=close; say('その車が見つかりません'); };
  p.querySelector('#vc-x').onclick=close;
  p.querySelector('#vc-go').onclick=function(){ var v=inp.value.trim(); if(v) answer([v]); };
  inp.onkeydown=function(e){ if(e.key==='Enter'){ e.preventDefault(); p.querySelector('#vc-go').click(); } };
  inp.onfocus=stopRec;
  autoGo(inp,function(v){ return findCars(norm(v)).list.length>0; },function(v){ answer([v]); });
  say('どの車ですか？').then(function(){ if(done||!document.getElementById('vc-p')||kbdMode()) return;
    listen(function(alts){ answer(alts); },{onStuck:function(){ var h=document.querySelector('#vc-p .vc-heard'); if(h&&!done) h.textContent='下の欄を押して、キーボードの 🎤 で答えてください'; }}); });
}
function pick(cmd,heard){
  var L=cmd.car.list;
  var p=panel('<div class="vc-h">🚗 '+L.length+'台あります。どれですか？</div><div class="vc-heard">'+esc(heard)+'</div><div class="vc-pick">'+L.map(function(j,i){
    var os=(Array.isArray(j.outsrc)&&j.outsrc[0])||''; return '<button type="button" data-i="'+i+'">'+esc(carLabel(j))+'　<small>'+esc([slotName(j)||'未配置',os].filter(Boolean).join('・'))+'</small></button>'; }).join('')+
    '</div><div class="vc-btns"><button type="button" id="vc-x">やめる</button></div>');
  p.querySelectorAll('.vc-pick button').forEach(function(b){ b.onclick=function(){ doCmd(cmd,L[+b.dataset.i],heard); }; });
  p.querySelector('#vc-x').onclick=close;
  if(V.talk){ V.ok=function(){ return true; };
    V.on=function(v){ var t=norm(v), hit=L.filter(function(j){ var s=slotName(j); return (s&&spaceForms(s).some(function(f){ return t.indexOf(f)>=0; }))||(plateDigits(j)&&t.indexOf(plateDigits(j))>=0)||(j.car&&t.indexOf(loose(j.car))>=0); });
      var n=t.match(/^(\d)(?:番目|バンメ|ツメ)?$/)||t.match(/(\d)番目|(\d)バンメ/); if(!hit.length&&n){ var i=+(n[1]||n[2])-1; if(L[i]) hit=[L[i]]; }
      if(hit.length===1){ talkDefault(); doCmd(cmd,hit[0],heard); } else run([v]); };
    say(L.length+'台あります。'+L.slice(0,4).map(function(j,i){ return (i+1)+'番目 '+carLabel(j)+(slotName(j)?'、'+slotName(j):''); }).join('。')+'。どれですか？'); return; }
  say(L.length+'台あります。選んでください').then(function(){
    if(!document.getElementById('vc-p')) return;
    listen(function(alts){ for(var a=0;a<alts.length;a++){ var t=norm(alts[a]);   // 「中4の方」のように置き場所で選ぶ
      var hit=L.filter(function(j){ var s=slotName(j); return s&&spaceForms(s).some(function(f){ return t.indexOf(f)>=0; }); });
      if(hit.length===1){ doCmd(cmd,hit[0],heard); return; } } },{quiet:true});
  });
}
// 車は分かったが、やることが分からないとき：その車でできることをボタンで出す（押せば確実に動く）
function menu(j,heard){
  var lab=carLabel(j), steps=(G('WO_STEPS')||[]).filter(function(s){ var st=j.steps&&j.steps[s.k]; return st&&st.need&&!st.done; });
  var nx=typeof woNext==='function'?woNext(j):null, sn=slotName(j);
  var wait=(j.parts||[]).some(function(p){ return p.status==='未発注'||p.status==='発注済'; });
  var bt=steps.map(function(s){ return '<button type="button" class="st" data-s="'+s.k+'">✅ '+esc(s.n)+' 完了'+(nx&&nx.k===s.k?'<br><small>（今の工程）</small>':'')+'</button>'; }).join('')+
    (j.inChecked===false?'<button type="button" class="st" data-a="checkIn">🚗 入庫済にする</button>':'')+(wait?'<button type="button" data-a="parts">📦 部品入荷</button>':'')+'<button type="button" data-a="open">📄 作業指示を開く</button><button type="button" data-a="where">📍 今どこ？</button>';
  var p=panel('<div class="vc-h">🚗 '+esc(lab)+'<small style="font-weight:600;color:#aab">　'+esc(sn||'未配置')+'</small></div><div class="vc-heard" style="font-size:14px;color:#aab">'+esc(heard||'')+'</div><div class="vc-acts">'+bt+'</div><div class="vc-btns"><button type="button" id="vc-x">閉じる</button></div>');
  p.querySelector('#vc-x').onclick=close;
  p.querySelectorAll('.vc-acts button').forEach(function(b){ b.onclick=function(){ var c={car:{list:[j],said:1}};
    if(b.dataset.s){ c.k='stepDone'; c.step=b.dataset.s; } else if(b.dataset.a==='parts') c.k='partsIn'; else c.k=b.dataset.a; doCmd(c,j,heard); }; });
  if(V.talk){ var key=plateDigits(j)||chassisDigits(j)||j.car||''; V.ok=function(){ return true; };
    V.on=function(v){ talkDefault(); var t=norm(v); if(/\d{3,}/.test(t)||findCars(t).list.length) run([v]); else run([key+' '+v]); }; }
  say(lab+'。何をしますか？');
}
function goSec(j,k){
  try{ _woGoTab('wo'); }catch(e){}
  if(G('WO_CUR')!==j.id) woOpen(j.id);
  setTimeout(function(){ try{ _mSec(k); }catch(e){} },150);
}
function secName(k){ var t=(G('M_TILES')||[]).find(function(x){ return x.k===k; }); return t?t.n:k; }
// pre＝Siri のショートカットで「はい」を言ってある（#ok=1）→ 確認を出さずに行い、「元に戻す」を出す。12/7
function confirmDo(text,fn,undo,pre){
  if(pre){ fn(); var dn=text.replace(/ますか？/,'ました');
    var q=panel('<div class="vc-h">✅ 行いました</div><div class="vc-heard" style="color:#fff">'+esc(dn)+'</div><div class="vc-btns">'+(undo?'<button type="button" id="vc-undo">↩ 元に戻す</button>':'')+'<button type="button" class="ok" id="vc-x">閉じる</button></div>');
    var tm=setTimeout(function(){ if(document.getElementById('vc-undo')) close(); },30000);
    q.querySelector('#vc-x').onclick=function(){ clearTimeout(tm); close(); };
    if(undo) q.querySelector('#vc-undo').onclick=function(){ clearTimeout(tm); close(); try{ undo(); }catch(e){ console.warn(e); } say('元に戻しました'); };
    return; }
  var p=panel('<div class="vc-h">❓ 確認</div><div class="vc-heard" style="color:#fff">'+esc(text)+'</div><div class="vc-ex">「はい」と言うか、ボタンを押してください</div><div class="vc-btns"><button type="button" class="ok" id="vc-yes">はい</button><button type="button" id="vc-no">いいえ</button></div>');
  var done=false; var yes=function(){ if(done) return; done=true; close(); fn(); }, no=function(){ if(done) return; done=true; close(); say('やめました'); };
  p.querySelector('#vc-yes').onclick=yes; p.querySelector('#vc-no').onclick=no;
  if(V.talk){ V.ok=function(){ return true; };
    V.on=function(v){ var t=norm(v); if(/ハイ|OK|オーケー|オッケー|オ願イ|オネガイ|実行|ソウ|ウン|ヨロシク/.test(t)&&!/イイエ|ダメ|ヤメ|違|チガ/.test(t)) yes(); else if(/イイエ|ダメ|ヤメ|違|チガ|キャンセル|ナシ/.test(t)) no(); else { done=true; run([v]); } };
    say(text); return; }
  say(text).then(function(){ if(done||!document.getElementById('vc-p')) return;
    listen(function(alts){ var t=norm(alts.join(' ')); if(/ハイ|ハイ|ＯＫ|OK|オーケー|オッケー|オ願イ|オネガイ|実行/.test(t)&&!/イイエ|イイエ|ダメ|ヤメ|ヤメ|違|チガ/.test(t)) yes(); else if(/イイエ|イイエ|ダメ|ヤメ|ヤメ|違|チガ|キャンセル/.test(t)) no(); },{quiet:true}); });
}
function doCmd(cmd,j,heard,pre){
  var lab=carLabel(j);
  if(cmd.k==='open'){ close(); if(typeof woOpen==='function'){ try{ _woGoTab('wo'); }catch(e){} woOpen(j.id); } say(lab+'を開きました'); return; }
  if(cmd.k==='sec'){ close(); goSec(j,cmd.sec); var stx=rxSec(j,cmd.sec,lab);
    if(V.talk) panel('<div class="vc-h">📄 '+esc(lab)+' の'+esc(secName(cmd.sec))+'</div><div class="vc-heard">'+esc(stx)+'</div>');
    say(stx); return; }
  if(cmd.k==='where'){ var s=slotName(j), wn=typeof woNext==='function'?woNext(j):null; var t=(s?lab+'は'+s+'です':lab+'は配置図に置かれていません')+(wn?'。今は'+stepName(wn.k)+'です':'');
    panel('<div class="vc-h">📍 今どこ？</div><div class="vc-heard">'+esc(t)+'</div><div class="vc-btns"><button type="button" class="ok" id="vc-map">配置図で見る</button><button type="button" id="vc-x">閉じる</button></div>');
    document.getElementById('vc-map').onclick=function(){ close(); try{ ydLocate(j.id); }catch(e){} }; document.getElementById('vc-x').onclick=close; say(t); return; }
  if(cmd.k==='menu'){ menu(j,heard); return; }
  if(locked()){ close(); try{ toast('ロックを解除してから操作してください'); }catch(e){} return; }
  var p=plan(cmd,j); if(!p) return;
  if(p.msg){ panel('<div class="vc-h">ℹ️ '+esc(lab)+'</div><div class="vc-heard">'+esc(p.msg)+'</div><div class="vc-btns"><button type="button" id="vc-x">閉じる</button></div>'); document.getElementById('vc-x').onclick=close; say(p.msg); return; }
  confirmDo(p.q,function(){ p.fn(); var dt=p.done;
    if(cmd.k==='stepDone'){ var n2=typeof woNext==='function'?woNext(j):null; dt+=n2?'。次は'+stepName(n2.k)+(n2.who?'、担当は'+n2.who:'')+'です':'。工程はすべて完了です'; }   // 12/8：会話のはじめ（次の工程を言う）
    say(dt); },p.undo,pre);
}
// 12/8：質問の答え（予定・納期遅れ・空いている代車）
function answerAsk(r){ var t=''; try{ t=rxSched(r||{}).say; }catch(e){ console.warn(e); t='調べられませんでした'; }
  panel('<div class="vc-h">📅 答え</div><div class="vc-heard" style="color:#fff">'+esc(t)+'</div><div class="vc-btns"><button type="button" id="vc-x">閉じる</button></div>');
  document.getElementById('vc-x').onclick=close; say(t); }
// 12/8：作業指示を変える操作の中身（画面の 🎤 と、Siri＝事務所の PC の作業ボードで同じものを使う）
//  返すもの：{msg}＝できない理由 ／ {q:確認の文, what:何をするか, fn:行う, done:行ったあとの文, undo:元に戻す}
function plan(cmd,j){
  var lab=carLabel(j);
  if(cmd.k==='stepDone'&&cmd.step==='next'){ var nx=typeof woNext==='function'?woNext(j):null;
    if(!nx) return {msg:'残っている工程はありません'};
    cmd={k:'stepDone',car:cmd.car,step:nx.k}; }
  if(cmd.k==='stepDone'){
    var st=(j.steps||{})[cmd.step], nm=stepName(cmd.step);
    if(!st||!st.need) return {msg:'この車には「'+nm+'」の工程がありません'};
    if(st.done) return {msg:'「'+nm+'」はもう完了です'};
    var old={done:st.done,at:st.at,doneDate:st.doneDate};
    return {q:lab+' の '+nm+' を完了にしますか？',what:lab+' の '+nm+' の完了',done:nm+'を完了にしました',
      fn:function(){ st.done=true; st.at=new Date().toISOString(); st.doneDate=_woToday();
        woTouch(j,true); try{ woRenderList(); ydRender(); if(G('WO_CUR')===j.id) woRenderDetail(); }catch(e){}
        try{ toast(lab+'：'+nm+'を完了にしました',4000); }catch(e){} },
      undo:function(){ ['done','at','doneDate'].forEach(function(k){ if(old[k]===undefined) delete st[k]; else st[k]=old[k]; });
        woTouch(j,true); try{ woRenderList(); ydRender(); if(G('WO_CUR')===j.id) woRenderDetail(); toast(lab+'：'+nm+'の完了を元に戻しました',4000); }catch(e){} }}; }
  if(cmd.k==='checkIn'){
    if(j.inChecked!==false) return {msg:'もう入庫済です'};
    var ln=j.loanerUse===true&&j.loanerCar, oIn=j.inDate;
    return {q:lab+' を入庫済にしますか？'+(ln?'（代車を貸出中にします）':''),what:lab+' の入庫済',done:'入庫済にしました',
      fn:function(){ var msg=['入庫済にしました']; try{ msg=_woCheckInCore(j); }catch(e){ j.inChecked=true; j.inAt=new Date().toISOString(); }
        woTouch(j,true); try{ woRenderAll(); toast(lab+'：'+msg.join('。'),4500); }catch(e){} },
      undo:function(){ j.inChecked=false; delete j.inAt; if(oIn===undefined) delete j.inDate; else j.inDate=oIn;
        woTouch(j,true); try{ woRenderAll(); toast(lab+'：未入庫に戻しました'+(ln?'（代車は代車の画面で直してください）':''),5000); }catch(e){} }}; }
  if(cmd.k==='partsIn'){
    var wait=(j.parts||[]).filter(function(p){ return p.status==='未発注'||p.status==='発注済'; }), oldIn=j.partsInAt, oldSt=wait.map(function(p){ return p.status; });
    return {q:lab+' の部品入荷を、ARK通知で全員に知らせますか？'+(wait.length?'（'+wait.map(function(p){ return p.name||'部品'; }).join('・')+' を入荷済にします）':''),what:lab+' の部品入荷',done:'部品入荷を知らせました',
      fn:function(){ wait.forEach(function(p){ p.status='入荷済'; }); j.partsInAt=new Date().toISOString();
        woTouch(j,true); try{ woRenderList(); ydRender(); if(G('WO_CUR')===j.id) woRenderDetail(); }catch(e){}
        try{ toast(lab+'：部品入荷を知らせました',4000); }catch(e){} },
      undo:function(){ wait.forEach(function(p,i){ p.status=oldSt[i]; }); if(oldIn===undefined) delete j.partsInAt; else j.partsInAt=oldIn;
        woTouch(j,true); try{ woRenderList(); ydRender(); if(G('WO_CUR')===j.id) woRenderDetail(); toast(lab+'：部品の状態を元に戻しました（送った通知は残ります）',5000); }catch(e){} }}; }
  if(cmd.k==='move'){
    var sp=cmd.space; if(j.slot===sp.id) return {msg:'もう「'+sp.name+'」にあります'};
    var o=j.slot||'', occ=liveJobs().filter(function(x){ return x!==j&&x.slot===sp.id; }).map(function(x){ return x.id; });
    var full=typeof _ydFull==='function'?_ydFull(sp.id,String(j.id)):null, sw='';
    if(full&&occ.length===1){ var oj=liveJobs().find(function(x){ return x.id===occ[0]; }); sw='（「'+sp.name+'」の '+(oj?carLabel(oj):'車')+' と入れ替えます）'; }
    else if(full&&occ.length!==1) return {msg:'「'+sp.name+'」はいっぱいです'};
    return {q:lab+' を 配置図の「'+sp.name+'」へ移しますか？'+sw,what:lab+' の「'+sp.name+'」への移動',done:sp.name+'へ移しました',memo:!!sp.memo,
      fn:function(){ try{ ydMoveOrSwap(j.id,sp.id); }catch(e){ try{ ydMove(j.id,sp.id); }catch(_){} } },
      undo:function(){ try{ if(o) ydMoveOrSwap(j.id,o); else ydMove(j.id,''); occ.forEach(function(id){ var x=liveJobs().find(function(y){ return y.id===id; }); if(x&&x.slot!==sp.id) ydMove(id,sp.id); }); }catch(e){ console.warn(e); } }}; }
  return null;
}

// ── 12/8：Siri だけで終わらせる（事務所の PC の作業ボードが行う）──
//  ・声の通訳（Apps Script）が、通訳した頼みを共有の comments に {kind:'vq', st:'new', r, text} で置く
//  ・「この端末で Siri の操作を行う」をオンにした端末（事務所の PC 1台）が読み、車を確かめて {st:'ask', say:'…。よいですか？'} を書く
//  ・Siri で「はい」→ 通訳が {st:'go'} にする → この端末が行い {st:'done', say:'…しました'} を書く
//  ・車が見つからない・2台ある・できない操作のときは {st:'ng', say:理由}。場所を聞いたときは {st:'done', say:答え}
var RX={un:null,pend:{},busy:{},ran:{},last:null};
function execOn(v){ if(v!==undefined){ try{ localStorage.setItem('vc-exec',v?'1':'0'); }catch(e){} rxTick(); } try{ return localStorage.getItem('vc-exec')==='1'; }catch(e){ return false; } }
function execState(){ if(!execOn()) return 'off'; return RX.un?'on':'wait'; }
function rxOff(){ try{ if(RX.un) RX.un(); }catch(e){} RX.un=null; }
function rxTick(){
  var C=G('CLOUD'), want=execOn()&&C&&C.started&&C.db&&C.fb&&C.fb.fs&&!locked();
  if(want&&!RX.un){ var fs=C.fb.fs;
    RX.un=fs.onSnapshot(fs.query(fs.collection(C.db,'comments'),fs.where('kind','==','vq')),function(snap){
      snap.docChanges().forEach(function(ch){ if(ch.type!=='removed') rxDoc(ch.doc.id,ch.doc.data()); }); },
      function(e){ console.warn('Siri の操作',e); rxOff(); }); }
  else if(!want&&RX.un) rxOff();
}
function rxDoc(id,d){
  var C=G('CLOUD'), fs=C.fb.fs, ref=fs.doc(C.db,'comments',id), me=G('WO_DEV')||'pc';
  var at=d.at&&d.at.toMillis?d.at.toMillis():0;
  if(at&&Date.now()-at>10*60000){ if(!RX.busy[id]){ RX.busy[id]=1; fs.deleteDoc(ref).catch(function(){}); } return; }   // 10分たった頼みは消す
  if(d.st==='new'&&!RX.busy[id]){ RX.busy[id]=1;
    fs.runTransaction(C.db,function(tx){ return tx.get(ref).then(function(x){ if(!x.exists()||x.data().st!=='new') throw new Error('taken'); tx.update(ref,{st:'busy',ex:me}); }); })
      .then(function(){ var r; try{ r=rxPlan(d); }catch(e){ console.warn(e); r={say:'作業ボードで読めませんでした'}; } RX.pend[id]=r;
        return fs.updateDoc(ref,{st:r.fn?'ask':(r.ok?'done':'ng'),say:r.say}); })
      .catch(function(e){ if(String(e&&e.message)!=='taken') console.warn('Siri の操作',e); });
    return; }
  if(d.st==='go'&&d.ex===me&&!RX.ran[id]){ RX.ran[id]=1;
    var p=RX.pend[id]; if(!p||!p.fn){ try{ p=rxPlan(d); }catch(e){ p={say:'作業ボードで読めませんでした'}; } }
    var out;
    if(!p.fn) out={st:'ng',say:p.say};
    else if(locked()) out={st:'ng',say:'事務所のパソコンの作業ボードがロックされています'};
    else { try{ p.fn(); if(p.undo) RX.last={undo:p.undo,what:p.what,at:Date.now()}; out={st:'done',say:p.done}; }catch(e){ console.warn(e); out={st:'ng',say:'作業ボードで行えませんでした'}; } }
    delete RX.pend[id];
    fs.updateDoc(ref,out).catch(function(e){ console.warn('Siri の操作',e); }); }
}
// 通訳の結果 → Siri に言う文と、行うこと
function rxPlan(d){
  var r=d.r||{};
  if(r.action==='undo'){ var L=RX.last;
    if(!L||Date.now()-L.at>15*60000) return {say:'元に戻せる操作がありません'};
    return {say:'さっきの、'+L.what+'を元に戻します。よいですか？',what:'元に戻す',done:'元に戻しました',fn:function(){ RX.last=null; L.undo(); }}; }
  if(r.action==='schedule') return rxSched(r);
  var cmd=fromAI(r);
  if(!cmd) return {say:'分かりませんでした。もう一度、車の番号とすることを話してください'};
  var car=cmd.car||{list:[]};
  if(!car.list.length){ if(car.bySpace) return {say:car.bySpace.name+'に車がありません'};
    if(car.said) return {say:'その車が見つかりません'};
    return {say:'どの車か分かりませんでした。番号か車種も一緒に話してください'}; }
  if(car.list.length>1) return {say:car.list.length+'台あります。'+car.list.slice(0,4).map(function(j){ var s=slotName(j); return carLabel(j)+(s?'、'+s:''); }).join('。')+'。番号か車種を足して、もう一度話してください'};
  var j=car.list[0], lab=carLabel(j);
  if(cmd.k==='where'){ var s=slotName(j), nx=typeof woNext==='function'?woNext(j):null;
    return {ok:1,say:(s?lab+'は'+s+'です':lab+'は配置図に置かれていません')+(nx?'。今は'+stepName(nx.k)+'です':'')}; }
  if(cmd.k==='menu') return {say:lab+'ですね。することも一緒に話してください。例えば、鈑金完了、部品入荷'};
  if(cmd.k==='open') return {say:'それは作業ボードの画面で見てください'};
  if(cmd.k==='sec') return {ok:1,say:rxSec(j,cmd.sec,lab)};
  var p=plan(cmd,j);
  if(!p) return {say:'分かりませんでした'};
  if(p.msg) return {say:lab+'。'+p.msg};
  if(p.memo) return {say:'その置き場所へは、作業ボードの画面で移してください'};
  return {say:p.q.replace(/ますか？/,'ます')+'。よいですか？',what:p.what,done:p.done,fn:p.fn,undo:p.undo};
}
// 12/8：「6785 の保険」など、作業指示の項目を読み上げる文（お客様のお名前・自由に書く欄は読まない）
function rxSec(j,k,lab){
  var fs=function(x){ try{ return _woFoldSum(x,j)||''; }catch(e){ return ''; } }, t='';
  try{
    if(k==='pay'){ var cats=(typeof ydCats==='function'?ydCats(j):[]).join('・'), pays=(typeof _woPays==='function'?_woPays(j):[]).join('・');
      var ins=(typeof _woInsKinds==='function'?_woInsKinds(j):[]).map(function(x){ var y=(j.ins||{})[x]||{}; return y.co?x+'は'+y.co:''; }).filter(Boolean);
      t=[cats&&'区分は'+cats,pays?'支払いは'+pays:'支払いは未選択'].concat(ins).filter(Boolean).join('。'); }
    else if(k==='steps'){ var all=(G('WO_STEPS')||[]).filter(function(s){ var st=j.steps&&j.steps[s.k]; return st&&st.need; }), nx=typeof woNext==='function'?woNext(j):null;
      var rest=all.filter(function(s){ return !j.steps[s.k].done; }).map(function(s){ return s.n; });
      t=!all.length?'工程が入っていません':!nx?'工程はすべて完了です':'今は'+stepName(nx.k)+(nx.who?'、担当は'+nx.who:'')+'。残りは '+rest.join('、'); }
    else if(k==='parts'){ var P=j.parts||[], c={};
      P.forEach(function(p){ var s=p.status||'未発注'; c[s]=(c[s]||0)+1; });
      var w=P.filter(function(p){ return p.status==='未発注'||p.status==='発注済'; }).map(function(p){ return p.name||'部品'; });
      t=P.length?'部品は'+P.length+'点。'+Object.keys(c).map(function(s){ return s+' '+c[s]+'点'; }).join('、')+(w.length?'。まだ来ていないのは '+w.slice(0,4).join('、')+(w.length>4?' ほか':''):''):'部品は入っていません'; }
    else if(k==='loan') t='代車は'+(fs('loan')||'未選択');
    else if(k==='src') t='依頼元は'+(fs('src')||'未選択');
    else if(k==='sup') t=fs('sup')||'ガラス・コーティングは未選択';
    else if(k==='photo') t='写真は'+(fs('photo')||'ありません');
    else if(k==='car') t=j.color?'カラーは'+j.color+(j.paintType?'、'+j.paintType:''):'カラーは入っていません';
  }catch(e){ console.warn(e); t=''; }
  return t?lab+'。'+t:'それは作業ボードの画面で見てください';   // 作業箇所・注意事項・AJ立会いは、書いた文に名前が入ることがあるので読まない
}
// 12/8：「明日の入庫予定は？」— 作業ボードの車と、入出庫管理表のまだ取り込んでいない行から。お客様のお名前は読まない
function rxSched(r){
  var DR=/^\d{4}-\d{2}-\d{2}$/, t=_woToday(), add=function(d,n){ var x=new Date(d+'T00:00:00'); x.setDate(x.getDate()+n); return _ymd(x); };
  var a=DR.test(r.date||'')?r.date:t, b=DR.test(r.date_to||'')&&r.date_to>=a?r.date_to:a; if(b>add(a,13)) b=add(a,13);
  var W='日月火水木金土', dn=function(d){ return d===t?'今日':d===add(t,1)?'明日':d===add(t,2)?'あさって':_woMD(d)+'（'+W[new Date(d+'T00:00:00').getDay()]+'）'; };
  var lbl=a===b?dn(a):dn(a)+'から'+dn(b), multi=a!==b, inR=function(d){ return DR.test(d||'')&&d>=a&&d<=b; };
  if(r.plan==='late'){
    var lt=(G('JOBS')||[]).filter(function(j){ return j&&!j.archived&&!j.deleted&&!j._sheet&&!j.partsOnly&&j.dueDate&&j.dueDate<t; }).sort(function(p,q){ return p.dueDate<q.dueDate?-1:1; });
    return {ok:1,say:lt.length?'納期遅れは'+lt.length+'台。'+lt.slice(0,8).map(function(j){ return carLabel(j)+'、納車予定 '+_woMD(j.dueDate); }).join('。')+(lt.length>8?'。ほか'+(lt.length-8)+'台':''):'納期遅れの車はありません'}; }
  if(r.plan==='loaner'){
    var LBx=G('LB'), cars=G('LOANER_CARS')||[];
    if(!LBx||!LBx.live) return {ok:1,say:'代車カレンダーにつながっていません。設定でチーム共有にログインしてください'};
    var fr=cars.filter(function(c){ try{ return !lbClash(c.n,a,b,null,null); }catch(e){ return false; } }).map(function(c){ return c.lab||c.n; });
    return {ok:1,say:lbl+(fr.length?'空いている代車は'+fr.length+'台。'+fr.join('、'):'空いている代車はありません')}; }
  var ks=r.plan==='in'?['in']:r.plan==='due'?['due']:r.plan==='out'?['out']:['in','due'];
  var NM={in:'入庫予定',due:'納車予定',out:'出庫予定'}, F={in:'inDate',due:'dueDate',out:'outDate'}, SF={in:'_in',due:'_due',out:'_out'};
  var jobs=(G('JOBS')||[]).filter(function(j){ return j&&!j.deleted&&!j.archived&&!j.partsOnly; }), rows=[]; try{ rows=_woSheetRows(); }catch(e){}
  var rowLab=function(x){ var p=''; try{ p=String(_ydPlate(x.plate)||'').replace(/\D/g,'').slice(-4); }catch(e){} return [String(x.model||'').trim(),p].filter(Boolean).join(' ')||'車'; };
  var out=ks.map(function(k){
    var L=jobs.filter(function(j){ return inR(j[F[k]]); }).map(function(j){ return {d:j[F[k]],s:carLabel(j)+(k==='in'&&j.inChecked!==false?'（入庫済）':'')}; })
      .concat(rows.filter(function(x){ return inR(x[SF[k]]); }).map(function(x){ return {d:x[SF[k]],s:rowLab(x)}; }));
    L.sort(function(p,q){ return p.d<q.d?-1:p.d>q.d?1:0; });
    var names=L.slice(0,8).map(function(x){ return (multi?_woMD(x.d)+' ':'')+x.s; });
    return lbl+'の'+NM[k]+'は'+(L.length?L.length+'台。'+names.join('、')+(L.length>8?'、ほか'+(L.length-8)+'台':''):'ありません');
  });
  return {ok:1,say:out.join('。')};
}
setInterval(rxTick,3000);

// ── ボタン・ほかの画面からの合図 ──
function addBtn(){ if(document.getElementById('vc-btn')) return; css(); var b=document.createElement('button'); b.type='button'; b.id='vc-btn'; b.title='話して操作'; b.setAttribute('aria-label','話して操作'); b.textContent='🎤'; b.onclick=start; document.body.appendChild(b); place(); setInterval(place,800); addEventListener('resize',place); }
// スマホ：下のボタンの列（#mact）・下の段（#mnav）に重ならないよう、そのすぐ上に置く
function place(){ var b=document.getElementById('vc-btn'); if(!b) return; var top=innerHeight;
  // 12/7：スマホで下の段（#mnav）が出ているときは、その中の 🎤（6個目）を使うので、浮いた 🎤 は隠す
  // 12/7：配置図の画面（上の段の「🎤 話す」）でも同じ
  var hide=[].some.call(document.querySelectorAll('.vc-inline'),function(e){ return e.getBoundingClientRect().height>0; }); var d=hide?'none':''; if(b.style.display!==d) b.style.display=d; if(hide) return;
  ['mnav','mact'].forEach(function(id){ var e=document.getElementById(id); if(!e) return; var r=e.getBoundingClientRect(); if(r.height>0&&r.top<top&&r.top>innerHeight/2) top=r.top; });
  var v=top<innerHeight?(innerHeight-top+10)+'px':''; if(b.style.bottom!==v) b.style.bottom=v; }
function fromHash(){ var hs=String(location.hash||''), m=hs.match(/[#&]voice=([^&]*)/); if(!m) return; var ok=/[#&]ok=1(&|$)/.test(hs), am=hs.match(/[#&]ai=([^&]*)/), ai; if(am){ try{ ai=JSON.parse(decodeURIComponent(am[1])); }catch(e){ ai=undefined; } } var t=''; try{ t=decodeURIComponent(m[1]); }catch(e){ t=''; }
  try{ history.replaceState(null,'',location.pathname+location.search); }catch(e){ location.hash=''; }
  if(t) later(t.split('\n'),ok,ai); }
// ロック解除・車の一覧が届くのを待ってから行う（ARK通知から新しく開いたとき。90秒まで）
function later(alts,ok,ai){ var n=0; (function w(){ if((locked()||!liveJobs().length)&&n++<90){ setTimeout(w,1000); return; } run(alts,ok,ai); })(); }
window.addEventListener('message',function(e){ if(e.origin!==location.origin) return; var m=e.data||{}; if(m.ark!=='voice'||!m.text) return; later(Array.isArray(m.alts)&&m.alts.length?m.alts:[m.text]); });
window.addEventListener('hashchange',fromHash);
function init(){ addBtn(); fromHash(); }
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
window.ARKVOICE={ver:VC_VER,run:run,parse:parse,fromAI:fromAI,vtUrl:vtUrl,start:start,norm:norm,spaceForms:spaceForms,execOn:execOn,execState:execState,_rxPlan:rxPlan,_rxDoc:rxDoc,_rxSched:rxSched,_rxSec:rxSec};
})();
