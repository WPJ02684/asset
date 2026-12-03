import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dataFile = fileURLToPath(new URL('./data.json', import.meta.url));
const rules = loadRules();
const PORT = Number(process.env.PORT || 5173);

function loadRules() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(root + 'domain/rules.js', 'utf8'), context, { filename: 'domain/rules.js' });
  return context;
}

function nowTaipei() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

function emptyDb() {
  return {
    users: [],
    companies: [],
    categories: [],
    departments: [],
    locations: [],
    assets: [],
    movements: [],
    approvals: [],
    stocktakes: [],
    stocktakeLines: [],
    meta: { assetSeq: '0', movementSeq: '0', approvalSeq: '0', stocktakeSeq: '0' }
  };
}

function seedDb() {
  const db = emptyDb();
  const stamp = nowTaipei();
  db.companies.push({ id: 'co0001', name: '天長地久', active: 'true' });
  [
    ['cat0001', '未分類'],
    ['cat0002', '資訊設備'],
    ['cat0003', '辦公家具'],
    ['cat0004', '家電'],
    ['cat0005', '其他']
  ].forEach(([id, name]) => db.categories.push({ id, name, active: 'true' }));
  db.locations.push({ id: 'loc0001', name: '4F', active: 'true' }, { id: 'loc0002', name: '12F', active: 'true' });
  db.users.push(
    { email: 'manager@local', name: '管理者', role: 'manager', active: 'true', createdAt: stamp, updatedAt: stamp },
    { email: 'staff@local', name: '總務', role: 'staff', active: 'true', createdAt: stamp, updatedAt: stamp }
  );
  try {
    importWorkbook(db);
  } catch (err) {
    console.error('既有清冊沒有匯入：' + err.message);
  }
  return db;
}

function workbookMatrix() {
  const file = root + '列管資產明細-115.06.22.xlsx';
  if (!fs.existsSync(file)) return [];
  const json = execFileSync('python3', ['-'], {
    input: `
import json, zipfile, xml.etree.ElementTree as ET
from pathlib import Path
p = Path(${JSON.stringify(file)})
NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with zipfile.ZipFile(p) as z:
    ss = ET.fromstring(z.read('xl/sharedStrings.xml'))
    strings = [''.join((t.text or '') for t in si.findall('.//m:t', NS)) for si in ss.findall('m:si', NS)]
    sheet = ET.fromstring(z.read('xl/worksheets/sheet1.xml'))
    def colrow(ref):
        col = ''; row = ''
        for ch in ref:
            if ch.isalpha(): col += ch
            else: row += ch
        n = 0
        for ch in col: n = n * 26 + (ord(ch) - 64)
        return n, int(row)
    rows = {}; max_col = 0
    for row in sheet.findall('m:sheetData/m:row', NS):
        for c in row.findall('m:c', NS):
            ci, ri = colrow(c.attrib['r'])
            max_col = max(max_col, ci)
            t = c.attrib.get('t'); v = c.find('m:v', NS)
            val = ''
            if t == 's' and v is not None and v.text: val = strings[int(v.text)]
            elif v is not None and v.text: val = v.text
            rows.setdefault(ri, {})[ci] = val
    matrix = [[rows[ri].get(ci, '') for ci in range(1, max_col + 1)] for ri in sorted(rows)]
print(json.dumps(matrix, ensure_ascii=False))
`,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024
  });
  return JSON.parse(json);
}

function importWorkbook(db) {
  const matrix = workbookMatrix();
  if (!matrix.length) return;
  const review = rules.reviewImportRows(rules.objectsFromMatrix(matrix), {
    defaultCompany: '天長地久',
    existingIds: []
  });
  const cache = importCache(db);
  review.rows.forEach((row) => {
    if (!row.blocked && row.record) materializeImport(db, row.record, 'manager@local', cache);
  });
  flushImport(db, cache);
}

function loadDb() {
  if (!fs.existsSync(dataFile)) {
    const db = seedDb();
    fs.writeFileSync(dataFile, JSON.stringify(db, null, 2));
    return db;
  }
  return JSON.parse(fs.readFileSync(dataFile, 'utf8'));
}

let queue = Promise.resolve();
function update(fn) {
  const run = queue.then(() => {
    const db = loadDb();
    const result = fn(db);
    fs.writeFileSync(dataFile, JSON.stringify(db, null, 2));
    return result;
  });
  queue = run.then(() => {}, () => {});
  return run;
}

function emailOf(req) {
  const match = /(?:^|;\s*)dev_email=([^;]+)/.exec(req.headers.cookie || '');
  const email = match ? decodeURIComponent(match[1]) : 'manager@local';
  return email === 'staff@local' ? email : 'manager@local';
}

