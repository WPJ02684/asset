function masterBundle() {
  return {
    companies: stripRows(readTable('Companies')),
    categories: stripRows(readTable('Categories')),
    departments: stripRows(readTable('Departments')),
    locations: stripRows(readTable('Locations'))
  };
}

function loadMasters() {
  return {
    companies: indexBy(readTable('Companies'), 'id'),
    categories: indexBy(readTable('Categories'), 'id'),
    departments: indexBy(readTable('Departments'), 'id'),
    locations: indexBy(readTable('Locations'), 'id')
  };
}

function masterSheet(type) {
  return {
    company: 'Companies',
    category: 'Categories',
    department: 'Departments',
    location: 'Locations'
  }[type] || '';
}

function masterPrefix(sheetName) {
  return { Companies: 'co', Categories: 'cat', Departments: 'dep', Locations: 'loc' }[sheetName];
}

function nextMasterId(prefix, rows) {
  var max = 0;
  rows.forEach(function (row) {
    var matched = new RegExp('^' + prefix + '(\\d+)$').exec(row.id || '');
    if (matched) max = Math.max(max, parseInt(matched[1], 10));
  });
  return prefix + padNumber(max + 1, 4);
}

function apiSaveMaster(payload) {
  payload = payload || {};
  var sheetName = masterSheet(payload.type);
  if (!sheetName) throw new Error('主檔類型不正確');
  var active = payload.active === false || payload.active === 'false' ? 'false' : 'true';
  if (active === 'false') requireAction('disableMaster');
  else requireAction('addMaster');
  var name = trimText(payload.name);
  if (!name) throw new Error('名稱為必填');
  return withLock(function () {
    var rows = readTable(sheetName);
    var companyId = trimText(payload.companyId);
    var duplicate = rows.some(function (row) {
      if (row.id === payload.id || row.active !== 'true' || row.name !== name) return false;
      if (sheetName === 'Departments') return row.companyId === companyId;
      return true;
    });
    if (duplicate) throw new Error('已有相同名稱');
    if (payload.id) {
      var existing = null;
      rows.forEach(function (row) {
        if (row.id === payload.id) existing = row;
      });
      if (!existing) throw new Error('找不到資料');
      var updated = { id: existing.id, name: name, active: active };
      if (sheetName === 'Departments') updated.companyId = companyId || existing.companyId;
      updateRecord(sheetName, existing._row, updated);
      return updated;
    }
    var created = { id: nextMasterId(masterPrefix(sheetName), rows), name: name, active: 'true' };
    if (sheetName === 'Departments') created.companyId = companyId;
    appendRecord(sheetName, created);
    return created;
  });
}

function findOrCreateByName(sheetName, name) {
  var wanted = trimText(name);
  var rows = readTable(sheetName);
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].name === wanted && rows[i].active === 'true') return rows[i].id;
  }
  var created = { id: nextMasterId(masterPrefix(sheetName), rows), name: wanted, active: 'true' };
  appendRecord(sheetName, created);
  return created.id;
}

function findOrCreateDepartment(name, companyId) {
  var wanted = trimText(name);
  var rows = readTable('Departments');
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].name === wanted && rows[i].companyId === companyId && rows[i].active === 'true') return rows[i].id;
  }
  var created = {
    id: nextMasterId('dep', rows),
    name: wanted,
    companyId: companyId,
    active: 'true'
  };
  appendRecord('Departments', created);
  return created.id;
}
