/**
 * ARK 通知（入出庫管理表の Apps Script）
 *  ・通知パネル（サイドバー）を開く。中身は GitHub の notify.html をそのまま読み込む（更新はGitHubだけ）
 *  ・毎朝8:30の入庫予定、D列・B〜K列の記入をARK通知・作業ボードへ送る
 *  ・入出庫管理表から作業指示を作る（作業ボードが閉じていても動く）
 *  ・約5分ごとに、表と作業ボードを合わせる（表から消えた車を自動で納車済にはしない。納車済は人が作業ボードで押す）
 *  ・納車済を押した車は、5分ほどで Google ドライブへ写す。1週間たったら共有から消す（毎日3時ごろ）
 *  ・1時間ごとに、知らないアカウントからの書き込みを確かめて ARK通知で知らせる
 *  ・お客様名（F列）は、作業ボード・Firestore・ARK通知・プッシュ通知へは一切送らない（ドライブの「納車済の記録」の中身にだけ入れる。11/19）
 *
 * ※ このファイルは1つだけにしてください（同じ内容を2回貼らない）。
 * ※ メニューは「コード.gs」の onOpen() の中から arkNotifyMenu_(); で呼び出します。
 *    （このファイルには onOpen を書かないでください）
 */

function arkNotifyMenu_() {
  SpreadsheetApp.getUi()
    .createMenu('📣 ARK通知')
    .addItem('通知パネルを開く', 'showNotifyPanel')
    .addSeparator()
    .addItem('開いたら自動でパネルを表示する', 'installAutoOpen')
    .addItem('自動表示をやめる', 'removeAutoOpen')
    .addSeparator()
    .addItem('自動の仕組みを設定する（毎朝8:30・シートの記入・表との確認）', 'setupDailyArrivals')
    .addItem('入庫予定を今すぐ送る（テスト）', 'arkDailyArrivals')
    .addItem('表との確認を今すぐ行う（テスト）', 'arkSheetWatchNow')
    .addItem('自動の仕組みをとめる', 'stopDailyArrivals')
    .addSeparator()
    .addItem('納車済をドライブへ移す（今すぐ）', 'arkArchiveNow')
    .addItem('保管先のドライブのフォルダーを開く', 'arkArchiveOpen')
    .addItem('保管フォルダーを依頼元ごとに整理し直す', 'arkArchiveReorgNow')
    .addItem('知らないアカウントの確認を今すぐ行う', 'arkWriterWatchNow')
    .addItem('知っているアカウントの一覧・追加・外す', 'arkKnownEdit')
    .addSeparator()
    .addItem('選んだ行を、新しい作業指示として作る', 'arkRowAsNewJob')
    .addItem('一般累計の区分を集計し直す（このシート）', 'arkGenTallyNow')
    .addSeparator()
    .addItem('全部の車にIDを振る（1回だけ）', 'arkAssignIds')
    .addItem('IDの列をN列に移す（1回だけ）', 'arkMoveIdColumn')
    .addItem('ID列が2つになったときに元へ戻す', 'arkFixIdColumn')
    .addItem('自動で納車済にした作業指示を整理する（1回だけ）', 'arkCleanAutoDelivered')
    .addSeparator()
    .addItem('共有データからお客様名を消す（1回だけ）', 'arkScrubNames')
    .addToUi();
}

function showNotifyPanel() {
  const html = HtmlService.createHtmlOutputFromFile('NotifyPanel')
    .setTitle('ARK 通知')
    .setSandboxMode(HtmlService.SandboxMode.IFRAME);
  SpreadsheetApp.getUi().showSidebar(html);
}

/** スプレッドシートを開いたとき自動でパネルを出す（インストール型トリガー） */
function installAutoOpen() {
  removeAutoOpen(true);
  ScriptApp.newTrigger('showNotifyPanel').forSpreadsheet(SpreadsheetApp.getActive()).onOpen().create();
  SpreadsheetApp.getActive().toast('次回から開いたときに通知パネルを表示します', 'ARK通知', 5);
}

function removeAutoOpen(silent) {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'showNotifyPanel')
    .forEach(t => ScriptApp.deleteTrigger(t));
  if (silent !== true) SpreadsheetApp.getActive().toast('自動表示をやめました', 'ARK通知', 5);
}

/** 以前の「シートの書き込み通知」のトリガーが残っていてもエラーにならないように（何もしない） */
function arkSheetEdit(e) {}


/* =====================================================================
 * パネルから呼ぶもの（シートの行へ移動・今日の状況）
 * ===================================================================== */

/** 表示中のシートで、番号（H列）・車種（G列）から行を探して選ぶ */
function findRow(num, car) {
  const sh = SpreadsheetApp.getActiveSheet();
  const last = sh.getLastRow();
  if (last < 2) return null;
  const vals = sh.getRange(2, 7, last - 1, 2).getDisplayValues(); // G:車種, H:番号
  const norm = s => String(s || '').normalize('NFKC').replace(/[\s\-‐－ー]/g, '').toUpperCase();
  const n = norm(num), c = norm(car);
  let best = null, bestScore = 0;
  for (let i = 0; i < vals.length; i++) {
    const g = norm(vals[i][0]), h = norm(vals[i][1]);
    let score = 0;
    if (n && h && h === n) score += 2;
    if (c && g && (g.indexOf(c) >= 0 || c.indexOf(g) >= 0)) score += 1;
    if (score > bestScore) { bestScore = score; best = i + 2; }
  }
  if (!best || (n && bestScore < 2)) return null;
  sh.setActiveRange(sh.getRange(best, 1, 1, sh.getLastColumn()));
  return { row: best, sheet: sh.getName() };
}

/**
 * 表示中のシートから、今日の 納期(B)・出庫日(C)・入庫日(D) の車両を返す。
 * お客様名は返さない（パネルには車種・番号だけ。名前は表の行で見る）
 */
function getSheetToday() {
  const sh = SpreadsheetApp.getActiveSheet();
  const last = sh.getLastRow();
  if (last < 2) return { sheet: sh.getName(), due: [], out: [], inn: [] };
  const tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
  const now = new Date();
  const ty = +Utilities.formatDate(now, tz, 'yyyy'), tm = +Utilities.formatDate(now, tz, 'M'), td = +Utilities.formatDate(now, tz, 'd');
  const SI = arkStaffIx_(sh), width = Math.min(sh.getLastColumn(), Math.max(15, SI + 1));
  const vals = sh.getRange(2, 1, last - 1, width).getValues();
  const disp = sh.getRange(2, 1, last - 1, width).getDisplayValues();
  const isToday = (v, s) => {
    if (v instanceof Date && !/^\s*\d{1,2}[\/月]\d{1,2}/.test(String(s || '').normalize('NFKC'))) return +Utilities.formatDate(v, tz, 'yyyy') === ty && +Utilities.formatDate(v, tz, 'M') === tm && +Utilities.formatDate(v, tz, 'd') === td;   // 年なしで見えている日付は月・日だけで比べる（12月に書いた1月の予定。11/30）
    const m = String(s || '').normalize('NFKC').match(/^\s*(\d{1,2})[\/月](\d{1,2})/);
    return !!m && +m[1] === tm && +m[2] === td;
  };
  const due = [], out = [], inn = [];
  for (let i = 0; i < vals.length; i++) {
    const d = disp[i];
    if (!d[5] && !d[6]) continue;
    const rec = { row: i + 2, car: d[6], num: d[7], work: d[8], kind: d[9], loaner: d[10], staff: d[SI] || '' };
    if (isToday(vals[i][1], d[1])) due.push(rec);
    if (isToday(vals[i][2], d[2])) out.push(rec);
    if (isToday(vals[i][3], d[3])) inn.push(rec);
  }
  return { sheet: sh.getName(), due: due, out: out, inn: inn };
}

/** 指定した行を選択する */
function selectRow(row) {
  const sh = SpreadsheetApp.getActiveSheet();
  sh.setActiveRange(sh.getRange(row, 1, 1, sh.getLastColumn()));
  return { row: row, sheet: sh.getName() };
}

/** タブを指定して行を選択 */
function selectRowIn(tab, row) {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(tab) || ss.getActiveSheet();
  ss.setActiveSheet(sh);
  if (row > 0) sh.setActiveRange(sh.getRange(row, 1, 1, sh.getLastColumn()));
  return { row: row, sheet: sh.getName() };
}

/**
 * ARK通知の入庫予定を押したとき：シートの行を探して選ぶ
 * 行番号があればその行（車種・番号が合っているか確かめる）。合わなければ車種・番号で月のタブを探す
 */
function findRowAny(tab, row, name, car, num) {
  const ss = SpreadsheetApp.getActive();
  const norm = v => String(v || '').normalize('NFKC').replace(/[\s\-‐－ー様さん]/g, '').toUpperCase();
  const n = norm(num), c = norm(car);
  const score = r => { const g = norm(r[6]), h = norm(r[7]); let s = 0;
    if (n && h && h === n) s += 4; if (c && g && (g.indexOf(c) >= 0 || c.indexOf(g) >= 0)) s += 2; return s; };
  const pick = (sh, r) => { ss.setActiveSheet(sh); sh.setActiveRange(sh.getRange(r, 1, 1, sh.getLastColumn())); return { sheet: sh.getName(), row: r }; };
  const first = tab ? ss.getSheetByName(tab) : null;
  if (first && row > 1 && row <= first.getLastRow()) {
    const r = first.getRange(row, 1, 1, 11).getDisplayValues()[0];
    if (score(r) >= 2 || (!n && !c)) return pick(first, row);
  }
  const tabs = ss.getSheets().filter(sh => ARK_TAB.test(sh.getName().trim()));
  if (first) tabs.sort((a, b) => (a.getName() === first.getName() ? -1 : 0) - (b.getName() === first.getName() ? -1 : 0));
  let best = null, bs = 0;
  tabs.forEach(sh => {
    const last = sh.getLastRow(); if (last < 2) return;
    sh.getRange(2, 1, last - 1, 11).getDisplayValues().forEach((r, i) => { const s = score(r); if (s > bs) { bs = s; best = [sh, i + 2]; } });
  });
  if (!best || bs < 2) return null;
  return pick(best[0], best[1]);
}


/* =====================================================================
 * Firebase（Firestore）とのやりとり
 *  ・ログイン用のメールとパスワードは「スクリプト プロパティ」に保存
 * ===================================================================== */
var ARK_FB = {
  apiKey: 'AIzaSyBCUH7KW9IanTh2s6OoFumSQe4Pzm_2aiA',
  project: 'ark-share-31734',
};
var ARK_TAB = /^\d{1,2}月$/;   // 「10月」「11月」などのタブだけ
var ARK_ID_COL = 26;            // 前の版：Z列 → Q列 → 今は N列（隠し列。11/20）。タブごとに1行目の見出しで決める（arkIdCol_）
var ARK_ID_HDR = 'ID（自動・触らない）';
var ARK_IDC_ = {};
/** そのタブのIDの列（N列＝14・前の版の Q列＝17・Z列＝26）。1行目の見出しで決める。
 *  移したあと（メニュー「IDの列をN列に移す」）に作った見出しのないタブは、そのタブにもN列を作ってから使う */
function arkIdCol_(sh) {
  const n = sh.getName(); if (ARK_IDC_[n]) return ARK_IDC_[n];
  const h = sh.getRange(1, 1, 1, Math.min(sh.getMaxColumns(), 27)).getDisplayValues()[0];
  const at = i => String(h[i] || '').trim() === ARK_ID_HDR;
  let c = at(13) ? 14 : at(16) ? 17 : at(25) ? 26 : 0;
  if (!c) { const k = h.findIndex((x, i) => i >= 11 && String(x || '').trim() === ARK_ID_HDR); if (k >= 0) c = k + 1; }   // 11/30：見出しがほかの列にある
  if (!c) { c = arkIdColGuess_(sh); if (c) { sh.getRange(1, c).setValue(ARK_ID_HDR); console.warn('ID列の見出しが消されていたので戻しました：' + sh.getName() + ' ' + c + '列目'); } }   // 11/30：見出しが上書きされた（中身がIDの列を探す）。新しい列は作らない
  if (!c) { const pc = PropertiesService.getScriptProperties().getProperty('ARK_IDCOL');
    if (pc === '14') { arkMoveIdColTab_(sh); c = 14; } else if (pc === '17') { arkMoveIdColTab_(sh, 17); c = 17; } else c = 26; }
  return ARK_IDC_[n] = c;
}
/** 11/30：見出しが無いとき、中身がID（英数字6文字）の列を探す（L〜AA列、2〜61行目の7割以上） */
function arkIdColGuess_(sh) {
  const last = Math.min(sh.getLastRow(), 61); if (last < 3) return 0;
  const w = Math.min(sh.getMaxColumns(), 27); if (w < 12) return 0;
  const v = sh.getRange(2, 12, last - 1, w - 11).getDisplayValues();
  let best = 0, bestR = 0;
  for (let c = 0; c < w - 11; c++) {
    let n = 0, ok = 0; for (let r = 0; r < v.length; r++) { const t = String(v[r][c] || '').trim(); if (!t) continue; n++; if (/^[A-Z2-9]{6}$/.test(t) && /[A-Z]/.test(t)) ok++; }
    if (n >= 5 && ok / n >= 0.7 && ok > bestR) { bestR = ok; best = c + 12; }
  }
  return best;
}
/** 受付担当の列（1行目の見出し「受付担当」。見つからなければ O列）。ID列をN列に移すと P列になる */
var ARK_STAFFIX_ = {};
function arkStaffIx_(sh) {
  const n = sh.getName(); if (ARK_STAFFIX_[n] != null) return ARK_STAFFIX_[n];
  let ix = 14;
  try { const h = sh.getRange(1, 1, 1, Math.min(sh.getMaxColumns(), 27)).getDisplayValues()[0]; const k = h.findIndex(x => String(x || '').replace(/\s/g, '') === '受付担当'); if (k >= 0) ix = k; } catch (e) {}
  return ARK_STAFFIX_[n] = ix;
}
/** 1つのタブのIDの列を N列（隠し列）にする（11/20）：M列の後ろに列を1つ入れ（今のN列から右は1つずつ右へ）、
 *  前のID（Q列 → 今はR列、または Z列 → 今はAA列）を移して、前の列は消す。to=17 は前の版（Q列）用 */
function arkMoveIdColTab_(sh, to) {
  to = to || 14;
  const hd = () => sh.getRange(1, 1, 1, Math.min(sh.getMaxColumns(), 28)).getDisplayValues()[0];
  let h = hd();
  if (String(h[to - 1] || '').trim() === ARK_ID_HDR) { try { sh.hideColumns(to); } catch (e) {} return 'skip'; }
  if (sh.getMaxColumns() < to) sh.insertColumnsAfter(sh.getMaxColumns(), to - sh.getMaxColumns());
  else sh.insertColumnBefore(to);
  h = hd();
  const old = h.findIndex((x, i) => i !== to - 1 && String(x || '').trim() === ARK_ID_HDR) + 1;   // 前のIDの列（列を入れたので1つ右にずれている）
  const last = sh.getLastRow();
  if (old && last >= 2) { const v = sh.getRange(2, old, last - 1, 1).getValues(); sh.getRange(2, to, last - 1, 1).setValues(v); }
  if (old) sh.deleteColumn(old);                     // 前のIDの列は消す（右の列は1つ左へ戻る）
  sh.getRange(1, to).setValue(ARK_ID_HDR);
  try { sh.hideColumns(to); } catch (e) {}
  delete ARK_IDC_[sh.getName()]; delete ARK_STAFFIX_[sh.getName()];
  return old ? 'moved' : 'made';
}
/**
 * メニュー：自動で納車済にした作業指示を整理する（1回だけ）
 *  ・まだ入出庫管理表にある車（番号＝H列、番号がなければ車種と内容で照合）→ 納車していないので作業中に戻す
 *  ・表から消えている車 → 納車済のまま残し、「自動で納車済」の印だけ消す（本当に納車した車の記録は残す）
 *  ・同じ車が2つ以上あるとき → いちばん新しい1つだけ残して、ほかは削除
 */
function arkCleanAutoDelivered() {
  const ui = SpreadsheetApp.getUi();
  if (!arkEnsureCreds_(false)) return;
  const ok = ui.alert('自動で納車済にした作業指示を整理します', '・入出庫管理表にまだある車 → 作業中に戻します\n・表から消えている車 → 納車済のまま「自動で納車済」の印を消します\n・同じ車が重なっているもの → 1つだけ残して削除します\n\nよろしいですか？', ui.ButtonSet.OK_CANCEL);
  if (ok !== ui.Button.OK) return;
  const nk = v => String(v || '').normalize('NFKC').toUpperCase().replace(/[\s\-‐－−・ー]/g, '');
  const rows = [];
  SpreadsheetApp.getActive().getSheets().forEach(sh => {
    const tab = sh.getName().trim(); if (!ARK_TAB.test(tab)) return; const last = sh.getLastRow(); if (last < 2) return;
    const IC = arkIdCol_(sh), v = sh.getRange(2, 1, last - 1, Math.max(IC, 11)).getDisplayValues();
    for (let i = 0; i < v.length; i++) { const r = v[i]; if (/^\s*20\d\d\s*$/.test(String(r[1]).normalize('NFKC'))) break; if (!r[6] && !r[7]) continue;
      if (r[2] && arkYmd_(r[2], r[2], new Date(), 'Asia/Tokyo') < Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd')) continue;   // 出庫済の行は除く
      rows.push({ tab: tab, row: i + 2, no: arkPlateNo_(r[7]), car: nk(r[6]), work: nk(String(r[8] || '').slice(0, 80)), sid: String(r[IC - 1] || '').trim() }); }
  });
  const all = arkQuery_('jobs', 'archived', 'EQUAL', true).concat(arkQuery_('jobs', 'archived', 'EQUAL', false)).filter(x => !x.data.deleted && !x.data._sheet);
  const active = all.filter(x => !x.data.archived), auto = all.filter(x => x.data.archived && x.data.autoDelivered === 'sheet');
  const key = j => arkPlateNo_(j.plate) || ('c:' + nk(j.car) + '|' + nk(j.sheetWork || ''));
  const activeKeys = {}; active.forEach(x => { activeKeys[key(x.data)] = true; });
  // 同じ車が重なっているもの：新しい1つだけ残す
  const groups = {}; auto.forEach(x => { const k = key(x.data); (groups[k] = groups[k] || []).push(x); });
  let back = 0, kept = 0, del = 0; const iso = new Date().toISOString();
  Object.keys(groups).forEach(k => {
    const g = groups[k].sort((a, b) => String(b.data.updatedAt || '') < String(a.data.updatedAt || '') ? -1 : 1);
    const keep = g[0];
    g.slice(1).forEach(x => { arkPutDoc_('jobs', x.id, { id: x.data.id || x.id, deleted: true, by: 'gas', at: iso }); del++; });
    if (activeKeys[k]) { arkPutDoc_('jobs', keep.id, { id: keep.data.id || keep.id, deleted: true, by: 'gas', at: iso }); del++; return; }   // 同じ車が作業中にある → 重なりなので削除
    const j = keep.data, no = arkPlateNo_(j.plate);
    const r = rows.find(q => no ? q.no === no : (q.car && q.car === nk(j.car) && (!j.sheetWork || q.work === nk(j.sheetWork))));
    if (r) {   // まだ表にある＝納車していない → 作業中に戻す
      const p = { archived: false, updatedAt: iso, sheetKey: r.tab + '-' + r.row, sheetRow: r.tab + ' ' + r.row + '行目' }; if (r.sid) p.sheetId = r.sid;
      arkPatch_('jobs', keep.id, p, ['deliveredAt', 'autoDelivered', 'needReturn']); back++;
    } else { arkPatch_('jobs', keep.id, { updatedAt: iso }, ['autoDelivered', 'needReturn']); kept++; }   // 本当に納車した車：印だけ消す
  });
  ui.alert('整理しました', '作業中に戻した車：' + back + '台\n納車済のまま残した車：' + kept + '台\n重なっていたので削除：' + del + '件', ui.ButtonSet.OK);
}

/** メニュー：IDの列を N列（隠し列）に移す（1回だけ。11/20） */
function arkMoveIdColumn() {
  const ui = SpreadsheetApp.getUi();
  const ok = ui.alert('IDの列をN列に移します', '月のタブ（10月・11月など）すべてで、\n・M列の後ろに列を1つ入れて、そこ（N列）にID（車ごとの目印）を移して隠します\n・今のN列（受付日）から右は1つずつ右へずれます（受付日→O列、受付担当→P列）\n・前のIDの列（Q列）は消します\n\n移す前に、作業ボードを開いている端末をなるべく閉じてください。よろしいですか？', ui.ButtonSet.OK_CANCEL);
  if (ok !== ui.Button.OK) return;
  const lock = LockService.getScriptLock(); if (!lock.tryLock(20000)) { ui.alert('ほかの処理が動いています。少し待ってからもう一度押してください'); return; }
  const out = [];
  try {
    SpreadsheetApp.getActive().getSheets().forEach(sh => { if (!ARK_TAB.test(sh.getName().trim())) return; out.push(sh.getName() + '：' + ({ moved: 'IDを移しました', made: 'ID列を作りました', skip: 'もう移してあります' })[arkMoveIdColTab_(sh, 14)]); });
    PropertiesService.getScriptProperties().setProperty('ARK_IDCOL', '14');
    ARK_IDC_ = {}; ARK_STAFFIX_ = {};
  } finally { lock.releaseLock(); }
  const msg = arkSheetWatch(true);
  ui.alert('IDの列をN列に移しました', out.join('\n') + '\n\n作業指示とのつなぎ：' + msg + '\n\n※ N列は隠してあります。行を消すときは、B〜P列（または行ごと）を消してください。', ui.ButtonSet.OK);
}

/** 新しいID（例：K7Q2M9） */
function arkNewId_() { const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 6; i++) s += c.charAt(Math.floor(Math.random() * c.length)); return s; }
/** その行のID（Z列）。なければ create のとき新しく入れる */
function arkRowId_(sh, row, create) {
  const IC = arkIdCol_(sh), cell = sh.getRange(row, IC); let id = String(cell.getDisplayValue() || '').trim();
  if (!id && create) {
    id = arkNewId_(); cell.setValue(id);
    const h = sh.getRange(1, IC); if (!String(h.getDisplayValue() || '').trim()) h.setValue(ARK_ID_HDR);
  }
  return id;
}
/** 車種が同じか（どちらかが空なら同じとみなす。「N-BOX」と「Ｎ－ＢＯＸ」なども同じ） */
function arkSameCar_(a, b) {
  const n = v => String(v || '').normalize('NFKC').toUpperCase().replace(/[\s\-‐－−・ー]/g, '');
  const x = n(a), y = n(b); return !x || !y || x === y || x.indexOf(y) >= 0 || y.indexOf(x) >= 0;
}
/**
 * 同じ車か（Z列のIDの行に書いてある車が、作業指示の車と同じか）
 *  ・登録番号が同じ（または1文字だけ違う＝打ち間違いの直し）なら同じ車（車種の書き方を変えても同じ車）
 *  ・それ以外は車種で決める（車種も番号も違うときだけ別の車）
 */
function arkSameVehicle_(jobCar, jobPlate, rowModel, rowPlate) {
  const a = arkPlateNo_(jobPlate), b = arkPlateNo_(rowPlate);
  if (a && b) {
    if (a === b) return true;
    if (a.length === b.length) { let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++; if (d <= 1) return true; }
  }
  return arkSameCar_(jobCar, rowModel);   // 番号が違っても車種が同じなら同じ車として残す（作業ボードの書き込みを消さないことを優先）
}
/** 表の行の、作業ボードに関わる値（前回の値と比べて、表で変わった項目だけを作業ボードに入れるため） */
function arkSnap_(r) {
  return { car: String(r.model || '').normalize('NFKC').trim(), no: arkPlateNo_(r.plate), in: r.inYmd || '', due: r.dueYmd || '', out: r.outYmd || '', cat: arkCats_(r.cat, r.work).join('・') };
}
/** B〜K列のうち埋まっている列の数 */
function arkFilled_(d) { let n = 0; for (let c = 1; c <= 10; c++) if (String(d[c] || '').trim()) n++; return n; }

/** Firebase のログイン情報を登録する（登録済みならそのまま使う）。成功で true */
function arkEnsureCreds_(force) {
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  if (!force && props.getProperty('ARK_EMAIL') && props.getProperty('ARK_PASSWORD')) {
    try { arkIdToken_(); return true; } catch (e) { /* 入れ直してもらう */ }
  }
  const r1 = ui.prompt('ARK通知の設定（1/2）', 'Firebase の Authentication に登録した、通知用のメールアドレスを入れてください。', ui.ButtonSet.OK_CANCEL);
  if (r1.getSelectedButton() !== ui.Button.OK) return false;
  const r2 = ui.prompt('ARK通知の設定（2/2）', 'そのアカウントのパスワードを入れてください。', ui.ButtonSet.OK_CANCEL);
  if (r2.getSelectedButton() !== ui.Button.OK) return false;
  props.setProperty('ARK_EMAIL', r1.getResponseText().trim());
  props.setProperty('ARK_PASSWORD', r2.getResponseText());
  CacheService.getScriptCache().remove('ark_id_token');
  try { arkIdToken_(); return true; }
  catch (err) { ui.alert('ログインできませんでした', String(err.message || err), ui.ButtonSet.OK); return false; }
}

/** Firebase にログインして ID トークンを得る（50分キャッシュ） */
function arkIdToken_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('ark_id_token');
  if (hit) return hit;
  const props = PropertiesService.getScriptProperties();
  const email = props.getProperty('ARK_EMAIL'), pw = props.getProperty('ARK_PASSWORD');
  if (!email || !pw) throw new Error('「自動の仕組みを設定する」でメールとパスワードを登録してください');
  const res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + ARK_FB.apiKey, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ email: email, password: pw, returnSecureToken: true })
  });
  const j = JSON.parse(res.getContentText() || '{}');
  if (!j.idToken) {
    const m = (j.error && j.error.message) || res.getResponseCode();
    throw new Error(/INVALID|EMAIL_NOT_FOUND|PASSWORD/.test(String(m)) ? 'メールアドレスかパスワードが違います' :
      /REFERER|referer|blocked/.test(String(m)) ? 'APIキーのウェブサイト制限でブロックされています' : 'ログインに失敗しました：' + m);
  }
  cache.put('ark_id_token', j.idToken, 50 * 60);
  return j.idToken;
}