function requireUser(db, email) {
  const user = db.users.find((item) => item.email === email);
  if (!user || user.active !== 'true') throw new Error('無權限');
  return user;
}
function requireAction(db, email, action) {
  const user = requireUser(db, email);
  if (!rules.can(user.role, action)) throw new Error('無權限');
  return user;
}

function indexBy(rows) {
  const map = {};
  rows.forEach((row) => { map[row.id] = row; });
  return map;
}
function mastersOf(db) {
  return {
    companies: indexBy(db.companies),
    categories: indexBy(db.categories),
    departments: indexBy(db.departments),
    locations: indexBy(db.locations)
  };
}
function nameOf(map, id) {
  return map[id] ? map[id].name : '';
}
function presentAsset(asset, masters) {
  return {
    assetId: asset.assetId,
    name: asset.name,
    categoryId: asset.categoryId,
    categoryName: nameOf(masters.categories, asset.categoryId),
    companyId: asset.companyId,
    companyName: nameOf(masters.companies, asset.companyId),
    locationId: asset.locationId,
    locationName: nameOf(masters.locations, asset.locationId),
    status: asset.status,
    statusLabel: rules.STATUS_LABELS[asset.status] || asset.status,
    departmentId: asset.departmentId,
    departmentName: nameOf(masters.departments, asset.departmentId),
    custodianName: asset.custodianName,
    issuedAt: asset.issuedAt,
    brand: asset.brand,
    model: asset.model,
    spec: asset.spec,
    serialNo: asset.serialNo,
    purchaseDate: asset.purchaseDate,
    purchaseAmount: asset.purchaseAmount,
    warrantyUntil: asset.warrantyUntil,
    attachmentUrl: asset.attachmentUrl,
    note: asset.note,
    createdAt: asset.createdAt,
    createdBy: asset.createdBy,
    updatedAt: asset.updatedAt,
    updatedBy: asset.updatedBy
  };
}
function presentMovement(row) {
  let before = {};
  let after = {};
  try { before = JSON.parse(row.beforeJson || '{}'); } catch { before = {}; }
  try { after = JSON.parse(row.afterJson || '{}'); } catch { after = {}; }
  return {
    movementId: row.movementId,
    assetId: row.assetId,
    type: row.type,
    typeLabel: rules.MOVEMENT_LABELS[row.type] || row.type,
    before,
    after,
    reason: row.reason,
    operatorEmail: row.operatorEmail,
    at: row.at,
    approvalId: row.approvalId
  };
}
function stampAsset(existing, asset, email) {
  const stamp = nowTaipei();
  asset.assetId = existing ? existing.assetId : asset.assetId;
  asset.createdAt = existing && existing.createdAt ? existing.createdAt : stamp;
  asset.createdBy = existing && existing.createdBy ? existing.createdBy : email;
  asset.updatedAt = stamp;
  asset.updatedBy = email;
  return asset;
}
function assertSelectable(map, id, previousId, label) {
  if (!rules.trimText(id)) throw new Error(label + '為必填');
  if (previousId && id === previousId) return;
  if (!map[id] || map[id].active !== 'true') throw new Error(label + '不存在或已停用');
}
function assertAssetMasters(db, asset, previous = {}) {
  const masters = mastersOf(db);
  assertSelectable(masters.categories, asset.categoryId, previous.categoryId, '類別');
  assertSelectable(masters.companies, asset.companyId, previous.companyId, '所屬公司');
  assertSelectable(masters.locations, asset.locationId, previous.locationId, '目前位置');
  if (asset.departmentId) assertSelectable(masters.departments, asset.departmentId, previous.departmentId, '使用部門');
}
function nextPrefixedId(db, key, prefix, width) {
  const next = (parseInt(db.meta[key] || '0', 10) || 0) + 1;
  db.meta[key] = String(next);
  return prefix + rules.padNumber(next, width);
}
function nextMasterId(prefix, rows) {
  let max = 0;
  rows.forEach((row) => {
    const matched = new RegExp('^' + prefix + '(\\d+)$').exec(row.id || '');
    if (matched) max = Math.max(max, parseInt(matched[1], 10));
  });
  return prefix + rules.padNumber(max + 1, 4);
}
function allocateAssetId(db) {
  const max = Math.max(rules.maxAssetSeq(db.assets.map((row) => row.assetId)), parseInt(db.meta.assetSeq || '0', 10) || 0);
  db.meta.assetSeq = String(max + 1);
  return rules.formatAssetId(max + 1);
}
function appendMovement(db, entry) {
  const id = entry.movementId || nextPrefixedId(db, 'movementSeq', 'MV', 6);
  db.movements.push({
    movementId: id,
    assetId: entry.assetId,
    type: entry.type,
    beforeJson: JSON.stringify(entry.before || {}),
    afterJson: JSON.stringify(entry.after || {}),
    reason: entry.reason || '',
    operatorEmail: entry.operatorEmail,
    at: entry.at || nowTaipei(),
    approvalId: entry.approvalId || ''
  });
  return id;
}
function findAsset(db, assetId) {
  return db.assets.find((row) => row.assetId === rules.trimText(assetId).toUpperCase()) || null;
}
function saveAsset(db, asset) {
  const index = db.assets.findIndex((row) => row.assetId === asset.assetId);
  if (index === -1) db.assets.push(asset);
  else db.assets[index] = asset;
}
function publicUser(user) {
  return { email: user.email, name: user.name, role: user.role, roleLabel: rules.ROLE_LABELS[user.role] || user.role };
}
function masterBundle(db) {
  return {
    companies: db.companies,
    categories: db.categories,
    departments: db.departments,
    locations: db.locations
  };
}

