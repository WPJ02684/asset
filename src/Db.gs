var SHEET_HEADERS = {
  Users: ['email', 'name', 'role', 'active', 'createdAt', 'updatedAt'],
  Companies: ['id', 'name', 'active'],
  Categories: ['id', 'name', 'active'],
  Departments: ['id', 'name', 'companyId', 'active'],
  Locations: ['id', 'name', 'active'],
  Assets: [
    'assetId', 'name', 'categoryId', 'companyId', 'locationId', 'status',
    'departmentId', 'custodianName', 'issuedAt', 'brand', 'model', 'spec', 'serialNo',
    'purchaseDate', 'purchaseAmount', 'warrantyUntil', 'attachmentUrl', 'note',
    'createdAt', 'createdBy', 'updatedAt', 'updatedBy'
  ],
  Movements: ['movementId', 'assetId', 'type', 'beforeJson', 'afterJson', 'reason', 'operatorEmail', 'at', 'approvalId'],
  Approvals: [
    'approvalId', 'assetId', 'type', 'status', 'requestReason', 'decisionReason',
    'requestedBy', 'requestedAt', 'decidedBy', 'decidedAt', 'snapshotJson'
  ],
  Stocktakes: ['stocktakeId', 'title', 'companyId', 'locationId', 'departmentId', 'status', 'createdBy', 'createdAt', 'confirmedAt'],
  StocktakeLines: ['stocktakeId', 'assetId', 'result', 'note', 'checkedBy', 'checkedAt'],
  Meta: ['key', 'value']
};

function spreadsheetId() {
  return PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') || '';
}

var cachedSpreadsheet = null;
var cachedSpreadsheetId = '';

function openDb() {
  var id = spreadsheetId();
  if (!id) throw new Error('尚未設定試算表。請在 Apps Script 編輯器執行 setupSpreadsheet');
  if (!cachedSpreadsheet || cachedSpreadsheetId !== id) {
    cachedSpreadsheet = SpreadsheetApp.openById(id);
    cachedSpreadsheetId = id;
  }
  return cachedSpreadsheet;
}

function withLock(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function nowTaipei() {
  return Utilities.formatDate(new Date(), 'Asia/Taipei', "yyyy-MM-dd'T'HH:mm:ss");
}

function readTable(name) {
  var sheet = openDb().getSheetByName(name);
  if (!sheet) throw new Error('缺少工作表 ' + name);
  var headers = SHEET_HEADERS[name];
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, 1, last - 1, headers.length).getDisplayValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var obj = { _row: i + 2 };
    var hasValue = false;
    for (var c = 0; c < headers.length; c++) {
      obj[headers[c]] = values[i][c] == null ? '' : String(values[i][c]).replace(/^\s+|\s+$/g, '');
      if (obj[headers[c]]) hasValue = true;
    }
    if (hasValue) rows.push(obj);
  }
  return rows;
}

function writeRow(name, rowNumber, record) {
  var sheet = openDb().getSheetByName(name);
  var headers = SHEET_HEADERS[name];
  var values = headers.map(function (header) {
    return record[header] == null ? '' : String(record[header]);
  });
  sheet.getRange(rowNumber, 1, 1, headers.length).setNumberFormat('@').setValues([values]);
}

function appendRecord(name, record) {
  var sheet = openDb().getSheetByName(name);
  var rowNumber = Math.max(sheet.getLastRow(), 1) + 1;
  writeRow(name, rowNumber, record);
  return rowNumber;
}

function appendRecords(name, records) {
  if (!records || !records.length) return;
  var sheet = openDb().getSheetByName(name);
  var headers = SHEET_HEADERS[name];
  var start = Math.max(sheet.getLastRow(), 1) + 1;
  var values = records.map(function (record) {
    return headers.map(function (header) {
      return record[header] == null ? '' : String(record[header]);
    });
  });
  sheet.getRange(start, 1, records.length, headers.length).setNumberFormat('@').setValues(values);
}

function updateRecord(name, rowNumber, record) {
  writeRow(name, rowNumber, record);
}

function findRow(name, field, value) {
  var rows = readTable(name);
  for (var i = 0; i < rows.length; i++) {
    if (rows[i][field] === value) return rows[i];
  }
  return null;
}

function stripRow(row) {
  var copy = {};
  Object.keys(row).forEach(function (key) {
    if (key !== '_row') copy[key] = row[key];
  });
  return copy;
}

function stripRows(rows) {
  return rows.map(stripRow);
}

function indexBy(rows, key) {
  var map = {};
  rows.forEach(function (row) {
    map[row[key]] = row;
  });
  return map;
}

function getMeta(key) {
  var row = findRow('Meta', 'key', key);
  return row ? row.value : '';
}

function setMeta(key, value) {
  var row = findRow('Meta', 'key', key);
  if (!row) appendRecord('Meta', { key: key, value: String(value) });
  else updateRecord('Meta', row._row, { key: key, value: String(value) });
}

function nextPrefixedId(metaKey, prefix, width) {
  var current = parseInt(getMeta(metaKey) || '0', 10);
  if (!current || current < 0) current = 0;
  var next = current + 1;
  setMeta(metaKey, String(next));
  return prefix + padNumber(next, width);
}

function ensureSheet(ss, name) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  var headers = SHEET_HEADERS[name];
  var current = sheet.getRange(1, 1, 1, headers.length).getDisplayValues()[0];
  var same = headers.every(function (header, index) { return current[index] === header; });
  if (!same) {
    sheet.getRange(1, 1, 1, headers.length).setNumberFormat('@').setValues([headers]);
  }
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  return sheet;
}