/** Firestore へ送る（トークン切れなら1回だけ取り直す）。{code, json} を返す */
function arkFetch_(method, path, body, query) {
  const url = 'https://firestore.googleapis.com/v1/projects/' + ARK_FB.project + '/databases/(default)/documents' + (path.charAt(0) === ':' ? '' : '/') + path + (query ? '?' + query : '');
  const go = token => {
    const o = { method: method, muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + token } };
    if (body) { o.contentType = 'application/json'; o.payload = JSON.stringify(body); }
    return UrlFetchApp.fetch(url, o);
  };
  let res = go(arkIdToken_());
  if (res.getResponseCode() === 401) { CacheService.getScriptCache().remove('ark_id_token'); res = go(arkIdToken_()); }
  const code = res.getResponseCode(), text = res.getContentText();
  if (code >= 300 && code !== 404) {
    const col = String(path).split('/')[0];
    throw new Error(/PERMISSION_DENIED/.test(text) ? 'Firestoreのルールに ' + col + ' がありません（権限がありません）' : '送れませんでした：' + text.slice(0, 200));
  }
  return { code: code, json: text ? JSON.parse(text) : {} };
}

/** JavaScript の値 → Firestore の値 */
function arkEnc_(x) {
  if (x === null || x === undefined) return { nullValue: null };
  if (typeof x === 'boolean') return { booleanValue: x };
  if (typeof x === 'number') return Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x };
  if (x instanceof Date) return { timestampValue: x.toISOString() };
  if (Array.isArray(x)) return { arrayValue: x.length ? { values: x.map(arkEnc_) } : {} };
  if (typeof x === 'object') { const f = {}; Object.keys(x).forEach(k => { f[k] = arkEnc_(x[k]); }); return { mapValue: { fields: f } }; }
  return { stringValue: String(x).slice(0, 1500) };
}
/** Firestore の値 → JavaScript の値 */
function arkDec_(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(arkDec_);
  if ('mapValue' in v) { const o = {}, f = v.mapValue.fields || {}; Object.keys(f).forEach(k => { o[k] = arkDec_(f[k]); }); return o; }
  return null;
}
function arkFields_(d) { const f = {}; Object.keys(d).forEach(k => { f[k] = arkEnc_(d[k]); }); return f; }
function arkDocPath_(col, id) { return col + '/' + encodeURIComponent(id); }

/** {col}/{id} をまるごと書く（at＝送った時刻を付ける） */
function arkPutDoc_(col, id, d) {
  const f = arkFields_(d); f.at = { timestampValue: new Date().toISOString() };
  arkFetch_('patch', arkDocPath_(col, id), { fields: f });
}
/** {col}/{id} の一部だけ書き換える（remove の項目は消す） */
function arkPatch_(col, id, d, remove) {
  const keys = Object.keys(d).concat(remove || []);
  if (!keys.length) return;
  // 「steps.bankin.need」のような項目は、その中の1つだけを書き換える（ほかの端末が同じ時に直した工程の担当・日付を消さない）
  const nested = {};
  Object.keys(d).forEach(k => { const p = k.split('.'); let o = nested; for (let i = 0; i < p.length - 1; i++) { o[p[i]] = o[p[i]] && typeof o[p[i]] === 'object' ? o[p[i]] : {}; o = o[p[i]]; } o[p[p.length - 1]] = d[k]; });
  const q = keys.map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
  arkFetch_('patch', arkDocPath_(col, id), { fields: arkFields_(nested) }, q);
}
function arkGetDoc_(col, id) {
  const r = arkFetch_('get', arkDocPath_(col, id));
  if (r.code === 404) return null;
  const o = {}, f = r.json.fields || {}; Object.keys(f).forEach(k => { o[k] = arkDec_(f[k]); });
  return o;
}
function arkDelDoc_(col, id) { arkFetch_('delete', arkDocPath_(col, id)); }
/** {col} のうち field op value の文書 [{id, data}]（読む量を減らすため、必要な分だけ） */
function arkQuery_(col, field, op, value) {
  const r = arkFetch_('post', ':runQuery', { structuredQuery: { from: [{ collectionId: col }],
    where: { fieldFilter: { field: { fieldPath: field }, op: op, value: arkEnc_(value) } } } });
  const out = [];
  (Array.isArray(r.json) ? r.json : []).forEach(x => {
    const doc = x.document; if (!doc) return;
    const o = {}, f = doc.fields || {}; Object.keys(f).forEach(k => { o[k] = arkDec_(f[k]); });
    out.push({ id: decodeURIComponent(doc.name.split('/').pop()), data: o });
  });
  return out;
}
/** {col} の全部の文書 [{id, data}] */
function arkList_(col) {
  const out = []; let token = '';
  for (let i = 0; i < 50; i++) {
    const r = arkFetch_('get', col, null, 'pageSize=300' + (token ? '&pageToken=' + encodeURIComponent(token) : ''));
    (r.json.documents || []).forEach(doc => {
      const o = {}, f = doc.fields || {}; Object.keys(f).forEach(k => { o[k] = arkDec_(f[k]); });
      out.push({ id: decodeURIComponent(doc.name.split('/').pop()), data: o });
    });
    token = r.json.nextPageToken || '';
    if (!token) break;
  }
  return out;
}


/* =====================================================================
 * 自動の仕組みの設定
 *  ・毎朝8:30：D列（入庫日）が今日の車を ARK通知へ（daily/{日付}）
 *  ・編集時：D列の日付（追加入庫・入庫予定）と、B〜K列の3列目の記入
 *  ・約5分ごと：表から消えた車を作業ボードで納車済にする
 * ===================================================================== */
function setupDailyArrivals() {
  const ui = SpreadsheetApp.getUi();
  if (!arkEnsureCreds_(false)) return;
  stopDailyArrivals(true);
  ScriptApp.newTrigger('arkDailyArrivals').timeBased().everyDays(1).atHour(8).nearMinute(30).inTimezone('Asia/Tokyo').create();
  ScriptApp.newTrigger('arkSameDayEdit').forSpreadsheet(SpreadsheetApp.getActive()).onEdit().create();
  ScriptApp.newTrigger('arkSheetWatch').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('arkSheetChange').forSpreadsheet(SpreadsheetApp.getActive()).onChange().create();
  ScriptApp.newTrigger('arkArchiveDaily').timeBased().everyDays(1).atHour(3).nearMinute(15).inTimezone('Asia/Tokyo').create();   // 毎日3時ごろ：納車から1週間たった車をドライブへ
  ScriptApp.newTrigger('arkWriterWatch').timeBased().everyHours(1).create();   // 1時間ごと：知らないアカウントの書き込み
  ScriptApp.newTrigger('arkPushSweep').timeBased().everyMinutes(1).create();   // 1分ごと：プッシュ通知を送る（11/9）
  try { arkArchiveDir_(); } catch (e) { ui.alert('ドライブを使えませんでした', String(e.message || e), ui.ButtonSet.OK); }
  try { arkDailyArrivals(); } catch (e) { ui.alert('送れませんでした', String(e.message || e), ui.ButtonSet.OK); return; }
  ui.alert('設定しました',
    '・毎朝8:30ごろに、D列の入庫日が今日の車をARK通知に送ります。\n' +
    '・D列に日付を入れたとき、B〜K列の3列目を書いたときに、ARK通知・作業ボードへ送ります（作業ボードが閉じていても作業指示ができます）。\n' +
    '・行を消したり動かしたりしたとき＋約5分ごとに、表と作業ボードを合わせます（表から消えた車を自動で納車済にはしません）。\n' +
    '・納車済を押した車は、5分ほどでGoogleドライブ「ARK 納車済の記録」に写します。1週間たったら共有から消します（毎日3時ごろ）。\n' +
    '・1時間ごとに、知らないアカウントからの書き込みがないか確かめ、あればARK通知で知らせます。\n\n今日の入庫予定を1回送ったので、ARK通知を確認してください。', ui.ButtonSet.OK);
}

function stopDailyArrivals(silent) {
  ScriptApp.getProjectTriggers()
    .filter(t => ['arkDailyArrivals', 'arkSameDayEdit', 'arkSheetWatch', 'arkSheetChange', 'arkSheetEdit', 'arkArchiveDaily', 'arkWriterWatch', 'arkPushSweep'].indexOf(t.getHandlerFunction()) >= 0)
    .forEach(t => ScriptApp.deleteTrigger(t));
  if (silent !== true) SpreadsheetApp.getActive().toast('自動の仕組みをとめました', 'ARK通知', 5);
}


/* =====================================================================
 * 毎朝 8:30：D列（入庫日）が今日の車（お客様名は送らない）
 * ===================================================================== */
/** 毎日の記録（ARKADD|・ARKJOB|）が溜まり続けないように、古いものを消す（スクリプトのプロパティには上限がある） */
function arkCleanProps_() {
  try {
    const props = PropertiesService.getScriptProperties(), all = props.getProperties(), today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    Object.keys(all).forEach(k => { if (/^ARKJOB\|/.test(k) || (/^ARKADD\|/.test(k) && k.indexOf('|' + today + '|') < 0)) props.deleteProperty(k); });
  } catch (e) { console.error('ARK通知（記録の整理）', e); }
}

/** 入庫予定の記録（daily）は、その日だけ使う。翌朝（8:30）に、前の日までのものを消す（作業ボード・ARK通知の読み込みを軽くする）
 *  ・ARK通知の「過去」タブは各端末に残っているので、消しても見られる
 *  ・全員の画面から消した印（hide-…）は残す */
function arkCleanDaily_() {
  try {
    const old = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');   // 今日より前の日付のものを消す
    let n = 0; arkQuery_('daily', 'date', 'LESS_THAN', old).forEach(x => { if (/^\d{4}-/.test(String(x.data.date || '')) && n < 500) { arkDelDoc_('daily', x.id); n++; } });
  } catch (e) { console.error('ARK通知（古い入庫予定の整理）', e); }
}

function arkDailyArrivals() {
  arkCleanProps_();
  arkCleanDaily_();
  const ss = SpreadsheetApp.getActive();
  const tz = 'Asia/Tokyo';
  const now = new Date();
  const ty = +Utilities.formatDate(now, tz, 'yyyy'), tm = +Utilities.formatDate(now, tz, 'M'), td = +Utilities.formatDate(now, tz, 'd');
  const dateKey = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const isToday = (v, s) => {
    if (v instanceof Date && !/^\s*\d{1,2}[\/月]\d{1,2}/.test(String(s || '').normalize('NFKC'))) return +Utilities.formatDate(v, tz, 'yyyy') === ty && +Utilities.formatDate(v, tz, 'M') === tm && +Utilities.formatDate(v, tz, 'd') === td;   // 年なしで見えている日付は月・日だけで比べる（12月に書いた1月の予定。11/30）
    const m = String(s || '').normalize('NFKC').match(/^\s*(\d{1,2})[\/月](\d{1,2})/);
    return !!m && +m[1] === tm && +m[2] === td;
  };
  const items = [], tabs = [];
  const L = { cars: [], nums: [], works: [], kinds: [], loaners: [], tabsOf: [], rows: [] };
  ss.getSheets().forEach(sh => {
    const tab = sh.getName().trim();
    if (!ARK_TAB.test(tab)) return;
    const last = sh.getLastRow(); if (last < 2) return;
    const width = Math.min(Math.max(sh.getLastColumn(), 11), 15);
    const rg = sh.getRange(2, 1, last - 1, width), vals = rg.getValues(), disp = rg.getDisplayValues();
    let hit = false;
    for (let i = 0; i < vals.length; i++) {
      const d = disp[i];
      if (/^\s*20\d\d\s*$/.test(String(d[1]).normalize('NFKC'))) break;   // B列に年だけの行から下は読まない
      if (!d[5] && !d[6]) continue;
      if (!isToday(vals[i][3], d[3])) continue;
      const work = String(d[8] || '').replace(/\s+/g, ' ').trim();
      const extra = [work.length > 18 ? work.slice(0, 18) + '…' : work, d[9], d[10] ? '代車 ' + d[10] : ''].filter(Boolean).join('・');
      items.push(([d[6], d[7]].filter(Boolean).join(' ') || tab + ' ' + (i + 2) + '行目') + (extra ? '（' + extra + '）' : ''));
      L.cars.push(d[6] || ''); L.nums.push(d[7] || ''); L.works.push(work.slice(0, 80));
      L.kinds.push(d[9] || ''); L.loaners.push(d[10] || ''); L.tabsOf.push(tab); L.rows.push(String(i + 2));
      hit = true;
    }
    if (hit) tabs.push(tab);
  });
  arkPutDoc_('daily', dateKey, {
    date: dateKey, tab: tabs.join('・'), count: items.length, items: items,
    cars: L.cars, nums: L.nums, works: L.works, kinds: L.kinds, loaners: L.loaners, tabsOf: L.tabsOf, rows: L.rows
  });
  // 朝の入庫予定をプッシュ通知でも送る（11/10）
  arkPushEv_(items.length ? '本日の入庫予定 ' + items.length + '台' : '本日の入庫予定はありません', items.slice(0, 8).join('\n') + (items.length > 8 ? '\nほか ' + (items.length - 8) + '台' : ''), '📅', false, 'daily/' + dateKey);
  // 未対応の見積り（3日以上、作業ボードに入っていない）の件数も知らせる（11/11）
  try { const fn = arkFollowCount_(); if (fn) arkPushEv_('未対応の見積り ' + fn + '件', '見積りを出して3日以上たっても、作業ボードに入っていない車があります。ARK通知の「今日の状況」で確かめてください', '📝', false, 'follow/' + dateKey); } catch (e) { console.error('ARK通知（未対応の見積り）', e); }
  const props = PropertiesService.getScriptProperties();
  props.setProperty('ARK_DAILY_SENT', dateKey);
  const all = props.getProperties(), old30 = Utilities.formatDate(new Date(Date.now() - 30 * 864e5), tz, 'yyyy-MM-dd');
  Object.keys(all).forEach(k => {
    if (k.indexOf('ARKADD|') === 0 && k.indexOf('ARKADD|' + dateKey + '|') !== 0) props.deleteProperty(k);
    if (k.indexOf('ARKJOB|') === 0 && String(all[k]).slice(0, 10) < old30) props.deleteProperty(k);
  });
  return items.length;
}


/* =====================================================================
 * 編集時：
 *  ・D列に今日の日付（8:30の送信のあと）→「本日の追加入庫」（音あり）＋作業指示を作る
 *  ・D列に明日以降の日付 →「入庫予定を登録」（音なし）
 *  ・B〜K列のうち3列目を書いた → 作業指示を作る
 *  ・切り取り・貼り付け・2マス以上の変更は、スプレッドシートだけの操作として何も送らない
 * ===================================================================== */
// 書いたときの処理は、1つずつ順番に行う（11/11）
//  続けて素早く書くと、2つの処理が同時に動いて、同じ行に別々のIDが入り、作業指示が2つできることがあった（XV 5460 の件）
//  5分ごとの確認とも同時に動かないように、同じ鍵（スクリプトの鍵）を使う。待ちきれなかったときは、5分ごとの確認に任せる
function arkSameDayEdit(e) {
  try { if (e && e.range && /一般累計/.test(e.range.getSheet().getName()) && e.range.getColumn() <= 11 && e.range.getLastColumn() >= 11) { arkGenTally_(e.range.getSheet()); return; } } catch (err) { console.error('一般累計の集計', err); }   // 11/30
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) { console.warn('ARK通知（書いたときの処理）：ほかの処理が動いていたため、5分ごとの確認に任せます'); return; }
  try { arkSameDayEdit_(e); } finally { lock.releaseLock(); }
}
function arkSameDayEdit_(e) {
  try {
    if (!e || !e.range) return;
    const sh = e.range.getSheet(), tab = sh.getName().trim();
    if (!ARK_TAB.test(tab)) return;
    const tz = 'Asia/Tokyo', now = new Date(), dateKey = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
    // 書いた・貼り付けた行は、すぐ作業ボードに作る・合わせる（5分ごとの確認を待たない）。通知は出さない
    if (e.range.getNumRows() > 1 || e.range.getNumColumns() > 1) {
      const r0 = Math.max(2, e.range.getRow()), r1 = Math.min(e.range.getLastRow(), r0 + 59), c0 = e.range.getColumn(), c1 = e.range.getLastColumn();
      const IC = arkIdCol_(sh);
      if (c1 < 2 || (c0 === IC && c1 === IC) || r1 < r0) return;
      const rg = sh.getRange(r0, 1, r1 - r0 + 1, Math.max(IC, 11)), vv = rg.getValues(), dd = rg.getDisplayValues();
      // 行をコピーして貼ったとき：同じタブのほかの行と同じIDになった行には、新しいIDを入れる（元の車のつながりを動かさない）
      const last = sh.getLastRow(), zs = last >= 2 ? sh.getRange(2, IC, last - 1, 1).getDisplayValues().map(x => String(x[0] || '').trim()) : [];
      for (let i = 0; i < dd.length; i++) { const id = String(dd[i][IC - 1] || '').trim(); if (!id) continue;
        const elsewhere = zs.some((z, k) => z === id && (k + 2 < r0 || k + 2 > r1)) || dd.some((x, k) => k < i && String(x[IC - 1] || '').trim() === id);
        if (elsewhere) { const nid = arkNewId_(); sh.getRange(r0 + i, IC).setValue(nid); dd[i][IC - 1] = nid; } }
      for (let i = 0; i < vv.length; i++) { if (/^\s*20\d\d\s*$/.test(String(dd[i][1]).normalize('NFKC'))) break; arkRowSync_(sh, tab, r0 + i, vv[i], dd[i], now, tz, null, { bulk: c0 <= 7 && c1 >= 8 }); }
      return;
    }
    const props = PropertiesService.getScriptProperties();
    const morningSent = props.getProperty('ARK_DAILY_SENT') === dateKey;
    const row = e.range.getRow(), col = e.range.getColumn();
    const IC = arkIdCol_(sh);
    if (row < 2 || col === IC) return;
    const rg = sh.getRange(row, 1, 1, Math.max(IC, 16)), v = rg.getValues()[0], d = rg.getDisplayValues()[0];
    if (col >= 2 && col <= 11) arkRowSync_(sh, tab, row, v, d, now, tz, e);
    const key = 'ARKADD|' + dateKey + '|' + tab + '|' + row, sent = props.getProperty(key);
    const inYmd = arkYmd_(v[3], d[3], now, tz);
    if (!inYmd || inYmd < dateKey) return;                    // 入庫日がない・過去の日付は知らせない
    const kind = inYmd === dateKey ? 'add' : 'future';
    if (kind === 'add' && !morningSent) return;               // 朝8:30より前の分は、朝の通知にまとめて入る
    if (!sent && col !== 4) return;                           // 新しく送るのは、D列に日付が入ったときだけ
    const doc = {
      date: dateKey, kind: kind, inDate: inYmd, tab: tab, row: row,
      car: d[6] || '', num: d[7] || '', work: String(d[8] || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      cat: d[9] || '', loaner: d[10] || '', staff: d[arkStaffIx_(sh)] || '', by: (e.user && e.user.getEmail && e.user.getEmail()) || ''
    };
    const sig = [kind, inYmd, doc.car, doc.num, doc.work, doc.cat, doc.loaner].join('|');
    if (sent === sig) return;                                 // 変わっていなければ送らない
    const docId = 'add-' + dateKey + '-' + tab + '-' + row;
    arkPutDoc_('daily', docId, doc);
    props.setProperty(key, sig);
    // 本日の追加入庫は音あり、明日以降の入庫予定の登録は音なし（台帳には残す）（11/10）
    const md = inYmd.slice(5).replace(/^0/, '').replace('-0', '/').replace('-', '/');
    arkPushAdd_(props, dateKey, tab, row, kind === 'add' ? '本日の追加入庫：' + ([doc.car, doc.num].filter(Boolean).join(' ') || tab + ' ' + row + '行目') : '入庫予定を登録（' + md + '）：' + ([doc.car, doc.num].filter(Boolean).join(' ') || tab + ' ' + row + '行目'),
      [doc.work, doc.cat, doc.loaner ? '代車 ' + doc.loaner : ''].filter(Boolean).join('・'), kind === 'add' ? '🚗' : '📅', kind !== 'add', 'daily/' + docId);
    const asid = arkRowId_(sh, row, arkFilled_(d) >= 3);
    if (kind === 'add') arkMakeJob_({ docId: asid ? 'job-' + asid : docId, kind: 'add', tab: tab, row: row, sid: asid, sh: sh, car: doc.car, num: doc.num, work: doc.work, cat: doc.cat, inDate: dateKey, due: '' });
  } catch (err) {
    console.error('ARK通知（入庫予定の登録）', err);
  }
}

/**
 * 入出庫管理表の1行を、作業ボードにすぐ反映する（書いたとき・貼り付けたとき）
 *  ・B〜K列のうち3列以上・車種か番号がある行：Z列にIDを入れ、作業指示がなければ作る（通知は出さない）
 *  ・すでに作業指示があれば、車種・番号・入庫日・納期・内容（I列）を表に合わせる
 *  ・出庫日（C列）が過去の行、入庫日が60日より前の行は作らない
 *  ・同じ内容で何度も確かめないように、行の内容を6時間覚える
 */
function arkRowSync_(sh, tab, row, v, d, now, tz, e, opt) {
  try {
    if (row < 2) return 'skip';
    const n = arkFilled_(d); if (n < 3 || !(String(d[6] || '').trim() || String(d[7] || '').trim())) return 'skip';
    const today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
    const outYmd = arkYmd_(v[2], d[2], now, tz), inYmd = arkYmd_(v[3], d[3], now, tz), dueYmd = arkYmd_(v[1], d[1], now, tz);
    if (outYmd && outYmd < today) return 'out';
    // 空いていた行に新しく書いた（＝新しい車）のにZ列にIDが残っていたら、前の車のIDなので新しいIDにする
    const wasEmpty = e && (e.oldValue === undefined || e.oldValue === '') && e.value !== undefined && e.value !== '';
    const IC = arkIdCol_(sh);
    if (wasEmpty && n === 3 && String(d[IC - 1] || '').trim()) {
      // 12/2：3列しかない行で1マスを消して書き直した（打ち間違いの直し）ときは、同じ車なのでIDを変えない（作業指示が2つになっていた）
      const id0 = String(d[IC - 1] || '').trim(), h0 = arkQuery_('jobs', 'sheetId', 'EQUAL', id0).filter(x => !x.data.deleted && !x.data._sheet && !x.data.archived)[0];
      if (!(h0 && arkSameVehicle_(h0.data.car, h0.data.plate, String(d[6] || ''), String(d[7] || '')))) { sh.getRange(row, IC).setValue(arkNewId_()); d[IC - 1] = ''; }
    }
    let sid = String(d[IC - 1] || '').trim() || arkRowId_(sh, row, true);
    const r = { tab: tab, row: row, model: String(d[6] || '').normalize('NFKC').trim(), plate: String(d[7] || '').normalize('NFKC').trim(), work: String(d[8] || '').replace(/\s+/g, ' ').trim().slice(0, 80), inYmd: inYmd, dueYmd: dueYmd, outYmd: outYmd, cat: d[9] || '' };
    const cache = CacheService.getScriptCache();
    const sig = [tab, row, r.model, r.plate, r.work, inYmd, dueYmd, outYmd, r.cat].join('|');
    if (cache.get('ARKROW|' + sid) === sig) return 'same';
    let hit = arkQuery_('jobs', 'sheetId', 'EQUAL', sid).filter(x => !x.data.deleted && !x.data._sheet)[0];
    // 車種と番号をまとめて貼り付けて、番号がまったく違う（2文字以上違う）＝この行に別の車を貼った → 前の車とは別の作業指示にする（前の車の書き込みを新しい車に移さない）
    if (hit && opt && opt.bulk) {
      const a = arkPlateNo_(hit.data.plate), b = arkPlateNo_(r.plate);
      let far = !!(a && b && a !== b); if (far && a.length === b.length) { let dd2 = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) dd2++; far = dd2 > 1; }
      if (far) { sid = arkNewId_(); sh.getRange(row, IC).setValue(sid); hit = null; }
    }
    if (hit && !arkPlateNo_(r.plate) && hit.data.plate) {    // この行に番号がなく、作業指示の番号がほかの行にある → 別の車（10/31 パジェロの件）
      const o = arkPlateOwner_(hit.data, sid);
      if (o) { arkRepoint_(hit, o); sid = arkNewId_(); sh.getRange(row, IC).setValue(sid); hit = null; }
    }
    if (hit && arkSameVehicle_(hit.data.car, hit.data.plate, r.model, r.plate)) {
      if (!hit.data.archived) { const df = arkSheetDiff_(hit.data, r); if (df.n) arkPatch_('jobs', hit.id, df.p, df.rm); }
      cache.put('ARKROW|' + sid, sig, 21600); return 'sync';
    }
    const old = Utilities.formatDate(new Date(now.getTime() - 60 * 864e5), tz, 'yyyy-MM-dd');
    if (!hit && inYmd && inYmd < old) return 'old';
    const res = arkMakeJob_({ docId: 'job-' + sid, kind: 'job', tab: tab, row: row, sid: sid, sh: sh, sync: true, inDate: inYmd || '', due: dueYmd || '', out: outYmd || '', car: r.model, num: r.plate, work: r.work, cat: r.cat });
    if (res !== 'wait') cache.put('ARKROW|' + sid, sig, 21600);
    return res;
  } catch (err) { console.error('ARK通知（行の反映）', err); return 'err'; }
}

