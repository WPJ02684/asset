import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const rules = loadRules();

function loadRules() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(root + 'domain/rules.js', 'utf8'), context, { filename: 'domain/rules.js' });
  return context;
}

function must(asset, command) {
  const result = rules.applyMovement(asset, command);
  assert.equal(result.ok, true, `${command.type}: ${result.error}`);
  return result.asset;
}

const legacyHeaders = ['資產編號', '設備序號', '設備名稱', '廠牌', '型號', '規格', '購入日期', '購入價格', '地點', '備註1', '備註2'];

function legacyRow(values) {
  const row = {};
  legacyHeaders.forEach((header, index) => { row[header] = values[index] || ''; });
  return row;
}

const dispenser = legacyRow(['RA00001', '', '4F飲水機', '賀眾', 'UR-632AW-1', '', '114.07.02', '25000', '4F', '', '已貼']);

test('筆電流程：建檔、領用、移轉、送修、修畢、報廢核准', () => {
  let asset = rules.createAssetRecord({
    name: '筆電', categoryId: 'cat0002', companyId: 'co0001', locationId: 'loc0001', brand: 'Framework'
  }).asset;
  assert.equal(asset.status, 'in_stock');
  asset = must(asset, { type: 'issue', departmentId: 'dep0001', custodianName: '甲', issuedAt: '115.03.01' });
  assert.equal(asset.status, 'in_use');
  assert.equal(asset.issuedAt, '2026-03-01');
  const beforeTransfer = rules.movementView(asset);
  asset = must(asset, { type: 'transfer', departmentId: 'dep0001', custodianName: '乙', locationId: 'loc0001' });
  assert.equal(asset.custodianName, '乙');
  assert.notEqual(beforeTransfer.custodianName, rules.movementView(asset).custodianName);
  asset = must(asset, { type: 'repair_out', reason: '原廠' });
  assert.equal(asset.status, 'in_repair');
  assert.equal(asset.custodianName, '乙');
  asset = must(asset, { type: 'repair_in' });
  assert.equal(asset.status, 'in_use');
  const snapshot = rules.snapshotAsset(asset);
  asset = must(asset, { type: 'scrap_request', reason: '無法修復' });
  assert.equal(asset.status, 'pending_scrap');
  const blocked = rules.applyMovement(asset, { type: 'transfer', departmentId: 'dep0001', custodianName: '丙', locationId: 'loc0001' });
  assert.equal(blocked.ok, false);
  asset = must(asset, { type: 'scrap_approve' });
  assert.equal(asset.status, 'scrapped');
  const again = rules.applyMovement(asset, { type: 'issue', departmentId: 'dep0001', custodianName: '甲', issuedAt: '2026-04-01' });
  assert.equal(again.ok, false);
  const restored = must(
    rules.applyMovement(rules.createAssetRecord({ name: '筆電2', categoryId: 'c', companyId: 'co', locationId: 'loc' }).asset, {
      type: 'issue', departmentId: 'dep0001', custodianName: '甲', issuedAt: '2026-03-01'
    }).asset,
    { type: 'scrap_request', reason: '測試退回' }
  );
  const rejected = must(restored, { type: 'scrap_reject', snapshot });
  assert.equal(rejected.status, 'in_use');
  assert.equal(rejected.custodianName, '乙');
});

test('歸還清空保管資料，修畢時沒有保管人則回在庫', () => {
  let asset = rules.createAssetRecord({ name: '桌', categoryId: 'c', companyId: 'co', locationId: 'loc0001' }).asset;
  asset = must(asset, { type: 'issue', departmentId: 'dep', custodianName: '甲', issuedAt: '2026-01-02' });
  asset = must(asset, { type: 'return' });
  assert.equal(asset.status, 'in_stock');
  assert.equal(asset.custodianName, '');
  assert.equal(asset.locationId, 'loc0001');
  asset = must(asset, { type: 'repair_out', reason: '卡紙' });
  asset = must(asset, { type: 'repair_in' });
  assert.equal(asset.status, 'in_stock');
});

test('作廢核准必須填原因，退回還原申請前狀態', () => {
  let asset = rules.createAssetRecord({ name: '重複筆電', categoryId: 'c', companyId: 'co', locationId: 'loc' }).asset;
  const snapshot = rules.snapshotAsset(asset);
  asset = must(asset, { type: 'void_request', reason: '重複登錄' });
  const missing = rules.applyMovement(asset, { type: 'void_approve', decisionReason: '  ' });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /原因/);
  const rejected = must(asset, { type: 'void_reject', snapshot });
  assert.equal(rejected.status, 'in_stock');
  asset = must(rejected, { type: 'void_request', reason: '重複登錄' });
  asset = must(asset, { type: 'void_approve', decisionReason: '與 RA00022 重複' });
  assert.equal(asset.status, 'voided');
});

