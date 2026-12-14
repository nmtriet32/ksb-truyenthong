/**
 * KSB Dashboard – cầu nối dữ liệu real-time từ Google Sheet "Kế hoạch truyền thông 2027".
 *
 * Cách dùng (làm 1 lần, khoảng 5 phút) – xem README.md mục 2:
 *   1. Mở Sheet → Tiện ích mở rộng → Apps Script → dán toàn bộ file này vào Code.gs.
 *   2. TOKEN để trống (dữ liệu công khai vốn đã công khai trên GitHub).
 *   3. Đặt mật khẩu lãnh đạo (mục Ngân sách và nút Duyệt): Cài đặt dự án → Thuộc tính tập lệnh → thêm
 *      BUDGET_PASSWORD = <mật khẩu>. Mật khẩu chỉ nằm ở đó, KHÔNG nằm trong code hay trên GitHub.
 *   4. Triển khai → Tùy chọn triển khai mới → Ứng dụng web
 *        Thực thi dưới dạng: Tôi | Người có quyền truy cập: Bất kỳ ai
 *   5. Sao chép URL /exec, dán vào assets/js/config.js (APPS_SCRIPT_URL).
 *
 * Dữ liệu trả ra trang chia hai lớp:
 *   - Công khai: mọi tab, trừ tab NS… và CP…; cột/mục ngân sách trong các tab khác bị xóa trắng.
 *   - Ngân sách: chỉ trả qua POST {action:'data', pw} khi đúng mật khẩu. Sai quá 10 lần/giờ thì tạm khóa.
 */

const SPREADSHEET_ID = '1qX3GrI2wOGJoLNst-PwfANLG6QQKoHtFkR08Sf9uc4U';
const TOKEN = '';   // để trống: lớp công khai vốn đã công khai trên GitHub; ngân sách và nút duyệt được bảo vệ bằng mật khẩu lãnh đạo

// Các tab KHÔNG gửi ra trang trong bất kỳ trường hợp nào.
const SKIP_SHEETS = [];
// Cột bị xóa trắng kể cả khi đã mở khóa (số điện thoại người liên hệ). Cột tính từ 0.
const MASK_COLUMNS = { 'CP 2026 · Dữ liệu gốc': [13] };

// Quy tắc nhận diện ngân sách (khớp với công cụ tạo bản chụp)
const PRIVATE_SHEET = /^(NS|CP)(\s|$)/;
const MONEY_HEAD = /ngân sách|thành tiền|đơn giá|vnđ|chi phí \(|số tiền/i;
const MONEY_SECTION = /^\d+\.\s*NGÂN SÁCH/i;
const LOCK = 'Nội dung thuộc mục Ngân sách (cần mật khẩu)';

// File Google Docs chứa bài của từng fanpage. Mỗi bài một tab, tên tab bắt đầu bằng "dd/mm" (vd "24/11 - Kiến thức...").
// Trang đọc danh sách tab mỗi lần làm mới → tạo tab mới trong Docs là trang tự có link + hiện bài.
const CONTENT_DOCS = { ksb: '1PXvQoIZ8M399ZmQ98XcdSGLK59IzwWZbs0c9Xl_MO3w', dc: '1ix96yVKnZ5FAQOnjVHPu9og4FkqUAJs3SVprnmHT5nw' };

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (TOKEN && p.token !== TOKEN) return json_({ error: 'unauthorized', message: 'Sai hoặc thiếu token.' });
  return json_(buildData_(false));   // GET chỉ trả lớp công khai; ngân sách lấy bằng POST kèm mật khẩu
}