function apiBootstrap(db, email) {
  const user = db.users.find((item) => item.email === email);
  if (!user || user.active !== 'true') return { ok: false, code: 'forbidden', email };
  return {
    ok: true,
    user: publicUser(user),
    access: rules.permissionsFor(user.role),
    masters: masterBundle(db),
    labels: {
      status: rules.STATUS_LABELS,
      movement: rules.MOVEMENT_LABELS,
      field: rules.FIELD_LABELS,
      role: rules.ROLE_LABELS
    },
    pendingCount: db.approvals.filter((row) => row.status === 'pending').length
  };
}

function apiListAssets(db, email) {
  requireAction(db, email, 'view');
  const masters = mastersOf(db);
  return db.assets.map((asset) => presentAsset(asset, masters));
}
function apiGetAsset(db, email, assetId) {
  requireAction(db, email, 'view');
  const asset = findAsset(db, assetId);
  if (!asset) throw new Error('找不到資產');
  const movements = db.movements.filter((row) => row.assetId === asset.assetId).sort((a, b) => (a.at < b.at ? 1 : -1));
  const approvals = db.approvals.filter((row) => row.assetId === asset.assetId).sort((a, b) => (a.requestedAt < b.requestedAt ? 1 : -1));
  return { asset: presentAsset(asset, mastersOf(db)), movements: movements.map(presentMovement), approvals: approvals.map((row) => presentApproval(db, row)) };
}
function apiCreateAsset(db, email, payload) {
  const user = requireAction(db, email, 'create');
  const created = rules.createAssetRecord(payload || {});
  if (!created.ok) throw new Error(created.error);
  assertAssetMasters(db, created.asset, {});
  const asset = stampAsset(null, created.asset, user.email);
  asset.assetId = allocateAssetId(db);
  db.assets.push(asset);
  appendMovement(db, { assetId: asset.assetId, type: 'create', before: {}, after: rules.movementView(asset), operatorEmail: user.email });
  return presentAsset(asset, mastersOf(db));
}
function apiUpdateAsset(db, email, payload) {
  const user = requireAction(db, email, 'update');
  const existing = findAsset(db, payload && payload.assetId);
  if (!existing) throw new Error('找不到資產');
  const result = rules.applyMovement(existing, { type: 'update', patch: payload });
  if (!result.ok) throw new Error(result.error);
  assertAssetMasters(db, result.asset, existing);
  const asset = stampAsset(existing, result.asset, user.email);
  saveAsset(db, asset);
  appendMovement(db, { assetId: asset.assetId, type: 'update', before: rules.movementView(existing), after: rules.movementView(asset), operatorEmail: user.email });
  return presentAsset(asset, mastersOf(db));
}

function performMove(db, email, type, payload = {}) {
  const user = requireAction(db, email, 'move');
  const existing = findAsset(db, payload.assetId);
  if (!existing) throw new Error('找不到資產');
  const result = rules.applyMovement(existing, {
    type,
    departmentId: payload.departmentId,
    custodianName: payload.custodianName,
    issuedAt: payload.issuedAt,
    locationId: payload.locationId,
    reason: payload.reason
  });
  if (!result.ok) throw new Error(result.error);
  assertAssetMasters(db, result.asset, existing);
  const asset = stampAsset(existing, result.asset, user.email);
  saveAsset(db, asset);
  appendMovement(db, {
    assetId: asset.assetId,
    type,
    before: rules.movementView(existing),
    after: rules.movementView(asset),
    reason: rules.trimText(payload.reason),
    operatorEmail: user.email
  });
  return presentAsset(asset, mastersOf(db));
}

