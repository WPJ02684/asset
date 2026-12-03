/**
 * 資產管理純規則。GAS 與 Node 測試共用。
 * 不使用 import / export，函式都掛在全域。
 */

var STATUS = {
  IN_STOCK: 'in_stock',
  IN_USE: 'in_use',
  IN_REPAIR: 'in_repair',
  PENDING_SCRAP: 'pending_scrap',
  SCRAPPED: 'scrapped',
  PENDING_VOID: 'pending_void',
  VOIDED: 'voided'
};

var STATUS_LABELS = {
  in_stock: '在庫',
  in_use: '使用中',
  in_repair: '送修中',
  pending_scrap: '報廢審核中',
  scrapped: '已報廢',
  pending_void: '作廢審核中',
  voided: '已作廢'
};

var MOVEMENT_LABELS = {
  create: '建檔',
  update: '更新基本資料',
  import: '匯入建檔',
  issue: '領用',
  return: '歸還',
  transfer: '移轉',
  repair_out: '送修',
  repair_in: '修畢',
  scrap_request: '申請報廢',
  scrap_approve: '核准報廢',
  scrap_reject: '退回報廢',
  void_request: '申請作廢',
  void_approve: '核准作廢',
  void_reject: '退回作廢'
};

var FIELD_LABELS = {
  status: '狀態',
  name: '資產名稱',
  categoryId: '類別',
  companyId: '所屬公司',
  locationId: '目前位置',
  departmentId: '使用部門',
  custodianName: '保管人',
  issuedAt: '領用日期',
  brand: '品牌',
  model: '型號',
  spec: '規格',
  serialNo: '設備序號',
  purchaseDate: '購入日期',
  purchaseAmount: '購入金額',
  warrantyUntil: '保固到期日',
  attachmentUrl: '照片或憑證',
  note: '備註'
};

var ROLE = { STAFF: 'staff', MANAGER: 'manager' };

var ROLE_LABELS = { staff: '總務', manager: '管理者' };

var ACTION_ROLES = {
  view: ['staff', 'manager'],
  create: ['staff', 'manager'],
  update: ['staff', 'manager'],
  move: ['staff', 'manager'],
  stocktake: ['staff', 'manager'],
  requestScrap: ['staff', 'manager'],
  requestVoid: ['staff', 'manager'],
  decideScrap: ['manager'],
  decideVoid: ['manager'],
  manageUsers: ['manager'],
  export: ['manager'],
  addMaster: ['staff', 'manager'],
  disableMaster: ['manager']
};

var BASIC_FIELDS = [
  'name', 'categoryId', 'companyId', 'brand', 'model', 'spec', 'serialNo',
  'purchaseDate', 'purchaseAmount', 'warrantyUntil', 'attachmentUrl', 'note'
];

var CUSTODY_FIELDS = ['status', 'locationId', 'departmentId', 'custodianName', 'issuedAt'];

var TERMINAL_STATUSES = ['scrapped', 'voided'];
var PENDING_STATUSES = ['pending_scrap', 'pending_void'];
var OPEN_STATUSES = ['in_stock', 'in_use', 'in_repair'];

var TEMPLATE_HEADERS = [
  '資產編號', '資產名稱', '類別', '所屬公司', '目前位置', '使用部門', '保管人', '領用日期',
  '品牌', '型號', '規格', '設備序號', '購入日期', '購入金額', '保固到期日', '備註'
];

var LEGACY_HEADERS = [
  '資產編號', '設備序號', '設備名稱', '廠牌', '型號', '規格', '購入日期', '購入價格', '地點', '備註1', '備註2'
];

function can(role, action) {
  var allowed = ACTION_ROLES[action];
  if (!allowed) return false;
  return allowed.indexOf(role) !== -1;
}

function permissionsFor(role) {
  var out = {};
  Object.keys(ACTION_ROLES).forEach(function (action) {
    out[action] = can(role, action);
  });
  return out;
}