/** 作業指示と表の行の違い（表が正）。p：直す項目、rm：消す項目 */
function arkSheetDiff_(j, r) {
  const p = {}, rm = [], no = arkPlateNo_(j.plate), rn = arkPlateNo_(r.plate);
  const nk = x => String(x || '').normalize('NFKC').toUpperCase().replace(/[\s\-‐－−・ー]/g, '');
  if (!j.sheetSeen) p.sheetSeen = true;
  if (j.sheetKey !== r.tab + '-' + r.row) { p.sheetKey = r.tab + '-' + r.row; p.sheetRow = r.tab + ' ' + r.row + '行目'; }
  if (r.work && j.sheetWork !== r.work) p.sheetWork = r.work;
  else if (!r.work && j.sheetWork) rm.push('sheetWork');   // 12/2：表でI列を消したら、作業ボードの依頼内容も消す（前の内容が残っていた）
  // 車種・番号・入庫日・納期：表で書き直した項目だけを作業ボードに入れる（作業ボードで直した内容は、表のその項目を変えない限り残す）
  //  前回の表の値（sheetSnap）がまだない作業指示は、作業ボードが空の項目だけ入れる
  const s = j.sheetSnap || null, c = arkSnap_(r);
  const changed = k => s ? String(s[k] || '') !== String(c[k] || '') : false;
  if (r.model && (changed('car') || (!s && !j.car)) && nk(r.model) !== nk(j.car)) p.car = c.car;
  if (rn && (changed('no') || (!s && !no)) && rn !== no) p.plate = String(r.plate).normalize('NFKC').trim();
  // 入庫日・納期・出庫予定日（11/12）：表に書いてあれば、いつも表に合わせる（表が正。作業ボードで直しても、表に日付があれば表の日付に戻る）
  if (r.inYmd && r.inYmd !== j.inDate) p.inDate = r.inYmd;
  if (r.dueYmd && r.dueYmd !== j.dueDate) p.dueDate = r.dueYmd;
  // 出庫予定日（C列。11/7）：前の表の値に出庫予定日がまだない作業指示は、作業ボードが空なら入れる
  if (r.outYmd && r.outYmd !== j.outDate) p.outDate = r.outYmd;
  // 表で消した日付（11/12）：前に表から入った日付（前回の表の値と同じ）が、表で空になったら作業ボードからも消す
  //  （行の並べ替え・切り取り貼り付けの途中で、別の車の行の日付が一時的に入ったときも、これで元に戻る）。作業ボードで手で入れた日付は消さない
  if (s && !r.inYmd && s.in && j.inDate === s.in) rm.push('inDate');
  if (s && !r.dueYmd && s.due && j.dueDate === s.due) rm.push('dueDate');
  if (s && !r.outYmd && s.out && j.outDate === s.out) rm.push('outDate');
  // 見積りから作った作業指示（wo-es-）の入庫日は作った日が自動で入っている → 表の入庫日（D列）が空なら消す
  if (/^wo-es-/.test(String(j.id || '')) && !r.inYmd && j.inDate && !(s && s.in) && !j.inChecked && rm.indexOf('inDate') < 0) rm.push('inDate');
  // 区分（J列・I列）：表で変わったとき、または前の版で区分をまだ表から入れていないとき（1回だけ）に、作業ボードの区分と工程の要・不要を合わせる
  if (!s || s.cat === undefined || changed('cat')) {
    const cats = c.cat.split('・').filter(Boolean), cur = Array.isArray(j.yCats) ? j.yCats.join('・') : '';
    if (cats.length && cur !== c.cat) { p.yCats = cats; p.yCat = cats[0]; const sn = arkStepNeeds_(cats, j.steps || {}); Object.keys(sn).forEach(k => { p[k] = sn[k]; }); }
  }
  if (!s || s.cat === undefined || ['car', 'no', 'in', 'due', 'out', 'cat'].some(changed) || (s.out === undefined && c.out)) p.sheetSnap = c;
  if (j.sheetPlateDiff != null) rm.push('sheetPlateDiff');
  const keys = Object.keys(p);
  if (keys.some(k => k !== 'sheetSeen' && k !== 'sheetSnap') || rm.some(k => /Date$/.test(k))) p.updatedAt = new Date().toISOString();
  return { p: p, rm: rm, n: keys.length + rm.length };
}

/**
 * （前の版）B〜K列のうち3列以上が埋まった行 → 作業ボードに作業指示を作る。今は arkRowSync_ を使う
 *  ・空いていたマスに書き込んで、ちょうど3列になったときだけ新しく作る
 *  ・あとから書き足した内容は、同じ作業指示の空いている項目に入れる
 *  ・出庫日（C列）が過去の行、入庫日（D列）が14日より前の行は作らない
 */
function arkJobRow_(props, tab, row, v, d, now, tz, dateKey, e, sh) {
  const n = arkFilled_(d);                                             // B〜K列
  if (n < 3) return;
  const wasEmpty0 = e && (e.oldValue === undefined || e.oldValue === '') && e.value !== undefined && e.value !== '';
  // 空いていた行に新しく3列目まで書いた（＝新しい車）のにZ列にIDが残っていたら、前の車のIDなので新しいIDにする
  //  （B〜Y列だけ消して、Z列のIDが残った行に書いたとき）
  if (sh && wasEmpty0 && n === 3 && String(sh.getRange(row, arkIdCol_(sh)).getDisplayValue() || '').trim()) sh.getRange(row, arkIdCol_(sh)).setValue(arkNewId_());
  const sid = sh ? arkRowId_(sh, row, true) : '';                      // 3列目まで書いたら、その車のIDをZ列に入れる
  const outYmd = arkYmd_(v[2], d[2], now, tz), inYmd = arkYmd_(v[3], d[3], now, tz);
  if (outYmd && outYmd < dateKey) return;
  const old = Utilities.formatDate(new Date(now.getTime() - 14 * 864e5), tz, 'yyyy-MM-dd');
  if (inYmd && inYmd < old) return;
  const pkey = 'ARKJOB|' + tab + '|' + row;
  const src = {
    docId: sid ? 'job-' + sid : 'job-' + tab + '-' + row, kind: 'job', tab: tab, row: row, sid: sid, sh: sh, inDate: inYmd || '', due: arkYmd_(v[1], d[1], now, tz) || '', out: outYmd || '',   // IDがあれば、IDで作業指示の名前を決める（行を消して書き直すと別の名前になり、前に削除した作業指示とぶつからない）
    car: d[6] || '', num: d[7] || '', work: String(d[8] || '').replace(/\s+/g, ' ').trim().slice(0, 80), cat: d[9] || ''
  };
  const sig = [sid, src.inDate, src.due, src.car, src.num, src.work, src.cat, d[10] || ''].join('|');   // 行を消して書き直すとIDが変わるので、また送る
  const prev = props.getProperty(pkey);
  if (prev && prev.split('#')[1] === sig) return;
  const wasEmpty = e && (e.oldValue === undefined || e.oldValue === '') && e.value !== undefined && e.value !== '';
  if (!prev && !(wasEmpty && n === 3)) return;
  try { arkMakeJob_(src); props.setProperty(pkey, dateKey + '#' + sig); }
  catch (err) { console.error('ARK通知（作業指示の登録）', err); }
}

/** D列などの値を yyyy-MM-dd に（日付・「10/28」などの文字どちらも。年は今日に近い年） */
function arkYmd_(v, s, now, tz) {
  const z = String(s || '').normalize('NFKC').trim();
  // 11/30：表に「1/12」のように年なしで書いた日付は、スプレッドシートが「今年」の日付にしてしまう（12月に来年1月の予定を書くと、今年の1月＝過去になる）。
  //  見えている文字に年が無いときは、日付の値の年は使わず、今日にいちばん近い年（去年・今年・来年）にする
  if (v instanceof Date && !/^\d{1,2}[\/月]\d{1,2}/.test(z)) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  let m = z.match(/^(\d{4})[\/.\-年](\d{1,2})[\/.\-月](\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  m = z.match(/^(\d{1,2})[\/月](\d{1,2})/);   // 12/3：「9.5」（9時半）を9月5日と読まないように「.」区切りの月日は読まない
  if (!m) return '';
  const y0 = +Utilities.formatDate(now, tz, 'yyyy'); let best = '', diff = Infinity;
  [y0 - 1, y0, y0 + 1].forEach(y => {
    const t = new Date(y, +m[1] - 1, +m[2]); const dd = Math.abs(t - now);
    if (dd < diff) { diff = dd; best = y + '-' + ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2); }
  });
  return best;
}


/* =====================================================================
 * 作業指示を作る（作業ボードと同じ形で jobs に直接書く）
 * ===================================================================== */
var ARK_STEPS = ['bankin', 'toso', 'kumitsuke', 'migaki', 'seibi', 'shaken', 'obd', 'kensa'];   // shaken＝車検（11/20）
var ARK_JOBS_ = null;
/* 表の行の目録：{sids:{ID:行}, byNo:{番号:[行]}}。同じ車種の別の車（片方だけ番号がある）を同じ車にしないために使う（10/31 パジェロの件） */
var ARK_IDX_ = null;
function arkIdxFrom_(rows) { const ix = { sids: {}, byNo: {} }; rows.forEach(r => { if (r.sid) ix.sids[r.sid] = r; const no = arkPlateNo_(r.plate); if (no) (ix.byNo[no] = ix.byNo[no] || []).push(r); }); return ix; }
function arkIdx_() {
  if (ARK_IDX_) return ARK_IDX_;
  const rows = [];
  SpreadsheetApp.getActive().getSheets().forEach(sh => {
    const tab = sh.getName().trim(); if (!ARK_TAB.test(tab)) return;
    const last = sh.getLastRow(); if (last < 2) return;
    const IC = arkIdCol_(sh), v = sh.getRange(2, 1, last - 1, Math.max(8, IC)).getDisplayValues();
    for (let i = 0; i < v.length; i++) { if (/^\s*20\d\d\s*$/.test(String(v[i][1]).normalize('NFKC'))) break; if (!v[i][6] && !v[i][7]) continue;
      rows.push({ tab: tab, row: i + 2, model: String(v[i][6] || '').normalize('NFKC').trim(), plate: String(v[i][7] || '').normalize('NFKC').trim(), sid: String(v[i][IC - 1] || '').trim() }); }
  });
  return ARK_IDX_ = arkIdxFrom_(rows);
}
/** このIDの行が、いま表にあるか */
/** 作業指示に人が何か入力したか（入庫済・作業箇所・部品・注意事項・置き場所・代車・工程・見積り） */
function arkTouched_(j) {
  const steps = j.steps || {};
  return !!(j.inChecked === true || (j.tasks || []).length || (j.parts || []).length || String(j.caution || '').trim() || j.slot || j.loanerCar ||
    Object.keys(steps).some(k => steps[k] && (steps[k].who || steps[k].date || steps[k].done)) || (j.ests || []).length);
}
/* 11/30：ID列（N列）の見出しが上書きされて、新しいID列ができてしまったときに元へ戻す（Apps Script の画面で arkFixIdColumn を選んで ▶実行）
 *  ・N列＝新しいID、O列＝元のID（見出しが上書きされている）になっている月のタブを探して、N列（新しいID）を消す → 元のIDがN列に戻る
 *  ・新しいIDにつながった作業指示：元のIDの作業指示がほかにあれば重複なので消す（何か入力があれば残してログに出す）。なければ元のIDにつなぎ直す */
function arkFixIdColumn() {
  const lock = LockService.getScriptLock(); if (!lock.tryLock(30000)) { console.log('ほかの処理が動いています。1分ほど待ってからもう一度実行してください'); return; }
  const log = [];
  try {
    const map = {};
    SpreadsheetApp.getActive().getSheets().forEach(sh => {
      const tab = sh.getName().trim(); if (!ARK_TAB.test(tab)) return;
      const last = sh.getLastRow(); if (last < 3) return;
      const h = sh.getRange(1, 14, 1, 2).getDisplayValues()[0];
      if (String(h[0]).trim() !== ARK_ID_HDR || String(h[1]).trim() === ARK_ID_HDR) { log.push(tab + '：直すところはありません'); return; }
      const v = sh.getRange(2, 14, last - 1, 2).getDisplayValues();
      let n = 0, ok = 0; v.forEach(r => { const t = String(r[1] || '').trim(); if (!t) return; n++; if (/^[A-Z2-9]{6}$/.test(t)) ok++; });
      if (n < 5 || ok / n < 0.7) { log.push(tab + '：O列が元のIDではないようなので、何もしません'); return; }
      const o1 = String(h[1] || '').trim();
      v.forEach(r => { const a = String(r[0] || '').trim(), b = String(r[1] || '').trim(); if (a && b && a !== b) map[a] = b; });
      const keepNew = v.map(r => [String(r[1] || '').trim() || String(r[0] || '').trim()]);   // 上書きのあとに書いた行（元のIDが無い行）は、新しいIDをそのまま使う
      if (keepNew.some((r, i) => r[0] !== String(v[i][1] || '').trim())) sh.getRange(2, 15, keepNew.length, 1).setValues(keepNew);
      sh.deleteColumn(14); sh.getRange(1, 14).setValue(ARK_ID_HDR); try { sh.hideColumns(14); } catch (e) {}
      delete ARK_IDC_[sh.getName()]; delete ARK_STAFFIX_[sh.getName()];
      log.push(tab + '：新しいIDの列を消して、元のIDをN列に戻しました（' + Object.keys(map).length + '行）');
      if (o1) log.push('　※ 元のIDの列の見出しに「' + o1 + '」と書かれていました（見出しは戻しました）。この文字をどの行に書くつもりだったか確かめてください');
    });
    const ids = Object.keys(map); if (!ids.length) { console.log(log.join('\n')); return; }
    const lim = new Date(Date.now() - 14 * 864e5).toISOString(), seen = {};
    const all = arkJobs_().concat(arkQuery_('jobs', 'deliveredAt', 'GREATER_THAN_OR_EQUAL', lim)).filter(x => { if (seen[x.id] || !x.data || x.data.deleted || x.data._sheet) return false; seen[x.id] = 1; return true; });
    const bySid = {}; all.forEach(x => { const sid = x.data.sheetId; if (sid) (bySid[sid] = bySid[sid] || []).push(x); });
    let del = 0, back = 0, keep = 0; const iso = new Date().toISOString();
    all.filter(x => map[x.data.sheetId]).forEach(x => {
      const nw = x.data.sheetId, old = map[nw];
      const orig = (bySid[old] || []).filter(y => y.id !== x.id);
      if (orig.length) {   // 元のIDの作業指示がある → これは重複
        if (arkTouched_(x.data)) { keep++; log.push('　残しました（入力あり）：' + x.id + ' ' + (x.data.car || '') + ' ' + (x.data.plate || '')); return; }
        arkPutDoc_('jobs', x.id, { id: String(x.data.id || x.id), deleted: true, by: 'gas', dev: 'gas', at: iso, delReason: 'ID列の見出しが上書きされたときにできた重複' }); del++;
      } else { arkPatch_('jobs', x.id, { sheetId: old, updatedAt: iso }); back++; (bySid[old] = bySid[old] || []).push(x); }
    });
    log.push('作業指示：元のIDにつなぎ直した ' + back + '件／重複を消した ' + del + '件' + (keep ? '／入力があるので残した ' + keep + '件（作業ボードで確かめてください）' : ''));
    try { PropertiesService.getScriptProperties().deleteProperty('ARK_SYNC_SKIP'); } catch (e) {}
  } finally { lock.releaseLock(); }
  console.log(log.join('\n'));
}
/** 11/28：IDの行が消えた作業指示が「重複で、何も入力されていない」なら削除する（10分待つ）。orphan＝{作業指示のID:{t:最初に見つけた時刻, hit}} */
function arkOrphanDup_(x, jobs, byId, no, orphan) {
  const j = x.data;
  const other = jobs.some(y => y !== x && !y.data.archived && !y.data.deleted && y.data.sheetId && y.data.sheetId !== j.sheetId && byId[y.data.sheetId] &&
    arkPlateNo_(y.data.plate) === no && arkSameCar_(j.car, y.data.car));
  if (!other) return false;
  const steps = j.steps || {}, touched = j.inChecked === true || (j.tasks || []).length || (j.parts || []).length || String(j.caution || '').trim() || j.slot || j.loanerCar ||
    Object.keys(steps).some(k => steps[k] && (steps[k].who || steps[k].date || steps[k].done)) || (j.ests || []).length;
  if (touched) return false;
  try {   // 写真があれば消さない
    const r = arkFetch_('post', ':runQuery', { structuredQuery: { from: [{ collectionId: 'photos' }], select: { fields: [{ fieldPath: 'jid' }] }, where: { fieldFilter: { field: { fieldPath: 'jid' }, op: 'EQUAL', value: arkEnc_(String(j.id || x.id)) } }, limit: 1 } });
    if ((Array.isArray(r.json) ? r.json : []).some(z => z.document)) return false;
  } catch (e) { return false; }
  const now = Date.now(), o = orphan[x.id] || (orphan[x.id] = { t: now }); o.hit = 1;
  if (now - o.t < 10 * 60000) return false;
  arkPutDoc_('jobs', x.id, { id: String(j.id || x.id), deleted: true, by: 'gas', dev: 'gas', at: new Date().toISOString(), delReason: '表の行が消えた重複（' + (j.sheetRow || '') + '）' });
  delete orphan[x.id];
  return true;
}
/* ── 11/30：「〇月一般累計」シートのK列（区分）を数えて、N〜P列の集計に書く ──
 *  ・K列の文字：車＝一般車検、作＝一般作業、鈑＝一般鈑金、販＝車両販売。「鈑/車」のように2つあれば、それぞれ1台
 *  ・K列のセルの色：緑＝新規（N列）、白など＝顧客（O列）
 *  ・K列の文字が赤＝請求無：区分には数えず、O17 に台数、P17 にその合計
 *  ・書く場所：一般車検 N3/O3、一般作業 N6/O6、一般鈑金 N9/O9、車両販売 N12/O12、請求無 O17・P17（P列の他の合計の式はそのまま）
 *  ・K列を書き換えたら自動で数え直す。色だけ変えたときや手で直したときは、メニュー「一般累計の区分を集計し直す」 */
var ARK_TALLY_CELLS = { '車': 3, '作': 6, '鈑': 9, '販': 12 };
function arkGenTally_(sh) {
  const last = sh.getLastRow(); if (last < 2) return null;
  const rg = sh.getRange(2, 11, last - 1, 1), v = rg.getDisplayValues(), bg = rg.getBackgrounds(), fc = rg.getFontColors();
  const hex = h => { const m = String(h || '').match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i); return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [255, 255, 255]; };
  const green = h => { const c = hex(h); return c[1] >= 170 && c[1] - c[0] >= 60 && c[1] - c[2] >= 20; };
  const red = h => { const c = hex(h); return c[0] >= 170 && c[0] - c[1] >= 90 && c[0] - c[2] >= 90; };
  const cnt = {}; Object.keys(ARK_TALLY_CELLS).forEach(k => cnt[k] = [0, 0]); let noBill = 0;
  for (let i = 0; i < v.length; i++) {
    const t = String(v[i][0] || '').normalize('NFKC').trim(); if (!t) continue;
    if (red(fc[i][0])) { noBill++; continue; }
    const kinds = Object.keys(ARK_TALLY_CELLS).filter(k => t.indexOf(k) >= 0); if (!kinds.length) continue;
    const col = green(bg[i][0]) ? 0 : 1;
    kinds.forEach(k => cnt[k][col]++);
  }
  Object.keys(ARK_TALLY_CELLS).forEach(k => {
    const r = ARK_TALLY_CELLS[k], cur = sh.getRange(r, 14, 1, 2).getValues()[0];
    if (+cur[0] !== cnt[k][0] || +cur[1] !== cnt[k][1] || cur[0] === '' || cur[1] === '') sh.getRange(r, 14, 1, 2).setValues([[cnt[k][0], cnt[k][1]]]);
  });
  const o17 = sh.getRange(17, 15); if (+o17.getValue() !== noBill || o17.getValue() === '') o17.setValue(noBill);
  const p17 = sh.getRange(17, 16); if (p17.getFormula() !== '=SUM(O17)') p17.setFormula('=SUM(O17)');
  return { cnt: cnt, noBill: noBill };
}
function arkGenTallyNow() {
  const sh = SpreadsheetApp.getActiveSheet(), ui = SpreadsheetApp.getUi();
  if (!/一般累計/.test(sh.getName())) { ui.alert('「〇月一般累計」のシートを開いてから押してください'); return; }
  const r = arkGenTally_(sh); if (!r) { ui.alert('数える行がありません'); return; }
  const c = r.cnt, f = k => '新規 ' + c[k][0] + '・顧客 ' + c[k][1] + '（計 ' + (c[k][0] + c[k][1]) + '）';
  ui.alert('区分を集計しました', '一般車検　' + f('車') + '\n一般作業　' + f('作') + '\n一般鈑金　' + f('鈑') + '\n車両販売　' + f('販') + '\n請求無　' + r.noBill, ui.ButtonSet.OK);
}
function arkSidLive_(sid) { try { return !!(sid && arkIdx_().sids[sid]); } catch (e) { return true; } }
/** 作業指示の番号が、表のほかの行（mySid 以外）にあれば、その行。車種が両方あって違えば別の車なので見ない */
function arkPlateOwner_(job, mySid) {
  const no = arkPlateNo_(job.plate); if (!no) return null;
  let L = []; try { L = arkIdx_().byNo[no] || []; } catch (e) { return null; }
  return L.find(r => r.sid && r.sid !== mySid && (!r.model || !job.car || arkSameCar_(job.car, r.model))) || null;
}
/** IDでつながっていた作業指示が、ほかの行（番号がぴったり同じ行）の車だったとき：作業指示をその行につなぎ直す */
function arkRepoint_(hit, o) {
  arkPatch_('jobs', hit.id, { sheetId: o.sid, sheetKey: o.tab + '-' + o.row, sheetRow: o.tab + ' ' + o.row + '行目', updatedAt: new Date().toISOString() });
}
function arkKey_(id) { return String(id).replace(/[\/\s]/g, '_').slice(0, 120) || '_'; }
function arkPlateNo_(p) { const m = String(p || '').normalize('NFKC').match(/[0-9][0-9・.\-‐ー ]*$/); const d = m ? m[0].replace(/[^0-9]/g, '') : ''; return d.length >= 2 ? (d.replace(/^0+/, '') || '0') : ''; }
/**
 * 作業の区分（J列・I列から）
 *  ・J列に「鈑」（板）→ 鈑金、「作」（整）→ 整備、「車」→ 車検（複数あれば複数）
 *  ・J列が空欄：I列に「事前点検」→ 車検、それ以外 → 鈑金
 *  ・J列にほかの文字だけ → 鈑金
 */
function arkCats_(v, work) {
  const z = String(v || '').normalize('NFKC').trim(); const c = [];
  if (/鈑|板/.test(z)) c.push('鈑金'); if (/作|整/.test(z)) c.push('整備'); if (/車/.test(z)) c.push('車検');
  if (!c.length) c.push(!z && /事前点検/.test(String(work || '').normalize('NFKC')) ? '車検' : '鈑金');
  return c;
}
/** 区分に合わせた工程の「要・不要」（作業ボードと同じ決まり。完了した工程は変えない） */
function arkStepNeeds_(cats, steps) {
  const body = ['bankin', 'toso', 'kumitsuke', 'migaki'], out = {};
  const set = (k, v) => { const st = steps && steps[k]; if (st && st.done) return; if (!st || st.need !== v) out['steps.' + k + '.need'] = v; };
  if (cats.indexOf('鈑金') >= 0) body.forEach(k => set(k, true));
  if (cats.indexOf('鈑金') < 0 && (cats.indexOf('整備') >= 0 || cats.indexOf('車検') >= 0)) { body.forEach(k => set(k, false)); ['obd', 'kensa'].forEach(k => set(k, true)); }
  set('seibi', cats.indexOf('整備') >= 0);   // 11/20：整備は区分に整備があるときだけ（車検だけの車は 車検→OBD→洗車）
  if (steps && steps.shaken) set('shaken', cats.indexOf('車検') >= 0);   // 車検の工程（11/20。まだない作業指示は、作業ボードが開いたときに足す）
  return out;
}
/** 作業中（納車済でない）の作業指示（1回の実行の間は使い回す） */
function arkJobs_() { if (!ARK_JOBS_) ARK_JOBS_ = arkQuery_('jobs', 'archived', 'EQUAL', false).filter(x => !x.data._sheet && !x.data.deleted); return ARK_JOBS_; }

/* ---------------------------------------------------------------------
 * 依頼元を表から自動で選ぶ（11/20）
 *  ・F列に色がある行：F列の文字で依頼元を決める（ネッツゾナ3店・カーズコレクションなどは同じ色なので文字で見分ける）
 *    文字で決まらないときは、ピンク＝三宮・黄色＝中央。それ以外の色は決めない（手で選ぶ）
 *  ・F列が白い行：J列が緑なら「一般（新規）」、J列が白で文字があれば「一般（顧客）」、J列が空なら決めない（手で選ぶ）
 *  ・行全体に同じ色が付いている（F列とJ列が同じ色）ときは、区切りの行として色を見ない
 *  ・F列の文字（お客様名のこともある）は、ここで見分けるのに使うだけ。作業指示に入れるのは依頼元の名前だけ
 * --------------------------------------------------------------------- */
var ARK_OS_SHOPS = [['中央', 'ホンダカーズ中央'], ['三宮', 'ホンダカーズ三宮'], ['六甲', 'ネッツゾナ六甲'], ['甲南', 'ネッツゾナ甲南'], ['西宮', 'ネッツゾナ西宮'],
  ['カーズコレクション', 'カーズコレクション'], ['カーズコレ', 'カーズコレクション'], ['リドライブ', 'リドライブ']];
function arkRgb_(c) { const m = String(c || '').match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i); return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [255, 255, 255]; }
function arkIsWhite_(c) { const x = arkRgb_(c); return x[0] >= 245 && x[1] >= 245 && x[2] >= 245; }
function arkOutsrcOf_(fText, fBg, jText, jBg) {
  const f = arkRgb_(fBg), jc = arkRgb_(jBg);
  const rowWide = !arkIsWhite_(fBg) && String(fBg).toLowerCase() === String(jBg).toLowerCase();
  if (!arkIsWhite_(fBg) && !rowWide) {
    const t = String(fText || '').normalize('NFKC').replace(/\s/g, '');
    for (const x of ARK_OS_SHOPS) if (t.indexOf(x[0]) >= 0) return x[1];
    if (f[0] >= 200 && f[2] >= 200 && f[1] <= 170) return 'ホンダカーズ三宮';            // ピンク
    if (f[0] >= 200 && f[1] >= 200 && f[2] <= 120) return 'ホンダカーズ中央';            // 黄色
    return '';
  }
  if (!String(jText || '').trim() && arkIsWhite_(jBg)) return '';
  if (!rowWide && jc[1] >= 200 && jc[1] - jc[0] >= 60 && jc[2] <= 235) return '一般（新規）';   // 緑
  if (arkIsWhite_(jBg) && String(jText || '').trim()) return '一般（顧客）';
  return '';
}
/** その行の依頼元（F列・J列の色と文字から） */
function arkRowOutsrc_(sh, row) {
  try { const r = sh.getRange(row, 6, 1, 5), v = r.getDisplayValues()[0], b = r.getBackgrounds()[0]; return arkOutsrcOf_(v[0], b[0], v[4], b[4]); } catch (e) { return ''; }
}

