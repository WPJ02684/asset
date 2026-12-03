var ASSET_EXPORT_HEADERS = [
  '資產編號', '資產名稱', '類別', '所屬公司', '目前位置', '狀態', '使用部門', '保管人', '領用日期',
  '品牌', '型號', '規格', '設備序號', '購入日期', '購入金額', '保固到期日', '照片或憑證', '備註',
  '建立時間', '建立人', '更新時間', '更新人'
];

var MOVEMENT_EXPORT_HEADERS = ['異動編號', '資產編號', '類型', '異動前', '異動後', '原因', '操作者', '時間', '審核單號'];

function apiTemplateCsv() {
  requireAction('view');
  return templateCsv();
}

function apiPreviewImport(payload) {
  requireAction('view');
  payload = payload || {};
  var existingIds = readTable('Assets').map(function (row) { return row.assetId; });
  return reviewImportRows(rowsFromImportPayload(payload), {
    mode: payload.mode || 'auto',
    defaultCompany: payload.defaultCompany || '天長地久',
    existingIds: existingIds
  });
}

function cachedMaster(cache, sheetName, name, companyId) {
  var wanted = trimText(name);
  var list = cache[sheetName];
  for (var i = 0; i < list.length; i++) {
    if (list[i].name !== wanted || list[i].active !== 'true') continue;
    if (sheetName === 'Departments' && list[i].companyId !== companyId) continue;
    return list[i].id;
  }
  var created = {
    id: nextMasterId(masterPrefix(sheetName), list),
    name: wanted,
    active: 'true'
  };
  if (sheetName === 'Departments') created.companyId = companyId;
  appendRecord(sheetName, created);
  list.push(created);
  return created.id;
}

function materializeImport(record, email, cache) {
  var companyId = cachedMaster(cache, 'Companies', record.companyName);
  var categoryId = cachedMaster(cache, 'Categories', record.categoryName || '未分類');
  var locationId = cachedMaster(cache, 'Locations', record.locationName);
  var departmentId = record.departmentName ? cachedMaster(cache, 'Departments', record.departmentName, companyId) : '';
  var draft = createAssetRecord({
    assetId: record.assetId,
    name: record.name,
    categoryId: categoryId,
    companyId: companyId,
    locationId: locationId,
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
  var asset = draft.asset;
  if (record.assetId) {
    if (cache.assetIds[record.assetId]) throw new Error('編號已存在');
    asset.assetId = record.assetId;
  } else {
    cache.assetSeq += 1;
    asset.assetId = formatAssetId(cache.assetSeq);
  }
  cache.assetIds[asset.assetId] = true;
  cache.assetSeq = Math.max(cache.assetSeq, assetSeqFromId(asset.assetId));
  if (record.status === STATUS.IN_USE) {
    asset.status = STATUS.IN_USE;
    asset.departmentId = departmentId;
    asset.custodianName = record.custodianName;
    asset.issuedAt = record.issuedAt;
  }
  stampAsset(null, asset, email);
  cache.movementSeq += 1;
  cache.pendingAssets.push(asset);
  cache.pendingMovements.push({
    movementId: 'MV' + padNumber(cache.movementSeq, 6),
    assetId: asset.assetId,
    type: 'import',
    beforeJson: JSON.stringify({}),
    afterJson: JSON.stringify(movementView(asset)),
    reason: '匯入建檔',
    operatorEmail: email,
    at: asset.createdAt,
    approvalId: ''
  });
  return asset;
}

function apiCommitImport(payload) {
  var user = requireAction('create');
  payload = payload || {};
  var selected = {};
  (payload.indexes || []).forEach(function (index) { selected[Number(index)] = true; });
  return withLock(function () {
    var sourceRows = rowsFromImportPayload(payload);
    var existingIds = readTable('Assets').map(function (row) { return row.assetId; });
    var review = reviewImportRows(sourceRows, {
      mode: payload.mode || 'auto',
      defaultCompany: payload.defaultCompany || '天長地久',
      existingIds: existingIds
    });
    var assetIds = {};
    existingIds.forEach(function (id) { assetIds[id] = true; });
    var cache = {
      Companies: readTable('Companies'),
      Categories: readTable('Categories'),
      Locations: readTable('Locations'),
      Departments: readTable('Departments'),
      assetIds: assetIds,
      assetSeq: Math.max(maxAssetSeq(existingIds), parseInt(getMeta('assetSeq') || '0', 10) || 0),
      movementSeq: parseInt(getMeta('movementSeq') || '0', 10) || 0,
      pendingAssets: [],
      pendingMovements: []
    };
    var imported = [];
    var failed = [];
    review.rows.forEach(function (row) {
      if (!selected[row.index]) return;
      if (row.blocked || !row.record) {
        failed.push({ index: row.index, errors: row.errors });
        return;
      }
      try {
        imported.push(materializeImport(row.record, user.email, cache).assetId);
      } catch (err) {
        failed.push({ index: row.index, errors: [err.message || '匯入失敗'] });
      }
    });
    appendRecords('Assets', cache.pendingAssets);
    appendRecords('Movements', cache.pendingMovements);
    setMeta('assetSeq', String(cache.assetSeq));
    setMeta('movementSeq', String(cache.movementSeq));
    return { imported: imported, failed: failed, mode: review.mode };
  });
}

function apiExportAssets() {
  requireAction('export');
  var masters = loadMasters();
  var rows = readTable('Assets').map(function (asset) {
    var view = presentAsset(asset, masters);
    return {
      '資產編號': view.assetId,
      '資產名稱': view.name,
      '類別': view.categoryName,
      '所屬公司': view.companyName,
      '目前位置': view.locationName,
      '狀態': view.statusLabel,
      '使用部門': view.departmentName,
      '保管人': view.custodianName,
      '領用日期': view.issuedAt,
      '品牌': view.brand,
      '型號': view.model,
      '規格': view.spec,
      '設備序號': view.serialNo,
      '購入日期': view.purchaseDate,
      '購入金額': view.purchaseAmount,
      '保固到期日': view.warrantyUntil,
      '照片或憑證': view.attachmentUrl,
      '備註': view.note,
      '建立時間': view.createdAt,
      '建立人': view.createdBy,
      '更新時間': view.updatedAt,
      '更新人': view.updatedBy
    };
  });
  return toCsv(ASSET_EXPORT_HEADERS, rows);
}

function describeSnapshot(snapshot, masters) {
  if (!snapshot) return '';
  var names = {
    categoryId: masters.categories,
    companyId: masters.companies,
    locationId: masters.locations,
    departmentId: masters.departments
  };
  return Object.keys(FIELD_LABELS).map(function (key) {
    if (snapshot[key] == null || snapshot[key] === '') return '';
    var value = snapshot[key];
    if (key === 'status') value = STATUS_LABELS[value] || value;
    else if (names[key] && names[key][value]) value = names[key][value].name;
    return FIELD_LABELS[key] + '=' + value;
  }).filter(Boolean).join('；');
}

function apiExportMovements() {
  requireAction('export');
  var masters = loadMasters();
  var rows = readTable('Movements').map(function (row) {
    var view = presentMovement(row);
    return {
      '異動編號': view.movementId,
      '資產編號': view.assetId,
      '類型': view.typeLabel,
      '異動前': describeSnapshot(view.before, masters),
      '異動後': describeSnapshot(view.after, masters),
      '原因': view.reason,
      '操作者': view.operatorEmail,
      '時間': view.at,
      '審核單號': view.approvalId
    };
  });
  return toCsv(MOVEMENT_EXPORT_HEADERS, rows);
}
