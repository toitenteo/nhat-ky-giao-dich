/**
 * TradeLog — Google Apps Script Backend (Delta Sync + Batch Write)
 * ============================================================================
 * Kiến trúc tối ưu tốc độ (tránh giới hạn 6 phút của Apps Script):
 * - Delta Sync: Chỉ nhận và trả về các bản ghi thay đổi (updatedAt > since).
 * - Batch Append: Lệnh mới ghi thẳng 1 lần xuống cuối bảng bằng setValues().
 * - 2-Column Index: Khi sửa/xóa, chỉ đọc 2 cột A:B (id, updatedAt) để tra O(1).
 * - Soft Delete: Không xóa dòng vật lý (đánh dấu deleted = 1) để đồng bộ đa thiết bị.
 * - LockService: Khóa ngắn khi ghi để PC & điện thoại sync đồng thời không xung đột.
 * - Backtest_Summary: Hoàn toàn dùng công thức gốc của Google Sheets (không ghi đè).
 *
 * CÁCH CÀI ĐẶT:
 * 1. Mở Google Sheet "TradeLog — Database & Backtest" -> Tiện ích mở rộng -> Apps Script.
 * 2. Dán toàn bộ code này vào file Code.gs.
 * 3. Đổi DEFAULT_API_SECRET bên dưới (hoặc thêm Script Property tên "API_SECRET").
 * 4. (Tùy chọn) Chạy hàm setupDatabase() một lần để kiểm tra/tạo đủ 4 tab & công thức.
 * 5. Triển khai -> Triển khai mới -> Ứng dụng web:
 *    - Thực thi với tư cách: Tôi (Me)
 *    - Ai có quyền truy cập: Bất kỳ ai (Anyone)
 * 6. Dán Web App URL và Secret Token vào tab Cài đặt của app TradeLog.
 */

const DEFAULT_API_SECRET = 'THAY_MA_BI_MAT_CUA_BAN';

const SHEET_NAMES = {
  SESSIONS: 'Sessions',
  TRADES: 'Trades',
  INSTRUMENTS: 'Instruments',
  SUMMARY: 'Backtest_Summary'
};

const HEADERS = {
  Sessions: [
    'id', 'updatedAt', 'deleted', 'mode', 'name', 'marketType', 'symbol', 'timeframe',
    'systemName', 'version', 'testNumber', 'marketCondition', 'currency',
    'initialCapital', 'defaultRiskPct', 'compounding', 'tradingPlan', 'systemNotes'
  ],
  Trades: [
    'id', 'updatedAt', 'deleted', 'sessionId', 'mode', 'openDate', 'openTime', 'closeDateTime',
    'symbol', 'marketType', 'direction', 'status', 'timeframe',
    'entryPrice', 'exitPrice', 'sl', 'tp',
    'pipsRisk', 'pipsTarget', 'pipsResult', 'riskPct', 'rMultiple',
    'size', 'fees', 'pnl', 'runningBalance', 'outcome', 'cumWinRate',
    'strategy', 'session', 'emotion', 'plan', 'notes'
  ],
  Instruments: [
    'id', 'updatedAt', 'deleted', 'symbol', 'displayName', 'marketType',
    'pipSize', 'contractSize', 'defaultCurrency', 'defaultFeeRate', 'allowShort'
  ],
  Backtest_Summary: [
    'Session_ID', 'System_Name', 'Version', 'Test_Number', 'Pair', 'Timeframe',
    'Market_Condition', 'Currency', 'Initial_Capital', 'Risk_Pct', 'Compounding',
    'Trades', 'Wins', 'Losses', 'Win_Rate_Pct', 'Net_PnL', 'Return_Pct', 'Avg_R'
  ]
};

const BOOLEAN_INT_FIELDS = {
  deleted: true,
  compounding: true,
  allowShort: true
};