/** Đọc toàn bộ Sheet. withBudget = true thì kèm lớp ngân sách trong trường private. */
function buildData_(withBudget) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheets = {}, priv = {};
  ss.getSheets().forEach(function (sh) {
    const name = sh.getName();
    if (SKIP_SHEETS.indexOf(name) !== -1) return;
    const lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
    let values = (!lastRow || !lastCol) ? [] : sh.getRange(1, 1, lastRow, lastCol).getDisplayValues();
    (MASK_COLUMNS[name] || []).forEach(function (c) {
      values.forEach(function (r, i) { if (i >= 4 && c < r.length) r[c] = ''; });
    });
    values = trim_(values);
    if (PRIVATE_SHEET.test(name)) { if (withBudget) priv[name] = values; return; }
    const pub = publicCopy_(values);
    sheets[name] = pub.rows;
    if (withBudget && pub.changed) priv[name] = values;
  });
  const out = { source: 'live', title: ss.getName(), updated: new Date().toISOString(), sheets: sheets, docs: docTabs_() };
  if (withBudget) out.private = priv;
  return out;
}

/** Bản công khai của một tab: xóa trắng cột tiền, mục NGÂN SÁCH, dòng rà soát nhóm Ngân sách. */
function publicCopy_(values) {
  const rows = values.map(function (r) { return r.slice(); });
  let changed = false;
  rows.forEach(function (r, i) {
    r.forEach(function (c, j) {
      const t = String(c);
      if (t.length < 40 && MONEY_HEAD.test(t)) {
        for (let k = i + 1; k < rows.length; k++) if (j < rows[k].length && String(rows[k][j]).trim()) { rows[k][j] = ''; changed = true; }
      }
    });
  });
  rows.forEach(function (r, i) {
    if (r.length && MONEY_SECTION.test(String(r[0]).trim())) {
      for (let k = i + 1; k < rows.length && rows[k].some(function (c) { return String(c).trim(); }); k++) { rows[k] = [rows[k][0], LOCK]; changed = true; }
    }
  });
  rows.forEach(function (r) {
    if (r.length > 2 && String(r[1]).trim() === 'Ngân sách') { r[2] = LOCK; if (r.length > 3) r[3] = ''; if (r.length > 4) r[4] = ''; changed = true; }
  });
  return { rows: rows, changed: changed };
}

function checkPassword_(pw) {
  const cache = CacheService.getScriptCache();
  const fails = +(cache.get('pw_fails') || 0);
  if (fails >= 10) return { ok: false, message: 'Nhập sai quá nhiều lần, thử lại sau 1 giờ.' };
  const real = PropertiesService.getScriptProperties().getProperty('BUDGET_PASSWORD');
  if (!real) return { ok: false, message: 'Chưa đặt mật khẩu Ngân sách (chạy hàm datMatKhauNganSach).' };
  if (pw === real) return { ok: true };
  cache.put('pw_fails', String(fails + 1), 3600);
  return { ok: false, message: 'Sai mật khẩu.' };
}

/** Chạy 1 lần để đặt (hoặc đổi) mật khẩu mục Ngân sách. Sửa chuỗi bên dưới trước khi chạy, chạy xong có thể xóa chuỗi đi. */
function datMatKhauNganSach() {
  const MAT_KHAU = 'NHAP-MAT-KHAU-O-DAY';
  PropertiesService.getScriptProperties().setProperty('BUDGET_PASSWORD', MAT_KHAU);
  Logger.log('Đã lưu mật khẩu mục Ngân sách.');
}