function arkMakeJob_(src) {
  const iso = new Date().toISOString();
  const isJob = src.kind === 'job', sRow = src.tab + ' ' + src.row + '行目', sKey = src.tab + '-' + src.row;
  // ① 同じIDの作業指示があれば、それが同じ車（行を動かしても、番号を打ち間違えても）
  if (src.sid) {
    let hit = arkQuery_('jobs', 'sheetId', 'EQUAL', src.sid).filter(x => !x.data.deleted && !x.data._sheet)[0];
    if (hit && !arkSameVehicle_(hit.data.car, hit.data.plate, src.car, src.num)) {   // 別の車＝前の車のIDが行に残っていた → この行に新しいIDを入れる
      if (src.sh) { src.sid = arkNewId_(); src.sh.getRange(src.row, arkIdCol_(src.sh)).setValue(src.sid); if (/^job-/.test(src.docId)) src.docId = 'job-' + src.sid; }
      else src.sid = '';
      hit = null;
    }
    if (hit && src.num && hit.data.plate && arkPlateNo_(src.num) !== arkPlateNo_(hit.data.plate) &&
        arkJobs_().some(x => x.id !== hit.id && arkPlateNo_(x.data.plate) === arkPlateNo_(src.num))) hit = null;   // 番号がぴったり同じ別の作業指示がある → そちらが本当の車
    if (hit && !arkPlateNo_(src.num) && hit.data.plate) {     // この行に番号がなく、作業指示の番号がほかの行にある → 作業指示はその行の車。この行は別の車（10/31 パジェロの件）
      const o = arkPlateOwner_(hit.data, src.sid);
      if (o) { arkRepoint_(hit, o);
        if (src.sh) { src.sid = arkNewId_(); src.sh.getRange(src.row, arkIdCol_(src.sh)).setValue(src.sid); if (/^job-/.test(src.docId)) src.docId = 'job-' + src.sid; } else src.sid = '';
        hit = null; }
    }
    if (hit && !src.car) return 'wait';                       // 車種がまだ空：同じ車か確かめられないので、車種が入るまで待つ
    if (hit) {
      const j = hit.data, p = {};
      if (j.sheetKey !== sKey) { p.sheetKey = sKey; p.sheetRow = sRow; }
      if (!j.car && src.car) p.car = src.car;
      if (!j.plate && src.num) p.plate = src.num;
      if (!j.sheetWork && src.work) p.sheetWork = src.work;
      if (!j.inDate && src.inDate) p.inDate = src.inDate;
      if (!j.dueDate && src.due) p.dueDate = src.due;
      if (!j.outDate && src.out) p.outDate = src.out;
      if (!isJob && !j.sameDay && !j.archived) p.sameDay = true;
      if (Object.keys(p).length && !j.archived) { p.updatedAt = iso; arkPatch_('jobs', hit.id, p); }
      return 'same-id';
    }
  }
  let jid = 'wo-sd-' + arkKey_(src.docId), key = arkKey_(jid);
  const exd = arkGetDoc_('jobs', key);
  const ex = exd ? { id: key, data: exd } : null;
  const lim14x = new Date(Date.now() - 14 * 864e5).toISOString();
  if (ex && ex.data.archived && !ex.data.deleted) {
    const j = ex.data;
    if (j.autoDelivered === 'sheet' && j.deliveredAt && j.deliveredAt >= lim14x) {   // 行を消して、同じ行に書き直した → 作業中に戻す
      const p = { archived: false, updatedAt: iso, sheetKey: sKey, sheetRow: sRow };
      if (src.sid) p.sheetId = src.sid;
      if (src.work) p.sheetWork = src.work;
      arkPatch_('jobs', ex.id, p, ['deliveredAt', 'autoDelivered', 'needReturn']);
      return 'restored';
    }
    // 本当に納車した車の行に、新しい車（または同じ車の次の来店）を書いた → 別の作業指示として作る
    jid = jid + '-' + Date.now().toString(36); key = arkKey_(jid);
  } else if (ex) {                                             // すでにある（削除したものは作り直さない）
    const j = ex.data; if (j.deleted) return 'deleted';
    const p = {};
    if (src.sid && !j.sheetId) p.sheetId = src.sid;
    if (!j.car && src.car) p.car = src.car;
    if (!j.plate && src.num) p.plate = src.num;
    if (!j.sheetWork && src.work) p.sheetWork = src.work;
    if (isJob) { if (!j.inDate && src.inDate) p.inDate = src.inDate; if (!j.dueDate && src.due) p.dueDate = src.due; if (!j.outDate && src.out) p.outDate = src.out; }
    if (!isJob && !j.sameDay && !j.archived) p.sameDay = true;
    if (Object.keys(p).length) { p.updatedAt = iso; arkPatch_('jobs', ex.id, p); }
    return 'filled';
  }
  if (!src.car && !src.num) return 'wait';                     // 車種・番号が入るまで待つ
  const no = arkPlateNo_(src.num);
  const lim14 = new Date(Date.now() - 14 * 864e5).toISOString();
  const all = arkJobs_().concat(arkQuery_('jobs', 'sheetKey', 'EQUAL', sKey), arkQuery_('jobs', 'deliveredAt', 'GREATER_THAN_OR_EQUAL', lim14));   // 作業中の車＋同じ行の車＋14日以内に納車済にした車
  const ck = v => String(v || '').normalize('NFKC').toUpperCase().replace(/[\s\-‐－−・ー]/g, '');
  const c = ck(src.car);
  let waitPlate = false;   // 番号がまだない行と、表につながっていない作業指示（手打ち・見積りから作ったもの）の車種が同じ → 番号が入るまで待つ（11/11）
  const same = src.fresh ? null : all.map(x => x.data).filter(j => !j.deleted && !j._sheet).find(j => {
    const jn = arkPlateNo_(j.plate), jc0 = ck(j.car);
    if (src.sid && j.sheetId && j.sheetId !== src.sid && no && jn) {   // IDが違う行で、番号・車種が同じ車
      if (no !== jn || (c && jc0 && c !== jc0)) return false;
      if (arkSidLive_(j.sheetId)) return false;                  // 前の行が表に残っている → 別の行＝別の依頼（同じ車の違う作業）として新しく作る（11/10）
      if (j.archived) return !!(j.autoDelivered === 'sheet' && j.deliveredAt && j.deliveredAt >= lim14);   // 「納車済」を押した車は戻さない（次の来店・次の依頼として新しく作る）
      return true;                                               // 前の行を消して書き直した
    }
    // 納車済の車は、「表から消えたので自動で納車済」にした14日以内の車だけ（行を消して書き直したとき）。本当に納車した車は別の来店として新しく作る
    if (j.archived && !(j.autoDelivered === 'sheet' && j.deliveredAt && j.deliveredAt >= lim14)) return false;
    if ((j.sheetKey === sKey || j.sheetRow === sRow) && !(src.sid && j.sheetId)) {   // 同じシートの行から作ったもの（IDがあればIDで決めるので見ない）
      // 行を動かして別の車が入ったときは別の車：車種が両方あって同じ、かつ番号が違わないときだけ同じ車
      if (c && jc0 && c === jc0 && !(no && jn && no !== jn)) return true;
    }
    if (j.archived && (j.sheetKey === sKey || j.sheetRow === sRow) && c && jc0 && c === jc0 && !(no && jn && no !== jn)) return true;   // 消した行に同じ車を書き直した
    if (j.archived) return !!(no && jn && no === jn && (!c || !jc0 || c === jc0));   // 番号（と車種）が同じなら同じ車
    if (no && jn) return no === jn && (!c || !jc0 || c === jc0 || c.indexOf(jc0) >= 0 || jc0.indexOf(c) >= 0);   // 番号（H列）が同じ。車種（G列）が両方あって違えば別の車
    const jc = ck(j.car); if (!c || !jc || c !== jc) return false;        // 番号がどちらか空：車種が同じで
    if (!no && !jn && src.sid && j.sheetId && src.sid !== j.sheetId) return false;   // 11/28：番号のない車どうし（新車・入庫歴なしの同じ車種など）は、IDが違えば別の車（前の行が消えていても）
    if (!no && !jn && j.sheetKey && j.sheetKey !== sKey) return false;   // 表のほかの行から来た作業指示
    if (src.sid && j.sheetId && src.sid !== j.sheetId && arkSidLive_(j.sheetId)) return false;   // ほかの行（いま表にある行）の車は、番号がぴったり同じとき（上）だけ同じ車。車種だけではつながない
    if (!no && jn && arkPlateOwner_(j, src.sid)) return false;   // 作業指示の番号が表のほかの行にある → その行の車（片方だけ番号がある同じ車種の別の車）
    if (!no && jn && !j.sheetId && !j.sheetKey && !j.archived) { waitPlate = true; return false; }   // 見積りから作った作業指示などは入庫日がその日になっているので、入庫日では比べずに番号を待つ
    if (!no && !jn) return !!(src.inDate && j.inDate && j.inDate === src.inDate);   // 11/28：両方とも番号がないときは、入庫日が両方あって同じときだけ（空どうしでは同じ車にしない）
    return !src.inDate || !j.inDate || j.inDate === src.inDate;           // 入庫日が同じ（どちらか空でも）
  });
  if (!same && waitPlate) return 'wait';
  if (same) {                                                  // すでに作業ボードにある車（手打ちで作った車も）→ 空いている項目だけ足して、つなぐ
    const p = {};
    // 表に初めてつなぐ作業指示（手打ち・見積りから作ったもの）：入庫日・納期・出庫予定日は表に合わせる（11/11。見積りから作ると入庫日がその日になっているため）
    if (isJob && !same.sheetId && !same.sheetKey && !same.sheetSnap && !same.archived) {
      if (src.inDate && src.inDate !== same.inDate) p.inDate = src.inDate;
      else if (!src.inDate && same.inDate && /^wo-es-/.test(String(same.id || '')) && !same.inChecked) p.inDate = '';   // 見積りから作ったときに自動で入った入庫日は消す（表の入庫日が空のとき）
      if (src.due && src.due !== same.dueDate) p.dueDate = src.due;
      if (src.out && src.out !== same.outDate) p.outDate = src.out;
      p.sheetSnap = { car: String(src.car || '').normalize('NFKC').trim(), no: arkPlateNo_(src.num), in: src.inDate || '', due: src.due || '', out: src.out || '' };   // 区分（cat）は入れない → 次の確認で表の区分を1回入れる
    }
    if (!same.sheetKey) { p.sheetKey = sKey; p.sheetRow = sRow; }
    if (src.sid && !same.sheetId) p.sheetId = src.sid;
    if (!same.sheetWork && src.work) p.sheetWork = src.work;
    if (!same.plate && src.num) p.plate = src.num;
    if (!same.car && src.car) p.car = src.car;
    if (!same.inDate && src.inDate) p.inDate = src.inDate;
    if (!same.dueDate && src.due) p.dueDate = src.due;
    if (isJob && !same.outDate && src.out) p.outDate = src.out;
    if (!isJob && !same.sameDay && !same.archived) p.sameDay = true;
    if (same.archived) {                                       // 行を消して書き直した車 → 作業中に戻して、新しい行・IDにつなぐ
      p.archived = false; p.sheetKey = sKey; p.sheetRow = sRow; if (src.sid) p.sheetId = src.sid; p.updatedAt = iso;
      arkPatch_('jobs', arkKey_(same.id), p, ['deliveredAt', 'autoDelivered', 'needReturn']);
      return 'restored';
    }
    if (Object.keys(p).length) { p.updatedAt = iso; arkPatch_('jobs', arkKey_(same.id), p); }
    return 'same';
  }
  const cats = arkCats_(src.cat, src.work), steps = {};
  const noBody = cats.indexOf('鈑金') < 0 && (cats.indexOf('整備') >= 0 || cats.indexOf('車検') >= 0);   // 整備・車検だけ
  ARK_STEPS.forEach(k => {
    let need = k === 'seibi' ? cats.indexOf('整備') >= 0 : k === 'shaken' ? cats.indexOf('車検') >= 0 : true;
    if (noBody && ['bankin', 'toso', 'kumitsuke', 'migaki'].indexOf(k) >= 0) need = false;
    steps[k] = { need: need, who: '', date: '', done: false, at: '', doneDate: '' };
  });
  const job = {
    id: jid, createdAt: iso, updatedAt: iso, plate: src.num || '', car: src.car || '', color: '', chassis: '', paintType: '', staff: '', pay: '',
    photoTaken: null, loanerUse: null, loanerCar: '', loanerFrom: '', loanerTo: '', loanerBook: '',
    inDate: isJob ? (src.inDate || '') : src.inDate, inChecked: false, dueDate: src.due || '', outDate: isJob ? (src.out || '') : '', tasks: [], steps: steps, parts: [], suppliers: [], supplierOther: '',
    outsrc: [], outsrcOther: '', outsrcNote: '', glassVendor: '', glassOther: '', coating: null, coatType: '', caution: '', slot: '', archived: false,
    sheetWork: src.work || '', sheetRow: sRow, sheetKey: sKey, sheetId: src.sid || '', by: PropertiesService.getScriptProperties().getProperty('ARK_EMAIL') || '', dev: 'gas'
  };
  if (isJob) job.fromSheet = true; else job.sameDay = true;
  if (src.sync) job.sync = true;                              // 約5分ごとの確認で作った（ARK通知には出さない）
  if (isJob) job.sheetSnap = { car: String(src.car || '').normalize('NFKC').trim(), no: arkPlateNo_(src.num), in: src.inDate || '', due: src.due || '', out: src.out || '', cat: cats.join('・') };   // 表の今の値（次から、表で変わった項目だけ入れる）
  if (cats.length) job.yCats = cats;
  { const os = src.sh ? arkRowOutsrc_(src.sh, src.row) : ''; if (os) { job.outsrc = [os]; job.outsrcAuto = os; } }   // 依頼元を表の色・文字から（11/20）
  arkPutDoc_('jobs', key, job);
  if (ARK_JOBS_) ARK_JOBS_.push({ id: key, data: job });
  return 'made';
}


/* =====================================================================
 * 約5分ごと：入出庫管理表から消えた車を、作業ボードで納車済にする
 *  ・一度でも表で見つかった車だけ。見つからなくなってから2分以上たっても、まだ見つからなければ納車済
 *  ・一度に6台以上消えたら、表の操作ミスとみなして何もしない
 *  ・車種が同じで、番号が1文字違い・シートの行が同じなら「まだ表にある」（番号の違いを作業ボードに表示）
 *  ・間違って納車済にした車がまだ表にあれば、14日以内なら作業中に戻す
 *  ・代車の返却は、作業ボードが印（needReturn）を見て行う
 * ===================================================================== */
/** シートを変えたとき（行の削除・追加・書き込みなど）にも確認する。2分に1回まで（読み込みの量を抑えるため） */
function arkSheetChange(e) {
  try {
    if (e && e.changeType === 'FORMAT') return;
    const cache = CacheService.getScriptCache();
    if (cache.get('ark_watch_recent')) return;
    cache.put('ark_watch_recent', '1', 60);
    arkSheetWatch();
  } catch (err) { console.error('ARK通知（納車済の確認）', err); }
}

function arkSheetWatchNow() {
  const r = arkSheetWatch(true);
  SpreadsheetApp.getUi().alert('表との確認', r || '確認しました', SpreadsheetApp.getUi().ButtonSet.OK);
}

var ARK_WATCH_HASH_ = '';
function arkSheetWatch(manual) {
  ARK_WATCH_HASH_ = '';
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return 'ほかの確認が動いています';
  try {
    const ss = SpreadsheetApp.getActive(), rows = [], nos = {}, sheets = {};
    ss.getSheets().forEach(sh => {
      const tab = sh.getName().trim(); if (!ARK_TAB.test(tab)) return;
      const last = sh.getLastRow(); if (last < 2) return;
      sheets[tab] = sh;
      const IC = arkIdCol_(sh);
      const rg = sh.getRange(2, 1, last - 1, Math.max(IC, 11)), vals = rg.getDisplayValues(), raw = rg.getValues(), now = new Date();
      const bgs = sh.getRange(2, 6, last - 1, 5).getBackgrounds();   // F〜J列の色（依頼元の自動選択。11/20）
      for (let i = 0; i < vals.length; i++) {
        const r = vals[i];
        if (/^\s*20\d\d\s*$/.test(String(r[1]).normalize('NFKC'))) break;   // B列に年だけの行から下は読まない
        if (!r[6] && !r[7]) continue;
        rows.push({ tab: tab, row: i + 2, model: r[6], plate: r[7], work: String(r[8] || '').replace(/\s+/g, ' ').trim().slice(0, 80), sid: String(r[IC - 1] || '').trim(), filled: arkFilled_(r),
          inYmd: arkYmd_(raw[i][3], r[3], now, 'Asia/Tokyo'), dueYmd: arkYmd_(raw[i][1], r[1], now, 'Asia/Tokyo'), outYmd: arkYmd_(raw[i][2], r[2], now, 'Asia/Tokyo'), cat: r[9] || '', loan: r[10] || '', os: arkOutsrcOf_(r[5], bgs[i][0], r[9], bgs[i][4]) });
        const no = arkPlateNo_(r[7]); if (no) nos[no] = true;
      }
    });
    // IDのない行（3列以上書いてある行）にIDを入れる／行をコピーしてIDが重なった行は、あとの行に新しいIDを入れる
    const used = {};
    rows.forEach(r => {
      if (r.sid && !used[r.sid]) { used[r.sid] = r; return; }
      if (!r.sid && r.filled < 3) return;
      if (r.sid) {                                              // 重なり：前の行と番号が同じなら、こちらは写し。番号が違う方に新しいID
        const a = used[r.sid], same = arkPlateNo_(a.plate) && arkPlateNo_(a.plate) === arkPlateNo_(r.plate);
        if (same) return;
      }
      r.sid = arkNewId_(); sheets[r.tab].getRange(r.row, arkIdCol_(sheets[r.tab])).setValue(r.sid); used[r.sid] = r;
    });
    const byId = {}; rows.forEach(r => { if (r.sid && !byId[r.sid]) byId[r.sid] = r; });
    arkLoanHistory_(rows);   // 代車を貸していた行が消えたら、代車カレンダーに記録として残す
    // 表が前回から変わっていなくて、確認待ちの車もなければ、共有データは読まない（30分に1回はかならず確かめる）
    {
      const props0 = PropertiesService.getScriptProperties(), cache0 = CacheService.getScriptCache();
      const hash = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(rows.map(r => [r.tab, r.row, r.model, r.plate, r.sid, r.inYmd, r.outYmd, r.dueYmd, r.work, r.filled, r.cat, r.os]))));
      const missing = (props0.getProperty('ARK_MISS') || '{}') !== '{}';
      if (!manual && !missing && cache0.get('ark_watch_hash') === hash && cache0.get('ark_watch_full')) return '表は変わっていません';
      ARK_WATCH_HASH_ = hash;   // 最後までうまくいったときだけ覚える（途中で失敗したら、次の回もう一度確かめる）
    }
    if (!Object.keys(nos).length) return '入庫管理表に登録番号（H列）が1件もないため、確認していません';
    const lim14q = new Date(Date.now() - 14 * 864e5).toISOString();   // 戻す対象は、14日以内に納車済にした車だけ読む（読む量が増え続けないように）
    const seenId = {}, jobs = arkQuery_('jobs', 'archived', 'EQUAL', false).concat(arkQuery_('jobs', 'deliveredAt', 'GREATER_THAN_OR_EQUAL', lim14q))
      .filter(x => !x.data._sheet && !x.data.deleted && !seenId[x.id] && (seenId[x.id] = true));
    const props = PropertiesService.getScriptProperties();
    let miss = {}; try { miss = JSON.parse(props.getProperty('ARK_MISS') || '{}'); } catch (e) { miss = {}; }
    const norm = v => String(v || '').normalize('NFKC').toUpperCase().replace(/[\s\-‐－−・]/g, '');
    const activeNos = {}; jobs.forEach(x => { if (!x.data.archived) { const n = arkPlateNo_(x.data.plate); if (n) activeNos[n] = (activeNos[n] || 0) + 1; } });
    // 登録番号（H列）をいちばん先に見る：番号がぴったり同じ行があれば、その行の車（IDの行がずれていても、番号の行につなぎ直す）
    {
      const lim14b = new Date(Date.now() - 14 * 864e5).toISOString(), bound = {};
      const live = jobs.filter(x => { const j = x.data; return !j.archived || (j.autoDelivered === 'sheet' && j.deliveredAt && j.deliveredAt >= lim14b); });
      const cur = x => { const no = arkPlateNo_(x.data.plate), r = x.data.sheetId && byId[x.data.sheetId]; return no && r && arkPlateNo_(r.plate) === no ? r : null; };
      live.forEach(x => { const r = cur(x); if (r && !bound[r.sid]) bound[r.sid] = x.id; });   // 今のつながりが番号と合っている車を先に決める
      live.forEach(x => {
        const j = x.data, no = arkPlateNo_(j.plate); if (!no) return;
        const r0 = cur(x); if (r0 && bound[r0.sid] === x.id) return;
        const cand = rows.filter(q => arkPlateNo_(q.plate) === no && !(q.sid && bound[q.sid] && bound[q.sid] !== x.id));
        if (!cand.length) return;
        const jc = norm(j.car), cs = jc ? cand.filter(q => { const m = norm(q.model); return m && (m === jc || m.indexOf(jc) >= 0 || jc.indexOf(m) >= 0); }) : [];
        const pick = (cs.length ? cs : cand).slice().sort((a, b) => (b.inYmd || '') < (a.inYmd || '') ? -1 : (b.inYmd || '') > (a.inYmd || '') ? 1 : b.row - a.row)[0];   // 同じ番号が2行あれば、車種（G列）が同じ行→入庫日（D列）が新しい行
        if (!pick.sid) { pick.sid = arkNewId_(); sheets[pick.tab].getRange(pick.row, arkIdCol_(sheets[pick.tab])).setValue(pick.sid); byId[pick.sid] = pick; }
        bound[pick.sid] = x.id;
        if (j.sheetId !== pick.sid) { j.sheetId = pick.sid; arkPatch_('jobs', x.id, { sheetId: pick.sid }); }
      });
    }
    // 依頼元が空の作業指示に、表の色・文字から依頼元を入れる（手で選んだ・外した作業指示は触らない。自動で入れたものは表に合わせて直す。11/20）
    jobs.forEach(x => {
      const j = x.data; if (j.archived || j.outsrcHand) return;
      const cur = Array.isArray(j.outsrc) ? j.outsrc : [];
      if (cur.length && !(j.outsrcAuto && cur.length === 1 && cur[0] === j.outsrcAuto)) return;
      let r = j.sheetId && byId[j.sheetId];
      if (!r && !j.sheetId && j.sheetKey) { const q = rows.find(z => z.tab + '-' + z.row === j.sheetKey); const a = q && arkPlateNo_(q.plate), b = arkPlateNo_(j.plate); if (q && a && b && a === b) r = q; }
      if (!r || !r.os || (cur.length === 1 && cur[0] === r.os)) return;
      j.outsrc = [r.os]; j.outsrcAuto = r.os;
      arkPatch_('jobs', x.id, { outsrc: [r.os], outsrcAuto: r.os, updatedAt: new Date().toISOString() });
    });
    const claimed = {}; jobs.forEach(x => { if (x.data.sheetId) claimed[x.data.sheetId] = x.id; });   // ほかの作業指示が持っているID
    const near = j => {                                          // 番号が1文字違い・シートの行が同じ（車種が同じとき）
      const c = norm(j.car), no = arkPlateNo_(j.plate); if (!c) return null;
      for (const r of rows) {
        const m = norm(r.model); if (!m || !(m === c || m.indexOf(c) >= 0 || c.indexOf(m) >= 0)) continue;
        const rn = arkPlateNo_(r.plate);
        if (r.sid && claimed[r.sid]) continue;                    // ほかの作業指示の車の行（IDで決まっている）
        if (rn && rn !== no && activeNos[rn]) continue;          // ほかの作業指示の車の行
        if (j.sheetKey && r.tab + '-' + r.row === j.sheetKey) return r;
        if (no && rn && no.length === rn.length) { let df = 0; for (let i = 0; i < no.length; i++) if (no[i] !== rn[i]) df++; if (df <= 1) return r; }
      }
      return null;
    };
    const iso = new Date().toISOString(), lim14 = new Date(Date.now() - 14 * 864e5).toISOString();
    const gone = []; let seen = 0, back = 0, nextMiss = {};
    let orphan = {}; try { orphan = JSON.parse(props.getProperty('ARK_ORPHAN') || '{}'); } catch (e) { orphan = {}; } let orphanDel = 0; const orphanSeen = {};
    jobs.forEach(x => {
      const j = x.data, no = arkPlateNo_(j.plate);
      // ① IDを持っている作業指示：IDの行があれば表にある（行を動かしても、番号を直しても同じ車）
      if (j.sheetId) {
        let r = byId[j.sheetId];
        if (r && !arkSameVehicle_(j.car, j.plate, r.model, r.plate)) {   // 別の車＝前の車のIDが残った行に別の車を書いた → その行に新しいID（番号が同じなら、車種の書き方を変えても同じ車）
          r.sid = arkNewId_(); sheets[r.tab].getRange(r.row, arkIdCol_(sheets[r.tab])).setValue(r.sid); delete byId[j.sheetId]; byId[r.sid] = r; r = null;
        }
        if (!r && no) {                                          // IDの行が見つからない（Z列だけ消された・振り直された）→ 番号と車種が同じ行につなぎ直す
          const r3 = rows.find(q => q.sid && !claimed[q.sid] && arkPlateNo_(q.plate) === no && arkSameCar_(j.car, q.model));
          if (r3) { claimed[r3.sid] = x.id; arkPatch_('jobs', x.id, { sheetId: r3.sid }); j.sheetId = r3.sid; r = r3; }
        }
        if (j.archived) {
          if (!(j.autoDelivered === 'sheet' && j.deliveredAt && j.deliveredAt >= lim14)) return;
          // IDの行がなくても、番号と車種が同じでIDが空いている行があれば（行を消して書き直した）、その行につなぎ直して戻す
          const r2 = r || rows.find(q => q.sid && !claimed[q.sid] && no && arkPlateNo_(q.plate) === no && norm(q.model) && norm(j.car) && (norm(q.model) === norm(j.car) || norm(q.model).indexOf(norm(j.car)) >= 0 || norm(j.car).indexOf(norm(q.model)) >= 0));
          if (r2) {
            const p = { archived: false, updatedAt: iso, sheetKey: r2.tab + '-' + r2.row, sheetRow: r2.tab + ' ' + r2.row + '行目' };
            if (!r) { p.sheetId = r2.sid; claimed[r2.sid] = x.id; }
            arkPatch_('jobs', x.id, p, ['deliveredAt', 'autoDelivered', 'needReturn']); back++;
          }
          return;
        }
        if (r && no && arkPlateNo_(r.plate) && arkPlateNo_(r.plate) !== no) {
          // IDの行と番号が違い、番号がぴったり同じ行がほかにある → IDのつながりが間違い。番号が同じ行につなぎ直す
          const rx = rows.find(q => q !== r && arkPlateNo_(q.plate) === no && arkSameCar_(j.car, q.model) && (!q.sid || !claimed[q.sid] || claimed[q.sid] === x.id));
          if (rx) {
            if (!rx.sid) { rx.sid = arkNewId_(); sheets[rx.tab].getRange(rx.row, arkIdCol_(sheets[rx.tab])).setValue(rx.sid); byId[rx.sid] = rx; }
            if (claimed[r.sid] === x.id) delete claimed[r.sid];
            claimed[rx.sid] = x.id; j.sheetId = rx.sid; r = rx;
            arkPatch_('jobs', x.id, { sheetId: rx.sid });
          }
        }
        if (r) {
          seen++;
          // 入出庫管理表が正：車種・番号・入庫日・納期・内容は、表に書いてあれば表に合わせる（作業ボードとの差をなくす）
          const df = arkSheetDiff_(j, r);
          if (df.n) arkPatch_('jobs', x.id, df.p, df.rm);
          return;
        }
        // 11/28：行をコピーして別の行に貼ってから消したときなどにできる重複：IDの行が表から消え、同じ番号・車種の作業指示（IDの行が表にある）がほかにあり、
        //  この作業指示に何も入力されていない（入庫前・工程・部品・写真なし）→ 10分たっても行が戻らなければ、自動で削除する
        if (no && !j.archived && arkOrphanDup_(x, jobs, byId, no, orphan)) { orphanDel++; return; }
        if (j.sheetSeen) gone.push(x);   // 表から消えた（数えるだけ。自動で納車済にはしない）
        return;
      }
      if (j.archived) {
        if (j.autoDelivered === 'sheet' && j.deliveredAt && j.deliveredAt >= lim14 && no) {   // 間違って納車済にした車を戻す
          const nr = nos[no] ? null : near(j);
          if (nos[no] || nr) {
            const p = { archived: false, updatedAt: iso }; const rm = ['deliveredAt', 'autoDelivered', 'needReturn'];
            if (nr) p.sheetPlateDiff = String(nr.plate || ''); else rm.push('sheetPlateDiff');
            arkPatch_('jobs', x.id, p, rm); back++;
          }
        }
        return;
      }
      if (!no) return;
      if (nos[no]) {
        seen++;
        const p = {}, rm = [];
        if (!j.sheetSeen) p.sheetSeen = true;
        if (j.sheetPlateDiff != null) rm.push('sheetPlateDiff');
        // 行を動かしても追いかける：同じ番号の行（前と同じ行があればそれ、なければ入庫日が新しい行）に付け替える
        const cand0 = rows.filter(r => arkPlateNo_(r.plate) === no), jc1 = norm(j.car);
        const cs1 = jc1 ? cand0.filter(r => { const m = norm(r.model); return m && (m === jc1 || m.indexOf(jc1) >= 0 || jc1.indexOf(m) >= 0); }) : [];
        const cand = cs1.length ? cs1 : cand0;                    // 同じ番号が2行以上あれば、車種（G列）が同じ行を先に
        const pick = cand.find(r => r.tab + '-' + r.row === j.sheetKey) || cand.sort((a, b) => (b.inYmd || '') < (a.inYmd || '') ? -1 : 1)[0];
        if (pick && pick.tab + '-' + pick.row !== j.sheetKey) { p.sheetKey = pick.tab + '-' + pick.row; p.sheetRow = pick.tab + ' ' + pick.row + '行目'; }
        if (pick && pick.sid && !claimed[pick.sid]) { p.sheetId = pick.sid; claimed[pick.sid] = x.id; }   // 番号で見つけた行のIDを覚える（次からはIDで追いかける）
        if (Object.keys(p).length || rm.length) arkPatch_('jobs', x.id, p, rm);
        return;
      }
      if (!j.sheetSeen) return;
      const nr = near(j);
      if (nr) { seen++; if (j.sheetPlateDiff !== String(nr.plate || '')) arkPatch_('jobs', x.id, { sheetPlateDiff: String(nr.plate || '') }); return; }
      gone.push(x);   // 表から消えた（数えるだけ。自動で納車済にはしない）
    });
    try { Object.keys(orphan).forEach(k => { if (!orphan[k].hit) delete orphan[k]; else delete orphan[k].hit; }); props.setProperty('ARK_ORPHAN', JSON.stringify(orphan)); } catch (e) {}
    if (orphanDel) console.log('表の行が消えた重複の作業指示を削除しました：' + orphanDel + '件');
    // 表にあるのに作業ボードにない車を作る（貼り付けで入れた行・仕組みを入れる前からある行も）。通知は出さない
    let made = 0;
    const todayYmd = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'), oldYmd = Utilities.formatDate(new Date(Date.now() - 60 * 864e5), 'Asia/Tokyo', 'yyyy-MM-dd');
    let shide = {}; try { shide = (arkGetDoc_('yard', 'layout') || {}).shide || {}; } catch (e) { shide = {}; }
    ARK_JOBS_ = jobs.filter(x => !x.data.archived);               // 作業中の車（重なりの確認に使う）
    ARK_IDX_ = arkIdxFrom_(rows);
    let skip = {}; try { skip = JSON.parse(props.getProperty('ARK_SYNC_SKIP') || '{}'); } catch (e) { skip = {}; }
    if (props.getProperty('ARK_FIX_VER') !== '1031') {          // 10/31：番号のない行を確かめ直す（同じ車種の別の車にまとめられていた行に、作業指示を作る）
      Object.keys(skip).forEach(k => { if (/\|$/.test(skip[k])) delete skip[k]; });
      props.setProperty('ARK_FIX_VER', '1031');
    }   // 前に確かめて「作らない」と決まった行（納車済・削除した車など）。毎回読み直さない
    if (props.getProperty('ARK_FIX_VER2') !== '1110') {         // 11/10：同じ番号の行が2つ以上ある行を確かめ直す（同じ車の別の依頼が、前の作業指示にまとめられていた）
      const cnt = {}; rows.forEach(r => { const n = arkPlateNo_(r.plate); if (n) cnt[n] = (cnt[n] || 0) + 1; });
      rows.forEach(r => { const n = arkPlateNo_(r.plate); if (r.sid && n && cnt[n] > 1) delete skip[r.sid]; });
      props.setProperty('ARK_FIX_VER2', '1110');
    }
    const sg = r => String(r.model || '').normalize('NFKC').replace(/\s/g, '') + '|' + arkPlateNo_(r.plate);   // 行の車が変わったら（IDが残ったまま別の車を書いた）もう一度確かめる
    const nextSkip = {}; rows.forEach(r => { if (r.sid && skip[r.sid] === sg(r)) nextSkip[r.sid] = skip[r.sid]; });
    for (const r of rows) {
      if (made >= 40) break;                                      // 1回に作るのは40台まで（残りは次の確認で）
      if (!r.sid || claimed[r.sid] || nextSkip[r.sid] || r.filled < 3 || !(r.model || r.plate)) continue;
      if (r.outYmd && r.outYmd < todayYmd) continue;             // 出庫済
      if (r.inYmd && r.inYmd < oldYmd) continue;                  // 入庫日が60日より前の行（出庫日の書き忘れ）は作らない
      if (shide['id:' + r.sid]) continue;                         // 作業ボードの取り込み一覧で消した車
      const res = arkMakeJob_({ docId: 'job-' + r.sid, kind: 'job', tab: r.tab, row: r.row, sid: r.sid, sh: sheets[r.tab], sync: true,
        inDate: r.inYmd || '', due: r.dueYmd || '', out: r.outYmd || '', car: String(r.model || '').normalize('NFKC').trim(), num: String(r.plate || '').normalize('NFKC').trim(), work: r.work, cat: r.cat });
      claimed[r.sid] = 'x';
      if (res === 'made') made++;
      else if (res !== 'wait' && res !== 'restored' && r.sid) nextSkip[r.sid] = sg(r);
    }
    let msg = '表にある作業中の車 ' + seen + '台' + (back ? '／作業中に戻した車 ' + back + '台' : '') + (made ? '／作業ボードに作った車 ' + made + '台' : '');
    if (gone.length) msg += '／表にない作業中の車 ' + gone.length + '台（自動では納車済にしません。納車したら作業ボードで「納車済」を押してください）';
    props.setProperty('ARK_MISS', JSON.stringify(nextMiss));
    if (ARK_WATCH_HASH_) { const c1 = CacheService.getScriptCache(); c1.put('ark_watch_hash', ARK_WATCH_HASH_, 21600); c1.put('ark_watch_full', '1', 1800); }
    try { props.setProperty('ARK_SYNC_SKIP', JSON.stringify(nextSkip)); } catch (e) { props.deleteProperty('ARK_SYNC_SKIP'); }
    props.setProperty('ARK_WATCH_LAST', Utilities.formatDate(new Date(), 'Asia/Tokyo', 'M/d HH:mm') + ' ' + msg);
    return msg;
  } finally {
    try { arkDriveNew_(); } catch (e) { console.error('ARK通知（納車済をドライブへ）', e); }   // 納車済を押した車を、5分以内にドライブへ（表が変わっていなくても行う）
    lock.releaseLock();
  }
}