const NUMERIC_FIELDS = {
  testNumber: true,
  initialCapital: true,
  defaultRiskPct: true,
  entryPrice: true,
  exitPrice: true,
  sl: true,
  tp: true,
  pipsRisk: true,
  pipsTarget: true,
  pipsResult: true,
  riskPct: true,
  rMultiple: true,
  size: true,
  fees: true,
  pnl: true,
  runningBalance: true,
  cumWinRate: true,
  pipSize: true,
  contractSize: true,
  defaultFeeRate: true
};

/**
 * Lấy Secret Token từ Script Properties (ưu tiên) hoặc hằng số mặc định.
 */
function getApiSecret_() {
  try {
    const prop = PropertiesService.getScriptProperties().getProperty('API_SECRET');
    if (prop && String(prop).trim() !== '') {
      return String(prop).trim();
    }
  } catch (err) {
    // Bỏ qua nếu môi trường không hỗ trợ PropertiesService
  }
  return DEFAULT_API_SECRET;
}

/**
 * So sánh token an toàn theo thời gian hằng (constant-time) cơ bản.
 */
function isValidToken_(provided) {
  const expected = getApiSecret_();
  if (!expected || expected === '') return false;
  const a = String(provided || '');
  const b = String(expected);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Trả JSON response tương thích tốt với Fetch API từ trình duyệt.
 */
function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Chuẩn hóa giá trị thời gian (Sheets có thể tự đổi chuỗi ISO thành Date object).
 */
function toIsoString_(val) {
  if (!val) return '';
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? '' : val.toISOString();
  }
  const str = String(val).trim();
  return str;
}

function toTimestampMs_(val) {
  if (!val) return 0;
  if (val instanceof Date) {
    const t = val.getTime();
    return isNaN(t) ? 0 : t;
  }
  const parsed = Date.parse(String(val));
  return isNaN(parsed) ? 0 : parsed;
}

/**
 * Chuyển đổi 1 record JS thành 1 dòng mảng đúng thứ tự header của Sheet.
 */
function recordToRow_(headers, rec) {
  return headers.map(function (col) {
    let val = rec[col];
    if (BOOLEAN_INT_FIELDS[col]) {
      if (val === true || val === 1 || val === '1' || val === 'true') return 1;
      return 0;
    }
    if (col === 'updatedAt') {
      return toIsoString_(val) || new Date().toISOString();
    }
    if (val === null || val === undefined || val === '') {
      return '';
    }
    if (NUMERIC_FIELDS[col]) {
      const n = Number(val);
      return isFinite(n) ? n : '';
    }
    return val;
  });
}

/**
 * Chuyển đổi 1 dòng mảng từ Sheet thành object JSON chuẩn cho frontend.
 */
function rowToRecord_(headers, row) {
  const obj = {};
  for (let i = 0; i < headers.length; i++) {
    const col = headers[i];
    const val = row[i];
    if (BOOLEAN_INT_FIELDS[col]) {
      obj[col] = (val === true || val === 1 || val === '1' || val === 'true') ? 1 : 0;
    } else if (col === 'updatedAt') {
      obj[col] = toIsoString_(val);
    } else if (col === 'openDate' && val instanceof Date) {
      obj[col] = formatSheetDate_(val);
    } else if (col === 'openTime' && val instanceof Date) {
      obj[col] = formatSheetTime_(val);
    } else if (col === 'closeDateTime' && val instanceof Date) {
      obj[col] = toIsoString_(val).slice(0, 16);
    } else if (NUMERIC_FIELDS[col]) {
      if (val === '' || val === null || val === undefined) {
        obj[col] = null;
      } else {
        const n = Number(val);
        obj[col] = isFinite(n) ? n : null;
      }
    } else {
      obj[col] = val === null || val === undefined ? '' : val;
    }
  }
  return obj;
}