test('移轉至少要改變一項，使用中才能歸還', () => {
  let asset = rules.createAssetRecord({ name: '椅', categoryId: 'c', companyId: 'co', locationId: 'loc' }).asset;
  const same = rules.applyMovement(asset, { type: 'transfer', locationId: 'loc', departmentId: 'dep', custodianName: '甲' });
  assert.equal(same.ok, false);
  asset = must(asset, { type: 'issue', departmentId: 'dep', custodianName: '甲', issuedAt: '2026-02-02' });
  const unchanged = rules.applyMovement(asset, { type: 'transfer', locationId: 'loc', departmentId: 'dep', custodianName: '甲' });
  assert.equal(unchanged.ok, false);
  const repair = rules.applyMovement(asset, { type: 'void_request', reason: '誤建' });
  assert.equal(repair.ok, true);
});

test('送修中不能申請作廢，基本資料不能改位置', () => {
  let asset = rules.createAssetRecord({ name: '印表機', categoryId: 'c', companyId: 'co', locationId: 'loc' }).asset;
  asset = must(asset, { type: 'repair_out', reason: '卡紙' });
  assert.equal(rules.applyMovement(asset, { type: 'void_request', reason: '誤建' }).ok, false);
  const updated = must(asset, { type: 'update', patch: { name: '印表機 A', locationId: 'elsewhere', status: 'scrapped' } });
  assert.equal(updated.name, '印表機 A');
  assert.equal(updated.locationId, 'loc');
  assert.equal(updated.status, 'in_repair');
});

test('總務不能核准或匯出，管理者可以', () => {
  assert.equal(rules.can('staff', 'requestScrap'), true);
  assert.equal(rules.can('staff', 'requestVoid'), true);
  assert.equal(rules.can('staff', 'decideScrap'), false);
  assert.equal(rules.can('staff', 'decideVoid'), false);
  assert.equal(rules.can('staff', 'export'), false);
  assert.equal(rules.can('staff', 'manageUsers'), false);
  assert.equal(rules.can('manager', 'decideScrap'), true);
  assert.equal(rules.can('manager', 'export'), true);
  assert.equal(rules.can('manager', 'disableMaster'), true);
  const users = [{ email: 'boss@gmail.com', role: 'manager', active: 'true' }];
  assert.match(rules.validateUserChange(users, 'boss@gmail.com', {
    email: 'boss@gmail.com', role: 'staff', active: 'true'
  }), /管理者/);
  assert.equal(rules.validateUserChange(users, 'boss@gmail.com', {
    email: 'staff@gmail.com', role: 'staff', active: 'true'
  }), '');
});

test('既有清冊列：民國日期、X 與重複編號', () => {
  const row = rules.normalizeLegacyRow(dispenser, { defaultCompany: '天長地久' });
  assert.equal(row.errors.length, 0);
  assert.equal(row.record.assetId, 'RA00001');
  assert.equal(row.record.name, '4F飲水機');
  assert.equal(row.record.locationName, '4F');
  assert.equal(row.record.companyName, '天長地久');
  assert.equal(row.record.categoryName, '未分類');
  assert.equal(row.record.status, 'in_stock');
  assert.equal(row.record.purchaseDate, '2025-07-02');
  assert.equal(row.record.purchaseAmount, '25000');
  assert.equal(row.record.note, '已貼');

  const blank = rules.normalizeLegacyRow(legacyRow(['RA00002', '', '4F咖啡機', 'PHILIPS', 'EP2231', '', 'X', 'X', '4F', '', '已貼']), {
    defaultCompany: '天長地久'
  });
  assert.equal(blank.record.purchaseDate, '');
  assert.equal(blank.record.purchaseAmount, '');

  assert.equal(rules.parseDateInput('114.13.01').ok, false);
  const duplicated = rules.reviewImportRows([dispenser, dispenser], { defaultCompany: '天長地久', existingIds: [] });
  assert.equal(duplicated.rows[0].blocked, true);
  assert.equal(duplicated.rows[1].blocked, true);
  const exists = rules.reviewImportRows([dispenser], { defaultCompany: '天長地久', existingIds: ['RA00001'] });
  assert.ok(exists.rows[0].errors.includes('編號已存在'));
  assert.equal(rules.nextAssetId(rules.maxAssetSeq(['RA00001', 'RA00174'])), 'RA00175');
});

