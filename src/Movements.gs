function performMove(action, type, payload) {
  var user = requireAction(action);
  payload = payload || {};
  return withLock(function () {
    var existing = findRow('Assets', 'assetId', trimText(payload.assetId).toUpperCase());
    if (!existing) throw new Error('找不到資產');
    var command = {
      type: type,
      departmentId: payload.departmentId,
      custodianName: payload.custodianName,
      issuedAt: payload.issuedAt,
      locationId: payload.locationId,
      reason: payload.reason
    };
    var result = applyMovement(existing, command);
    if (!result.ok) throw new Error(result.error);
    assertAssetMasters(result.asset, existing);
    var asset = stampAsset(existing, result.asset, user.email);
    updateRecord('Assets', existing._row, asset);
    appendMovement({
      assetId: asset.assetId,
      type: type,
      before: movementView(existing),
      after: movementView(asset),
      reason: trimText(payload.reason),
      operatorEmail: user.email,
      approvalId: ''
    });
    return presentAsset(asset);
  });
}

function apiIssue(payload) {
  return performMove('move', 'issue', payload);
}

function apiReturnAsset(payload) {
  return performMove('move', 'return', payload);
}

function apiTransfer(payload) {
  return performMove('move', 'transfer', payload);
}

function apiRepairOut(payload) {
  return performMove('move', 'repair_out', payload);
}

function apiRepairIn(payload) {
  return performMove('move', 'repair_in', payload);
}