function presentApproval(db, row) {
  const asset = db.assets.find((item) => item.assetId === row.assetId);
  return {
    approvalId: row.approvalId,
    assetId: row.assetId,
    assetName: asset ? asset.name : '',
    type: row.type,
    typeLabel: row.type === 'scrap' ? '報廢' : '作廢',
    status: row.status,
    statusLabel: row.status === 'pending' ? '待審核' : row.status === 'approved' ? '已通過' : '已退回',
    requestReason: row.requestReason,
    decisionReason: row.decisionReason,
    requestedBy: row.requestedBy,
    requestedAt: row.requestedAt,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt
  };
}
function requestDecision(db, email, action, approvalType, movementType, payload = {}) {
  const user = requireAction(db, email, action);
  const existing = findAsset(db, payload.assetId);
  if (!existing) throw new Error('找不到資產');
  if (db.approvals.some((row) => row.assetId === existing.assetId && row.status === 'pending')) throw new Error('這筆資產已有待審核申請');
  const result = rules.applyMovement(existing, { type: movementType, reason: payload.reason });
  if (!result.ok) throw new Error(result.error);
  const approvalId = nextPrefixedId(db, 'approvalSeq', 'AP', 6);
  const stamp = nowTaipei();
  db.approvals.push({
    approvalId,
    assetId: existing.assetId,
    type: approvalType,
    status: 'pending',
    requestReason: rules.trimText(payload.reason),
    decisionReason: '',
    requestedBy: user.email,
    requestedAt: stamp,
    decidedBy: '',
    decidedAt: '',
    snapshotJson: JSON.stringify(rules.snapshotAsset(existing))
  });
  const asset = stampAsset(existing, result.asset, user.email);
  saveAsset(db, asset);
  appendMovement(db, {
    assetId: asset.assetId,
    type: movementType,
    before: rules.movementView(existing),
    after: rules.movementView(asset),
    reason: rules.trimText(payload.reason),
    operatorEmail: user.email,
    approvalId
  });
  return presentAsset(asset, mastersOf(db));
}
function apiDecideApproval(db, email, payload = {}) {
  const decision = payload.decision === 'approved' || payload.decision === 'rejected' ? payload.decision : '';
  if (!decision) throw new Error('請選擇核准或退回');
  const approval = db.approvals.find((row) => row.approvalId === rules.trimText(payload.approvalId));
  if (!approval) throw new Error('找不到申請');
  if (approval.status !== 'pending') throw new Error('這筆申請已處理');
  const user = requireAction(db, email, approval.type === 'void' ? 'decideVoid' : 'decideScrap');
  const existing = findAsset(db, approval.assetId);
  if (!existing) throw new Error('找不到資產');
  let snapshot = {};
  try { snapshot = JSON.parse(approval.snapshotJson || '{}'); } catch { snapshot = {}; }
  const movementType = approval.type === 'scrap'
    ? (decision === 'approved' ? 'scrap_approve' : 'scrap_reject')
    : (decision === 'approved' ? 'void_approve' : 'void_reject');
  const result = rules.applyMovement(existing, { type: movementType, decisionReason: payload.decisionReason, snapshot });
  if (!result.ok) throw new Error(result.error);
  approval.status = decision;
  approval.decisionReason = rules.trimText(payload.decisionReason);
  approval.decidedBy = user.email;
  approval.decidedAt = nowTaipei();
  const asset = stampAsset(existing, result.asset, user.email);
  saveAsset(db, asset);
  appendMovement(db, {
    assetId: asset.assetId,
    type: movementType,
    before: rules.movementView(existing),
    after: rules.movementView(asset),
    reason: rules.trimText(payload.decisionReason),
    operatorEmail: user.email,
    approvalId: approval.approvalId
  });
  return presentAsset(asset, mastersOf(db));
}