function trimText(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/^\s+|\s+$/g, '');
}

function padNumber(n, width) {
  var s = String(n);
  while (s.length < width) s = '0' + s;
  return s;
}

function formatAssetId(seq) {
  return 'RA' + padNumber(seq, 5);
}

function assetSeqFromId(assetId) {
  var matched = /^RA(\d+)$/.exec(trimText(assetId));
  if (!matched) return 0;
  return parseInt(matched[1], 10);
}

function maxAssetSeq(ids) {
  var max = 0;
  (ids || []).forEach(function (id) {
    var seq = assetSeqFromId(id);
    if (seq > max) max = seq;
  });
  return max;
}

function nextAssetId(currentMax) {
  var n = parseInt(currentMax, 10);
  if (!n || n < 0) n = 0;
  return formatAssetId(n + 1);
}

function isBlankToken(value) {
  var text = trimText(value).toLowerCase();
  return text === '' || text === 'x' || text === '無' || text === '-' || text === '—';
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function isoDate(year, month, day) {
  if (month < 1 || month > 12) return '';
  if (day < 1 || day > daysInMonth(year, month)) return '';
  return year + '-' + padNumber(month, 2) + '-' + padNumber(day, 2);
}

function parseDateInput(value) {
  if (isBlankToken(value)) return { ok: true, iso: '', empty: true };
  var text = trimText(value).replace(/\//g, '-').replace(/\./g, '-');
  var western = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (western) {
    var iso = isoDate(parseInt(western[1], 10), parseInt(western[2], 10), parseInt(western[3], 10));
    if (!iso) return { ok: false, iso: '', empty: false, error: '不正確' };
    return { ok: true, iso: iso, empty: false };
  }
  var roc = /^(\d{2,3})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (roc) {
    var year = parseInt(roc[1], 10) + 1911;
    var rocIso = isoDate(year, parseInt(roc[2], 10), parseInt(roc[3], 10));
    if (!rocIso) return { ok: false, iso: '', empty: false, error: '不正確' };
    return { ok: true, iso: rocIso, empty: false };
  }
  return { ok: false, iso: '', empty: false, error: '無法辨識' };
}

function parseAmount(value) {
  if (isBlankToken(value)) return { ok: true, amount: '', empty: true };
  var text = trimText(value).replace(/,/g, '').replace(/元/g, '');
  if (!/^\d+(\.\d+)?$/.test(text)) return { ok: false, amount: '', empty: false, error: '無法辨識' };
  var num = Number(text);
  if (!isFinite(num) || num < 0) return { ok: false, amount: '', empty: false, error: '無法辨識' };
  var amount = text.indexOf('.') === -1 ? String(parseInt(text, 10)) : String(num);
  return { ok: true, amount: amount, empty: false };
}

function copyAsset(asset) {
  var next = {};
  if (!asset) return next;
  Object.keys(asset).forEach(function (key) {
    next[key] = asset[key] == null ? '' : asset[key];
  });
  return next;
}

function snapshotAsset(asset) {
  return {
    status: asset.status || '',
    locationId: asset.locationId || '',
    departmentId: asset.departmentId || '',
    custodianName: asset.custodianName || '',
    issuedAt: asset.issuedAt || ''
  };
}

function movementView(asset) {
  var view = {};
  CUSTODY_FIELDS.concat(BASIC_FIELDS).forEach(function (key) {
    view[key] = asset && asset[key] != null ? String(asset[key]) : '';
  });
  return view;
}

function fail(message) {
  return { ok: false, error: message, asset: null };
}

function okAsset(asset) {
  return { ok: true, error: '', asset: asset };
}

function requireText(value, label) {
  if (!trimText(value)) return label + '為必填';
  return '';
}

function blockedStatusMessage(status) {
  if (PENDING_STATUSES.indexOf(status) !== -1) return '這筆資產正在審核，不能再登記其他異動';
  if (TERMINAL_STATUSES.indexOf(status) !== -1) return '這筆資產已結案，不能再異動';
  return '';
}

function applyMovement(asset, command) {
  var type = command && command.type;
  var current = copyAsset(asset);
  var blocked = blockedStatusMessage(current.status);
  var next;

  if (type === 'create' || type === 'import') {
    return fail('建檔請使用 createAssetRecord');
  }

  if (!current.status) return fail('找不到資產狀態');
  if (blocked && type !== 'scrap_approve' && type !== 'scrap_reject' && type !== 'void_approve' && type !== 'void_reject') {
    return fail(blocked);
  }

  if (type === 'issue') {
    if (current.status !== STATUS.IN_STOCK) return fail('只有在庫資產可以領用');
    var deptError = requireText(command.departmentId, '使用部門');
    if (deptError) return fail(deptError);
    var personError = requireText(command.custodianName, '保管人');
    if (personError) return fail(personError);
    var issued = parseDateInput(command.issuedAt);
    if (!issued.ok || issued.empty) return fail(issued.error || '領用日期為必填');
    next = copyAsset(current);
    next.status = STATUS.IN_USE;
    next.departmentId = trimText(command.departmentId);
    next.custodianName = trimText(command.custodianName);
    next.issuedAt = issued.iso;
    return okAsset(next);
  }

  if (type === 'return') {
    if (current.status !== STATUS.IN_USE) return fail('只有使用中的資產可以歸還');
    next = copyAsset(current);
    next.status = STATUS.IN_STOCK;
    next.departmentId = '';
    next.custodianName = '';
    next.issuedAt = '';
    return okAsset(next);
  }

  if (type === 'transfer') {
    if (current.status !== STATUS.IN_USE) return fail('只有使用中的資產可以移轉');
    var locationId = trimText(command.locationId || current.locationId);
    var departmentId = trimText(command.departmentId || current.departmentId);
    var custodianName = trimText(command.custodianName || current.custodianName);
    if (!locationId) return fail('目前位置為必填');
    if (!departmentId) return fail('使用部門為必填');
    if (!custodianName) return fail('保管人為必填');
    if (locationId === current.locationId && departmentId === current.departmentId && custodianName === current.custodianName) {
      return fail('請至少變更部門、保管人或位置');
    }
    next = copyAsset(current);
    next.locationId = locationId;
    next.departmentId = departmentId;
    next.custodianName = custodianName;
    return okAsset(next);
  }

  if (type === 'repair_out') {
    if (current.status !== STATUS.IN_STOCK && current.status !== STATUS.IN_USE) return fail('只有在庫或使用中的資產可以送修');
    if (!trimText(command.reason)) return fail('請填寫送修地點或原因');
    next = copyAsset(current);
    next.status = STATUS.IN_REPAIR;
    return okAsset(next);
  }

  if (type === 'repair_in') {
    if (current.status !== STATUS.IN_REPAIR) return fail('只有送修中的資產可以登記修畢');
    next = copyAsset(current);
    next.status = trimText(current.custodianName) ? STATUS.IN_USE : STATUS.IN_STOCK;
    return okAsset(next);
  }

  if (type === 'scrap_request') {
    if (OPEN_STATUSES.indexOf(current.status) === -1) return fail('目前狀態不能申請報廢');
    if (!trimText(command.reason)) return fail('請填寫報廢原因');
    next = copyAsset(current);
    next.status = STATUS.PENDING_SCRAP;
    return okAsset(next);
  }

  if (type === 'void_request') {
    if (current.status !== STATUS.IN_STOCK && current.status !== STATUS.IN_USE) return fail('目前狀態不能申請作廢');
    if (!trimText(command.reason)) return fail('請填寫作廢原因');
    next = copyAsset(current);
    next.status = STATUS.PENDING_VOID;
    return okAsset(next);
  }

  if (type === 'scrap_approve') {
    if (current.status !== STATUS.PENDING_SCRAP) return fail('這筆資產不在報廢審核中');
    next = copyAsset(current);
    next.status = STATUS.SCRAPPED;
    return okAsset(next);
  }

  if (type === 'void_approve') {
    if (current.status !== STATUS.PENDING_VOID) return fail('這筆資產不在作廢審核中');
    if (!trimText(command.decisionReason)) return fail('作廢需要填寫原因');
    next = copyAsset(current);
    next.status = STATUS.VOIDED;
    return okAsset(next);
  }

  if (type === 'scrap_reject' || type === 'void_reject') {
    var expected = type === 'scrap_reject' ? STATUS.PENDING_SCRAP : STATUS.PENDING_VOID;
    if (current.status !== expected) return fail('這筆申請已不在待審狀態');
    var snap = command.snapshot || {};
    if (OPEN_STATUSES.indexOf(snap.status) === -1) return fail('找不到可還原的狀態');
    next = copyAsset(current);
    next.status = snap.status;
    next.locationId = snap.locationId || '';
    next.departmentId = snap.departmentId || '';
    next.custodianName = snap.custodianName || '';
    next.issuedAt = snap.issuedAt || '';
    return okAsset(next);
  }

  if (type === 'update') {
    if (OPEN_STATUSES.indexOf(current.status) === -1) return fail(blocked || '目前狀態不能修改基本資料');
    return applyBasicUpdate(current, command.patch || {});
  }

  return fail('不支援的異動');
}

function applyBasicUpdate(current, patch) {
  var next = copyAsset(current);
  var changed = false;
  for (var i = 0; i < BASIC_FIELDS.length; i++) {
    var key = BASIC_FIELDS[i];
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    var value = trimText(patch[key]);
    if (key === 'purchaseDate' || key === 'warrantyUntil') {
      var parsed = parseDateInput(patch[key]);
      if (!parsed.ok) return fail((key === 'purchaseDate' ? '購入日期' : '保固到期日') + parsed.error);
      value = parsed.iso;
    }
    if (key === 'purchaseAmount') {
      var amount = parseAmount(patch[key]);
      if (!amount.ok) return fail('購入金額' + amount.error);
      value = amount.amount;
    }
    if (key === 'name' && !value) return fail('資產名稱為必填');
    if ((key === 'categoryId' || key === 'companyId') && !value) return fail((key === 'categoryId' ? '類別' : '所屬公司') + '為必填');
    if (key === 'attachmentUrl' && value.length > 1000) return fail('照片或憑證連結過長');
    if (key === 'note' && value.length > 2000) return fail('備註過長');
    if (key === 'name' && value.length > 200) return fail('資產名稱過長');
    if (next[key] !== value) changed = true;
    next[key] = value;
  }
  if (!changed) return fail('沒有變更');
  return okAsset(next);
}

function createAssetRecord(input) {
  input = input || {};
  var name = trimText(input.name);
  var categoryId = trimText(input.categoryId);
  var companyId = trimText(input.companyId);
  var locationId = trimText(input.locationId);
  if (!name) return fail('資產名稱為必填');
  if (name.length > 200) return fail('資產名稱過長');
  if (!categoryId) return fail('類別為必填');
  if (!companyId) return fail('所屬公司為必填');
  if (!locationId) return fail('目前位置為必填');
  var purchaseDate = parseDateInput(input.purchaseDate);
  if (!purchaseDate.ok) return fail('購入日期' + purchaseDate.error);
  var warranty = parseDateInput(input.warrantyUntil);
  if (!warranty.ok) return fail('保固到期日' + warranty.error);
  var amount = parseAmount(input.purchaseAmount);
  if (!amount.ok) return fail('購入金額' + amount.error);
  var note = trimText(input.note);
  if (note.length > 2000) return fail('備註過長');
  var attachmentUrl = trimText(input.attachmentUrl);
  if (attachmentUrl.length > 1000) return fail('照片或憑證連結過長');
  return okAsset({
    assetId: trimText(input.assetId),
    name: name,
    categoryId: categoryId,
    companyId: companyId,
    locationId: locationId,
    status: STATUS.IN_STOCK,
    departmentId: '',
    custodianName: '',
    issuedAt: '',
    brand: trimText(input.brand),
    model: trimText(input.model),
    spec: trimText(input.spec),
    serialNo: trimText(input.serialNo),
    purchaseDate: purchaseDate.iso,
    purchaseAmount: amount.amount,
    warrantyUntil: warranty.iso,
    attachmentUrl: attachmentUrl,
    note: note
  });
}

function cell(raw, header) {
  if (!raw) return '';
  return trimText(raw[header]);
}

function detectImportMode(rows) {
  var sample = null;
  for (var i = 0; i < (rows || []).length; i++) {
    if (rows[i] && Object.keys(rows[i]).length) {
      sample = rows[i];
      break;
    }
  }
  if (!sample) return '';
  var keys = Object.keys(sample).map(function (key) { return trimText(key); });
  if (keys.indexOf('設備名稱') !== -1 || keys.indexOf('地點') !== -1 || keys.indexOf('備註1') !== -1) return 'legacy';
  if (keys.indexOf('資產名稱') !== -1) return 'template';
  return '';
}

function joinNotes(parts) {
  return parts.map(trimText).filter(Boolean).join('；');
}

function emptyRecord() {
  return {
    assetId: '',
    name: '',
    categoryName: '',
    companyName: '',
    locationName: '',
    departmentName: '',
    custodianName: '',
    issuedAt: '',
    brand: '',
    model: '',
    spec: '',
    serialNo: '',
    purchaseDate: '',
    purchaseAmount: '',
    warrantyUntil: '',
    note: '',
    status: STATUS.IN_STOCK
  };
}

function normalizeLegacyRow(raw, options) {
  options = options || {};
  var errors = [];
  var record = emptyRecord();
  record.assetId = cell(raw, '資產編號').toUpperCase();
  record.name = cell(raw, '設備名稱');
  record.serialNo = cell(raw, '設備序號');
  record.brand = cell(raw, '廠牌');
  record.model = cell(raw, '型號');
  record.spec = cell(raw, '規格');
  record.locationName = cell(raw, '地點');
  record.categoryName = '未分類';
  record.companyName = trimText(options.defaultCompany);
  record.note = joinNotes([cell(raw, '備註1'), cell(raw, '備註2')]);
  record.status = STATUS.IN_STOCK;
  if (!record.name) errors.push('缺少資產名稱');
  if (!record.companyName) errors.push('請指定所屬公司');
  if (!record.locationName) errors.push('缺少目前位置');
  var purchaseDate = parseDateInput(cell(raw, '購入日期'));
  if (!purchaseDate.ok) errors.push('購入日期' + purchaseDate.error);
  else record.purchaseDate = purchaseDate.iso;
  var amount = parseAmount(cell(raw, '購入價格'));
  if (!amount.ok) errors.push('購入金額' + amount.error);
  else record.purchaseAmount = amount.amount;
  if (record.assetId && !/^RA\d{5}$/.test(record.assetId)) errors.push('資產編號格式需為 RA 加五位數字');
  return { record: errors.length ? null : record, errors: errors, warnings: [] };
}

function normalizeTemplateRow(raw) {
  var errors = [];
  var record = emptyRecord();
  record.assetId = cell(raw, '資產編號').toUpperCase();
  record.name = cell(raw, '資產名稱');
  record.categoryName = cell(raw, '類別') || '未分類';
  record.companyName = cell(raw, '所屬公司');
  record.locationName = cell(raw, '目前位置');
  record.departmentName = cell(raw, '使用部門');
  record.custodianName = cell(raw, '保管人');
  record.brand = cell(raw, '品牌');
  record.model = cell(raw, '型號');
  record.spec = cell(raw, '規格');
  record.serialNo = cell(raw, '設備序號');
  record.note = cell(raw, '備註');
  if (!record.name) errors.push('缺少資產名稱');
  if (!record.companyName) errors.push('缺少所屬公司');
  if (!record.locationName) errors.push('缺少目前位置');
  var issued = parseDateInput(cell(raw, '領用日期'));
  if (!issued.ok) errors.push('領用日期' + issued.error);
  else record.issuedAt = issued.iso;
  var purchaseDate = parseDateInput(cell(raw, '購入日期'));
  if (!purchaseDate.ok) errors.push('購入日期' + purchaseDate.error);
  else record.purchaseDate = purchaseDate.iso;
  var warranty = parseDateInput(cell(raw, '保固到期日'));
  if (!warranty.ok) errors.push('保固到期日' + warranty.error);
  else record.warrantyUntil = warranty.iso;
  var amount = parseAmount(cell(raw, '購入金額'));
  if (!amount.ok) errors.push('購入金額' + amount.error);
  else record.purchaseAmount = amount.amount;
  if (record.assetId && !/^RA\d{5}$/.test(record.assetId)) errors.push('資產編號格式需為 RA 加五位數字');
  if (record.custodianName) {
    if (!record.departmentName) errors.push('有保管人時，使用部門為必填');
    if (!record.issuedAt) errors.push('有保管人時，領用日期為必填');
    record.status = STATUS.IN_USE;
  } else if (record.departmentName || record.issuedAt) {
    errors.push('沒有保管人時，請不要填使用部門或領用日期');
  }
  return { record: errors.length ? null : record, errors: errors, warnings: [] };
}

function importAssetId(raw) {
  return cell(raw, '資產編號').toUpperCase();
}

function reviewImportRows(rows, options) {
  options = options || {};
  var list = rows || [];
  var mode = options.mode && options.mode !== 'auto' ? options.mode : detectImportMode(list);
  var existing = {};
  (options.existingIds || []).forEach(function (id) {
    existing[trimText(id).toUpperCase()] = true;
  });
  var counts = {};
  list.forEach(function (raw) {
    var assetId = importAssetId(raw);
    if (assetId) counts[assetId] = (counts[assetId] || 0) + 1;
  });
  var reviewed = list.map(function (raw, index) {
    if (!mode) {
      return { index: index, record: null, errors: ['無法辨識欄位，請使用匯入範本或既有清冊'], warnings: [], blocked: true };
    }
    var result = mode === 'legacy'
      ? normalizeLegacyRow(raw, { defaultCompany: options.defaultCompany })
      : normalizeTemplateRow(raw);
    var errors = result.errors.slice();
    var assetId = importAssetId(raw);
    if (assetId && existing[assetId] && errors.indexOf('編號已存在') === -1) errors.push('編號已存在');
    if (assetId && counts[assetId] > 1 && errors.indexOf('檔案內編號重複') === -1) errors.push('檔案內編號重複');
    return {
      index: index,
      record: result.record,
      errors: errors,
      warnings: result.warnings,
      blocked: errors.length > 0
    };
  });
  return { mode: mode, rows: reviewed };
}

function templateCsv() {
  return TEMPLATE_HEADERS.join(',');
}

function parseCsvMatrix(text) {
  var src = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  var rows = [];
  var row = [];
  var value = '';
  var quoted = false;
  for (var i = 0; i < src.length; i++) {
    var ch = src.charAt(i);
    if (quoted) {
      if (ch === '"') {
        if (src.charAt(i + 1) === '"') {
          value += '"';
          i++;
        } else quoted = false;
      } else value += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(value);
      value = '';
    } else if (ch === '\n') {
      row.push(value);
      rows.push(row);
      row = [];
      value = '';
    } else value += ch;
  }
  if (value.length || row.length) {
    row.push(value);
    rows.push(row);
  }
  return rows;
}

function objectsFromMatrix(matrix) {
  var headerIndex = -1;
  for (var i = 0; i < (matrix || []).length && i < 15; i++) {
    var cells = (matrix[i] || []).map(function (cell) { return trimText(cell); });
    var hasId = cells.indexOf('資產編號') !== -1;
    var hasName = cells.indexOf('設備名稱') !== -1 || cells.indexOf('資產名稱') !== -1 || cells.indexOf('地點') !== -1;
    if (hasId && hasName) {
      headerIndex = i;
      break;
    }
  }
  if (headerIndex === -1) return [];
  var headers = (matrix[headerIndex] || []).map(function (cell) { return trimText(cell); });
  var objects = [];
  for (var r = headerIndex + 1; r < matrix.length; r++) {
    var source = matrix[r] || [];
    var obj = {};
    var has = false;
    for (var c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      obj[headers[c]] = trimText(source[c]);
      if (obj[headers[c]]) has = true;
    }
    if (!has) continue;
    if (!obj['資產編號'] && !obj['設備名稱'] && !obj['資產名稱']) continue;
    objects.push(obj);
  }
  return objects;
}

function objectsFromCsv(text) {
  return objectsFromMatrix(parseCsvMatrix(text));
}

function rowsFromImportPayload(payload) {
  payload = payload || {};
  if (payload.csv) return objectsFromCsv(payload.csv);
  if (payload.matrix && payload.matrix.length) return objectsFromMatrix(payload.matrix);
  return payload.rows || [];
}

function validateUserChange(users, actorEmail, nextUser) {
  var email = trimText(nextUser.email).toLowerCase();
  if (!email || email.indexOf('@') === -1) return '請輸入有效的 Email';
  if (nextUser.role !== ROLE.STAFF && nextUser.role !== ROLE.MANAGER) return '角色不正確';
  var activeManagers = (users || []).filter(function (user) {
    return user.role === ROLE.MANAGER && String(user.active) === 'true' && trimText(user.email).toLowerCase() !== email;
  });
  var becomingInactiveManager = !(nextUser.role === ROLE.MANAGER && String(nextUser.active) === 'true');
  var current = null;
  (users || []).forEach(function (user) {
    if (trimText(user.email).toLowerCase() === email) current = user;
  });
  var wasLastManager = current && current.role === ROLE.MANAGER && String(current.active) === 'true' && activeManagers.length === 0;
  if (wasLastManager && becomingInactiveManager) return '至少要保留一位啟用中的管理者';
  if (trimText(actorEmail).toLowerCase() === email && becomingInactiveManager) {
    if (activeManagers.length === 0) return '不能停用自己的管理者權限';
  }
  return '';
}

function stocktakeFiltersValid(filters) {
  filters = filters || {};
  if (!trimText(filters.companyId) && !trimText(filters.locationId) && !trimText(filters.departmentId)) {
    return '請至少選擇公司、位置或部門';
  }
  return '';
}

function assetMatchesStocktake(asset, filters) {
  if (!asset) return false;
  if (TERMINAL_STATUSES.indexOf(asset.status) !== -1) return false;
  if (filters.companyId && asset.companyId !== filters.companyId) return false;
  if (filters.locationId && asset.locationId !== filters.locationId) return false;
  if (filters.departmentId && asset.departmentId !== filters.departmentId) return false;
  return true;
}

function csvEscape(value) {
  var text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
  return text;
}

function toCsv(headers, rows) {
  var lines = [headers.map(csvEscape).join(',')];
  rows.forEach(function (row) {
    lines.push(headers.map(function (header) { return csvEscape(row[header]); }).join(','));
  });
  return lines.join('\n');
}

function changedFields(before, after) {
  var keys = [];
  var left = before || {};
  var right = after || {};
  Object.keys(FIELD_LABELS).forEach(function (key) {
    if (String(left[key] || '') !== String(right[key] || '')) keys.push(key);
  });
  return keys;
}