function formatSheetDate_(d) {
  const pad = function (n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function formatSheetTime_(d) {
  const pad = function (n) { return String(n).padStart(2, '0'); };
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}

/**
 * Lấy sheet theo tên, tự tạo kèm header nếu chưa có.
 */
function getOrCreateSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0 && headers && headers.length > 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  }
  return sheet;
}

/**
 * Đảm bảo đủ 4 tab & công thức tổng hợp Backtest_Summary (an toàn chạy nhiều lần).
 */
function setupDatabase() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  getOrCreateSheet_(ss, SHEET_NAMES.SESSIONS, HEADERS.Sessions);
  getOrCreateSheet_(ss, SHEET_NAMES.TRADES, HEADERS.Trades);
  getOrCreateSheet_(ss, SHEET_NAMES.INSTRUMENTS, HEADERS.Instruments);

  const summary = getOrCreateSheet_(ss, SHEET_NAMES.SUMMARY, HEADERS.Backtest_Summary);
  if (summary.getLastRow() < 2) {
    writeBacktestSummaryFormulas_(summary);
  }
  return { ok: true, message: 'Database initialized.' };
}

/**
 * Viết công thức chuẩn Trading Heroes cho tab Backtest_Summary (Row 2 = Tổng/TB, Rows 3–102 = từng phiên).
 */
function writeBacktestSummaryFormulas_(sheet) {
  const summaryRow = [[
    'TOTAL / AVG',
    'Tổng / Trung bình',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '=IFERROR(SUM(L3:L102),0)',
    '=IFERROR(SUM(M3:M102),0)',
    '=IFERROR(SUM(N3:N102),0)',
    '=IFERROR(AVERAGE(O3:O102),0)',
    '=IFERROR(SUM(P3:P102),0)',
    '=IFERROR(AVERAGE(Q3:Q102),0)',
    '=IFERROR(AVERAGE(R3:R102),0)'
  ]];
  sheet.getRange(2, 1, 1, 18).setValues(summaryRow);
  sheet.getRange(2, 1, 1, 18).setFontWeight('bold');

  const rows = [];
  for (let i = 0; i < 100; i++) {
    const sRow = i + 2; // Sessions!2..101
    const r = i + 3;    // Backtest_Summary!3..102
    const cond = 'AND(Sessions!A' + sRow + '<>"",Sessions!C' + sRow + '=0,Sessions!D' + sRow + '="backtest")';
    rows.push([
      '=IF(' + cond + ',Sessions!A' + sRow + ',"")',
      '=IF(A' + r + '="","",Sessions!I' + sRow + ')',
      '=IF(A' + r + '="","",Sessions!J' + sRow + ')',
      '=IF(A' + r + '="","",Sessions!K' + sRow + ')',
      '=IF(A' + r + '="","",Sessions!G' + sRow + ')',
      '=IF(A' + r + '="","",Sessions!H' + sRow + ')',
      '=IF(A' + r + '="","",Sessions!L' + sRow + ')',
      '=IF(A' + r + '="","",Sessions!M' + sRow + ')',
      '=IF(A' + r + '="","",Sessions!N' + sRow + ')',
      '=IF(A' + r + '="","",Sessions!O' + sRow + ')',
      '=IF(A' + r + '="","",IF(Sessions!P' + sRow + '=1,"Yes","No"))',
      '=IF(A' + r + '="","",COUNTIFS(Trades!$D$2:$D$50000,A' + r + ',Trades!$C$2:$C$50000,0,Trades!$L$2:$L$50000,"Closed"))',
      '=IF(A' + r + '="","",COUNTIFS(Trades!$D$2:$D$50000,A' + r + ',Trades!$C$2:$C$50000,0,Trades!$L$2:$L$50000,"Closed",Trades!$AA$2:$AA$50000,"Win"))',
      '=IF(A' + r + '="","",COUNTIFS(Trades!$D$2:$D$50000,A' + r + ',Trades!$C$2:$C$50000,0,Trades!$L$2:$L$50000,"Closed",Trades!$AA$2:$AA$50000,"Loss"))',
      '=IF(OR(A' + r + '="",L' + r + '=0),"",ROUND(M' + r + '/L' + r + '*100,2))',
      '=IF(A' + r + '="","",ROUND(SUMIFS(Trades!$Y$2:$Y$50000,Trades!$D$2:$D$50000,A' + r + ',Trades!$C$2:$C$50000,0,Trades!$L$2:$L$50000,"Closed"),2))',
      '=IF(OR(A' + r + '="",I' + r + '=0),"",ROUND(P' + r + '/I' + r + '*100,2))',
      '=IF(OR(A' + r + '="",L' + r + '=0),"",IFERROR(ROUND(AVERAGEIFS(Trades!$V$2:$V$50000,Trades!$D$2:$D$50000,A' + r + ',Trades!$C$2:$C$50000,0,Trades!$L$2:$L$50000,"Closed"),2),""))'
    ]);
  }
  sheet.getRange(3, 1, rows.length, 18).setValues(rows);
  sheet.setFrozenRows(2);
}

