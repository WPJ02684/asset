function countPendingApprovals() {
  return readTable('Approvals').filter(function (row) { return row.status === 'pending'; }).length;
}

function presentApproval(row, names) {
  var assetName = '';
  if (names) assetName = names[row.assetId] || '';
  else {
    var asset = findRow('Assets', 'assetId', row.assetId);
    assetName = asset ? asset.name : '';
  }
  return {
    approvalId: row.approvalId,
    assetId: row.assetId,
    assetName: assetName,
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

function requestDecision(action, approvalType, movementType, payload) {
  var user = requireAction(action);
  payload = payload || {};
  return withLock(function () {
    var existing = findRow('Assets', 'assetId', trimText(payload.assetId).toUpperCase());
    if (!existing) throw new Error('找不到資產');
    var pending = readTable('Approvals').some(function (row) {
      return row.assetId === existing.assetId && row.status === 'pending';
    });
    if (pending) throw new Error('這筆資產已有待審核申請');
    var result = applyMovement(existing, { type: movementType, reason: payload.reason });
    if (!result.ok) throw new Error(result.error);
    var approvalId = nextPrefixedId('approvalSeq', 'AP', 6);
    var stamp = nowTaipei();
    appendRecord('Approvals', {
      approvalId: approvalId,
      assetId: existing.assetId,
      type: approvalType,
      status: 'pending',
      requestReason: trimText(payload.reason),
      decisionReason: '',
      requestedBy: user.email,
      requestedAt: stamp,
      decidedBy: '',
      decidedAt: '',
      snapshotJson: JSON.stringify(snapshotAsset(existing))
    });
    var asset = stampAsset(existing, result.asset, user.email);
    updateRecord('Assets', existing._row, asset);
    appendMovement({
      assetId: asset.assetId,
      type: movementType,
      before: movementView(existing),
      after: movementView(asset),
      reason: trimText(payload.reason),
      operatorEmail: user.email,
      approvalId: approvalId
    });
    return presentAsset(asset);
  });
}

function apiRequestScrap(payload) {
  return requestDecision('requestScrap', 'scrap', 'scrap_request', payload);
}

function apiRequestVoid(payload) {
  return requestDecision('requestVoid', 'void', 'void_request', payload);
}

function apiListApprovals() {
  requireAction('view');
  var names = {};
  readTable('Assets').forEach(function (asset) { names[asset.assetId] = asset.name; });
  return readTable('Approvals').map(function (row) {
    return presentApproval(row, names);
  }).sort(function (a, b) {
    return a.requestedAt < b.requestedAt ? 1 : -1;
  });
}

function apiDecideApproval(payload) {
  payload = payload || {};
  var decision = payload.decision === 'approved' || payload.decision === 'rejected' ? payload.decision : '';
  if (!decision) throw new Error('請選擇核准或退回');
  return withLock(function () {
    var approval = findRow('Approvals', 'approvalId', trimText(payload.approvalId));
    if (!approval) throw new Error('找不到申請');
    if (approval.status !== 'pending') throw new Error('這筆申請已處理');
    var user = requireAction(approval.type === 'void' ? 'decideVoid' : 'decideScrap');
    var existing = findRow('Assets', 'assetId', approval.assetId);
    if (!existing) throw new Error('找不到資產');
    var snapshot = {};
    try { snapshot = JSON.parse(approval.snapshotJson || '{}'); } catch (err) { snapshot = {}; }
    var movementType = approval.type === 'scrap'
      ? (decision === 'approved' ? 'scrap_approve' : 'scrap_reject')
      : (decision === 'approved' ? 'void_approve' : 'void_reject');
    var result = applyMovement(existing, {
      type: movementType,
      decisionReason: payload.decisionReason,
      snapshot: snapshot
    });
    if (!result.ok) throw new Error(result.error);
    var stamp = nowTaipei();
    updateRecord('Approvals', approval._row, {
      approvalId: approval.approvalId,
      assetId: approval.assetId,
      type: approval.type,
      status: decision,
      requestReason: approval.requestReason,
      decisionReason: trimText(payload.decisionReason),
      requestedBy: approval.requestedBy,
      requestedAt: approval.requestedAt,
      decidedBy: user.email,
      decidedAt: stamp,
      snapshotJson: approval.snapshotJson
    });
    var asset = stampAsset(existing, result.asset, user.email);
    updateRecord('Assets', existing._row, asset);
    appendMovement({
      assetId: asset.assetId,
      type: movementType,
      before: movementView(existing),
      after: movementView(asset),
      reason: trimText(payload.decisionReason),
      operatorEmail: user.email,
      approvalId: approval.approvalId
    });
    return presentAsset(asset);
  });
}