const RESULT_LABELS = { match: '相符', mismatch: '位置或保管人不符', missing: '找不到' };
function stocktakeTitle(filters, masters, stamp) {
  const parts = ['盤點', stamp.slice(0, 10)];
  if (filters.companyId && masters.companies[filters.companyId]) parts.push(masters.companies[filters.companyId].name);
  if (filters.locationId && masters.locations[filters.locationId]) parts.push(masters.locations[filters.locationId].name);
  if (filters.departmentId && masters.departments[filters.departmentId]) parts.push(masters.departments[filters.departmentId].name);
  return parts.join(' ');
}
function presentStocktake(db, stocktakeId) {
  const stocktake = db.stocktakes.find((row) => row.stocktakeId === stocktakeId);
  if (!stocktake) throw new Error('找不到盤點');
  const masters = mastersOf(db);
  const assets = Object.fromEntries(db.assets.map((asset) => [asset.assetId, asset]));
  const lines = db.stocktakeLines.filter((line) => line.stocktakeId === stocktake.stocktakeId).map((line) => {
    const asset = assets[line.assetId];
    const view = asset ? presentAsset(asset, masters) : { name: '（已刪除）' };
    return {
      assetId: line.assetId,
      name: view.name,
      status: view.status || '',
      statusLabel: view.statusLabel || '',
      locationName: view.locationName || '',
      departmentName: view.departmentName || '',
      custodianName: view.custodianName || '',
      result: line.result,
      resultLabel: RESULT_LABELS[line.result] || '',
      note: line.note,
      checkedBy: line.checkedBy,
      checkedAt: line.checkedAt
    };
  });
  return {
    stocktakeId: stocktake.stocktakeId,
    title: stocktake.title,
    companyId: stocktake.companyId,
    companyName: nameOf(masters.companies, stocktake.companyId),
    locationId: stocktake.locationId,
    locationName: nameOf(masters.locations, stocktake.locationId),
    departmentId: stocktake.departmentId,
    departmentName: nameOf(masters.departments, stocktake.departmentId),
    status: stocktake.status,
    statusLabel: stocktake.status === 'confirmed' ? '已確認' : '進行中',
    createdBy: stocktake.createdBy,
    createdAt: stocktake.createdAt,
    confirmedAt: stocktake.confirmedAt,
    lines
  };
}
function apiCreateStocktake(db, email, payload = {}) {
  const user = requireAction(db, email, 'stocktake');
  const filters = {
    companyId: rules.trimText(payload.companyId),
    locationId: rules.trimText(payload.locationId),
    departmentId: rules.trimText(payload.departmentId)
  };
  const error = rules.stocktakeFiltersValid(filters);
  if (error) throw new Error(error);
  const masters = mastersOf(db);
  if (filters.companyId) assertSelectable(masters.companies, filters.companyId, '', '所屬公司');
  if (filters.locationId) assertSelectable(masters.locations, filters.locationId, '', '目前位置');
  if (filters.departmentId) assertSelectable(masters.departments, filters.departmentId, '', '使用部門');
  const assets = db.assets.filter((asset) => rules.assetMatchesStocktake(asset, filters));
  const stamp = nowTaipei();
  const id = nextPrefixedId(db, 'stocktakeSeq', 'ST', 6);
  db.stocktakes.push({
    stocktakeId: id,
    title: stocktakeTitle(filters, masters, stamp),
    companyId: filters.companyId,
    locationId: filters.locationId,
    departmentId: filters.departmentId,
    status: 'open',
    createdBy: user.email,
    createdAt: stamp,
    confirmedAt: ''
  });
  assets.forEach((asset) => db.stocktakeLines.push({
    stocktakeId: id, assetId: asset.assetId, result: '', note: '', checkedBy: '', checkedAt: ''
  }));
  return { stocktakeId: id, count: assets.length };
}
function apiMarkStocktakeLine(db, email, payload = {}) {
  const user = requireAction(db, email, 'stocktake');
  if (!['match', 'mismatch', 'missing'].includes(payload.result)) throw new Error('請選擇盤點結果');
  const stocktake = db.stocktakes.find((row) => row.stocktakeId === rules.trimText(payload.stocktakeId));
  if (!stocktake) throw new Error('找不到盤點');
  if (stocktake.status !== 'open') throw new Error('盤點已確認，不能再修改');
  const line = db.stocktakeLines.find((row) => row.stocktakeId === stocktake.stocktakeId && row.assetId === rules.trimText(payload.assetId).toUpperCase());
  if (!line) throw new Error('這筆資產不在盤點清單');
  line.result = payload.result;
  line.note = rules.trimText(payload.note);
  line.checkedBy = user.email;
  line.checkedAt = nowTaipei();
  return { ok: true };
}
function apiConfirmStocktake(db, email, payload = {}) {
  requireAction(db, email, 'stocktake');
  const stocktake = db.stocktakes.find((row) => row.stocktakeId === rules.trimText(payload.stocktakeId));
  if (!stocktake) throw new Error('找不到盤點');
  if (stocktake.status !== 'open') throw new Error('盤點已確認');
  const lines = db.stocktakeLines.filter((line) => line.stocktakeId === stocktake.stocktakeId);
  const unmarked = lines.filter((line) => !line.result);
  if (unmarked.length) throw new Error('還有 ' + unmarked.length + ' 筆尚未標記');
  stocktake.status = 'confirmed';
  stocktake.confirmedAt = nowTaipei();
  return presentStocktake(db, stocktake.stocktakeId);
}