/**
 * Thuật toán Delta Write cốt lõi:
 * - Bỏ qua ngay nếu không có bản ghi gửi lên.
 * - Chỉ đọc 2 cột A2:B (id, updatedAt) 1 lần để lập Map O(1).
 * - Bản ghi mới -> nối 1 lần vào cuối bảng (batch append).
 * - Bản ghi sửa/xóa mềm -> gom theo dòng liền kề để giảm số lần gọi setValues().
 * - Bản ghi cũ hơn server (stale) -> bỏ qua (Last-Write-Wins).
 */
function applyTableChanges_(sheet, headers, records) {
  const result = { appended: 0, updated: 0, skipped: 0, appliedIds: [] };
  if (!records || !records.length) return result;

  const numCols = headers.length;
  const lastRow = sheet.getLastRow();
  const indexMap = {};

  if (lastRow >= 2) {
    const idAndTime = sheet.getRange(2, 1, lastRow - 1, 2).getValues();
    for (let i = 0; i < idAndTime.length; i++) {
      const id = String(idAndTime[i][0] || '').trim();
      if (id) {
        indexMap[id] = {
          row: i + 2,
          updatedAtMs: toTimestampMs_(idAndTime[i][1])
        };
      }
    }
  }

  const toAppend = [];
  const toUpdate = [];
  const seenBatch = {};

  // Nếu trong cùng 1 batch có trùng ID, giữ bản có updatedAt mới nhất
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec || !rec.id) continue;
    const id = String(rec.id).trim();
    const recMs = toTimestampMs_(rec.updatedAt);
    if (!seenBatch[id] || recMs >= seenBatch[id].ms) {
      seenBatch[id] = { rec: rec, ms: recMs };
    }
  }

  const dedupedIds = Object.keys(seenBatch);
  for (let i = 0; i < dedupedIds.length; i++) {
    const id = dedupedIds[i];
    const item = seenBatch[id];
    const rowValues = recordToRow_(headers, item.rec);
    const existing = indexMap[id];

    if (!existing) {
      toAppend.push(rowValues);
      result.appliedIds.push(id);
    } else if (item.ms >= existing.updatedAtMs) {
      toUpdate.push({ row: existing.row, values: rowValues });
      result.appliedIds.push(id);
    } else {
      result.skipped++;
    }
  }

  // 1. Batch append các bản ghi mới xuống cuối bảng
  if (toAppend.length > 0) {
    sheet.getRange(lastRow + 1, 1, toAppend.length, numCols).setValues(toAppend);
    result.appended = toAppend.length;
  }

  // 2. Gom nhóm các dòng liên tiếp để cập nhật batch ít lần gọi API nhất
  if (toUpdate.length > 0) {
    toUpdate.sort(function (a, b) { return a.row - b.row; });
    let startRow = toUpdate[0].row;
    let group = [toUpdate[0].values];

    for (let i = 1; i < toUpdate.length; i++) {
      if (toUpdate[i].row === startRow + group.length) {
        group.push(toUpdate[i].values);
      } else {
        sheet.getRange(startRow, 1, group.length, numCols).setValues(group);
        startRow = toUpdate[i].row;
        group = [toUpdate[i].values];
      }
    }
    sheet.getRange(startRow, 1, group.length, numCols).setValues(group);
    result.updated = toUpdate.length;
  }

  return result;
}