/* =====================================================================
 * 代車の記録：表のK列（代車）の予約は、表の行を読んで出しているだけなので、行を消すとカレンダーから消える。
 * 行が消えた（またはK列を消した）ときに、貸していた期間を loaner に記録として残す（だれに・いつまで貸したか分かるように）
 *  ・お客様名は入れない（車種・登録番号だけ）
 *  ・入庫日が今日より後の行（まだ貸していない予約）が消えたときは残さない（取り消し）
 *  ・返却日：出庫日（C列）→ 納期（B列）→ どちらもなければ消えた日。今日より後なら今日まで
 *  ・作業ボード・見積りツールで入れた同じ代車の予約が重なっていれば、そちらがあるので残さない
 *  ・消した行をすぐ戻したとき（元に戻す）は、残した記録を消す
 * ===================================================================== */
var ARK_LOAN_DAYS = 60;   // 代車の記録を残す期間（2か月）
/** 代車の記録（src='hist'）のうち、返却日から2か月より前のものを消す（毎日3時ごろ） */
function arkLoanPurge_() {
  const lim = Utilities.formatDate(new Date(Date.now() - ARK_LOAN_DAYS * 864e5), 'Asia/Tokyo', 'yyyy-MM-dd');
  let n = 0;
  arkQuery_('loaner', 'src', 'EQUAL', 'hist').forEach(x => { if (String(x.data.to || '') < lim && n < 200) { arkDelDoc_('loaner', x.id); n++; } });
  return n;
}
function arkLoanCar_(v) {
  const z = String(v || '').normalize('NFKC').replace(/\s/g, '').toUpperCase().replace(/[‐－−ー](?=BOX)/g, '-');
  if (!z || /^(なし|無|無し|-|×|X|✕|不要)$/.test(z) || /家まで|送迎|自宅|自走/.test(z)) return '';
  if (/トヨレン|キンレン|レンタ|ニコニコ|オリックス|タイムズ|ニッポン|ビジレン|ジャパレン|バジェット/.test(z)) {   // トヨレン①②＝レンタカー1・2、キンレン①②＝レンタカー3・4（作業ボードの代車カレンダーと同じ）
    const m = z.match(/([1-4])(?!\d)/), d = m ? +m[1] : 0;
    if (/トヨレン|トヨタレンタ/.test(z)) return 'レンタカー' + (d === 2 ? 2 : 1);
    if (/キンレン/.test(z)) return 'レンタカー' + (d === 2 ? 4 : 3);
    if (/^レンタ(カー)?[1-4]$/.test(z)) return 'レンタカー' + d;
    return 'レンタカー5'; }   // 11/24：「レンタカー」だけ・ビジレンなどは「その他レンタカー」
  const T = [['フリード', /フリード/], ['プリウス', /プリウス/], ['フィット', /フィット/], ['ミライース', /ミラ/], ['ムーブ', /ムーヴ|ムーブ/], ['ラパン', /ラパン/], ['N-BOX', /N-?BOX|NBOX|エヌボックス|Nボックス/], ['スペーシア', /スペーシ|SPACIA/i]];
  for (const t of T) if (t[1].test(z)) return t[0];
  return '';
}
function arkLoanHistory_(rows) {
  try {
    const props = PropertiesService.getScriptProperties(), tz = 'Asia/Tokyo', today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
    const cur = {};
    const keep = Utilities.formatDate(new Date(Date.now() - ARK_LOAN_DAYS * 864e5), tz, 'yyyy-MM-dd');
    rows.forEach(r => {
      const car = arkLoanCar_(r.loan); if (!car || !r.inYmd) return;
      const to = r.outYmd || r.dueYmd || '';
      if ((to || today) < keep) return;   // 返却から2か月より前の行は覚えない（記録も2か月で消すため）
      cur[r.sid || (r.tab + '-' + r.row)] = [car, r.inYmd, to, [String(r.model || '').normalize('NFKC').trim(), String(r.plate || '').normalize('NFKC').trim()].filter(Boolean).join(' ').slice(0, 40), arkCats_(r.cat, r.work).map(c => c === '鈑金' ? '鈑金塗装' : c === '車検' ? '車検点検' : c).join('・'), r.tab + ' ' + r.row + '行目'];
    });
    let prev = null, hist = {};
    try { prev = JSON.parse(props.getProperty('ARK_LOAN') || 'null'); } catch (e) { prev = null; }
    try { hist = JSON.parse(props.getProperty('ARK_LOAN_HIST') || '{}'); } catch (e) { hist = {}; }
    // 消した行が戻った（元に戻した）→ 残した記録を消す
    Object.keys(hist).forEach(k => { if (cur[k]) { try { arkDelDoc_('loaner', hist[k].id); } catch (e) {} delete hist[k]; } else if (hist[k].at < Utilities.formatDate(new Date(Date.now() - 3 * 864e5), tz, 'yyyy-MM-dd')) delete hist[k]; });
    if (prev && rows.length) {
      const gone = Object.keys(prev).filter(k => !cur[k] && prev[k][1] <= today);
      if (gone.length) {
        const book = arkList_('loaner').filter(x => x.data && x.data.car && x.data.from && x.data.to && !String(x.id).startsWith('_'));
        gone.slice(0, 20).forEach(k => {
          const [car, from, to0, name, kind, where] = prev[k];
          let to = to0 && to0 < today ? to0 : today; if (to < from) to = from;
          if (book.some(x => x.data.car === car && x.data.src !== 'hist' && x.data.from <= to && from <= x.data.to)) return;   // 作業ボード・見積りツールの予約がある
          const id = 'hist-' + String(k).replace(/[\/\s]/g, '_') + '-' + from;
          arkPutDoc_('loaner', id, { code: id, car: car, from: from, to: to, src: 'hist', name: name, kinds: kind ? kind.split('・') : [], kind: kind, returned: true,
            memo: '入出庫管理表（' + where + '）から。行を消したので記録として残しています', by: 'gas', dev: 'gas' });
          hist[k] = { id: id, at: today };
        });
      }
    }
    // スクリプトのプロパティは1つ約9KBまで：入りきらないときは、返却日の古い行から覚えるのをやめる
    let js = JSON.stringify(cur);
    if (js.length > 2600) {   // 日本語は1文字3バイトになるので、バイト数で確かめる
      const ks = Object.keys(cur).sort((a, b) => String(cur[b][2] || '9') < String(cur[a][2] || '9') ? -1 : 1);
      while (ks.length && Utilities.newBlob(js).getBytes().length > 8500) { delete cur[ks.pop()]; js = JSON.stringify(cur); }
    }
    props.setProperty('ARK_LOAN', js);
    props.setProperty('ARK_LOAN_HIST', JSON.stringify(hist));
  } catch (e) { console.error('ARK通知（代車の記録）', e); }
}


/** 全部の車にIDを振る（1回だけ）：月のタブで、B〜K列のうち3列以上書いてある行のZ列にIDを入れ、作業指示とつなぐ */
function arkAssignIds() {
  const ui = SpreadsheetApp.getUi();
  if (!arkEnsureCreds_(false)) return;
  let n = 0;
  SpreadsheetApp.getActive().getSheets().forEach(sh => {
    if (!ARK_TAB.test(sh.getName().trim())) return;
    const last = sh.getLastRow(); if (last < 2) return;
    const IC = arkIdCol_(sh), vals = sh.getRange(2, 1, last - 1, Math.max(IC, 11)).getDisplayValues();
    for (let i = 0; i < vals.length; i++) {
      const r = vals[i];
      if (/^\s*20\d\d\s*$/.test(String(r[1]).normalize('NFKC'))) break;
      if (String(r[IC - 1] || '').trim() || arkFilled_(r) < 3) continue;
      arkRowId_(sh, i + 2, true); n++;
    }
  });
  const msg = arkSheetWatch(true);
  ui.alert('IDを振りました', n + '台の行にIDを入れました。\n作業指示とのつなぎ：' + msg + '\n\n※ ID（N列・隠し列）は消したり書き換えたりしないでください（行ごと動かすのは大丈夫です）。', ui.ButtonSet.OK);
}


/* =====================================================================
 * 共有データからお客様名を消す（1回だけ実行）
 *  ・daily（入庫予定）の古い通知を消し、今日の入庫予定を名前なしで送り直す
 *  ・sheet（以前のシート通知）を消す
 *  ・代車予約（見積りツールで登録したもの）の名前欄を空にする
 * ===================================================================== */
function arkScrubNames() {
  const ui = SpreadsheetApp.getUi();
  if (!arkEnsureCreds_(false)) return;
  const ok = ui.alert('お客様名を消します',
    '共有クラウドに残っているお客様名を消します。\n・ARK通知の入庫予定の通知（過去の分も）が消えます\n・見積りツールの代車予約の名前欄が空になります（車両・日付は残ります）\n\nよろしいですか？', ui.ButtonSet.OK_CANCEL);
  if (ok !== ui.Button.OK) return;
  let nd = 0, ns = 0, nl = 0;
  arkList_('daily').forEach(x => { if (/^(hide-|pushtok-)/.test(x.id)) return; arkDelDoc_('daily', x.id); nd++; });
  try { arkList_('sheet').forEach(x => { arkDelDoc_('sheet', x.id); ns++; }); } catch (e) { /* sheet が無い・権限がない */ }
  arkList_('loaner').forEach(x => {
    const v = x.data; if (!v || v.sheet || v.shop || String(x.id).charAt(0) === '_') return;
    if (v.src === 'wb' || v.src === 'hist' || !v.name) return;                        // 作業ボードの予約は「車種 番号」なのでそのまま
    arkPatch_('loaner', x.id, { name: '' }); nl++;
  });
  const tz = 'Asia/Tokyo', dateKey = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  if (PropertiesService.getScriptProperties().getProperty('ARK_DAILY_SENT') === dateKey) arkDailyArrivals();
  ui.alert('消しました', '入庫予定の通知 ' + nd + '件、以前のシート通知 ' + ns + '件を消し、代車予約 ' + nl + '件の名前欄を空にしました。\n今日の入庫予定は名前なしで送り直しました。', ui.ButtonSet.OK);
}


/* =====================================================================
 * 納車済の作業指示と写真を Google ドライブへ移す（毎日3時ごろ・メニューからも）
 *  ・納車済にしてから1週間（ARK_ARCHIVE_DAYS）たった作業指示が対象
 *  ・ドライブの「ARK 納車済の記録」フォルダー／納車した月／「納車日 車種 番号」フォルダーに
 *     作業指示.html（読む用）・作業指示.json（すべての項目）・写真（01.jpg …）を保存する
 *  ・保存できたら、共有（Firestore）から写真を消し、作業指示は「ドライブへ移した印」だけにする
 *    （印があると、各端末の作業ボードからも消える。印も60日たったら消す）
 *  ・お客様名は作業指示に入っていないので、ドライブにも入らない
 *  ・1回に移すのは15台まで（Apps Script の時間制限のため。残りは次の日）
 * ===================================================================== */
var ARK_ARCHIVE_DAYS = 7;   // 納車済にしてから作業ボードに残す日数（10/31に14日→7日。読み込みを減らすため）
var ARK_STEP_NAMES = { bankin: '鈑金・取替', toso: '塗装', migaki: '磨き・仕上げ', kumitsuke: '組付', seibi: '整備', shaken: '車検', obd: 'OBD点検', kensa: '洗車・完成検査' };