/** Lãnh đạo bấm Duyệt / Cần sửa trên trang Nội dung → ghi vào tab "Duyệt nội dung". Cần mật khẩu lãnh đạo. */
const APPROVAL_SHEET = 'Duyệt nội dung';
const APPROVAL_STATES = ['', 'Đã duyệt', 'Cần sửa'];
function doPost(e) {
  let p = {};
  try { p = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return json_({ error: 'bad_request', message: 'Dữ liệu gửi lên không đọc được.' }); }
  if (TOKEN && p.token !== TOKEN) return json_({ error: 'unauthorized', message: 'Sai hoặc thiếu token.' });
  if (p.action === 'writer') return setWriter_(p);
  if (p.action === 'meta') return setMeta_(p);
  const chk = checkPassword_(p.pw || '');
  if (!chk.ok) return json_({ error: 'bad_password', message: chk.message });
  if (p.action === 'data') return json_(buildData_(true));
  if (p.action !== 'approve') return json_({ error: 'bad_request', message: 'Thao tác không hợp lệ.' });
  if (APPROVAL_STATES.indexOf(p.status) === -1 || !p.key) return json_({ error: 'bad_request', message: 'Trạng thái không hợp lệ.' });
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const sh = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(APPROVAL_SHEET);
    if (!sh) return json_({ error: 'no_sheet', message: 'Chưa có tab ' + APPROVAL_SHEET });
    const tz = Session.getScriptTimeZone() || 'Asia/Ho_Chi_Minh';
    const at = Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm');
    const pageName = { ksb: 'Fanpage KSB', dc: 'Fanpage KCN Đất Cuốc' }[p.page] || p.page;
    const row = [pageName, String(p.date || ''), String(p.stt || ''), String(p.title || ''), p.status, at, '', p.key];
    const last = sh.getLastRow();
    const keys = last > 4 ? sh.getRange(5, 8, last - 4, 1).getDisplayValues().map(function (r) { return r[0]; }) : [];
    const i = keys.indexOf(p.key);
    if (i >= 0) {
      const note = sh.getRange(5 + i, 7).getValue(); row[6] = note;
      sh.getRange(5 + i, 1, 1, 8).setNumberFormat('@').setValues([row]);
    } else {
      const free = keys.indexOf('') >= 0 ? keys.indexOf('') : keys.length;
      sh.getRange(5 + free, 1, 1, 8).setNumberFormat('@').setValues([row]);
    }
    return json_({ ok: true, at: at });
  } finally { lock.releaseLock(); }
}

/** Chọn người viết cho một bài (không cần mật khẩu; chỉ nhận tên có trong cột K "Danh sách người viết"). */
function setWriter_(p) {
  if (!p.key) return json_({ error: 'bad_request', message: 'Thiếu khóa bài.' });
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const sh = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(APPROVAL_SHEET);
    if (!sh) return json_({ error: 'no_sheet', message: 'Chưa có tab ' + APPROVAL_SHEET });
    const last = sh.getLastRow();
    const names = last > 4 ? sh.getRange(5, 11, last - 4, 1).getDisplayValues().map(function (r) { return r[0].trim(); }).filter(String) : [];
    const writer = String(p.writer || '').trim();
    if (writer && names.indexOf(writer) === -1) return json_({ error: 'bad_request', message: 'Tên người viết không có trong danh sách (cột K).' });
    const keys = last > 4 ? sh.getRange(5, 8, last - 4, 1).getDisplayValues().map(function (r) { return r[0]; }) : [];
    let i = keys.indexOf(p.key);
    if (i === -1) {
      i = keys.indexOf('') >= 0 ? keys.indexOf('') : keys.length;
      const pageName = { ksb: 'Fanpage KSB', dc: 'Fanpage KCN Đất Cuốc' }[p.page] || p.page;
      sh.getRange(5 + i, 1, 1, 4).setNumberFormat('@').setValues([[pageName, String(p.date || ''), String(p.stt || ''), String(p.title || '')]]);
      sh.getRange(5 + i, 8).setNumberFormat('@').setValue(p.key);
    }
    sh.getRange(5 + i, 9).setNumberFormat('@').setValue(writer);
    return json_({ ok: true });
  } finally { lock.releaseLock(); }
}

/**
 * Chọn Trụ cột / Định dạng cho một bài trên lịch Nội dung (không cần mật khẩu, như chọn người viết).
 * Sheet là bộ khung: chỉ nhận giá trị đã có trong cột đó ở các tab "Lịch bài …" của page.
 * Bài đã có dòng trong Sheet → sửa ô. Bài mới chỉ có tab Docs → thêm dòng vào tab lịch đúng tháng (STT nối tiếp),
 * đồng thời đổi khóa duyệt/người viết từ "page|ngày|doc" sang khóa mới.
 */