/**
 * Đọc delta từ Sheet: chỉ trả về các dòng có updatedAt > sinceMs.
 * Nếu sinceMs = 0 (thiết bị mới / kéo toàn bộ), trả toàn bộ dòng (bỏ qua dòng rỗng).
 */
function readTableDeltas_(sheet, headers, sinceMs, excludeIds) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  const numCols = headers.length;
  const excludeMap = {};
  if (excludeIds && excludeIds.length) {
    for (let i = 0; i < excludeIds.length; i++) {
      excludeMap[excludeIds[i]] = true;
    }
  }

  // Khi kéo tăng dần (sinceMs > 0), lọc bằng 2 cột A:B trước để giảm chuyển đổi dữ liệu
  if (sinceMs > 0) {
    const idAndTime = sheet.getRange(2, 1, lastRow - 1, 2).getValues();
    const matchedRows = [];
    for (let i = 0; i < idAndTime.length; i++) {
      const id = String(idAndTime[i][0] || '').trim();
      if (!id || excludeMap[id]) continue;
      if (toTimestampMs_(idAndTime[i][1]) > sinceMs) {
        matchedRows.push(i + 2);
      }
    }
    if (matchedRows.length === 0) return [];

    // Nếu số dòng khớp quá nhiều (> 50% bảng), đọc 1 lần cả bảng sẽ nhanh hơn nhiều lần đọc lẻ
    if (matchedRows.length <= 50 && matchedRows.length * 2 < lastRow) {
      const results = [];
      for (let i = 0; i < matchedRows.length; i++) {
        const rowVals = sheet.getRange(matchedRows[i], 1, 1, numCols).getValues()[0];
        results.push(rowToRecord_(headers, rowVals));
      }
      return results;
    }
  }

  const allValues = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();
  const out = [];
  for (let i = 0; i < allValues.length; i++) {
    const id = String(allValues[i][0] || '').trim();
    if (!id || excludeMap[id]) continue;
    if (sinceMs > 0 && toTimestampMs_(allValues[i][1]) <= sinceMs) continue;
    out.push(rowToRecord_(headers, allValues[i]));
  }
  return out;
}

/**
 * Xử lý GET: kiểm tra kết nối (ping) hoặc kéo dữ liệu tăng dần (pull).
 */