function importCache(db) {
  return {
    assetIds: Object.fromEntries(db.assets.map((row) => [row.assetId, true])),
    assetSeq: Math.max(rules.maxAssetSeq(db.assets.map((row) => row.assetId)), parseInt(db.meta.assetSeq || '0', 10) || 0),
    movementSeq: parseInt(db.meta.movementSeq || '0', 10) || 0,
    pendingAssets: [],
    pendingMovements: []
  };
}
function cachedMaster(db, key, name, companyId) {
  const wanted = rules.trimText(name);
  const found = db[key].find((row) => row.name === wanted && row.active === 'true' && (key !== 'departments' || row.companyId === companyId));
  if (found) return found.id;
  const prefix = { companies: 'co', categories: 'cat', departments: 'dep', locations: 'loc' }[key];
  const created = { id: nextMasterId(prefix, db[key]), name: wanted, active: 'true' };
  if (key === 'departments') created.companyId = companyId;
  db[key].push(created);
  return created.id;
}
function materializeImport(db, record, email, cache) {
  const companyId = cachedMaster(db, 'companies', record.companyName);
  const categoryId = cachedMaster(db, 'categories', record.categoryName || '未分類');
  const locationId = cachedMaster(db, 'locations', record.locationName);
  const departmentId = record.departmentName ? cachedMaster(db, 'departments', record.departmentName, companyId) : '';
  const draft = rules.createAssetRecord({
    assetId: record.assetId,
    name: record.name,
    categoryId,
    companyId,
    locationId,
    brand: record.brand,
    model: record.model,
    spec: record.spec,
    serialNo: record.serialNo,
    purchaseDate: record.purchaseDate,
    purchaseAmount: record.purchaseAmount,
    warrantyUntil: record.warrantyUntil,
    note: record.note
  });
  if (!draft.ok) throw new Error(draft.error);
  const asset = draft.asset;
  if (record.assetId) {
    if (cache.assetIds[record.assetId]) throw new Error('編號已存在');
    asset.assetId = record.assetId;
  } else {
    cache.assetSeq += 1;
    asset.assetId = rules.formatAssetId(cache.assetSeq);
  }
  cache.assetIds[asset.assetId] = true;
  cache.assetSeq = Math.max(cache.assetSeq, rules.assetSeqFromId(asset.assetId));
  if (record.status === rules.STATUS.IN_USE) {
    asset.status = rules.STATUS.IN_USE;
    asset.departmentId = departmentId;
    asset.custodianName = record.custodianName;
    asset.issuedAt = record.issuedAt;
  }
  stampAsset(null, asset, email);
  cache.movementSeq += 1;
  cache.pendingAssets.push(asset);
  cache.pendingMovements.push({
    movementId: 'MV' + rules.padNumber(cache.movementSeq, 6),
    assetId: asset.assetId,
    type: 'import',
    beforeJson: '{}',
    afterJson: JSON.stringify(rules.movementView(asset)),
    reason: '匯入建檔',
    operatorEmail: email,
    at: asset.createdAt,
    approvalId: ''
  });
  return asset;
}
function flushImport(db, cache) {
  db.assets.push(...cache.pendingAssets);
  db.movements.push(...cache.pendingMovements);
  db.meta.assetSeq = String(cache.assetSeq);
  db.meta.movementSeq = String(cache.movementSeq);
}
function apiPreviewImport(db, email, payload = {}) {
  requireAction(db, email, 'view');
  return rules.reviewImportRows(rules.rowsFromImportPayload(payload), {
    mode: payload.mode || 'auto',
    defaultCompany: payload.defaultCompany || '天長地久',
    existingIds: db.assets.map((row) => row.assetId)
  });
}
function apiCommitImport(db, email, payload = {}) {
  const user = requireAction(db, email, 'create');
  const selected = {};
  (payload.indexes || []).forEach((index) => { selected[Number(index)] = true; });
  const review = rules.reviewImportRows(rules.rowsFromImportPayload(payload), {
    mode: payload.mode || 'auto',
    defaultCompany: payload.defaultCompany || '天長地久',
    existingIds: db.assets.map((row) => row.assetId)
  });
  const cache = importCache(db);
  const imported = [];
  const failed = [];
  review.rows.forEach((row) => {
    if (!selected[row.index]) return;
    if (row.blocked || !row.record) {
      failed.push({ index: row.index, errors: row.errors });
      return;
    }
    try {
      imported.push(materializeImport(db, row.record, user.email, cache).assetId);
    } catch (err) {
      failed.push({ index: row.index, errors: [err.message || '匯入失敗'] });
    }
  });
  flushImport(db, cache);
  return { imported, failed, mode: review.mode };
}

