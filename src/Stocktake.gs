var STOCKTAKE_RESULT_LABELS = {
  match: '相符',
  mismatch: '位置或保管人不符',
  missing: '找不到'
};

function stocktakeTitle(filters, masters, stamp) {
  var parts = ['盤點', stamp.slice(0, 10)];
  if (filters.companyId && masters.companies[filters.companyId]) parts.push(masters.companies[filters.companyId].name);
  if (filters.locationId && masters.locations[filters.locationId]) parts.push(masters.locations[filters.locationId].name);
  if (filters.departmentId && masters.departments[filters.departmentId]) parts.push(masters.departments[filters.departmentId].name);
  return parts.join(' ');
}

function presentStocktake(stocktakeId) {
  var stocktake = findRow('Stocktakes', 'stocktakeId', stocktakeId);
  if (!stocktake) throw new Error('找不到盤點');
  var masters = loadMasters();
  var assets = indexBy(readTable('Assets'), 'assetId');
  var lines = readTable('StocktakeLines').filter(function (line) {
    return line.stocktakeId === stocktake.stocktakeId;
  }).map(function (line) {
    var asset = assets[line.assetId];
    var view = asset ? presentAsset(asset, masters) : { assetId: line.assetId, name: '（已刪除）', status: '' };
    return {
      assetId: line.assetId,
      name: view.name,
      status: view.status,
      statusLabel: view.statusLabel || '',
      locationName: view.locationName || '',
      departmentName: view.departmentName || '',
      custodianName: view.custodianName || '',
      result: line.result,
      resultLabel: STOCKTAKE_RESULT_LABELS[line.result] || '',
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
    lines: lines
  };
}

function apiListStocktakes() {
  requireAction('stocktake');
  var lines = readTable('StocktakeLines');
  return stripRows(readTable('Stocktakes')).map(function (row) {
    var mine = lines.filter(function (line) { return line.stocktakeId === row.stocktakeId; });
    var marked = mine.filter(function (line) { return line.result; }).length;
    row.statusLabel = row.status === 'confirmed' ? '已確認' : '進行中';
    row.total = mine.length;
    row.marked = marked;
    return row;
  }).sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
}

function apiGetStocktake(stocktakeId) {
  requireAction('stocktake');
  return presentStocktake(trimText(stocktakeId));
}

function apiCreateStocktake(payload) {
  var user = requireAction('stocktake');
  payload = payload || {};
  var filters = {
    companyId: trimText(payload.companyId),
    locationId: trimText(payload.locationId),
    departmentId: trimText(payload.departmentId)
  };
  var error = stocktakeFiltersValid(filters);
  if (error) throw new Error(error);
  return withLock(function () {
    var masters = loadMasters();
    if (filters.companyId) assertSelectable(masters.companies, filters.companyId, '', '所屬公司');
    if (filters.locationId) assertSelectable(masters.locations, filters.locationId, '', '目前位置');
    if (filters.departmentId) assertSelectable(masters.departments, filters.departmentId, '', '使用部門');
    var assets = readTable('Assets').filter(function (asset) {
      return assetMatchesStocktake(asset, filters);
    });
    var stamp = nowTaipei();
    var id = nextPrefixedId('stocktakeSeq', 'ST', 6);
    appendRecord('Stocktakes', {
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
    appendRecords('StocktakeLines', assets.map(function (asset) {
      return {
        stocktakeId: id,
        assetId: asset.assetId,
        result: '',
        note: '',
        checkedBy: '',
        checkedAt: ''
      };
    }));
    return { stocktakeId: id, count: assets.length };
  });
}

function apiMarkStocktakeLine(payload) {
  var user = requireAction('stocktake');
  payload = payload || {};
  if (['match', 'mismatch', 'missing'].indexOf(payload.result) === -1) throw new Error('請選擇盤點結果');
  return withLock(function () {
    var stocktake = findRow('Stocktakes', 'stocktakeId', trimText(payload.stocktakeId));
    if (!stocktake) throw new Error('找不到盤點');
    if (stocktake.status !== 'open') throw new Error('盤點已確認，不能再修改');
    var line = null;
    readTable('StocktakeLines').forEach(function (row) {
      if (row.stocktakeId === stocktake.stocktakeId && row.assetId === trimText(payload.assetId).toUpperCase()) line = row;
    });
    if (!line) throw new Error('這筆資產不在盤點清單');
    updateRecord('StocktakeLines', line._row, {
      stocktakeId: line.stocktakeId,
      assetId: line.assetId,
      result: payload.result,
      note: trimText(payload.note),
      checkedBy: user.email,
      checkedAt: nowTaipei()
    });
    return { ok: true };
  });
}

function apiConfirmStocktake(payload) {
  requireAction('stocktake');
  payload = payload || {};
  return withLock(function () {
    var stocktake = findRow('Stocktakes', 'stocktakeId', trimText(payload.stocktakeId));
    if (!stocktake) throw new Error('找不到盤點');
    if (stocktake.status !== 'open') throw new Error('盤點已確認');
    var lines = readTable('StocktakeLines').filter(function (line) {
      return line.stocktakeId === stocktake.stocktakeId;
    });
    var unmarked = lines.filter(function (line) { return !line.result; });
    if (unmarked.length) throw new Error('還有 ' + unmarked.length + ' 筆尚未標記');
    updateRecord('Stocktakes', stocktake._row, {
      stocktakeId: stocktake.stocktakeId,
      title: stocktake.title,
      companyId: stocktake.companyId,
      locationId: stocktake.locationId,
      departmentId: stocktake.departmentId,
      status: 'confirmed',
      createdBy: stocktake.createdBy,
      createdAt: stocktake.createdAt,
      confirmedAt: nowTaipei()
    });
    return presentStocktake(stocktake.stocktakeId);
  });
}