const CONTENT_TABS = { ksb: 'Lịch bài KSB', dc: 'Lịch bài Đất Cuốc' };
const META_FIELDS = ['Trụ cột', 'Định dạng'];
function setMeta_(p) {
  const prefix = CONTENT_TABS[p.page];
  if (!prefix || META_FIELDS.indexOf(p.field) === -1 || !/^\d{2}\/\d{2}\/\d{4}$/.test(String(p.date || ''))) return json_({ error: 'bad_request', message: 'Thiếu page, ngày hoặc cột.' });
  const value = String(p.value || '').trim();
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    const tabs = ss.getSheets().filter(function (sh) { return sh.getName().indexOf(prefix) === 0; }).map(function (sh) {
      const v = sh.getDataRange().getDisplayValues();
      const h = v.findIndex(function (r) { return String(r[0]).trim() === 'STT' && String(r[1]).trim() === 'Ngày đăng'; });
      return { sh: sh, v: v, h: h, head: h >= 0 ? v[h].map(function (c) { return String(c).trim(); }) : [] };
    }).filter(function (t) { return t.h >= 0; });
    if (!tabs.length) return json_({ error: 'no_sheet', message: 'Chưa có tab ' + prefix + '…' });
    const opts = {}; let hit = null;
    tabs.forEach(function (t) {
      const c = t.head.indexOf(p.field);
      for (let i = t.h + 1; i < t.v.length; i++) {
        if (!/^\d+$/.test(String(t.v[i][0]).trim())) continue;
        if (c >= 0 && String(t.v[i][c]).trim()) opts[String(t.v[i][c]).trim()] = 1;
        if (!hit && String(t.v[i][1]).trim() === p.date) hit = { t: t, row: i + 1 };
      }
    });
    if (value && !opts[value]) return json_({ error: 'bad_request', message: '"' + value + '" chưa có trong cột ' + p.field + ' của Sheet.' });
    if (hit) {
      const c = hit.t.head.indexOf(p.field); if (c < 0) return json_({ error: 'no_column', message: 'Tab ' + hit.t.sh.getName() + ' chưa có cột ' + p.field });
      hit.t.sh.getRange(hit.row, c + 1).setValue(value);
      return json_({ ok: true });
    }
    // Bài mới từ Docs: thêm dòng vào tab có bài cùng tháng, không có thì tab có bài mới nhất
    const d = p.date.split('/').map(Number), when = new Date(d[2], d[1] - 1, d[0]);
    const rowsOf = function (t) { const out = []; for (let i = t.h + 1; i < t.v.length; i++) { const r = t.v[i]; const m = String(r[1]).match(/^(\d{2})\/(\d{2})\/(\d{4})$/); if (/^\d+$/.test(String(r[0]).trim()) && m) out.push({ row: i + 1, stt: +r[0], date: new Date(+m[3], +m[2] - 1, +m[1]) }); } return out; };
    let t = tabs.find(function (x) { return rowsOf(x).some(function (r) { return r.date.getFullYear() === when.getFullYear() && r.date.getMonth() === when.getMonth(); }); });
    if (!t) t = tabs.slice().sort(function (a, b) { const la = rowsOf(a).pop(), lb = rowsOf(b).pop(); return (lb ? +lb.date : 0) - (la ? +la.date : 0); })[0];
    const rs = rowsOf(t), stt = rs.reduce(function (m, r) { return Math.max(m, r.stt); }, 0) + 1;
    const before = rs.filter(function (r) { return r.date <= when; }).pop() || rs[rs.length - 1];
    const sh = t.sh, at = before ? before.row : t.h + 1;
    sh.insertRowAfter(at);
    const nr = at + 1, nc = t.head.length;
    if (before) { // giữ công thức (vd Hạn duyệt xong tự tính) và kiểu ngày của dòng trên
      const f = sh.getRange(at, 1, 1, nc).getFormulasR1C1()[0];
      f.forEach(function (x, j) { if (x) sh.getRange(nr, j + 1).setFormulaR1C1(x); });
    }
    const set = function (name, val) { const c = t.head.indexOf(name); if (c >= 0) sh.getRange(nr, c + 1).setValue(val); };
    const dateCell = sh.getRange(nr, 2), prevDate = before ? sh.getRange(at, 2).getValue() : '';
    if (prevDate instanceof Date) { dateCell.setNumberFormat(sh.getRange(at, 2).getNumberFormat()).setValue(when); } else { dateCell.setNumberFormat('@').setValue(p.date); }
    sh.getRange(nr, 1).setValue(stt);
    set('Thứ', ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][when.getDay()]);
    set('Tháng', 'T' + (when.getMonth() + 1));
    set(p.field, value);
    set('Tiêu đề / chủ đề', String(p.title || ''));
    set('Trạng thái', 'Chờ duyệt');
    set('Link bài / ghi chú', 'Bài viết: ' + p.date.slice(0, 5) + ' - ' + String(p.title || '') + '\nDòng tự thêm từ dashboard khi chọn ' + p.field + '.');
    const newKey = p.page + '|' + p.date + '|' + stt;
    const ap = ss.getSheetByName(APPROVAL_SHEET);
    if (ap && p.key && ap.getLastRow() > 4) {
      const keys = ap.getRange(5, 8, ap.getLastRow() - 4, 1).getDisplayValues();
      keys.forEach(function (r, i) { if (r[0] === p.key) { ap.getRange(5 + i, 3).setNumberFormat('@').setValue(String(stt)); ap.getRange(5 + i, 8).setNumberFormat('@').setValue(newKey); } });
    }
    return json_({ ok: true, added: sh.getName(), key: newKey });
  } finally { lock.releaseLock(); }
}