function arkArchiveDir_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('ARK_ARCHIVE_DIR');
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  const f = DriveApp.createFolder('ARK 納車済の記録');
  f.setDescription('作業ボードの納車済の作業指示と写真（納車から1週間で、入出庫管理表の Apps Script が自動で入れます）');
  props.setProperty('ARK_ARCHIVE_DIR', f.getId());
  return f;
}
// 見積りツールの写真を残すフォルダー（11/27）：ドライブの「ARK 見積りの写真」／登録番号ごと
function arkEstPhotoDir_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('ARK_EST_PH_DIR');
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  const f = DriveApp.createFolder('ARK 見積りの写真');
  f.setDescription('見積りツールで撮った写真（共有に30日置いたあと、入出庫管理表の Apps Script が自動で入れます）。登録番号ごとのフォルダー');
  props.setProperty('ARK_EST_PH_DIR', f.getId());
  return f;
}
function arkSubDir_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
function arkSafeName_(v) { return String(v || '').normalize('NFKC').replace(/[\\/:*?"<>|#%\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60); }

function arkArchiveOpen() {
  const ui = SpreadsheetApp.getUi(); let f;
  try { f = arkArchiveDir_(); } catch (e) { ui.alert('ドライブを使えませんでした', String(e.message || e), ui.ButtonSet.OK); return; }
  ui.alert('保管先のフォルダー', 'Googleドライブの「' + f.getName() + '」です。\n\n' + f.getUrl() + '\n\n（PCの「Google ドライブ」アプリで同期すると、PCやNASにも入ります）', ui.ButtonSet.OK);
}
function arkArchiveNow() {
  const ui = SpreadsheetApp.getUi();
  if (!arkEnsureCreds_(false)) return;
  const r = arkArchiveDelivered_(true);
  ui.alert('納車済をドライブへ移しました', r.msg, ui.ButtonSet.OK);
}
/** 毎日3時ごろ（トリガー）：ドライブへ移す・古い代車の記録と印を消す */
function arkArchiveDaily() {
  try { arkArchiveDelivered_(false); } catch (e) { console.error('ARK通知（ドライブへ移す）', e); }
  try { arkLoanPurge_(); } catch (e) { console.error('ARK通知（代車の記録の整理）', e); }
  try { arkLightPurge_(); } catch (e) { console.error('ARK通知（共有データを軽くする）', e); }
}

/* 共有データ（Firestore）を軽くする（11/4）：作業ボード・ARK通知・見積りツールが開くたびに読む量を減らす
 *  ① 削除の印（🗑削除・まとめる・ドライブへ移した車）：14日で消す（前はドライブの印だけ60日。削除の印はずっと残っていた）
 *  ② 代車の予約：返却日から62日たったものを消す（カレンダーは前の月から出すので見えない。返却未定のものは消さない）
 *  ③ 保存した作業指示書（版）：保存から14日たち、その車が作業中でなければ消す（納車した車はドライブの作業指示書.html に残る）
 *  1回に消すのは合わせて400件まで（残りは次の日） */
var ARK_MARK_DAYS = 14, ARK_LOANER_KEEP = 62, ARK_SHEETDOC_DAYS = 14;
function arkLightPurge_() {
  const tz = 'Asia/Tokyo', now = Date.now(); let n = 0; const MAX = 400, out = { marks: 0, loaner: 0, sheets: 0 };
  // ① 削除の印
  const mk = new Date(now - ARK_MARK_DAYS * 864e5).toISOString();
  arkQuery_('jobs', 'deleted', 'EQUAL', true).forEach(x => { if (n >= MAX) return; const t = String(x.data.movedAt || x.data.at || ''); if (!t || t < mk) { arkDelDoc_('jobs', x.id); n++; out.marks++; } });
  // ② 代車の予約
  const lk = Utilities.formatDate(new Date(now - ARK_LOANER_KEEP * 864e5), tz, 'yyyy-MM-dd');
  arkList_('loaner').forEach(x => { if (n >= MAX || String(x.id).startsWith('_')) return; const d = x.data || {}; if (!d.car || !d.to || d.to === '9999-12-31') return; if (d.to < lk) { arkDelDoc_('loaner', x.id); n++; out.loaner++; } });
  // ③ 保存した作業指示書
  const sk = new Date(now - ARK_SHEETDOC_DAYS * 864e5).toISOString(), act = {};
  arkQuery_('jobs', 'archived', 'EQUAL', false).forEach(x => { if (!x.data.deleted && !x.data._sheet) act[String(x.data.id || x.id)] = true; });
  arkQuery_('jobs', '_sheet', 'EQUAL', true).forEach(x => { if (n >= MAX) return; const d = x.data || {}; if (String(d.savedAt || '') < sk && !act[String(d.jobId || '')]) { arkDelDoc_('jobs', x.id); n++; out.sheets++; } });
  // ⑤ 通知の台帳（comments の kind:'ev'。11/9）：7日で消す（ARK通知の「過去」タブは各端末に残る）
  try { const ek7 = Utilities.formatDate(new Date(now - 7 * 864e5), tz, 'yyyy-MM-dd'); out.ev = 0;
    arkQuery_('comments', 'kind', 'EQUAL', 'ev').forEach(x => { if (n >= MAX) return; if (String(x.data.date || '') < ek7) { arkDelDoc_('comments', x.id); n++; out.ev++; } });
  } catch (e) { console.error('ARK通知（通知の台帳の整理）', e); }
  // ④ 見積りツールで共有した写真（jid が estp-（登録番号ごと）・este-（番号なし））：30日たったら、Googleドライブ「ARK 見積りの写真」に写してから共有から消す（11/27：写真は消してはいけない）
  //    ドライブへ写せなかった写真は消さない（次の日にもう一度）
  try {
    const r = arkFetch_('post', ':runQuery', { structuredQuery: { from: [{ collectionId: 'photos' }], select: { fields: [{ fieldPath: 'at' }, { fieldPath: 'jid' }] },
      where: { compositeFilter: { op: 'AND', filters: [{ fieldFilter: { field: { fieldPath: 'jid' }, op: 'GREATER_THAN_OR_EQUAL', value: arkEnc_('este-') } }, { fieldFilter: { field: { fieldPath: 'jid' }, op: 'LESS_THAN', value: arkEnc_('estp.') } }] } } } });
    const ek = new Date(now - 30 * 864e5).toISOString(); out.estPhotos = 0; out.estPhotosToDrive = 0;
    const t0 = Date.now(); let root = null;
    (Array.isArray(r.json) ? r.json : []).forEach(x => { const doc = x.document; if (!doc || n >= MAX || Date.now() - t0 > 3 * 60000) return;
      const at = doc.fields && doc.fields.at ? arkDec_(doc.fields.at) : '', jid = doc.fields && doc.fields.jid ? String(arkDec_(doc.fields.jid)) : '';
      if (!/^est[ep]-/.test(jid)) return;
      if (at && String(at) >= ek) return;
      const id = decodeURIComponent(doc.name.split('/').pop());
      try {
        const d = arkGetDoc_('photos', id); if (!d) return;
        const mm = String(d.d || '').match(/^data:(image\/[a-z]+);base64,(.+)$/);
        if (mm) {
          if (!root) root = arkEstPhotoDir_();
          const dir = arkSubDir_(root, arkSafeName_(jid.replace(/^estp-/, '').replace(/^este-/, '番号なし_')) || '番号なし');
          const day = at ? Utilities.formatDate(new Date(at), tz, 'yyyyMMdd') : 'unknown';
          const fn = day + '_' + (arkSafeName_(d.tag || '写真').slice(0, 20) || '写真') + '_' + String(d.pid || id).slice(-6) + (mm[1] === 'image/png' ? '.png' : '.jpg');
          if (!dir.getFilesByName(fn).hasNext()) dir.createFile(Utilities.newBlob(Utilities.base64Decode(mm[2]), mm[1], fn)).setDescription('pid:' + (d.pid || id));
          out.estPhotosToDrive++;
        }
        arkDelDoc_('photos', id); n++; out.estPhotos++;
      } catch (e) { console.error('見積りの写真をドライブへ写せませんでした（消さずに残します）', id, e); }
    });
  } catch (e) { console.error('ARK通知（見積りの写真の整理）', e); }
  if (n) console.log('共有データを軽くしました', JSON.stringify(out));
  return out;
}
/** 手で今すぐ行う（Apps Script の画面で arkLightPurgeNow を選んで ▶実行） */
function arkLightPurgeNow() { const r = arkLightPurge_(); try { SpreadsheetApp.getUi().alert('共有データを軽くする', '削除の印 ' + r.marks + '件、代車の古い予約 ' + r.loaner + '件、保存した作業指示書 ' + r.sheets + '件 を消しました', SpreadsheetApp.getUi().ButtonSet.OK); } catch (e) {} return r; }

function arkArchiveDelivered_(manual) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { n: 0, msg: 'ほかの処理が動いています。少し待ってからもう一度押してください' };
  try {
    const t0 = Date.now(), tz = 'Asia/Tokyo';
    const lim = new Date(Date.now() - ARK_ARCHIVE_DAYS * 864e5).toISOString();
    const all = arkQuery_('jobs', 'archived', 'EQUAL', true);
    const due = all.filter(x => { const j = x.data; if (j.deleted || j._sheet) return false; const d = j.deliveredAt || j.updatedAt || ''; return d && d < lim; })
      .sort((a, b) => String(a.data.deliveredAt || '') < String(b.data.deliveredAt || '') ? -1 : 1);
    const root = arkArchiveDir_(); const done = [], fail = [];
    for (const x of due) {
      if (done.length >= 15 || Date.now() - t0 > 4 * 60000) break;   // 時間内に終わる分だけ
      try { done.push(arkArchiveOne_(root, x)); } catch (e) { console.error('ドライブへ移せませんでした', x.id, e); fail.push(x.data.car || x.id); }
    }
    // ドライブへ移した印などの整理は arkLightPurge_（毎日3時ごろ、arkArchiveDaily から）
    const rest = due.length - done.length - fail.length;
    const msg = (done.length ? 'ドライブへ移した車：' + done.length + '台（' + done.join('、') + '）' : '移す車はありませんでした（納車済から' + ARK_ARCHIVE_DAYS + '日たった車が対象です）') +
      (fail.length ? '\n移せなかった車：' + fail.join('、') + '（次の回にもう一度移します）' : '') + (rest > 0 ? '\nまだ残っている車：' + rest + '台（次の回に移します）' : '') +
      '\n\n保管先：' + root.getUrl();
    PropertiesService.getScriptProperties().setProperty('ARK_ARCHIVE_LAST', Utilities.formatDate(new Date(), tz, 'M/d HH:mm') + ' ' + done.length + '台');
    return { n: done.length, msg: msg };
  } finally { lock.releaseLock(); }
}

/* ---------------------------------------------------------------------
 * 納車済を押したら、5分以内にドライブへ写す（共有には1週間残す）
 *  ・5分ごとの見回り（arkSheetWatch）の最後に、前回からあとに納車済になった車を探す（何もなければ読み込み1回）
 *  ・1回に3台まで（残りは次の回）。写した車は ARK_DRV_MAP に「車 → フォルダー・納車日」で覚える
 *  ・納車済から1週間で、もう一度写し直して（あとから足した写真も入る）、共有から消す（arkArchiveDelivered_）
 * --------------------------------------------------------------------- */
function arkDrvMap_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('ARK_DRV_MAP') || '{}'); } catch (e) { return {}; } }
function arkDrvMapPut_(m) {
  const lim = new Date(Date.now() - 30 * 864e5).toISOString();
  Object.keys(m).forEach(k => { if (String(m[k].t || '') < lim) delete m[k]; });   // 30日より前のものは忘れる
  let js = JSON.stringify(m);
  while (Utilities.newBlob(js).getBytes().length > 8500) { const ks = Object.keys(m).sort((a, b) => String(m[a].t) < String(m[b].t) ? -1 : 1); if (!ks.length) break; delete m[ks[0]]; js = JSON.stringify(m); }
  PropertiesService.getScriptProperties().setProperty('ARK_DRV_MAP', js);
}
function arkDriveNew_() {
  const props = PropertiesService.getScriptProperties(), t0 = Date.now();
  if (!props.getProperty('ARK_ARCHIVE_DIR')) return;   // 「自動の仕組みを設定する」でドライブの許可をもらう前は何もしない
  if (props.getProperty('ARK_REORG') !== 'done') { try { arkArchiveReorg_(60000); } catch (e) { console.error('ARK通知（保管フォルダーの整理）', e); } }
  const last = props.getProperty('ARK_DRV_LAST') || new Date(Date.now() - ARK_ARCHIVE_DAYS * 864e5).toISOString();   // 初めては、1週間前からの納車済
  const since = new Date(new Date(last).getTime() - 10 * 60000).toISOString();   // 端末の時計のずれの分、10分重ねて探す
  const nowIso = new Date().toISOString();
  const list = arkQuery_('jobs', 'deliveredAt', 'GREATER_THAN_OR_EQUAL', since)
    .filter(x => x.data.archived && !x.data.deleted && !x.data._sheet)
    .sort((a, b) => String(a.data.deliveredAt) < String(b.data.deliveredAt) ? -1 : 1);
  const map = arkDrvMap_(); let root = null, n = 0, left = false;
  for (const x of list) {
    const jid = String(x.data.id || x.id), m = map[jid];
    if (m && m.d === x.data.deliveredAt) continue;   // もう写した
    if (n >= 3 || Date.now() - t0 > 90000) { left = true; break; }
    if (!root) root = arkArchiveDir_();
    const r = arkDriveSave_(root, x, map); n++;
    map[jid] = { f: r.id, d: x.data.deliveredAt || '', t: nowIso };
  }
  if (n) arkDrvMapPut_(map);
  if (!left) props.setProperty('ARK_DRV_LAST', nowIso);   // 写しきれなかったときは、次の回も同じところから探す
  return n;
}

/* 保管フォルダーを「依頼元 / 年-月」に整理し直す（10/31。前は「年-月」だけ）。
 * 前の形のフォルダー（いちばん上の「2026-10」など）の中の車ごとに、データ（json）から依頼元を読んで動かし、作業指示書を新しい形で作り直す。
 * 時間内に終わる分だけ行い、残りは次の回（5分ごと）。全部終わったら ARK_REORG=done */
function arkArchiveReorg_(budget) {
  const props = PropertiesService.getScriptProperties(), t0 = Date.now(), root = arkArchiveDir_();
  const months = []; const it = root.getFolders(); while (it.hasNext()) { const f = it.next(); if (/^\d{4}-\d{2}$/.test(f.getName())) months.push(f); }
  let n = 0, left = false;
  for (const mf of months) {
    const cars = []; const ci = mf.getFolders(); while (ci.hasNext()) cars.push(ci.next());
    for (const d of cars) {
      if (Date.now() - t0 > budget) { left = true; break; }
      const files = []; const fi = d.getFiles(); while (fi.hasNext()) files.push(fi.next());
      files.forEach(f => { const nn = ARK_OLD_NAMES[f.getName()]; if (nn) f.setName(nn); });
      let j = null; const jf = files.find(f => f.getName() === ARK_JSON_NAME);
      if (jf) { try { j = JSON.parse(jf.getBlob().getDataAsString()); } catch (e) { j = null; } }
      if (j) {
        const pics = files.filter(f => /\.(jpg|png)$/i.test(f.getName())).map(f => ({ fn: f.getName(), tag: (f.getName().match(/^\d+_(.+)\.[a-z]+$/i) || [])[1] || '' })).sort((a, b) => a.fn < b.fn ? -1 : 1);
        const hf = files.find(f => f.getName() === ARK_HTML_NAME), body = arkArchiveHtml_(j, pics, arkOldCust_(hf) || arkSheetCust_(j));
        if (hf) hf.setContent(body); else d.createFile(ARK_HTML_NAME, body, 'text/html');
      }
      d.moveTo(arkSubDir_(arkSubDir_(root, j ? arkClientName_(j) : '依頼元なし'), mf.getName())); n++;
    }
    if (left) break;
    if (!mf.getFolders().hasNext() && !mf.getFiles().hasNext()) mf.setTrashed(true);   // 空になった前の「年-月」フォルダーはゴミ箱へ
  }
  if (!left) props.setProperty('ARK_REORG', 'done');
  return { n: n, left: left };
}
function arkArchiveReorgNow() {
  const ui = SpreadsheetApp.getUi();
  PropertiesService.getScriptProperties().deleteProperty('ARK_REORG');
  const r = arkArchiveReorg_(240000);
  ui.alert('保管フォルダーの整理', '依頼元ごとに整理し直した車：' + r.n + '台' + (r.left ? '\n（まだ残っています。もう一度押すか、5分ごとの見回りで続きを行います）' : ''), ui.ButtonSet.OK);
}

/** 1台分をドライブに写す（共有はそのまま）。同じ車をもう一度写すときは、同じフォルダーを使い、新しい写真だけ足して作業指示を書き直す */
function arkDriveSave_(root, x, map) {
  const j = x.data, tz = 'Asia/Tokyo', jid = String(j.id || x.id);
  const dRaw = j.deliveredAt || j.updatedAt || '', dDate = dRaw ? new Date(dRaw) : new Date();
  const dYmd = Utilities.formatDate(isNaN(dDate) ? new Date() : dDate, tz, 'yyyy-MM-dd');   // 日本の日付
  const title = [j.car, j.plate].filter(Boolean).join(' ') || jid;
  const month = arkSubDir_(arkSubDir_(root, arkClientName_(j)), dYmd.slice(0, 7));   // 依頼元 / 年-月（10/31）
  const name = arkSafeName_(dYmd + ' ' + title) || jid;
  let dir = null; const m = (map || arkDrvMap_())[jid];
  if (m && m.f) { try { dir = DriveApp.getFolderById(m.f); if (dir.isTrashed()) dir = null; } catch (e) { dir = null; } }
  if (dir) { if (dir.getName() !== name) dir.setName(name); try { dir.moveTo(month); } catch (e) {} }   // 納車日が変わったとき（もう一度納車済にした）
  else { const ex = month.getFoldersByName(name); dir = ex.hasNext() ? ex.next() : month.createFolder(name); }
  // いまドライブにあるファイル（写真は説明欄に写真の目印 pid を入れてある）
  const files = dir.getFiles(), byName = {}, havePid = {}, haveFid = {}; let nPic = 0;
  while (files.hasNext()) { let f = files.next(), fn = f.getName();
    if (ARK_OLD_NAMES[fn]) { if (byName[ARK_OLD_NAMES[fn]]) { f.setTrashed(true); continue; } f.setName(ARK_OLD_NAMES[fn]); fn = ARK_OLD_NAMES[fn]; }   // 前の名前のファイルは、新しい名前に変える
    byName[fn] = f; const d = f.getDescription() || ''; if (/^fid:/.test(d)) haveFid[d.slice(4)] = true; else if (/^pid:/.test(d)) { havePid[d.slice(4)] = fn; nPic++; } else if (/^\d\d.*\.(jpg|png)$/.test(fn)) nPic++; }
  // 写真（共有にある分）：まだ写していない写真だけ足す
  const photos = arkQuery_('photos', 'jid', 'EQUAL', jid).sort((a, b) => String(a.data.pid || '') < String(b.data.pid || '') ? -1 : 1);
  const pics = [];
  photos.forEach(p => {
    const pid = String(p.data.pid || p.id), stg = ARK_PH_STG[(j.phStg || {})[pid]] || '作業前', tag = '【' + stg + '】' + (p.data.tag || '');   // 11/16：写真の工程（作業ボードの phStg）
    if (havePid[pid]) { pics.push({ fn: havePid[pid], tag: tag }); return; }
    const mm = String(p.data.d || '').match(/^data:(image\/[a-z]+);base64,(.+)$/); if (!mm) return;
    const ext = mm[1] === 'image/png' ? 'png' : 'jpg', st = arkSafeName_(tag).slice(0, 30);
    let k = nPic + 1, fn; do { fn = ('0' + k).slice(-2) + (st ? '_' + st : '') + '.' + ext; k++; } while (byName[fn]);
    const f = dir.createFile(Utilities.newBlob(Utilities.base64Decode(mm[2]), mm[1], fn)); f.setDescription('pid:' + pid);
    byName[fn] = f; havePid[pid] = fn; nPic++; pics.push({ fn: fn, tag: tag });
  });
  Object.keys(havePid).forEach(pid => { if (!pics.some(q => q.fn === havePid[pid])) pics.push({ fn: havePid[pid], tag: '' }); });
  // 部品発注のPDF（11/7。共有の photos に kind:'pdf' として分けて入れてある）：全部そろっていて、まだ写していないものだけ足す
  const pdf = {}; photos.forEach(p => { const v = p.data || {}; if (v.kind !== 'pdf' || !v.fid) return; const x = pdf[v.fid] || (pdf[v.fid] = { name: v.name, n: +v.n || 1, c: {} }); x.c[+v.i || 0] = v.d; });
  Object.keys(pdf).forEach(fid => {
    if (haveFid[fid]) return; const x = pdf[fid], parts = [];
    for (let i = 0; i < x.n; i++) { if (x.c[i] == null) return; parts.push(x.c[i]); }
    const img = /\.(jpe?g|png)$/i.test(String(x.name || '')), ext = img ? (/\.png$/i.test(x.name) ? '.png' : '.jpg') : '.pdf';   // 12/3：写真の部品伝票も
    const base = '部品発注_' + (arkSafeName_(String(x.name || 'parts').replace(/\.(pdf|jpe?g|png)$/i, '')).slice(0, 40) || 'parts'); let fn = base + ext, k = 2; while (byName[fn]) fn = base + '_' + (k++) + ext;
    try { const f = dir.createFile(Utilities.newBlob(Utilities.base64Decode(parts.join('')), img ? (ext === '.png' ? 'image/png' : 'image/jpeg') : 'application/pdf', fn)); f.setDescription('fid:' + fid); byName[fn] = f; } catch (e) { console.error('PDFをドライブへ写せませんでした', fid, e); }
  });   // 共有から消えた写真もドライブには残す
  pics.sort((a, b) => a.fn < b.fn ? -1 : 1);
  // 作業指示（すべての項目・読む用）：いつも最新に書き直す
  const data = {}; Object.keys(j).forEach(k => { if (k !== 'at') data[k] = j[k]; });
  const put = (fn, body, mime) => { if (byName[fn]) byName[fn].setContent(body); else dir.createFile(fn, body, mime); };
  put(ARK_JSON_NAME, JSON.stringify(data, null, 2), 'application/json');
  put(ARK_HTML_NAME, arkArchiveHtml_(j, pics, arkSheetCust_(j) || arkOldCust_(byName[ARK_HTML_NAME])), 'text/html');
  return { id: dir.getId(), url: dir.getUrl(), title: title, photos: photos };
}

/** 納車済から1週間：もう一度写し直してから、共有から消す。戻り値：車の名前 */
function arkArchiveOne_(root, x) {
  const j = x.data, jid = String(j.id || x.id), map = arkDrvMap_();
  const r = arkDriveSave_(root, x, map);
  map[jid] = { f: r.id, d: j.deliveredAt || '', t: new Date().toISOString() }; arkDrvMapPut_(map);
  // 保存できたので、共有から消す（写真→作業指示の順。作業指示は「移した印」だけ残す）
  r.photos.forEach(p => { try { arkDelDoc_('photos', p.id); } catch (e) {} });
  arkFetch_('patch', arkDocPath_('jobs', x.id), { fields: arkFields_({ id: jid, deleted: true, archivedTo: 'drive', driveUrl: r.url, car: j.car || '', plate: j.plate || '', deliveredAt: j.deliveredAt || '', movedAt: new Date().toISOString(), by: 'gas', dev: 'gas', at: new Date() }) });
  return r.title;
}

/* ---------------------------------------------------------------------
 * 納車済の記録（作業指示書.html）：作業ボードの「作業指示書」と同じ中身に、納車日・代車・入出庫管理表の行・
 * 写真（大きく）・記録の日時まで入れる。お客様名（F列）は、この Apps Script が表から直接読んで、ドライブのこの記録にだけ入れる
 * （作業ボード・Firestore・ARK通知・復元用JSON・フォルダー名には入れない。11/19）。Edge などで開いて印刷できる
 * --------------------------------------------------------------------- */
var ARK_HTML_NAME = '作業指示書.html';
// 写真の分け方（作業ボードの WO_PH_STG と同じ。11/20 に整備・車検の分け方を足した）
var ARK_PH_STG = { pre: '作業前', bk1: '鈑金中', bk2: '鈑金完成', tc: '塗装中', sb0: '作業前', sb1: '原因の箇所・部品', sb2: '原因の箇所・部品', sb3: '修理・交換後',
  sk0: '作業前', sk1: '整備不良の箇所', sk2: '交換が必要', sk3: '現状確認', sk4: '交換・整備後', fin: '最終完成' };   // 11/20 昼：作業前に統一・原因の箇所・部品・現状確認
var ARK_JSON_NAME = 'データ（復元用・開かなくてよい）.json';
var ARK_OLD_NAMES = { '作業指示.html': ARK_HTML_NAME, '作業指示.json': ARK_JSON_NAME };
var ARK_PANEL = [['fbumper','フロント\nバンパー'],['hood','ボンネット'],['lfender','左フロント\nフェンダー'],['rfender','右フロント\nフェンダー'],['roof','ルーフ'],['lfdoor','左フロント\nドア'],['rfdoor','右フロント\nドア'],['lrdoor','左リア\nドア'],['rrdoor','右リア\nドア'],['lqpanel','左クォーター\nパネル'],['rqpanel','右クォーター\nパネル'],['trunk','トランク/\nバックドア'],['rbumper','リア\nバンパー'],['lsill','左サイドシル'],['rsill','右サイドシル'],['lhead','左ヘッド\nライト'],['rhead','右ヘッド\nライト'],['ltail','左テール\nライト'],['rtail','右テール\nライト'],['fglass','フロントガラス'],['rglass','リアガラス'],['lqglass','左クォーター\nガラス'],['rqglass','右クォーター\nガラス'],['lgarn','左サイドシルガーニッシュ'],['rgarn','右サイドシルガーニッシュ'],['lfpillar','左ピラー',1],['rfpillar','右ピラー',1],['lroofside','左ルーフサイド',1],['rroofside','右ルーフサイド',1]];
var ARK_SKEL = [['sreinf','リーンフォースメント'],['score','コアサポート'],['scond','コンデンサー'],['srad','ラジエター'],['seng','エンジン'],['sdash','ダッシュパネル'],['lfinner','フロントインサイドパネル',1],['rfinner','フロントインサイドパネル',1],['lfmem','フロントサイドメンバー',1],['rfmem','フロントサイドメンバー',1],['lftire','タイヤ'],['rftire','タイヤ'],['lfwheel','ホイール'],['rfwheel','ホイール'],['lfsusp','サス'],['rfsusp','サス'],['lpillar','左センター\nピラー'],['rpillar','右センター\nピラー'],['sseat','シート'],['sfloor','フロア'],['lqinner','クォーターインナー',1],['rqinner','クォーターインナー',1],['lrtire','タイヤ'],['rrtire','タイヤ'],['lrwheel','ホイール'],['rrwheel','ホイール'],['lrsusp','サス'],['rrsusp','サス'],['saxle','リヤアクスル'],['scross','クロスメンバー'],['sback','バックパネル']];
var ARK_TYPE_COLOR = { '鈑金': '#ffb020', '塗装': '#FF2BD6', 'ボカシ': '#93c5fd', '鈑金塗装': '#e4ff1a', '磨き': '#f7b6c8', '取替': '#00E5FF', '脱着': '#ff5c5c', '付属品脱着': '#d4a373', '調整': '#a78bfa', 'エイミング': '#34d399', 'その他': '#e5e7eb' };
var ARK_STEP_COLOR = { bankin: '#ffb020', toso: '#FF2BD6', migaki: '#5ec98f', kumitsuke: '#00E5FF', seibi: '#14b8a6', shaken: '#0f7a52', obd: '#fb7185', kensa: '#4ea1ff' };
var ARK_SEIBI = [['oil','🛢','エンジンオイル交換'],['ac','❄️','AC点検'],['water','💧','水漏れ'],['susp','🔩','足回り'],['batt','🔋','バッテリー交換'],['brake','🛑','ブレーキ'],['tire','🛞','タイヤ入替'],['leak','🛢','オイル漏れ'],['noise','👂','異音点検'],['drec','📹','ドラレコ取付'],['elec','🔌','電装品取付'],['other','📝','その他']];
var ARK_SHAKEN = [['pre','🔍','事前点検'],['m3','📋','3カ月点検'],['m6','📋','6カ月点検'],['m12','📋','12カ月点検'],['m24','📋','24カ月点検'],['sha','🚘','車検']];
var ARK_RENT_LAB = { 'レンタカー1': 'トヨレン①', 'レンタカー2': 'トヨレン②', 'レンタカー3': 'キンレン①', 'レンタカー4': 'キンレン②', 'レンタカー5': 'その他レンタカー' };
var ARK_YARD_ = null;

/** 依頼元（フォルダーの名前）：作業指示の「依頼元」。その他は書いた名前。なければ「依頼元なし」 */
function arkClientName_(j) {
  const L = (Array.isArray(j.outsrc) ? j.outsrc : []).map(x => x === 'その他' ? (j.outsrcOther || 'その他') : x).filter(Boolean);
  return arkSafeName_(L.join('・')) || '依頼元なし';
}
function arkClientColor_(n) { return /^ホンダカーズ/.test(n) ? '#ff5c5c' : /^ネッツゾナ/.test(n) ? '#4ea1ff' : /^一般/.test(n) ? '#f6ff00' : '#f472b6'; }
function arkMD_(d) { const m = String(d || '').match(/^(\d{4})-(\d\d)-(\d\d)/); return m ? (+m[2]) + '/' + (+m[3]) : String(d || ''); }
function arkYMDj_(d) { if (!d) return ''; const x = new Date(d); return isNaN(x) ? String(d) : Utilities.formatDate(x, 'Asia/Tokyo', 'yyyy/M/d'); }
function arkDT_(d) { if (!d) return ''; const x = new Date(d); return isNaN(x) ? String(d) : Utilities.formatDate(x, 'Asia/Tokyo', 'yyyy/M/d HH:mm'); }
function arkTypes_(t) { return Array.isArray(t.types) ? t.types : (t.type ? [t.type] : []); }
function arkTypeBg_(ts) { const c = ts.map(k => ARK_TYPE_COLOR[k] || '#c9d1d9'); if (!c.length) return ''; if (c.length === 1) return c[0]; const st = 100 / c.length; return 'linear-gradient(135deg,' + c.map((x, i) => x + ' ' + (i * st) + '%,' + x + ' ' + ((i + 1) * st) + '%').join(',') + ')'; }
function arkSeibiText_(j) {
  const S = j.seibi || {}, out = [];
  ARK_SEIBI.forEach(x => { const v = S[x[0]]; if (!v || !v.on) return; const d = [];
    if (x[0] === 'oil' && v.elem) d.push('エレメント' + v.elem);
    if (x[0] === 'ac') { (v.sym || []).forEach(t => d.push(t === 'その他' ? (v.other || 'その他') : t)); if (v.dye) d.push('蛍光剤' + v.dye); }
    if (x[0] === 'brake' || x[0] === 'susp') (v.items || []).forEach(t => d.push(t));
    if (x[0] === 'noise' && v.text) d.push(v.text);
    if (x[0] === 'other') { out.push(x[1] + (v.text || 'その他')); return; }
    out.push(x[1] + x[2] + (d.length ? '（' + d.join('／') + '）' : '')); });
  return out.join('・');
}
function arkShakenText_(j) { const a = Array.isArray(j.shaken) ? j.shaken : []; return ARK_SHAKEN.filter(x => a.indexOf(x[0]) >= 0).map(x => x[1] + x[2]).join('・'); }
function arkSlotName_(j) {
  if (j.partsOnly) return '部品単品（車両なし）';
  if (j.outWork) return '外注作業' + (j.outWorkTo ? '（' + j.outWorkTo + '）' : '');
  if (!j.slot) return '';
  if (!ARK_YARD_) { try { ARK_YARD_ = arkGetDoc_('yard', 'layout') || {}; } catch (e) { ARK_YARD_ = {}; } }
  const sp = (ARK_YARD_.spaces || []).find(x => x.id === j.slot);
  return (sp ? sp.name : '') + (j.slotNote ? '：' + j.slotNote : '');
}