const ASSET_EXPORT_HEADERS = [
  '資產編號', '資產名稱', '類別', '所屬公司', '目前位置', '狀態', '使用部門', '保管人', '領用日期',
  '品牌', '型號', '規格', '設備序號', '購入日期', '購入金額', '保固到期日', '照片或憑證', '備註',
  '建立時間', '建立人', '更新時間', '更新人'
];
function describeSnapshot(snapshot, masters) {
  if (!snapshot) return '';
  const names = {
    categoryId: masters.categories,
    companyId: masters.companies,
    locationId: masters.locations,
    departmentId: masters.departments
  };
  return Object.keys(rules.FIELD_LABELS).map((key) => {
    if (snapshot[key] == null || snapshot[key] === '') return '';
    let value = snapshot[key];
    if (key === 'status') value = rules.STATUS_LABELS[value] || value;
    else if (names[key] && names[key][value]) value = names[key][value].name;
    return rules.FIELD_LABELS[key] + '=' + value;
  }).filter(Boolean).join('；');
}
function apiExportAssets(db, email) {
  requireAction(db, email, 'export');
  const masters = mastersOf(db);
  const rows = db.assets.map((asset) => {
    const view = presentAsset(asset, masters);
    return {
      '資產編號': view.assetId, '資產名稱': view.name, '類別': view.categoryName, '所屬公司': view.companyName,
      '目前位置': view.locationName, '狀態': view.statusLabel, '使用部門': view.departmentName, '保管人': view.custodianName,
      '領用日期': view.issuedAt, '品牌': view.brand, '型號': view.model, '規格': view.spec, '設備序號': view.serialNo,
      '購入日期': view.purchaseDate, '購入金額': view.purchaseAmount, '保固到期日': view.warrantyUntil,
      '照片或憑證': view.attachmentUrl, '備註': view.note, '建立時間': view.createdAt, '建立人': view.createdBy,
      '更新時間': view.updatedAt, '更新人': view.updatedBy
    };
  });
  return rules.toCsv(ASSET_EXPORT_HEADERS, rows);
}
function apiExportMovements(db, email) {
  requireAction(db, email, 'export');
  const masters = mastersOf(db);
  const rows = db.movements.map((row) => {
    const view = presentMovement(row);
    return {
      '異動編號': view.movementId, '資產編號': view.assetId, '類型': view.typeLabel,
      '異動前': describeSnapshot(view.before, masters), '異動後': describeSnapshot(view.after, masters),
      '原因': view.reason, '操作者': view.operatorEmail, '時間': view.at, '審核單號': view.approvalId
    };
  });
  return rules.toCsv(['異動編號', '資產編號', '類型', '異動前', '異動後', '原因', '操作者', '時間', '審核單號'], rows);
}

function apiSaveMaster(db, email, payload = {}) {
  const sheet = { company: 'companies', category: 'categories', department: 'departments', location: 'locations' }[payload.type];
  if (!sheet) throw new Error('主檔類型不正確');
  const active = payload.active === false || payload.active === 'false' ? 'false' : 'true';
  requireAction(db, email, active === 'false' ? 'disableMaster' : 'addMaster');
  const name = rules.trimText(payload.name);
  if (!name) throw new Error('名稱為必填');
  const companyId = rules.trimText(payload.companyId);
  const duplicate = db[sheet].some((row) => row.id !== payload.id && row.active === 'true' && row.name === name && (sheet !== 'departments' || row.companyId === companyId));
  if (duplicate) throw new Error('已有相同名稱');
  if (payload.id) {
    const existing = db[sheet].find((row) => row.id === payload.id);
    if (!existing) throw new Error('找不到資料');
    existing.name = name;
    existing.active = active;
    if (sheet === 'departments') existing.companyId = companyId || existing.companyId;
    return { ...existing };
  }
  const prefix = { companies: 'co', categories: 'cat', departments: 'dep', locations: 'loc' }[sheet];
  const created = { id: nextMasterId(prefix, db[sheet]), name, active: 'true' };
  if (sheet === 'departments') created.companyId = companyId;
  db[sheet].push(created);
  return created;
}
function apiSaveUser(db, email, payload = {}) {
  const actor = requireAction(db, email, 'manageUsers');
  const nextEmail = rules.trimText(payload.email).toLowerCase();
  const name = rules.trimText(payload.name);
  if (!name) throw new Error('姓名為必填');
  const next = {
    email: nextEmail,
    name,
    role: payload.role,
    active: payload.active === false || payload.active === 'false' ? 'false' : 'true'
  };
  const error = rules.validateUserChange(db.users, actor.email, next);
  if (error) throw new Error(error);
  const existing = db.users.find((user) => user.email.toLowerCase() === nextEmail);
  const stamp = nowTaipei();
  const record = {
    email: nextEmail,
    name,
    role: next.role,
    active: next.active,
    createdAt: existing ? existing.createdAt : stamp,
    updatedAt: stamp
  };
  if (existing) Object.assign(existing, record);
  else db.users.push(record);
  record.roleLabel = rules.ROLE_LABELS[record.role] || record.role;
  return record;
}