/** Danh sách tab bài viết trong từng file Docs: { ksb: [{d:'24/11', t:'tên bài', id:'t.xxx'}], dc: [...] }. Lỗi thì bỏ qua page đó. */
function docTabs_() {
  const out = {};
  Object.keys(CONTENT_DOCS).forEach(function (page) {
    try {
      const list = [];
      const walk = function (tabs) {
        tabs.forEach(function (tb) {
          const m = String(tb.getTitle()).trim().match(/^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-]\d{2,4})?\s*[-–—:|]?\s*(.*)$/);
          if (m) list.push({ d: ('0' + m[1]).slice(-2) + '/' + ('0' + m[2]).slice(-2), t: m[3].trim(), id: tb.getId() });
          walk(tb.getChildTabs());
        });
      };
      walk(DocumentApp.openById(CONTENT_DOCS[page]).getTabs());
      out[page] = list;
    } catch (err) { (out.loi = out.loi || {})[page] = String(err && err.message || err); /* trang dùng link trong data/content-docs.js */ }
  });
  return out;
}

/** Bỏ ô trống ở cuối mỗi dòng và các dòng trống ở cuối bảng. */
function trim_(rows) {
  const out = rows.map(function (r) {
    let n = r.length;
    while (n > 0 && String(r[n - 1]).trim() === '') n--;
    return r.slice(0, n);
  });
  while (out.length && out[out.length - 1].length === 0) out.pop();
  return out;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Chạy hàm này trong trình soạn thảo để kiểm tra trước khi triển khai. */
function testDoGet() {
  Logger.log('Công khai: ' + Object.keys(buildData_(false).sheets).length + ' tab');
  Logger.log('Ngân sách: ' + Object.keys(buildData_(true).private).length + ' tab');
  Logger.log('Tab Docs: ' + JSON.stringify(docTabs_()));
}