function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    const token = params.token || '';
    if (!isValidToken_(token)) {
      return jsonResponse_({ ok: false, error: 'Unauthorized: Token không hợp lệ.' });
    }

    const action = params.action || 'ping';
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === 'ping') {
      return jsonResponse_({
        ok: true,
        serverTime: new Date().toISOString(),
        sheetName: ss.getName(),
        version: '2.0-delta'
      });
    }

    if (action === 'pull') {
      const sinceMs = toTimestampMs_(params.since || '');
      const sessionsSheet = getOrCreateSheet_(ss, SHEET_NAMES.SESSIONS, HEADERS.Sessions);
      const tradesSheet = getOrCreateSheet_(ss, SHEET_NAMES.TRADES, HEADERS.Trades);
      const instrumentsSheet = getOrCreateSheet_(ss, SHEET_NAMES.INSTRUMENTS, HEADERS.Instruments);

      return jsonResponse_({
        ok: true,
        serverTime: new Date().toISOString(),
        deltas: {
          sessions: readTableDeltas_(sessionsSheet, HEADERS.Sessions, sinceMs, []),
          trades: readTableDeltas_(tradesSheet, HEADERS.Trades, sinceMs, []),
          instruments: readTableDeltas_(instrumentsSheet, HEADERS.Instruments, sinceMs, [])
        }
      });
    }

    return jsonResponse_({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

/**
 * Xử lý POST: dùng Content-Type text/plain từ frontend để không dính lỗi CORS preflight.
 * Action hỗ trợ: ping, sync (đồng bộ 2 chiều delta), pull.
 */
function doPost(e) {
  let lock = null;
  try {
    const raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const body = JSON.parse(raw);

    if (!isValidToken_(body.token)) {
      return jsonResponse_({ ok: false, error: 'Unauthorized: Token không hợp lệ.' });
    }

    const action = body.action || 'sync';
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === 'ping') {
      return jsonResponse_({
        ok: true,
        serverTime: new Date().toISOString(),
        sheetName: ss.getName(),
        version: '2.0-delta'
      });
    }

    if (action === 'pull') {
      const sinceMs = toTimestampMs_(body.since || '');
      const sessionsSheet = getOrCreateSheet_(ss, SHEET_NAMES.SESSIONS, HEADERS.Sessions);
      const tradesSheet = getOrCreateSheet_(ss, SHEET_NAMES.TRADES, HEADERS.Trades);
      const instrumentsSheet = getOrCreateSheet_(ss, SHEET_NAMES.INSTRUMENTS, HEADERS.Instruments);

      return jsonResponse_({
        ok: true,
        serverTime: new Date().toISOString(),
        deltas: {
          sessions: readTableDeltas_(sessionsSheet, HEADERS.Sessions, sinceMs, []),
          trades: readTableDeltas_(tradesSheet, HEADERS.Trades, sinceMs, []),
          instruments: readTableDeltas_(instrumentsSheet, HEADERS.Instruments, sinceMs, [])
        }
      });
    }

    if (action === 'sync') {
      lock = LockService.getScriptLock();
      lock.waitLock(15000);

      const sessionsSheet = getOrCreateSheet_(ss, SHEET_NAMES.SESSIONS, HEADERS.Sessions);
      const tradesSheet = getOrCreateSheet_(ss, SHEET_NAMES.TRADES, HEADERS.Trades);
      const instrumentsSheet = getOrCreateSheet_(ss, SHEET_NAMES.INSTRUMENTS, HEADERS.Instruments);

      const changes = body.changes || {};
      const appliedSessions = applyTableChanges_(sessionsSheet, HEADERS.Sessions, changes.sessions || []);
      const appliedTrades = applyTableChanges_(tradesSheet, HEADERS.Trades, changes.trades || []);
      const appliedInstruments = applyTableChanges_(instrumentsSheet, HEADERS.Instruments, changes.instruments || []);

      const sinceMs = toTimestampMs_(body.since || '');
      const deltas = {
        sessions: readTableDeltas_(sessionsSheet, HEADERS.Sessions, sinceMs, appliedSessions.appliedIds),
        trades: readTableDeltas_(tradesSheet, HEADERS.Trades, sinceMs, appliedTrades.appliedIds),
        instruments: readTableDeltas_(instrumentsSheet, HEADERS.Instruments, sinceMs, appliedInstruments.appliedIds)
      };

      return jsonResponse_({
        ok: true,
        serverTime: new Date().toISOString(),
        applied: {
          sessions: { appended: appliedSessions.appended, updated: appliedSessions.updated, skipped: appliedSessions.skipped },
          trades: { appended: appliedTrades.appended, updated: appliedTrades.updated, skipped: appliedTrades.skipped },
          instruments: { appended: appliedInstruments.appended, updated: appliedInstruments.updated, skipped: appliedInstruments.skipped }
        },
        deltas: deltas
      });
    }

    return jsonResponse_({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    if (lock) {
      try { lock.releaseLock(); } catch (ignore) {}
    }
  }
}