test('範本有保管人時要有部門和領用日期', () => {
  const headers = rules.TEMPLATE_HEADERS;
  const values = ['', '筆電', '資訊設備', '天長地久', '4F', '', '甲', '', '', '', '', '', '', '', '', ''];
  const raw = {};
  headers.forEach((header, index) => { raw[header] = values[index]; });
  const review = rules.reviewImportRows([raw], { mode: 'template', existingIds: [] });
  assert.equal(review.rows[0].blocked, true);
  assert.ok(review.rows[0].errors.some((error) => error.includes('使用部門')));
  raw['使用部門'] = '管理部';
  raw['領用日期'] = '115.03.01';
  const ready = rules.reviewImportRows([raw], { mode: 'template', existingIds: [] });
  assert.equal(ready.rows[0].blocked, false);
  assert.equal(ready.rows[0].record.status, 'in_use');
  assert.equal(ready.rows[0].record.issuedAt, '2026-03-01');
});

test('標題列會被跳過，盤點至少要一個範圍', () => {
  const matrix = [
    ['天長地久列管資產表'],
    legacyHeaders,
    ['RA00001', '', '4F飲水機', '賀眾', 'UR-632AW-1', '', '114.07.02', '25000', '4F', '', '已貼']
  ];
  const rows = rules.objectsFromMatrix(matrix);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['設備名稱'], '4F飲水機');
  const fromCsv = rules.rowsFromImportPayload({ csv: '標題\n' + rules.templateCsv() + '\n,筆電,資訊設備,天長地久,4F,,,,,,,,,,,\n' });
  assert.equal(fromCsv.length, 1);
  assert.equal(fromCsv[0]['資產名稱'], '筆電');
  assert.match(rules.stocktakeFiltersValid({}), /至少/);
  assert.equal(rules.stocktakeFiltersValid({ locationId: 'loc0001' }), '');
  assert.equal(rules.assetMatchesStocktake({ status: 'scrapped', locationId: 'loc0001' }, { locationId: 'loc0001' }), false);
  assert.equal(rules.assetMatchesStocktake({ status: 'in_use', locationId: 'loc0001', companyId: 'co', departmentId: 'dep' }, { locationId: 'loc0001' }), true);
});

test('現有清冊 174 筆可匯入，下一號是 RA00175', () => {
  const matrix = JSON.parse(execFileSync('python3', ['-'], {
    input: `
import json, zipfile, xml.etree.ElementTree as ET
from pathlib import Path
p = Path(${JSON.stringify(root + '列管資產明細-115.06.22.xlsx')})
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
    rows = {}
    max_col = 0
    for row in sheet.findall('m:sheetData/m:row', NS):
        for c in row.findall('m:c', NS):
            ci, ri = colrow(c.attrib['r'])
            max_col = max(max_col, ci)
            t = c.attrib.get('t'); v = c.find('m:v', NS)
            val = ''
            if t == 's' and v is not None and v.text: val = strings[int(v.text)]
            elif v is not None and v.text: val = v.text
            rows.setdefault(ri, {})[ci] = val
    matrix = []
    for ri in sorted(rows):
        matrix.append([rows[ri].get(ci, '') for ci in range(1, max_col + 1)])
print(json.dumps(matrix, ensure_ascii=False))
`,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024
  }));
  const rows = rules.objectsFromMatrix(matrix);
  const review = rules.reviewImportRows(rows, { defaultCompany: '天長地久', existingIds: [] });
  assert.equal(review.mode, 'legacy');
  assert.equal(rows.length, 174);
  assert.equal(review.rows.filter((row) => row.blocked).length, 0);
  const first = review.rows[0].record;
  assert.equal(first.assetId, 'RA00001');
  assert.equal(first.name, '4F飲水機');
  assert.equal(first.locationName, '4F');
  assert.equal(first.purchaseDate, '2025-07-02');
  assert.equal(first.purchaseAmount, '25000');
  const ids = review.rows.map((row) => row.record.assetId);
  assert.equal(new Set(ids).size, 174);
  assert.equal(rules.nextAssetId(rules.maxAssetSeq(ids)), 'RA00175');
});

test('伺服端與畫面腳本可以解析', () => {
  const files = fs.readdirSync(root + 'src').filter((name) => name.endsWith('.gs'));
  files.forEach((name) => {
    const code = fs.readFileSync(root + 'src/' + name, 'utf8');
    assert.doesNotThrow(() => new Function(code), name);
  });
  const html = fs.readFileSync(root + 'ui/App.html', 'utf8');
  const script = html.replace(/^<script>\n?/, '').replace(/\n?<\/script>\s*$/, '');
  assert.doesNotThrow(() => new Function(script), 'ui/App.html');
});