/** お客様名（F列）：表の行を ID（隠し列）で探す。IDがなければ「タブ-行」で探す。登録番号が両方あって違えば、別の車なので入れない */
var ARK_CUST_ = null;
function arkSheetCust_(j) {
  try {
    if (!ARK_CUST_) { ARK_CUST_ = { sid: {}, key: {} };
      SpreadsheetApp.getActive().getSheets().forEach(sh => {
        const tab = sh.getName().trim(); if (!ARK_TAB.test(tab)) return;
        const last = sh.getLastRow(); if (last < 2) return;
        const IC = arkIdCol_(sh), v = sh.getRange(2, 1, last - 1, Math.max(8, IC)).getDisplayValues();
        for (let i = 0; i < v.length; i++) { if (/^\s*20\d\d\s*$/.test(String(v[i][1]).normalize('NFKC'))) break;
          const r = { name: String(v[i][5] || '').trim(), plate: String(v[i][7] || ''), sid: String(v[i][IC - 1] || '').trim() };
          if (r.sid) ARK_CUST_.sid[r.sid] = r; ARK_CUST_.key[tab + '-' + (i + 2)] = r; } }); }
    const r = (j.sheetId && ARK_CUST_.sid[j.sheetId]) || (!j.sheetId && j.sheetKey ? ARK_CUST_.key[j.sheetKey] : null);
    if (!r || !r.name) return '';
    const a = arkPlateNo_(r.plate), b = arkPlateNo_(j.plate);
    if (a && b && a !== b) return '';                 // 番号が違う → 別の車
    if (!j.sheetId && !(a && b)) return '';           // IDがないときは、番号がそろって合うときだけ
    return r.name;
  } catch (e) { return ''; }
}
/** 前に作った記録（作業指示書.html）に入っているお客様名（表の行が消えたあとも名前を残すため） */
function arkOldCust_(f) {
  try { const m = f && f.getBlob().getDataAsString().match(/<tr><th>お客様名<\/th><td>([^<]*)<\/td><\/tr>/); if (!m) return '';
    return m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'); } catch (e) { return ''; }
}

function arkArchiveHtml_(j, pics, cust) {
  const e = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const row = (a, b) => b ? '<tr><th>' + a + '</th><td>' + b + '</td></tr>' : '';
  const row0 = (a, b) => '<tr><th>' + a + '</th><td>' + (b || '<span style="color:#999">—</span>') + '</td></tr>';   // 空でも出す行（どの記録も同じ並びにする）
  const by = {}; (j.tasks || []).forEach(t => { if (t.area && !by[t.area]) by[t.area] = t; });
  const cell = (area, label, v) => { const t = by[area], vert = /sill$|garn$/.test(area) || v;
    return '<div style="grid-area:' + area + ';' + (t ? 'background:' + (arkTypeBg_(arkTypes_(t)) || '#ddd') + ';border-color:#111;font-weight:800;' : '') + (vert ? 'writing-mode:vertical-rl;' : '') + '">' + e(label) + (t ? '<br>' + e(arkTypes_(t).join('・')) : '') + '</div>'; };
  const map = '<div class="pm">' + ARK_PANEL.map(p => cell(p[0], p[1], p[2])).join('') + '</div>';
  const skel = (j.tasks || []).some(t => ARK_SKEL.some(p => p[0] === t.area)) ? '<div class="cap">内部骨格</div><div class="sk">' + ARK_SKEL.map(p => cell(p[0], p[1], p[2])).join('') + '</div>' : '';
  const clients = (Array.isArray(j.outsrc) ? j.outsrc : []).map(x => x === 'その他' ? (j.outsrcOther || 'その他') : x);
  const loan = j.loanerUse === true ? [ARK_RENT_LAB[j.loanerCar] || j.loanerCar, (j.loanerFrom || j.loanerTo) ? arkMD_(j.loanerFrom) + '〜' + (j.loanerTo === '9999-12-31' ? '返却未定' : arkMD_(j.loanerTo)) : '', j.loanerReturned ? '返却済' : ''].filter(Boolean).join('　') : (j.loanerUse === false ? 'なし' : '');
  const cats = Array.isArray(j.yCats) ? j.yCats.join('・') : '';
  const steps = Object.keys(ARK_STEP_NAMES).map(k => { const st = (j.steps || {})[k] || {};
    return '<tr class="' + (st.need ? '' : 'skip') + '"><td style="font-weight:700;border-left:6px solid ' + ARK_STEP_COLOR[k] + '">' + ARK_STEP_NAMES[k] + (st.need ? '' : '（不要）') + '</td><td>' + e(st.who || '') + '</td><td>' + e(arkMD_(st.date)) + '</td><td>' + e(arkMD_(st.doneDate || '')) + '</td><td style="text-align:center">' + (st.need ? '<span class="ck">' + (st.done ? '✓' : '') + '</span>' : '—') + '</td><td>' + e(arkDT_(st.at)) + '</td></tr>'; }).join('');
  const parts = (j.parts || []).map(p => '<tr><td class="w">' + e(p.name) + '</td><td class="n">' + e(p.qty) + '</td><td>' + e(p.status) + '</td><td>' + e(arkMD_(p.eta)) + '</td></tr>').join('');
  const tasks = (j.tasks || []).map(t => '<tr><td>' + e(t.part) + '</td><td>' + arkTypes_(t).map(k => '<span class="ty" style="background:' + (ARK_TYPE_COLOR[k] || '#ddd') + '">' + e(k) + '</span>').join(' ') + '</td><td class="w">' + e(t.note || '') + '</td></tr>').join('');
  const now = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/M/d HH:mm');
  return '<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>作業指示書 ' + e([j.car, j.plate].filter(Boolean).join(' ')) + '</title><style>' +
    '@page{size:A4;margin:8mm;}*{box-sizing:border-box;margin:0;padding:0;}body{font-family:"Hiragino Sans","Noto Sans JP","Meiryo",sans-serif;color:#111;font-size:12px;padding:14px;max-width:1000px;margin:0 auto;-webkit-print-color-adjust:exact;print-color-adjust:exact;}' +
    'h1{font-size:20px;letter-spacing:.2em;border-bottom:3px solid #111;padding-bottom:4px;display:flex;justify-content:space-between;align-items:flex-end;gap:8px;}h1 small{font-size:11px;letter-spacing:0;font-weight:500;}' +
    '.top{display:flex;align-items:baseline;gap:14px;flex-wrap:wrap;margin:10px 0 8px;}.plate{font-size:30px;font-weight:900;letter-spacing:.04em;}.car{font-size:18px;font-weight:700;}.chip{display:inline-block;padding:2px 10px;border-radius:12px;border:1px solid #111;font-weight:800;}.done{background:#111;color:#fff;padding:2px 10px;border-radius:4px;font-weight:800;}' +
    '.g{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:14px;align-items:start;}@media(max-width:760px){.g{grid-template-columns:1fr;}}' +
    'table{width:100%;border-collapse:collapse;margin-bottom:10px;}th,td{border:1px solid #666;padding:5px 7px;text-align:left;vertical-align:top;}th{background:#eee;font-weight:700;white-space:nowrap;}td.w{white-space:pre-wrap;}.info th{width:110px;}.n{text-align:right;}' +
    'h2{font-size:14px;margin:14px 0 6px;padding-left:8px;border-left:5px solid #111;}.cap{font-size:10px;font-weight:700;margin:8px 0 3px;}' +
    '.pm{display:grid;grid-template-columns:14px 20px 1fr 12px 1.15fr 12px 1fr 20px 14px;grid-template-rows:36px 46px 24px 62px 62px 62px 30px 24px 46px 36px;grid-template-areas:"lhead lhead fbumper fbumper fbumper fbumper fbumper rhead rhead" "hood hood hood hood hood hood hood hood hood" "fglass fglass fglass fglass fglass fglass fglass fglass fglass" "lgarn lsill lfender lfpillar roof rfpillar rfender rsill rgarn" "lgarn lsill lfdoor lroofside roof rroofside rfdoor rsill rgarn" "lgarn lsill lrdoor lroofside roof rroofside rrdoor rsill rgarn" "lgarn lsill lqglass lroofside roof rroofside rqglass rsill rgarn" "lqpanel lqpanel lqpanel lqpanel rglass rqpanel rqpanel rqpanel rqpanel" "lqpanel lqpanel lqpanel lqpanel trunk rqpanel rqpanel rqpanel rqpanel" "ltail ltail rbumper rbumper rbumper rbumper rbumper rtail rtail";gap:2px;}' +
    '.sk{display:grid;grid-template-columns:26px 18px 18px 1fr 18px 18px 26px;grid-template-rows:18px 18px 18px 18px 22px 24px 18px 22px 20px 18px 18px 18px;grid-template-areas:". sreinf sreinf sreinf sreinf sreinf ." ". score score score score score ." "lftire lfinner lfmem scond rfmem rfinner rftire" "lfwheel lfinner lfmem srad rfmem rfinner rfwheel" "lfsusp lfinner lfmem seng rfmem rfinner rfsusp" ". lfinner lfmem seng rfmem rfinner ." ". lfinner sdash sdash sdash rfinner ." "lpillar lpillar sseat sseat sseat rpillar rpillar" "lrtire lqinner sfloor sfloor sfloor rqinner rrtire" "lrwheel lqinner saxle saxle saxle rqinner rrwheel" "lrsusp lqinner scross scross scross rqinner rrsusp" ". sback sback sback sback sback .";gap:2px;}' +
    '.pm>div,.sk>div{border:1px solid #aaa;border-radius:4px;font-size:8.5px;line-height:1.15;display:flex;align-items:center;justify-content:center;text-align:center;overflow:hidden;color:#333;white-space:pre-line;}.sk>div{font-size:7px;}' +
    '.ty{display:inline-block;padding:1px 6px;border-radius:3px;border:1px solid #111;font-weight:700;margin:1px 0;}.lg{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;font-size:10px;}.lg span{padding:1px 6px;border-radius:3px;border:1px solid #111;}' +
    '.ck{display:inline-block;width:18px;height:18px;border:2px solid #111;border-radius:3px;text-align:center;line-height:14px;font-weight:900;}.skip td{color:#999;}.box{border:2px solid #111;padding:8px;min-height:40px;white-space:pre-wrap;font-size:13px;}' +
    '.ph{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px;}.ph figure{border:1px solid #999;page-break-inside:avoid;}.ph img{width:100%;display:block;background:#f4f4f4;}.ph figcaption{padding:4px 6px;font-size:12px;}' +
    '.foot{margin-top:16px;border-top:1px solid #999;padding-top:6px;color:#555;font-size:11px;}.pbtn{position:fixed;right:14px;bottom:14px;padding:12px 18px;font-size:15px;font-weight:800;background:#e4ff1a;border:2px solid #111;border-radius:10px;cursor:pointer;}@media print{.pbtn{display:none;}}' +
    '</style></head><body>' +
    '<h1>作業指示書<small>ARK（Auto Repair Kobe）　納車済の記録</small></h1>' +
    '<div class="top"><span class="plate">' + e(j.plate || '登録番号なし') + '</span><span class="car">' + e(j.car || '') + '</span>' + clients.map(c => '<span class="chip" style="background:' + arkClientColor_(c) + '">' + e(c) + '</span>').join(' ') + '<span class="done">納車 ' + e(arkYMDj_(j.deliveredAt)) + '</span></div>' +
    '<div class="g"><div><table class="info">' +
    row('お客様名', e(cust || '')) + row0('依頼元', e(clients.join('・')) + ((j.sheetWork || j.outsrcNote) ? '　' + e(j.sheetWork || j.outsrcNote) : '')) + row0('入庫日', e(arkMD_(j.inDate))) + row0('納車予定日', e(arkMD_(j.dueDate))) + (j.outDate ? row('出庫予定日', e(arkMD_(j.outDate))) : '') + row0('納車日', e(arkYMDj_(j.deliveredAt))) +
    row0('カラー・塗装', e([j.color, j.paintType].filter(Boolean).join('　'))) + row0('車台番号', e(j.chassis)) + ((j.typeNo || j.ruiNo) ? row('型式指定・類別', e((j.typeNo || '—') + ' - ' + (j.ruiNo || '—'))) : '') + row0('区分', e(cats)) + row('整備内容', e(arkSeibiText_(j))) + row('点検・車検', e(arkShakenText_(j))) +
    row0('受付担当', e(j.staff)) + row0('お支払い', e(j.pay)) + row('協定', /保険/.test(j.pay || '') ? e(j.kyotei || '未完') : '') + row('協定日', /保険/.test(j.pay || '') && j.kyotei === '完了' ? e(arkYMDj_(j.kyoteiDate)) : '') + Object.keys(j.ins || {}).filter(k => /保険/.test(k) && j.ins[k] && (j.ins[k].co || j.ins[k].aj)).map(k => { const x = j.ins[k];
      return row(e(k), e(x.co || '') + (x.dept ? '　' + e(x.dept) : '') + (x.aj ? '　AJ <b>' + e(x.aj) + '</b>' : '') + [x.tel ? 'TEL ' + e(x.tel) : '', x.fax ? 'FAX ' + e(x.fax) : '', x.mail ? e(x.mail) : ''].filter(Boolean).map(v => '<br>' + v).join('')); }).join('') + row0('作業前写真', j.phSt === '完了' ? '完了' : j.photoTaken === false ? '不要' : '未完') +
    (j.aja && (j.aja.co || j.aja.name || j.aja.date) ? row('AJ立会い', e([arkYMDj_(j.aja.date), j.aja.ap, j.aja.time, j.aja.co, j.aja.name ? j.aja.name + ' 様' : ''].filter(Boolean).join(' '))) : '') + row0('代車', e(loan)) + row0('置き場所（最後）', e(arkSlotName_(j))) + row('部品発注元', e((j.suppliers || []).map(x => x === 'その他' ? (j.supplierOther || 'その他') : x).join('、'))) +
    row('ガラス業者', e(j.glassVendor === 'その他' ? (j.glassOther || 'その他') : (j.glassVendor || ''))) + row('コーティング', j.coating ? 'あり　' + e(j.coatType || '') : (j.coating === false && j.coatSet === true ? 'なし' : '')) +
    row('入出庫管理表', e([j.sheetRow, j.sheetWork].filter(Boolean).join('　'))) +
    '</table></div><div>' + map + skel + '<div class="lg">' + Object.keys(ARK_TYPE_COLOR).map(k => '<span style="background:' + ARK_TYPE_COLOR[k] + '">' + k + '</span>').join('') + '</div></div></div>' +
    '<h2>作業内容</h2><table><tr><th>部位</th><th>作業</th><th style="width:55%">作業メモ</th></tr>' + (tasks || '<tr><td colspan="3">（なし）</td></tr>') + '</table>' +
    '<h2>工程・担当</h2><table><tr><th>工程</th><th>担当</th><th>開始日</th><th>完成日</th><th>完了</th><th>最後に変えた日時</th></tr>' + steps + '</table>' +
    (parts ? '<h2>部品</h2><table><tr><th>部品名</th><th>数</th><th>状況</th><th>入荷予定</th></tr>' + parts + '</table>' : '') +
    '<h2>注意事項</h2><div class="box">' + e(j.caution || '') + '</div>' +
    (pics.length ? '<h2>写真（' + pics.length + '枚）</h2><div class="ph">' + pics.map(p => '<figure><img src="' + encodeURIComponent(p.fn) + '" alt=""><figcaption>' + e(p.fn) + (p.tag ? '　' + e(p.tag) : '') + '</figcaption></figure>').join('') + '</div>' : '') +
    '<div class="foot">作業指示を作った日時：' + e(arkDT_(j.createdAt)) + '　／　最後に変えた日時：' + e(arkDT_(j.updatedAt)) + '　／　ドライブに保存：' + now + '<br>作業指示の番号：' + e(j.id || '') + '　（お客様名は、クラウドに置かない決まりのため載せていません。入出庫管理表で確かめてください）</div>' +
    '<button class="pbtn" onclick="print()">🖨 印刷</button></body></html>';
}


/* =====================================================================
 * 知らないアカウントからの書き込みを ARK通知で知らせる（1時間ごと）
 *  ・共有の書き込みには、書いた人のメール（by）が入っている。前回の確認のあとに書かれたものを見る
 *  ・最初の1回：直近7日に書き込んだアカウントを「知っているアカウント」にして、その一覧をARK通知に出す
 *  ・そのあと、知らないアカウントが書いたら ARK通知に「⚠」で知らせる（同じアカウントは1日1回まで）
 *  ・知っているアカウントは、メニュー「知っているアカウントの一覧・追加・外す」で直せる
 *  ※ 書いた人の欄（by）が空の書き込みは見分けられない
 * ===================================================================== */
var ARK_WATCH_COLS = ['jobs', 'loaner', 'photos', 'daily', 'comments', 'yard', 'estimates', 'models', 'colors'];
function arkKnown_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('ARK_KNOWN') || 'null'); } catch (e) { return null; } }
function arkWriterWatchNow() {
  if (!arkEnsureCreds_(false)) return;
  const r = arkWriterWatch(true);
  SpreadsheetApp.getUi().alert('知らないアカウントの確認', r || '確認しました', SpreadsheetApp.getUi().ButtonSet.OK);
}
function arkComment_(text) {
  const tz = 'Asia/Tokyo';
  arkPutDoc_('comments', 'gas-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), { text: String(text).slice(0, 300), by: 'gas', dev: 'gas', date: Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd'), push: 'wait' });
}
/** プッシュ通知だけを送る（通知の台帳に push:'wait' で残す）。ARK通知の画面には、もとの入庫予定のお知らせが出るので、ここからは出さない（pushOnly） */
/** 本日の追加入庫・入庫予定のプッシュ通知は、1行につき1回だけ（11/17）
 *  表は D列（入庫日）→ G列（車種）→ H列（番号）→ I列（作業）… と1マスずつ書くので、前は書くたびに同じ通知が何回も届いていた。
 *  ・最初にD列へ日付を入れたときに、送る予定を1つだけ作る（台帳の同じ文書を使う）
 *  ・そこから ARK_ADD_WAIT 秒のあいだに書いた車種・番号・作業は、同じ予定の中身を書き換える（送るのは1回）
 *  ・ARK_ADD_WAIT 秒たったら1分ごとの見回り（arkPushSweep）が送る。そのあとの書き直しでは送らない（ARK通知の画面は書き換わる） */
const ARK_ADD_WAIT = 90;
function arkPushAdd_(props, dateKey, tab, row, t, d, ic, quiet, ref) {
  try {
    const pk = 'ARKADD|' + dateKey + '|P|' + tab + '|' + row, first = +(props.getProperty(pk) || 0), now = Date.now();
    if (first && now - first > ARK_ADD_WAIT * 1000) return;     // もう送った（送る時間を過ぎた）行：プッシュ通知は送らない
    if (!first) props.setProperty(pk, String(now));
    const f = first || now, tz = 'Asia/Tokyo';
    arkPutDoc_('comments', 'ev-gas-add-' + dateKey + '-' + tab + '-' + row, {
      kind: 'ev', src: 'daily', t: String(t || '').slice(0, 120), d: String(d || '').slice(0, 400), ic: ic || '📅', c: '#b45309', quiet: !!quiet, pushOnly: true,
      ref: ref || '', by: '', dev: 'gas', date: dateKey, ts: new Date(f).toISOString(), notBefore: new Date(f + ARK_ADD_WAIT * 1000).toISOString(),
      push: quiet ? 'none' : 'wait' });
  } catch (e) { console.error('ARK通知（追加入庫のプッシュ通知）', e); }
}
function arkPushEv_(t, d, ic, quiet, ref) {
  try {
    const tz = 'Asia/Tokyo', now = new Date();
    arkPutDoc_('comments', 'ev-gas-' + now.getTime().toString(36) + Math.random().toString(36).slice(2, 6), {
      kind: 'ev', src: 'daily', t: String(t || '').slice(0, 120), d: String(d || '').slice(0, 400), ic: ic || '📅', c: '#b45309', quiet: !!quiet, pushOnly: true,
      ref: ref || '', by: '', dev: 'gas', date: Utilities.formatDate(now, tz, 'yyyy-MM-dd'), ts: now.toISOString(), push: quiet ? 'none' : 'wait' });
  } catch (e) { console.error('ARK通知（プッシュ通知の台帳）', e); }
}
/** メニュー：選んだ行を、前の作業指示とは別の、新しい作業指示として作る（同じ車の別の依頼。11/10）
 *  ・その行に新しいIDを入れ、同じ番号の作業指示があってもまとめずに作る
 *  ・前の作業指示が作業中に戻ってしまっていたら、作業ボードでその作業指示の「納車済」を押してください */
