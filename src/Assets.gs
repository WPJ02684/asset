function nameOf(map, id) {
  return map[id] ? map[id].name : '';
}

function presentAsset(asset, masters) {
  masters = masters || loadMasters();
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
    statusLabel: STATUS_LABELS[asset.status] || asset.status,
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
  var before = {};
  var after = {};
  try { before = JSON.parse(row.beforeJson || '{}'); } catch (err) { before = {}; }
  try { after = JSON.parse(row.afterJson || '{}'); } catch (err) { after = {}; }
  return {
    movementId: row.movementId,
    assetId: row.assetId,
    type: row.type,
    typeLabel: MOVEMENT_LABELS[row.type] || row.type,
    before: before,
    after: after,
    reason: row.reason,
    operatorEmail: row.operatorEmail,
    at: row.at,
    approvalId: row.approvalId
  };
}

function stampAsset(existing, asset, email) {
  var stamp = nowTaipei();
  asset.assetId = existing ? existing.assetId : asset.assetId;
  asset.createdAt = existing && existing.createdAt ? existing.createdAt : stamp;
  asset.createdBy = existing && existing.createdBy ? existing.createdBy : email;
  asset.updatedAt = stamp;
  asset.updatedBy = email;
  return asset;
}

function assertSelectable(map, id, previousId, label) {
  if (!trimText(id)) throw new Error(label + '為必填');
  if (previousId && id === previousId) return;
  if (!map[id] || map[id].active !== 'true') throw new Error(label + '不存在或已停用');
}

function assertAssetMasters(asset, previous) {
  var masters = loadMasters();
  previous = previous || {};
  assertSelectable(masters.categories, asset.categoryId, previous.categoryId, '類別');
  assertSelectable(masters.companies, asset.companyId, previous.companyId, '所屬公司');
  assertSelectable(masters.locations, asset.locationId, previous.locationId, '目前位置');
  if (asset.departmentId) assertSelectable(masters.departments, asset.departmentId, previous.departmentId, '使用部門');
}

function appendMovement(entry) {
  var id = entry.movementId || nextPrefixedId('movementSeq', 'MV', 6);
  appendRecord('Movements', {
    movementId: id,
    assetId: entry.assetId,
    type: entry.type,
    beforeJson: JSON.stringify(entry.before || {}),
    afterJson: JSON.stringify(entry.after || {}),
    reason: entry.reason || '',
    operatorEmail: entry.operatorEmail,
    at: nowTaipei(),
    approvalId: entry.approvalId || ''
  });
  return id;
}

function allocateAssetId() {
  var ids = readTable('Assets').map(function (row) { return row.assetId; });
  var max = Math.max(maxAssetSeq(ids), parseInt(getMeta('assetSeq') || '0', 10) || 0);
  var next = max + 1;
  setMeta('assetSeq', String(next));
  return formatAssetId(next);
}

function noteAssetSeq(assetId) {
  var seq = assetSeqFromId(assetId);
  var current = parseInt(getMeta('assetSeq') || '0', 10) || 0;
  if (seq > current) setMeta('assetSeq', String(seq));
}

function apiListAssets() {
  requireAction('view');
  var masters = loadMasters();
  return readTable('Assets').map(function (asset) {
    return presentAsset(asset, masters);
  });
}

function apiGetAsset(assetId) {
  requireAction('view');
  var asset = findRow('Assets', 'assetId', trimText(assetId).toUpperCase());
  if (!asset) throw new Error('找不到資產');
  var movements = readTable('Movements').filter(function (row) { return row.assetId === asset.assetId; });
  movements.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
  var approvals = readTable('Approvals').filter(function (row) { return row.assetId === asset.assetId; });
  approvals.sort(function (a, b) { return a.requestedAt < b.requestedAt ? 1 : -1; });
  return {
    asset: presentAsset(asset),
    movements: movements.map(presentMovement),
    approvals: approvals.map(presentApproval)
  };
}

function apiCreateAsset(payload) {
  var user = requireAction('create');
  var created = createAssetRecord(payload || {});
  if (!created.ok) throw new Error(created.error);
  return withLock(function () {
    assertAssetMasters(created.asset, {});
    var asset = stampAsset(null, created.asset, user.email);
    asset.assetId = allocateAssetId();
    appendRecord('Assets', asset);
    appendMovement({
      assetId: asset.assetId,
      type: 'create',
      before: {},
      after: movementView(asset),
      reason: '',
      operatorEmail: user.email,
      approvalId: ''
    });
    return presentAsset(asset);
  });
}

function apiUpdateAsset(payload) {
  var user = requireAction('update');
  payload = payload || {};
  return withLock(function () {
    var existing = findRow('Assets', 'assetId', trimText(payload.assetId).toUpperCase());
    if (!existing) throw new Error('找不到資產');
    var result = applyMovement(existing, { type: 'update', patch: payload });
    if (!result.ok) throw new Error(result.error);
    assertAssetMasters(result.asset, existing);
    var asset = stampAsset(existing, result.asset, user.email);
    updateRecord('Assets', existing._row, asset);
    appendMovement({
      assetId: asset.assetId,
      type: 'update',
      before: movementView(existing),
      after: movementView(asset),
      reason: '',
      operatorEmail: user.email,
      approvalId: ''
    });
    return presentAsset(asset);
  });
}