const handlers = {
  apiBootstrap: (db, email) => apiBootstrap(db, email),
  apiListAssets,
  apiGetAsset,
  apiCreateAsset,
  apiUpdateAsset,
  apiIssue: (db, email, payload) => performMove(db, email, 'issue', payload),
  apiReturnAsset: (db, email, payload) => performMove(db, email, 'return', payload),
  apiTransfer: (db, email, payload) => performMove(db, email, 'transfer', payload),
  apiRepairOut: (db, email, payload) => performMove(db, email, 'repair_out', payload),
  apiRepairIn: (db, email, payload) => performMove(db, email, 'repair_in', payload),
  apiRequestScrap: (db, email, payload) => requestDecision(db, email, 'requestScrap', 'scrap', 'scrap_request', payload),
  apiRequestVoid: (db, email, payload) => requestDecision(db, email, 'requestVoid', 'void', 'void_request', payload),
  apiListApprovals: (db, email) => {
    requireAction(db, email, 'view');
    return db.approvals.map((row) => presentApproval(db, row)).sort((a, b) => (a.requestedAt < b.requestedAt ? 1 : -1));
  },
  apiDecideApproval,
  apiTemplateCsv: (db, email) => {
    requireAction(db, email, 'view');
    return rules.templateCsv();
  },
  apiPreviewImport,
  apiCommitImport,
  apiListStocktakes: (db, email) => {
    requireAction(db, email, 'stocktake');
    return db.stocktakes.map((row) => {
      const mine = db.stocktakeLines.filter((line) => line.stocktakeId === row.stocktakeId);
      return {
        ...row,
        statusLabel: row.status === 'confirmed' ? '已確認' : '進行中',
        total: mine.length,
        marked: mine.filter((line) => line.result).length
      };
    }).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  },
  apiGetStocktake: (db, email, id) => {
    requireAction(db, email, 'stocktake');
    return presentStocktake(db, rules.trimText(id));
  },
  apiCreateStocktake,
  apiMarkStocktakeLine,
  apiConfirmStocktake,
  apiListUsers: (db, email) => {
    requireAction(db, email, 'manageUsers');
    return db.users.map((user) => ({ ...user, roleLabel: rules.ROLE_LABELS[user.role] || user.role }));
  },
  apiSaveUser,
  apiExportAssets,
  apiExportMovements,
  apiSaveMaster
};
const reads = new Set(['apiBootstrap', 'apiListAssets', 'apiGetAsset', 'apiListApprovals', 'apiTemplateCsv', 'apiPreviewImport', 'apiListStocktakes', 'apiGetStocktake', 'apiListUsers', 'apiExportAssets', 'apiExportMovements']);

function page(email) {
  const user = email === 'staff@local' ? '總務 staff@local' : '管理者 manager@local';
  const next = email === 'staff@local' ? 'manager@local' : 'staff@local';
  const nextLabel = email === 'staff@local' ? '改以管理者操作' : '改以總務操作';
  let html = fs.readFileSync(root + 'ui/Index.html', 'utf8');
  html = html.replace("<?!= include('ui/Styles'); ?>", fs.readFileSync(root + 'ui/Styles.html', 'utf8'));
  html = html.replace('<body>', `<body>
    <div id="devbar">本機預覽，不是 Google 登入。目前是${user}。<button type="button" id="dev-switch">${nextLabel}</button></div>
    <style>
      #devbar { position: sticky; top: 0; z-index: 30; display: flex; gap: 12px; align-items: center; padding: 8px 16px; background: #f0c36a; color: #17211e; font-size: 13px; }
      #devbar button { border: 0; border-radius: 999px; background: #17211e; color: white; padding: 4px 10px; cursor: pointer; }
    </style>
    <script>
      document.getElementById('dev-switch').onclick = function () {
        document.cookie = 'dev_email=${next}; Path=/; SameSite=Lax';
        location.reload();
      };
      Object.defineProperty(window, 'google', { value: { script: {
        get run() {
          var success = function () {}, failure = function () {};
          return new Proxy({}, { get: function (_, prop) {
            if (prop === 'withSuccessHandler') return function (fn) { success = fn; return this; };
            if (prop === 'withFailureHandler') return function (fn) { failure = fn; return this; };
            return function (payload) {
              fetch('/api/' + prop, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload: payload === undefined ? null : payload }) })
                .then(function (res) { return res.json(); })
                .then(function (result) { if (!result.ok) failure({ message: result.error || '操作失敗' }); else success(result.data); })
                .catch(function (err) { failure({ message: err.message || '操作失敗' }); });
            };
          } });
        }
      } } });
    </script>`);
  html = html.replace("<?!= include('ui/App'); ?>", fs.readFileSync(root + 'ui/App.html', 'utf8'));
  return html;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 20 * 1024 * 1024) reject(new Error('資料太大'));
      else chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); } catch { reject(new Error('資料格式不正確')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(page(emailOf(req)));
      return;
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5);
      const handler = handlers[name];
      if (!handler) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: '找不到功能' }));
        return;
      }
      const body = await readBody(req);
      const email = emailOf(req);
      const data = reads.has(name)
        ? handler(loadDb(), email, body.payload)
        : await update((db) => handler(db, email, body.payload));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, data }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('找不到頁面');
  } catch (err) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: err.message || '操作失敗' }));
  }
});

server.listen(PORT, () => {
  console.log('本機預覽 http://localhost:' + PORT);
  console.log('預設以管理者 manager@local 登入，可在頁首改成總務。');
});