function arkRowAsNewJob() {
  const ui = SpreadsheetApp.getUi(), sh = SpreadsheetApp.getActiveSheet(), tab = sh.getName().trim();
  if (!ARK_TAB.test(tab)) { ui.alert('入出庫管理表の月のシートで、行を選んでから押してください'); return; }
  const row = sh.getActiveRange().getRow(); if (row < 2) { ui.alert('車の行を選んでから押してください'); return; }
  const IC = arkIdCol_(sh), rg = sh.getRange(row, 1, 1, Math.max(IC, 15)), v = rg.getValues()[0], d = rg.getDisplayValues()[0];
  if (!(String(d[6] || '').trim() || String(d[7] || '').trim())) { ui.alert(row + '行目に車種（G列）・登録番号（H列）がありません'); return; }
  const what = [d[6], d[7]].filter(Boolean).join(' ') + (d[8] ? '（' + String(d[8]).slice(0, 20) + '）' : '');
  if (ui.alert('新しい作業指示として作る', row + '行目：' + what + '\n\nこの行を、前の作業指示とは別の、新しい作業指示として作業ボードに作ります。よろしいですか？', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  const sid = arkNewId_(); sh.getRange(row, IC).setValue(sid); d[IC - 1] = sid;
  const now = new Date(), tz = 'Asia/Tokyo';
  const res = arkMakeJob_({ docId: 'job-' + sid, kind: 'job', tab: tab, row: row, sid: sid, sh: sh, fresh: true,
    inDate: arkYmd_(v[3], d[3], now, tz) || '', due: arkYmd_(v[1], d[1], now, tz) || '', out: arkYmd_(v[2], d[2], now, tz) || '',
    car: String(d[6] || '').normalize('NFKC').trim(), num: String(d[7] || '').normalize('NFKC').trim(), work: String(d[8] || '').replace(/\s+/g, ' ').trim().slice(0, 80), cat: d[9] || '' });
  ui.alert(res === 'made' ? '作業ボードに新しい作業指示を作りました。\n前の作業指示が作業中に戻っていたら、作業ボードでその作業指示の「納車済」を押してください。' : '作れませんでした（' + res + '）');
}
/** 調べる用（Apps Script の画面で arkDiagPlate を選んで ▶実行）：下の番号の車の、表の行と作業指示を実行ログに出す。お客様名は出さない */
/* ── 11/28：番号のない同じ車種の2台が1台にまとまってしまったときに、分け直す（杓谷様オデッセイ／ホンダカーズ中央の新車オデッセイの件）──
 * 使い方：Apps Script の画面で
 *   ① arkSplitCheck を選んで ▶実行 → 実行ログを見る（何も変えない。お客様名は出さない）
 *   ② arkSplitFix を選んで ▶実行 → 分け直す
 *  ・ARK_SPLIT_SID：残っている方の車の行のID（N列）。この行の車を、作業中の作業指示として作り直す
 *  ・ARK_SPLIT_CAR：車種（この車種で、番号がなく、3日以内に納車済にした作業指示を探す）
 *  ・ARK_SPLIT_CUST：納車した方の車の、ドライブの記録（作業指示書.html）に入れ直す「お客様名」（依頼元の店名）
 */
var ARK_SPLIT_SID = 'XPVASM', ARK_SPLIT_CAR = 'オデッセイ', ARK_SPLIT_CUST = '';   // 11/28：ドライブの記録は「中央」で正しかったので、お客様名は直さない（空のときは直さない）
function arkSplitFind_() {
  const sid = ARK_SPLIT_SID, ck = v => String(v || '').normalize('NFKC').toUpperCase().replace(/[\s\-‐－−・ー]/g, ''), car = ck(ARK_SPLIT_CAR);
  let row = null;
  SpreadsheetApp.getActive().getSheets().forEach(sh => { const tab = sh.getName().trim(); if (row || !ARK_TAB.test(tab)) return; const last = sh.getLastRow(); if (last < 2) return;
    const IC = arkIdCol_(sh), v = sh.getRange(2, 1, last - 1, Math.max(IC, 11)).getDisplayValues();
    v.forEach((r, i) => { if (!row && String(r[IC - 1] || '').trim() === sid) row = { tab: tab, row: i + 2, sh: sh, v: r, d: r }; }); });
  const lim = new Date(Date.now() - 3 * 864e5).toISOString(), seen = {};
  const all = arkQuery_('jobs', 'sheetId', 'EQUAL', sid).concat(arkQuery_('jobs', 'archived', 'EQUAL', false), arkQuery_('jobs', 'deliveredAt', 'GREATER_THAN_OR_EQUAL', lim))
    .filter(x => { if (seen[x.id]) return false; seen[x.id] = 1; const j = x.data || {}; if (j._sheet) return false;
      return j.sheetId === sid || (row && j.sheetKey === row.tab + '-' + row.row) || (ck(j.car) && (ck(j.car) === car || ck(j.car).indexOf(car) >= 0 || car.indexOf(ck(j.car)) >= 0) && !arkPlateNo_(j.plate)); });
  return { row: row, jobs: all };
}
function arkSplitCheck() {
  const f = arkSplitFind_(), out = [];
  out.push('■ 表の行（ID ' + ARK_SPLIT_SID + '）：' + (f.row ? f.row.tab + ' ' + f.row.row + '行目　車種G=' + f.row.v[6] + '　番号H=' + f.row.v[7] + '　入庫D=' + f.row.v[3] + '　内容I=' + String(f.row.v[8]).slice(0, 20) : '見つかりません'));
  out.push('■ 作業指示（' + f.jobs.length + '件）');
  f.jobs.forEach(x => { const j = x.data;
    out.push('・' + x.id + '　車種=' + j.car + '　番号=' + (j.plate || '') + '　依頼元=' + (j.outsrc || []).join('・') + '　入庫=' + (j.inDate || '') + '　納期=' + (j.dueDate || '') + '　内容=' + String(j.sheetWork || '').slice(0, 20) +
      '\n　　ID=' + (j.sheetId || '') + '　行=' + (j.sheetRow || '') + '　作成=' + String(j.createdAt || '').slice(0, 16) + (j.archived ? '　納車済=' + String(j.deliveredAt || '').slice(0, 16) : '　作業中') + (j.deleted ? '　削除' : '') + (j.driveUrl ? '　ドライブへ移動済' : '')); });
  console.log(out.join('\n')); return out.join('\n');
}
function arkSplitFix() {
  const f = arkSplitFind_(), sid = ARK_SPLIT_SID, log = [];
  if (!f.row) { console.log('表に ID ' + sid + ' の行が見つかりません。ARK_SPLIT_SID を確かめてください'); return; }
  const key = f.row.tab + '-' + f.row.row, iso = new Date().toISOString(), map = arkDrvMap_();
  // ① 納車済にした作業指示が、残っている車の行（ID・行）を持っていたら外す → 納車した車の記録として残す
  f.jobs.filter(x => x.data.archived && !x.data.deleted && (x.data.sheetId === sid || x.data.sheetKey === key)).forEach(x => {
    arkPatch_('jobs', x.id, { sheetId: '', sheetKey: '', sheetRow: '', updatedAt: iso, splitFix: '1128' }); log.push('納車済の作業指示 ' + x.id + ' から、表の行（' + f.row.tab + ' ' + f.row.row + '行目）のつながりを外しました');
    // ドライブの記録（作業指示書.html）のお客様名を直す
    if (ARK_SPLIT_CUST) try { const m = map[String(x.data.id || x.id)] || map[x.id]; if (m && m.f) { const dir = DriveApp.getFolderById(m.f); const it = dir.getFilesByName(ARK_HTML_NAME);
      if (it.hasNext()) { const hf = it.next(); const b = hf.getBlob().getDataAsString(); const e = String(ARK_SPLIT_CUST).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
        const nb = /<tr><th>お客様名<\/th><td>[^<]*<\/td><\/tr>/.test(b) ? b.replace(/<tr><th>お客様名<\/th><td>[^<]*<\/td><\/tr>/, '<tr><th>お客様名</th><td>' + e + '</td></tr>') : b;
        if (nb !== b) { hf.setContent(nb); log.push('ドライブの記録のお客様名を「' + ARK_SPLIT_CUST + '」に直しました'); } } } } catch (e) { log.push('ドライブの記録は直せませんでした：' + e); }
  });
  // ② 残っている車の作業指示（作業中）があるか。なければ、表の行から新しく作る
  const act = f.jobs.filter(x => !x.data.archived && !x.data.deleted && x.data.sheetId === sid);
  if (act.length) log.push('残っている車の作業指示はもうあります：' + act.map(x => x.id).join('、'));
  else {
    const sh = f.row.sh, row = f.row.row, IC = arkIdCol_(sh), rg = sh.getRange(row, 1, 1, Math.max(IC, 15)), v = rg.getValues()[0], d = rg.getDisplayValues()[0], now = new Date(), tz = 'Asia/Tokyo';
    const res = arkMakeJob_({ docId: 'job-' + sid + '-' + now.getTime().toString(36), kind: 'job', tab: f.row.tab, row: row, sid: sid, sh: sh, fresh: true,
      inDate: arkYmd_(v[3], d[3], now, tz) || '', due: arkYmd_(v[1], d[1], now, tz) || '', out: arkYmd_(v[2], d[2], now, tz) || '',
      car: String(d[6] || '').normalize('NFKC').trim(), num: String(d[7] || '').normalize('NFKC').trim(), work: String(d[8] || '').replace(/\s+/g, ' ').trim().slice(0, 80), cat: d[9] || '' });
    log.push('残っている車の作業指示を、表の行から作りました（' + res + '）');
  }
  console.log(log.join('\n')); return log.join('\n');
}
var ARK_DIAG_NO = '5460';
function arkDiagPlate() {
  const no = arkPlateNo_(ARK_DIAG_NO), out = ['■ 表の行（番号 ' + no + '）'];
  SpreadsheetApp.getActive().getSheets().forEach(sh => {
    const tab = sh.getName().trim(); if (!ARK_TAB.test(tab)) return;
    const last = sh.getLastRow(); if (last < 2) return;
    const IC = arkIdCol_(sh), v = sh.getRange(2, 1, last - 1, Math.max(IC, 11)).getDisplayValues();
    v.forEach((r, i) => { if (arkPlateNo_(r[7]) === no) out.push('・' + tab + ' ' + (i + 2) + '行目　納期B=' + r[1] + '　出庫C=' + r[2] + '　入庫D=' + r[3] + '　車種G=' + r[6] + '　番号H=' + r[7] + '　内容I=' + String(r[8]).slice(0, 20) + '　区分J=' + r[9] + '　ID=' + r[IC - 1]); });
  });
  out.push('■ 作業指示（番号 ' + no + '）');
  arkQuery_('jobs', 'archived', 'EQUAL', false).concat(arkQuery_('jobs', 'deliveredAt', 'GREATER_THAN_OR_EQUAL', new Date(Date.now() - 30 * 864e5).toISOString()))
    .filter(x => arkPlateNo_(x.data.plate) === no).forEach(x => { const j = x.data;
      out.push('・' + x.id + '　作成=' + String(j.createdAt || '').slice(0, 16) + '　作成者=' + String(j.by || '').split('@')[0] + ' ' + (j.dev || '') + (j.sync ? '（5分ごとの確認）' : '') + (j.fromSheet ? '（表から）' : '') +
        '\n　　車種=' + j.car + '　番号=' + j.plate + '　入庫=' + j.inDate + '　納期=' + j.dueDate + '　区分=' + (j.yCats || []).join('・') + '　行=' + (j.sheetRow || '') + '　ID=' + (j.sheetId || '') +
        (j.archived ? '　納車済=' + String(j.deliveredAt || '').slice(0, 16) + (j.autoDelivered ? '(' + j.autoDelivered + ')' : '') : '') + (j.deleted ? '　削除' : '')); });
  console.log(out.join('\n')); return out.join('\n');
}
/** 未対応の見積りの件数（ARK通知の「今日の状況」と同じ決まり：保存から3日〜30日・印なし・作業ボードに同じ番号の車がない。番号ごとに1件） */
function arkFollowCount_() {
  const ago = d => new Date(Date.now() - d * 864e5).toISOString(), lim = ago(3);
  const es = arkQuery_('estimates', 'savedAt', 'GREATER_THAN_OR_EQUAL', ago(30));
  const jobs = arkJobs_().map(x => x.data).concat(arkQuery_('jobs', 'createdAt', 'GREATER_THAN_OR_EQUAL', ago(35)).map(x => x.data).filter(j => !j._sheet && !j.deleted));
  const keys = {};
  es.forEach(x => {
    const e = x.data || {}; if (!e.savedAt || e.savedAt > lim || e.follow || e.deleted) return;
    const plate = e.plate || (e.customer && e.customer.plate) || '', no = arkPlateNo_(plate);
    const from = new Date(Date.parse(e.savedAt) - 864e5).toISOString();
    if (no && jobs.some(j => arkPlateNo_(j.plate) === no && (!j.archived || String(j.createdAt || '') >= from || String(j.deliveredAt || '') >= e.savedAt))) return;
    keys[no || ('id:' + x.id)] = true;
  });
  return Object.keys(keys).length;
}
/** 調べる用（Apps Script の画面で arkAuditDates を選んで ▶実行）：作業中の作業指示と表の行で、車種・番号・日付が違うものを実行ログに出す（直さない。お客様名は出さない） */
function arkAuditDates() {
  const tz = 'Asia/Tokyo', now = new Date(), byId = {}, out = [];
  SpreadsheetApp.getActive().getSheets().forEach(sh => {
    const tab = sh.getName().trim(); if (!ARK_TAB.test(tab)) return;
    const last = sh.getLastRow(); if (last < 2) return;
    const IC = arkIdCol_(sh), rg = sh.getRange(2, 1, last - 1, Math.max(IC, 11)), v = rg.getValues(), d = rg.getDisplayValues();
    for (let i = 0; i < d.length; i++) { const id = String(d[i][IC - 1] || '').trim(); if (!id) continue;
      byId[id] = { at: tab + ' ' + (i + 2) + '行目', car: d[i][6], no: d[i][7], due: arkYmd_(v[i][1], d[i][1], now, tz), out: arkYmd_(v[i][2], d[i][2], now, tz), inn: arkYmd_(v[i][3], d[i][3], now, tz) }; }
  });
  arkQuery_('jobs', 'archived', 'EQUAL', false).forEach(x => { const j = x.data; if (j._sheet || j.deleted) return;
    const r = j.sheetId && byId[j.sheetId];
    if (!r) { out.push('・表とつながっていない：' + [j.car, j.plate].filter(Boolean).join(' ') + '（入庫 ' + (j.inDate || '－') + '）' + (String(x.id).indexOf('wo-es-') === 0 ? '［見積りから］' : '')); return; }
    const df = [];
    if (!arkSameVehicle_(j.car, j.plate, r.car, r.no)) df.push('車 ' + [j.car, j.plate].join(' ') + ' ≠ 表 ' + [r.car, r.no].join(' '));
    if ((j.inDate || '') !== (r.inn || '')) df.push('入庫 ' + (j.inDate || '－') + ' ≠ 表 ' + (r.inn || '－'));
    if ((j.dueDate || '') !== (r.due || '') && r.due) df.push('納期 ' + (j.dueDate || '－') + ' ≠ 表 ' + r.due);
    if ((j.outDate || '') !== (r.out || '')) df.push('出庫予定 ' + (j.outDate || '－') + ' ≠ 表 ' + (r.out || '－'));
    if (df.length) out.push('・' + [j.car, j.plate].filter(Boolean).join(' ') + '（' + r.at + '）：' + df.join('／') + (String(x.id).indexOf('wo-es-') === 0 ? '［見積りから］' : ''));
  });
  const msg = out.length ? '表と違う作業指示 ' + out.length + '件\n' + out.join('\n') : '表と作業ボードは合っています';
  console.log(msg); return msg;
}
/** 1回だけ（Apps Script の画面で arkFixDates を選んで ▶実行）：作業中の作業指示を表に合わせ直す（11/12）
 *  ・入庫日・出庫予定日：表のとおり（表が空なら作業ボードも空。ただし「入庫済」にした車の入庫日は残す）
 *  ・納期：表に書いてあれば表のとおり（表が空なら作業ボードの納期は残す）
 *  ・表とつながっていない作業指示：番号（なければ車種）が同じ行が1つだけなら、その行につなぐ
 *  ・直した内容を実行ログに出す。お客様名は出さない */
function arkFixDates() {
  const lock = LockService.getScriptLock(); if (!lock.tryLock(25000)) { console.log('ほかの処理が動いています。少し待ってからもう一度'); return; }
  try {
    const tz = 'Asia/Tokyo', now = new Date(), byId = {}, rows = [], out = [];
    const nk = v => String(v || '').normalize('NFKC').toUpperCase().replace(/[\s\-‐－−・ー]/g, '');
    SpreadsheetApp.getActive().getSheets().forEach(sh => {
      const tab = sh.getName().trim(); if (!ARK_TAB.test(tab)) return;
      const last = sh.getLastRow(); if (last < 2) return;
      const IC = arkIdCol_(sh), rg = sh.getRange(2, 1, last - 1, Math.max(IC, 11)), v = rg.getValues(), d = rg.getDisplayValues();
      for (let i = 0; i < d.length; i++) {
        if (/^\s*20\d\d\s*$/.test(String(d[i][1]).normalize('NFKC'))) break;
        if (!d[i][6] && !d[i][7]) continue;
        const r = { tab: tab, row: i + 2, sh: sh, IC: IC, sid: String(d[i][IC - 1] || '').trim(), model: String(d[i][6] || '').normalize('NFKC').trim(), plate: String(d[i][7] || '').normalize('NFKC').trim(),
          work: String(d[i][8] || '').replace(/\s+/g, ' ').trim().slice(0, 80), cat: d[i][9] || '',
          dueYmd: arkYmd_(v[i][1], d[i][1], now, tz), outYmd: arkYmd_(v[i][2], d[i][2], now, tz), inYmd: arkYmd_(v[i][3], d[i][3], now, tz) };
        rows.push(r); if (r.sid) byId[r.sid] = r;
      }
    });
    const jobs = arkQuery_('jobs', 'archived', 'EQUAL', false).filter(x => !x.data._sheet && !x.data.deleted);
    const claimed = {}; jobs.forEach(x => { if (x.data.sheetId && byId[x.data.sheetId]) claimed[x.data.sheetId] = x.id; });
    jobs.forEach(x => {
      const j = x.data, name = [j.car, j.plate].filter(Boolean).join(' ') || '（車種・番号なし）';
      let r = j.sheetId && byId[j.sheetId], p = {}, rm = [], note = [];
      if (!r) {
        const no = arkPlateNo_(j.plate), c = nk(j.car);
        let cand = rows.filter(q => !(q.sid && claimed[q.sid]) && (q.outYmd ? q.outYmd >= Utilities.formatDate(now, tz, 'yyyy-MM-dd') : true));
        cand = no ? cand.filter(q => arkPlateNo_(q.plate) === no && arkSameCar_(j.car, q.model)) : cand.filter(q => c && nk(q.model) === c && !arkPlateNo_(q.plate));
        if (cand.length !== 1) { out.push('・' + name + '：表の行が' + (cand.length ? cand.length + 'つあって決められません' : '見つかりません') + '（そのまま）'); return; }
        r = cand[0];
        if (!r.sid) { r.sid = arkNewId_(); r.sh.getRange(r.row, r.IC).setValue(r.sid); byId[r.sid] = r; }
        claimed[r.sid] = x.id; p.sheetId = r.sid; p.sheetKey = r.tab + '-' + r.row; p.sheetRow = r.tab + ' ' + r.row + '行目'; note.push('表の ' + r.tab + ' ' + r.row + '行目につないだ');
      }
      if ((j.inDate || '') !== (r.inYmd || '')) { if (r.inYmd) { p.inDate = r.inYmd; note.push('入庫 ' + (j.inDate || '－') + '→' + r.inYmd); } else if (!j.inChecked) { rm.push('inDate'); note.push('入庫 ' + j.inDate + '→空'); } }
      if ((j.outDate || '') !== (r.outYmd || '')) { if (r.outYmd) p.outDate = r.outYmd; else rm.push('outDate'); note.push('出庫予定 ' + (j.outDate || '－') + '→' + (r.outYmd || '空')); }
      if (r.dueYmd && r.dueYmd !== j.dueDate) { p.dueDate = r.dueYmd; note.push('納期 ' + (j.dueDate || '－') + '→' + r.dueYmd); }
      if (!note.length) return;
      p.sheetSnap = arkSnap_(r); p.updatedAt = new Date().toISOString();
      arkPatch_('jobs', x.id, p, rm);
      out.push('・' + name + '（' + r.tab + ' ' + r.row + '行目）：' + note.join('／'));
    });
    const msg = out.length ? '表に合わせました ' + out.length + '件\n' + out.join('\n') : '直すところはありませんでした';
    console.log(msg); return msg;
  } finally { lock.releaseLock(); }
}
function arkWriterWatch(manual) {
  const props = PropertiesService.getScriptProperties();
  const bot = String(props.getProperty('ARK_EMAIL') || '').toLowerCase();
  let known = arkKnown_(); const first = !known;
  const since = first ? new Date(Date.now() - 7 * 864e5) : new Date(props.getProperty('ARK_WRITER_LAST') || (Date.now() - 2 * 3600e3));
  const now = new Date(), seen = {};
  ARK_WATCH_COLS.forEach(col => {
    let list = []; try { list = arkQuery_(col, 'at', 'GREATER_THAN_OR_EQUAL', since); } catch (e) { return; }
    list.forEach(x => { const b = String(x.data.by || '').trim().toLowerCase(); if (!b || b === 'gas' || b === bot || !/@/.test(b)) return; (seen[b] = seen[b] || {}); seen[b][col] = (seen[b][col] || 0) + 1; });
  });
  props.setProperty('ARK_WRITER_LAST', now.toISOString());
  if (first) {
    known = Object.keys(seen).sort();
    props.setProperty('ARK_KNOWN', JSON.stringify(known));
    arkComment_('🔐 知らないアカウントの見張りを始めました。知っているアカウント（' + known.length + '件）：' + known.map(x => x.split('@')[0]).join('、') + '。これ以外のアカウントが書き込んだら、ここで知らせます');
    return '知っているアカウントとして ' + known.length + '件 を登録しました：\n' + known.join('\n');
  }
  const unk = Object.keys(seen).filter(b => known.indexOf(b) < 0);
  if (!unk.length) return '知らないアカウントからの書き込みはありません（' + Utilities.formatDate(since, 'Asia/Tokyo', 'M/d HH:mm') + ' から）';
  let sent = {}; try { sent = JSON.parse(props.getProperty('ARK_WRITER_SENT') || '{}'); } catch (e) { sent = {}; }
  const today = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd'); const nsent = {};
  Object.keys(sent).forEach(k => { if (sent[k] === today) nsent[k] = today; });
  const what = { jobs: '作業指示', loaner: '代車', photos: '写真', daily: '入庫予定', comments: 'ARK通知', yard: '配置図', estimates: '見積り', models: '車種', colors: 'カラー' };
  let told = 0;
  unk.forEach(b => {
    if (nsent[b]) return; nsent[b] = today; told++;
    arkComment_('⚠ 知らないアカウント「' + b + '」が書き込みました（' + Object.keys(seen[b]).map(c => (what[c] || c) + ' ' + seen[b][c] + '件').join('・') + '）。心当たりがなければ、Firebase の Authentication でこのアカウントを無効にしてください');
  });
  props.setProperty('ARK_WRITER_SENT', JSON.stringify(nsent));
  return '知らないアカウント：' + unk.join('、') + (told ? '（ARK通知で知らせました）' : '（今日はもうARK通知で知らせています）');
}
/** メニュー：知っているアカウントを見る・足す・外す */
function arkKnownEdit() {
  const ui = SpreadsheetApp.getUi(), props = PropertiesService.getScriptProperties();
  const known = arkKnown_() || [];
  const r = ui.prompt('知っているアカウント（' + known.length + '件）',
    (known.join('\n') || '（まだありません。1時間ごとの確認の最初の1回で登録されます）') +
    '\n\n足すとき：メールアドレスを入れて OK\n外すとき：「-」を付けて入れて OK（例：-abc@gmail.com）\n見るだけ：空のまま OK',
    ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const v = r.getResponseText().trim().toLowerCase(); if (!v) return;
  const rm = v.charAt(0) === '-', em = rm ? v.slice(1).trim() : v;
  if (!/^[^@\s]+@[^@\s]+$/.test(em)) { ui.alert('メールアドレスの形ではありません'); return; }
  const next = rm ? known.filter(x => x !== em) : (known.indexOf(em) < 0 ? known.concat([em]).sort() : known);
  props.setProperty('ARK_KNOWN', JSON.stringify(next));
  ui.alert(rm ? '外しました' : '足しました', em + '\n（今は ' + next.length + '件）', ui.ButtonSet.OK);
}

/* =====================================================================
 * プッシュ通知（11/9）
 *  ・作業ボード・見積りツール・ARK通知が、大事な変化を comments に push:'wait' で残す（通知の台帳）
 *  ・1分ごと（arkPushSweep）に push:'wait' を探して、登録した全部の端末（daily/pushtok-…）へ Firebase Cloud Messaging で送り、push:'done' にする
 *  ・送った端末（dev が同じ）には送らない。test の通知（to）は、その端末だけに送る
 *  ・送れなかったときは push:'err'（ARK通知に赤い注意が出る）。届かなくなった端末の登録は消す
 *  ・必要な許可：appsscript.json の oauthScopes に https://www.googleapis.com/auth/firebase.messaging
 * ===================================================================== */
var ARK_FCM_URL = 'https://fcm.googleapis.com/v1/projects/ark-share-31734/messages:send';
function arkPushTokens_() {
  const c = CacheService.getScriptCache(), k = 'ark_push_toks', hit = c.get(k);
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  const L = arkQuery_('daily', 'kind', 'EQUAL', 'pushtok').map(x => ({ id: x.id, token: String(x.data.token || ''), dev: String(x.data.dev || ''), name: String(x.data.name || '') })).filter(x => x.token);
  c.put(k, JSON.stringify(L), 300); return L;
}
function arkFcmSend_(token, m) {
  const body = { message: { token: token, data: { title: String(m.title || 'ARK通知').slice(0, 120), body: String(m.body || '').slice(0, 400), tag: String(m.tag || ''), url: String(m.url || './hub.html') },
    webpush: { headers: { Urgency: 'high', TTL: '86400' } } } };
  const r = UrlFetchApp.fetch(ARK_FCM_URL, { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, payload: JSON.stringify(body), muteHttpExceptions: true });
  const code = r.getResponseCode(); if (code === 200) return { ok: true };
  const t = r.getContentText();
  return { ok: false, gone: code === 404 || /UNREGISTERED|NOT_FOUND|registration-token-not-registered|INVALID_ARGUMENT/.test(t) && !/PERMISSION|UNAUTHENTICATED/.test(t), err: code + ' ' + t.slice(0, 160) };
}
function arkPushMsg_(v) {
  if (v.kind === 'ev') return { title: (v.ic ? v.ic + ' ' : '') + String(v.t || 'ARK通知'), body: [v.d, v.by ? String(v.by).split('@')[0] : ''].filter(Boolean).join(' ・ '), tag: '', url: v.jid ? './hub.html' : './hub.html' };
  return { title: '💬 コメント', body: String(v.text || '') + (v.by && v.by !== 'gas' ? ' ・ ' + String(v.by).split('@')[0] : ''), tag: '', url: './hub.html' };
}
function arkPushSweep() {
  const lock = LockService.getUserLock(); if (!lock.tryLock(2000)) return;   // プッシュ通知は別の鍵（書いたときの処理・5分ごとの確認を待たせない）
  try {
    const list = arkQuery_('comments', 'push', 'EQUAL', 'wait'); if (!list.length) return;
    list.sort((a, b) => String(a.data.ts || '') < String(b.data.ts || '') ? -1 : 1);
    let toks = arkPushTokens_(); const gone = {}, t0 = Date.now();
    for (const x of list.slice(0, 30)) {
      if (Date.now() - t0 > 40000) break;
      const v = x.data || {};
      if (v.notBefore && Date.parse(v.notBefore) > Date.now()) continue;   // 追加入庫：書き終わるまで待ってから1回だけ送る（11/17）
      const m = arkPushMsg_(v); let ok = 0, ng = 0, err = '';
      for (const t of toks) {
        if (gone[t.id]) continue;
        if (v.to ? t.dev !== v.to : (v.dev && t.dev === v.dev)) continue;   // 試し（to）はその端末だけ。ふだんは送った端末には送らない
        let r; try { r = arkFcmSend_(t.token, m); } catch (e) { r = { ok: false, err: String(e && e.message || e) }; }
        if (r.ok) ok++; else if (r.gone) { gone[t.id] = true; try { arkDelDoc_('daily', t.id); } catch (e) {} } else { ng++; err = r.err; }
      }
      const st = ng && !ok ? 'err' : 'done';
      arkPatch_('comments', x.id, { push: st, pushAt: new Date().toISOString(), pushN: ok, pushErr: st === 'err' ? String(err).slice(0, 200) : '' });
      if (st === 'err') PropertiesService.getScriptProperties().setProperty('ARK_PUSH_ERR', new Date().toISOString() + ' ' + String(err).slice(0, 300));
    }
    if (Object.keys(gone).length) CacheService.getScriptCache().remove('ark_push_toks');
  } catch (e) { console.error('ARK通知（プッシュ通知）', e); }
  finally { lock.releaseLock(); }
}
/** プッシュ通知の準備（Apps Script の画面で arkPushSetupNow を選んで ▶実行）：1分ごとの見回りを入れて、登録した端末の数を出す */
function arkPushSetupNow() {
  // 送る許可（Firebase Cloud Messaging）が、承認の画面でチェックされているか確かめる。無ければ承認の画面を出す
  var FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
  try { if (ScriptApp.requireScopes) ScriptApp.requireScopes(ScriptApp.AuthMode.FULL, [FCM_SCOPE]); } catch (e) { console.log('承認の画面：' + e); }
  var granted = '';
  try { granted = JSON.parse(UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(ScriptApp.getOAuthToken()), { muteHttpExceptions: true }).getContentText()).scope || ''; } catch (e) {}
  console.log('もらっている許可：\n' + granted.split(' ').map(function (x) { return '・' + x.replace('https://www.googleapis.com/auth/', ''); }).join('\n') +
    (granted.indexOf(FCM_SCOPE) < 0 ? '\n→ firebase.messaging がありません。承認の画面で「すべて選択」にチェックを入れてから「続行」を押してください' : '\n→ firebase.messaging あり'));
  ScriptApp.getProjectTriggers().forEach(t => { if (t.getHandlerFunction() === 'arkPushSweep') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('arkPushSweep').timeBased().everyMinutes(1).create();
  const toks = arkQuery_('daily', 'kind', 'EQUAL', 'pushtok');
  // 送る許可の確認（端末がなくても、Googleの返事で許可があるか分かる）
  const r = arkFcmSend_('dummy-token-for-check', { title: 'check', body: '' });
  const auth = /PERMISSION|UNAUTHENTICATED|403|401/.test(String(r.err || '')) ? '✗ 送る許可がありません：' + r.err : '✓ 送る許可あり';
  const msg = '1分ごとの見回りを入れました。\n' + auth + '\n登録した端末：' + toks.length + '台\n' + toks.map(x => '・' + (x.data.name || '') + '　' + String(x.data.by || '').split('@')[0] + '　' + String(x.data.last || '').slice(0, 10)).join('\n');
  console.log(msg);   // 結果は実行ログに出す（窓は出さない：Apps Script の画面から実行すると、窓がスプレッドシート側で待ち続けて時間切れになるため）
  return msg;
}
